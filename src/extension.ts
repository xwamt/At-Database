/// <reference path="./buildFlags.d.ts" />

import * as vscode from 'vscode';
import { ConnectionManager } from './config/ConnectionManager';
import type { ConnectionConfig } from './config/schema';
import { ConnectionService } from './db/ConnectionService';
import { createDbClient } from './db/DbClient';
import { HostKeyStore } from './ssh/HostKeyStore';
import { SshTunnelManager } from './ssh/SshTunnelManager';
import { ConnectionsTreeProvider } from './tree/ConnectionsTreeProvider';
import {
  ConnectionTreeItem,
  DatabaseTreeItem,
  RedisDatabaseTreeItem,
  RedisKeyTreeItem,
  RedisKeysFolder,
  RedisNamespaceFolderTreeItem,
  TableTreeItem,
  ViewTreeItem
} from './tree/TreeItems';
import { ConnectionFormPanel } from './webview/ConnectionFormPanel';
import { broadcastTheme } from './webview/panelTracker';
import { QueryPanel } from './webview/QueryPanel';
import { RedisBrowserPanel } from './webview/RedisBrowserPanel';
import { TableStructurePanel } from './webview/TableStructurePanel';
import { TableDataPanel } from './webview/TableDataPanel';
import { SlowQueryPanel } from './webview/SlowQueryPanel';
import { SlowQueryService } from './db/diagnostics/SlowQueryService';
import { SchemaDiffPanel } from './webview/SchemaDiffPanel';
import { SchemaDiffService } from './db/diff/SchemaDiffService';
import { DataExportService } from './db/export/DataExportService';
import { DataImportService } from './db/import/DataImportService';
import { RedisClient } from './db/RedisClient';
import { createLogger } from './diagnostics/logger';
import { quoteIdentifier } from './db/sqlIdentifiers';
import { detectHostApp } from '@at-series/mcp-hub';
import { BridgeServer } from './mcp/BridgeServer';
import { syncPackagedHub } from './mcp/hubSync';
import { ensureAtSeriesConfigForCurrentIde, uninstallAtSeriesConfigForCurrentIde } from './mcp/McpConfigInstaller';
import { isMcpAutoStartEnabled, isMcpWriteAllowed } from './config/settings';
import { t } from './i18n/t';
import type { HostKeyPrompts } from './ssh/sshConnect';

let connectionService: ConnectionService | undefined;

export function activate(context: vscode.ExtensionContext): void {
  // Created inside activate so simply loading the module stays cheap.
  const redisClient = new RedisClient();
  const connectionManager = new ConnectionManager(context.globalState, context.secrets);
  const hostKeyStore = new HostKeyStore(context.globalState);
  const sshTunnelManager = new SshTunnelManager();
  const outputChannel = vscode.window.createOutputChannel('AT Database');
  const logger = createLogger((line) => outputChannel.appendLine(line));
  context.subscriptions.push(outputChannel);
  let treeProvider: ConnectionsTreeProvider | undefined;

  const prompts: HostKeyPrompts = {
    promptTrust: async (fingerprint) => {
      const result = await vscode.window.showWarningMessage(
        t('Unknown SSH host key fingerprint: {fingerprint}. Trust this host?', { fingerprint }),
        { modal: true },
        t('Trust'),
        t('Cancel')
      );
      return result === t('Trust');
    },
    promptHostKeyChanged: async ({ host, port, previousFingerprint, fingerprint }) => {
      const result = await vscode.window.showWarningMessage(
        t(
          'The SSH host key for {host}:{port} has CHANGED. This can mean a man-in-the-middle attack, or that the server was rebuilt.',
          { host, port }
        ),
        {
          modal: true,
          detail: t('Previously trusted: {previousFingerprint}\nOffered now: {fingerprint}', {
            previousFingerprint: previousFingerprint ?? 'unknown',
            fingerprint
          })
        },
        t('Trust the new key'),
        t('Cancel')
      );
      return result === t('Trust the new key');
    }
  };

  connectionService = new ConnectionService(
    connectionManager,
    sshTunnelManager,
    hostKeyStore,
    prompts,
    () => treeProvider?.refresh(),
    logger
  );
  const sqlService = connectionService;
  const slowQueryService = new SlowQueryService(connectionService, createDbClient);
  const diffService = new SchemaDiffService(connectionService, createDbClient);
  const exportService = new DataExportService(connectionService, createDbClient);
  const importService = new DataImportService(connectionService, createDbClient);

  /**
   * Shared driver for the exportCsv / exportSqlDump commands (TASK-SQL-11):
   * streams to the chosen file with a progress notification, cancellation
   * (partial file already removed by the service), and an explicit warning
   * when the export was truncated at the row cap.
   */
  async function runStreamingTableExport(
    item: TableTreeItem | undefined,
    spec: {
      defaultFileName: (table: string) => string;
      filters: Record<string, string[]>;
      exportToFile: (
        connection: ConnectionConfig,
        tableItem: TableTreeItem,
        filePath: string,
        hooks: import('./db/export/DataExportService').ExportProgressHooks
      ) => Promise<import('./db/export/DataExportService').ExportFileResult>;
    }
  ): Promise<void> {
    if (!item) {
      void vscode.window.showErrorMessage(t('Please run this command from a table item.'));
      return;
    }
    const connection = await connectionManager.getConnection(item.connectionId);
    if (!connection) {
      void vscode.window.showErrorMessage(t('Connection not found.'));
      return;
    }
    // Ask for the destination first so a cancelled dialog costs no queries.
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(spec.defaultFileName(item.table)),
      filters: spec.filters
    });
    if (!saveUri) {
      return;
    }

    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: t('Exporting {table}...', { table: item.table }),
          cancellable: true
        },
        (progress, token) =>
          spec.exportToFile(connection, item, saveUri.fsPath, {
            isCancelled: () => token.isCancellationRequested,
            onRows: (written) => {
              progress.report({ message: t('{count} rows written', { count: written }) });
            }
          })
      );

      if (result.cancelled) {
        void vscode.window.showWarningMessage(
          t('Export cancelled. The partial file was removed.')
        );
        return;
      }
      if (result.truncated) {
        void vscode.window.showWarningMessage(
          t('Export truncated: wrote the first {count} rows to {path}.', {
            count: String(result.rowCount),
            path: saveUri.fsPath
          })
        );
        return;
      }
      void vscode.window.showInformationMessage(
        t('Export completed: {path}', { path: saveUri.fsPath })
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        t('Export failed: {message}', {
          message: error instanceof Error ? error.message : String(error)
        })
      );
    }
  }

  treeProvider = new ConnectionsTreeProvider(connectionManager, sqlService, context.extensionUri);

  context.subscriptions.push(
    vscode.window.onDidChangeActiveColorTheme(() => broadcastTheme()),
    vscode.window.createTreeView('dbManager.connections', { treeDataProvider: treeProvider }),
    vscode.commands.registerCommand('dbManager.addConnection', () => {
      ConnectionFormPanel.open(
        context,
        connectionManager,
        createDbClient,
        async (connectionId) => {
          await connectionService?.invalidateConnection(connectionId);
          treeProvider.refresh();
        },
        sshTunnelManager,
        hostKeyStore,
        prompts,
        sqlService,
        redisClient,
        undefined,
        logger
      );
    }),
    vscode.commands.registerCommand('dbManager.editConnection', (item?: ConnectionTreeItem) => {
      if (!item?.connection) {
        void vscode.window.showErrorMessage(t('Please run this command from a connection item.'));
        return;
      }

      ConnectionFormPanel.open(
        context,
        connectionManager,
        createDbClient,
        async (connectionId) => {
          await connectionService?.invalidateConnection(connectionId);
          treeProvider.refresh();
        },
        sshTunnelManager,
        hostKeyStore,
        prompts,
        sqlService,
        redisClient,
        item.connection,
        logger
      );
    }),
    vscode.commands.registerCommand('dbManager.deleteConnection', async (item?: ConnectionTreeItem) => {
      if (!item?.connection) {
        void vscode.window.showErrorMessage(t('Please run this command from a connection item.'));
        return;
      }

      const confirm = await vscode.window.showWarningMessage(
        t('Delete connection "{label}"? Saved credentials will also be removed.', {
          label: item.connection.label
        }),
        { modal: true },
        t('Delete')
      );
      if (confirm !== t('Delete')) {
        return;
      }

      await connectionService?.invalidateConnection(item.connection.id);
      await connectionManager.deleteConnection(item.connection.id);
      treeProvider.refresh();
    }),
    vscode.commands.registerCommand(
      'dbManager.newQuery',
      async (item?: ConnectionTreeItem | DatabaseTreeItem) => {
        if (item instanceof ConnectionTreeItem) {
          if (item.connection.driver === 'redis') {
            void vscode.window.showErrorMessage(
              t('This command is only available for SQL connections.')
            );
            return;
          }
          QueryPanel.open(context, item.connection, sqlService, createDbClient);
          return;
        }

        if (item instanceof DatabaseTreeItem) {
          const connection = await connectionManager.getConnection(item.connectionId);
          if (connection) {
            QueryPanel.open(
              context,
              { ...connection, database: item.database },
              sqlService,
              createDbClient
            );
            return;
          }
        }

        const connections = await connectionManager.listConnections();
        const sqlConnections = connections.filter(
          (connection) => connection.driver === 'postgresql' || connection.driver === 'mysql'
        );
        if (sqlConnections.length === 0) {
          void vscode.window.showErrorMessage(
            t('No SQL connection found. Add a PostgreSQL or MySQL connection first.')
          );
          return;
        }

        const picked = await vscode.window.showQuickPick(
          sqlConnections.map((connection) => ({
            label: connection.label,
            description: `${connection.host}:${connection.port}/${connection.database}`,
            connection
          })),
          { placeHolder: t('Select a connection') }
        );

        if (!picked) {
          return;
        }

        QueryPanel.open(context, picked.connection, sqlService, createDbClient);
      }
    ),
    vscode.commands.registerCommand(
      'dbManager.openTable',
      async (item?: TableTreeItem | ViewTreeItem) => {
        if (!item) {
          void vscode.window.showErrorMessage(t('Please run this command from a table item.'));
          return;
        }

        const connection = await connectionManager.getConnection(item.connectionId);
        if (!connection) {
          void vscode.window.showErrorMessage(t('Connection not found.'));
          return;
        }

        const queryConnection = { ...connection, database: item.database };
        TableDataPanel.open(
          context,
          queryConnection,
          item.database,
          item.table,
          sqlService,
          createDbClient,
          item.schema
        );
      }
    ),
    vscode.commands.registerCommand(
      'dbManager.showTableStructure',
      async (item?: TableTreeItem | ViewTreeItem) => {
        if (!item) {
          void vscode.window.showErrorMessage(t('Please run this command from a table item.'));
          return;
        }

        const connection = await connectionManager.getConnection(item.connectionId);
        if (!connection) {
          void vscode.window.showErrorMessage(t('Connection not found.'));
          return;
        }

        const structureConnection = { ...connection, database: item.database };
        TableStructurePanel.open(
          context,
          structureConnection,
          item.database,
          item.table,
          sqlService,
          createDbClient,
          item.schema
        );
      }
    ),
    vscode.commands.registerCommand(
      'dbManager.showSlowQueries',
      async (item?: ConnectionTreeItem | DatabaseTreeItem) => {
        let connection: ConnectionConfig | undefined;
        if (item instanceof ConnectionTreeItem) {
          connection = item.connection;
        } else if (item instanceof DatabaseTreeItem) {
          const loaded = await connectionManager.getConnection(item.connectionId);
          if (loaded) {
            connection = { ...loaded, database: item.database };
          }
        }

        if (!connection) {
          void vscode.window.showErrorMessage(t('Please run this command from a connection item.'));
          return;
        }

        if (connection.driver === 'redis') {
          void vscode.window.showErrorMessage(t('This command is only available for SQL connections.'));
          return;
        }

        SlowQueryPanel.open(context, connection, slowQueryService, logger);
      }
    ),
    vscode.commands.registerCommand(
      'dbManager.compareSchema',
      async (item?: ConnectionTreeItem | DatabaseTreeItem) => {
        let connection: ConnectionConfig | undefined;
        if (item instanceof ConnectionTreeItem) {
          connection = item.connection;
        } else if (item instanceof DatabaseTreeItem) {
          const loaded = await connectionManager.getConnection(item.connectionId);
          if (loaded) {
            connection = { ...loaded, database: item.database };
          }
        }

        if (!connection) {
          void vscode.window.showErrorMessage(t('Please run this command from a connection item.'));
          return;
        }
        if (connection.driver === 'redis') {
          void vscode.window.showErrorMessage(t('This command is only available for SQL connections.'));
          return;
        }

        const allConnections = await connectionManager.listConnections();
        const targetDriver = connection.driver;
        const sqlConnections = allConnections.filter((c) => c.driver === targetDriver);

        const picked = await vscode.window.showQuickPick(
          sqlConnections.map((c) => ({
            label: c.label,
            description: `${c.host}:${c.port}/${c.database}`,
            connection: c
          })),
          { placeHolder: t('Select target database to compare with') }
        );

        if (!picked) {
          return;
        }

        SchemaDiffPanel.open(
          context,
          connection,
          picked.connection,
          connection.database,
          picked.connection.database,
          diffService,
          logger
        );
      }
    ),
    vscode.commands.registerCommand('dbManager.exportCsv', async (item?: TableTreeItem) => {
      await runStreamingTableExport(item, {
        defaultFileName: (table) => `${table}.csv`,
        filters: { 'CSV Files': ['csv'] },
        exportToFile: (connection, tableItem, filePath, hooks) =>
          exportService.exportTableToCsvFile(
            connection.id,
            connection.driver as 'postgresql' | 'mysql',
            tableItem.database,
            tableItem.table,
            filePath,
            { schema: tableItem.schema },
            hooks
          )
      });
    }),
    vscode.commands.registerCommand('dbManager.exportSqlDump', async (item?: TableTreeItem) => {
      await runStreamingTableExport(item, {
        defaultFileName: (table) => `${table}_dump.sql`,
        filters: { 'SQL Files': ['sql'] },
        exportToFile: (connection, tableItem, filePath, hooks) =>
          exportService.exportTableToSqlDumpFile(
            connection.id,
            connection.driver as 'postgresql' | 'mysql',
            tableItem.database,
            tableItem.table,
            filePath,
            { schema: tableItem.schema },
            hooks
          )
      });
    }),
    vscode.commands.registerCommand('dbManager.importCsv', async (item?: TableTreeItem) => {
      if (!item) {
        void vscode.window.showErrorMessage(t('Please run this command from a table item.'));
        return;
      }
      const connection = await connectionManager.getConnection(item.connectionId);
      if (!connection) {
        void vscode.window.showErrorMessage(t('Connection not found.'));
        return;
      }
      const fileUris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: t('Select CSV file to import'),
        filters: { 'CSV Files': ['csv'] }
      });
      if (!fileUris || fileUris.length === 0) {
        return;
      }
      const fileBytes = await vscode.workspace.fs.readFile(fileUris[0]!);
      const csvText = Buffer.from(fileBytes).toString('utf8');

      // TASK-SQL-10: progress notification with a cancellation token; the
      // service checks isCancelled between parameterized INSERT batches.
      const importResult = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: t('Importing CSV into {table}...', { table: item.table }),
          cancellable: true
        },
        (progress, token) => {
          let lastReported = 0;
          return importService.importCsv(
            connection.id,
            connection.driver as 'postgresql' | 'mysql',
            item.database,
            item.table,
            csvText,
            undefined,
            {
              isCancelled: () => token.isCancellationRequested,
              onBatch: (done, total) => {
                const increment = total > 0 ? ((done - lastReported) / total) * 100 : 0;
                lastReported = done;
                progress.report({
                  increment,
                  message: t('{done} / {total} rows', { done, total })
                });
              }
            },
            { schema: item.schema }
          );
        }
      );

      if (importResult.cancelled) {
        void vscode.window.showWarningMessage(
          t('Import cancelled: {count} of {total} rows were imported.', {
            count: String(importResult.importedRows),
            total: String(importResult.totalRows)
          })
        );
      } else if (importResult.errors.length === 0) {
        void vscode.window.showInformationMessage(
          t('Import completed: {count} rows imported.', { count: String(importResult.importedRows) })
        );
      } else {
        void vscode.window.showWarningMessage(
          t('Import completed with errors: {count} rows imported, {errCount} failed.', {
            count: String(importResult.importedRows),
            errCount: String(importResult.errors.length)
          })
        );
      }
    }),
    vscode.commands.registerCommand(
      'dbManager.openRedis',
      async (
        item?:
          | ConnectionTreeItem
          | RedisDatabaseTreeItem
          | RedisNamespaceFolderTreeItem
          | RedisKeyTreeItem
          | RedisKeysFolder
      ) => {
        let connectionId: string | undefined;
        let initialDatabase: string | undefined;
        let initialKey: string | undefined;

        if (item instanceof ConnectionTreeItem) {
          connectionId = item.connection.id;
        } else if (item instanceof RedisDatabaseTreeItem) {
          connectionId = item.connectionId;
          initialDatabase = String(item.databaseIndex);
        } else if (item instanceof RedisNamespaceFolderTreeItem) {
          connectionId = item.connectionId;
          initialDatabase = String(item.databaseIndex);
        } else if (item instanceof RedisKeyTreeItem) {
          connectionId = item.connectionId;
          initialDatabase = String(item.databaseIndex);
          initialKey = item.key;
        } else if (item instanceof RedisKeysFolder) {
          connectionId = item.connectionId;
          initialDatabase = String(item.databaseIndex);
        }

        if (!connectionId) {
          void vscode.window.showErrorMessage(t('Please run this command from a Redis connection or key.'));
          return;
        }

        const connection = await connectionManager.getConnection(connectionId);
        if (!connection) {
          void vscode.window.showErrorMessage(t('Connection not found.'));
          return;
        }

        if (connection.driver !== 'redis') {
          void vscode.window.showErrorMessage(t('This command is only available for Redis connections.'));
          return;
        }

        if (!connectionService) {
          void vscode.window.showErrorMessage(t('Connection service is not available.'));
          return;
        }

        RedisBrowserPanel.open(
          context,
          connection,
          connectionService,
          redisClient,
          initialKey,
          initialDatabase
        );
      }
    ),
    vscode.commands.registerCommand('dbManager.refresh', () => {
      // clearSchemaCache may not exist on every ConnectionService build; call it optionally.
      (sqlService as { clearSchemaCache?: () => void }).clearSchemaCache?.();
      treeProvider.refresh();
    })
  );

  if (MCP_ENABLED) {
    if (isMcpAutoStartEnabled()) {
      const bridgeServer = new BridgeServer({
        services: {
          connectionManager,
          connectionService,
          createDbClient,
          redisClient,
          slowQueryService,
          schemaDiffService: diffService,
          dataExportService: exportService,
          isWriteAllowed: () => isMcpWriteAllowed()
        },
        hostApp: detectHostApp(vscode.env),
        pluginVersion: String(context.extension?.packageJSON?.version ?? '0.0.0')
      });

      // Defer MCP startup so it does not compete with the first tree expansion
      // and other activation-time I/O.
      const mcpDelay = setTimeout(() => {
        void bridgeServer.start().catch((err) => {
          logger.error(`Failed to start MCP Bridge: ${err instanceof Error ? err.message : String(err)}`);
        });

        void syncPackagedHub(context).catch((err) => {
          logger.error(`Failed to sync Hub bundle: ${err instanceof Error ? err.message : String(err)}`);
        });

        void ensureAtSeriesConfigForCurrentIde({
          appName: vscode.env.appName,
          appRoot: vscode.env.appRoot,
          uriScheme: vscode.env.uriScheme
        }).catch(() => {});
      }, 3000);

      context.subscriptions.push({
        dispose: () => {
          clearTimeout(mcpDelay);
          void bridgeServer.stop();
        }
      });
    }

    // The install/uninstall commands stay registered even when
    // atDatabase.mcp.autoStart is off, so the user can still manage the
    // shared AT Series MCP configuration.
    context.subscriptions.push(
      vscode.commands.registerCommand('dbManager.installMcpConfig', async () => {
        try {
          await ensureAtSeriesConfigForCurrentIde({
            appName: vscode.env.appName,
            appRoot: vscode.env.appRoot,
            uriScheme: vscode.env.uriScheme
          });
          void vscode.window.showInformationMessage(t('AT Series MCP configuration installed.'));
        } catch (err) {
          void vscode.window.showErrorMessage(
            t('Failed to install MCP configuration: {error}', {
              error: err instanceof Error ? err.message : String(err)
            })
          );
        }
      }),
      vscode.commands.registerCommand('dbManager.uninstallAtSeriesMcpConfig', async () => {
        try {
          await uninstallAtSeriesConfigForCurrentIde({
            appName: vscode.env.appName,
            appRoot: vscode.env.appRoot,
            uriScheme: vscode.env.uriScheme
          });
          void vscode.window.showInformationMessage(t('AT Series MCP configuration removed.'));
        } catch (err) {
          void vscode.window.showErrorMessage(
            t('Failed to remove MCP configuration: {error}', {
              error: err instanceof Error ? err.message : String(err)
            })
          );
        }
      })
    );
  }
}

export function deactivate(): Thenable<void> | undefined {
  const pending = connectionService?.disposeAll();
  connectionService = undefined;
  return pending;
}
