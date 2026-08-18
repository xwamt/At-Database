import * as vscode from 'vscode';
import { ConnectionManager } from './config/ConnectionManager';
import { ConnectionService } from './db/ConnectionService';
import { createDbClient } from './db/DbClient';
import { HostKeyStore } from './ssh/HostKeyStore';
import { SshTunnelManager } from './ssh/SshTunnelManager';
import { ConnectionsTreeProvider } from './tree/ConnectionsTreeProvider';
import { ConnectionTreeItem, RedisKeyTreeItem, TableTreeItem } from './tree/TreeItems';
import { ConnectionFormPanel } from './webview/ConnectionFormPanel';
import { broadcastTheme } from './webview/panelTracker';
import { QueryPanel } from './webview/QueryPanel';
import { RedisBrowserPanel } from './webview/RedisBrowserPanel';
import { TableStructurePanel } from './webview/TableStructurePanel';
import { TableDataPanel } from './webview/TableDataPanel';
import { RedisClient } from './db/RedisClient';
import { createLogger } from './diagnostics/logger';
import type { HostKeyPrompts } from './ssh/sshConnect';

const redisClient = new RedisClient();

let connectionService: ConnectionService | undefined;

export function activate(context: vscode.ExtensionContext): void {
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
        `Unknown SSH host key fingerprint: ${fingerprint}. Trust this host?`,
        { modal: true },
        'Trust',
        'Cancel'
      );
      return result === 'Trust';
    },
    promptHostKeyChanged: async ({ host, port, previousFingerprint, fingerprint }) => {
      const result = await vscode.window.showWarningMessage(
        `The SSH host key for ${host}:${port} has CHANGED. This can mean a man-in-the-middle attack, or that the server was rebuilt.`,
        {
          modal: true,
          detail: `Previously trusted: ${previousFingerprint ?? 'unknown'}\nOffered now: ${fingerprint}`
        },
        'Trust the new key',
        'Cancel'
      );
      return result === 'Trust the new key';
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
        void vscode.window.showErrorMessage('Please run this command from a connection item.');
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
        void vscode.window.showErrorMessage('Please run this command from a connection item.');
        return;
      }

      await connectionService?.invalidateConnection(item.connection.id);
      await connectionManager.deleteConnection(item.connection.id);
      treeProvider.refresh();
    }),
    vscode.commands.registerCommand('dbManager.newQuery', async () => {
      const connections = await connectionManager.listConnections();
      const sqlConnections = connections.filter(
        (connection) => connection.driver === 'postgresql' || connection.driver === 'mysql'
      );
      if (sqlConnections.length === 0) {
        void vscode.window.showErrorMessage(
          'No SQL connection found. Add a PostgreSQL or MySQL connection first.'
        );
        return;
      }

      const picked = await vscode.window.showQuickPick(
        sqlConnections.map((connection) => ({
          label: connection.label,
          description: `${connection.host}:${connection.port}/${connection.database}`,
          connection
        })),
        { placeHolder: 'Select a connection' }
      );

      if (!picked) {
        return;
      }

      QueryPanel.open(context, picked.connection, sqlService, createDbClient);
    }),
    vscode.commands.registerCommand('dbManager.openTable', async (item?: TableTreeItem) => {
      if (!item) {
        void vscode.window.showErrorMessage('Please run this command from a table item.');
        return;
      }

      const connection = await connectionManager.getConnection(item.connectionId);
      if (!connection) {
        void vscode.window.showErrorMessage('Connection not found.');
        return;
      }

      const queryConnection = { ...connection, database: item.database };
      TableDataPanel.open(
        context,
        queryConnection,
        item.database,
        item.table,
        sqlService,
        createDbClient
      );
    }),
    vscode.commands.registerCommand('dbManager.showTableStructure', async (item?: TableTreeItem) => {
      if (!item) {
        void vscode.window.showErrorMessage('Please run this command from a table item.');
        return;
      }

      const connection = await connectionManager.getConnection(item.connectionId);
      if (!connection) {
        void vscode.window.showErrorMessage('Connection not found.');
        return;
      }

      const structureConnection = { ...connection, database: item.database };
      TableStructurePanel.open(
        context,
        structureConnection,
        item.database,
        item.table,
        sqlService,
        createDbClient
      );
    }),
    vscode.commands.registerCommand(
      'dbManager.openRedis',
      async (item?: ConnectionTreeItem | RedisKeyTreeItem) => {
        const connectionId =
          item instanceof ConnectionTreeItem
            ? item.connection.id
            : item instanceof RedisKeyTreeItem
              ? item.connectionId
              : undefined;

        if (!connectionId) {
          void vscode.window.showErrorMessage('Please run this command from a Redis connection or key.');
          return;
        }

        const connection = await connectionManager.getConnection(connectionId);
        if (!connection) {
          void vscode.window.showErrorMessage('Connection not found.');
          return;
        }

        if (connection.driver !== 'redis') {
          void vscode.window.showErrorMessage('This command is only available for Redis connections.');
          return;
        }

        if (!connectionService) {
          void vscode.window.showErrorMessage('Connection service is not available.');
          return;
        }

        const initialKey = item instanceof RedisKeyTreeItem ? item.key : undefined;
        RedisBrowserPanel.open(context, connection, connectionService, redisClient, initialKey);
      }
    ),
    vscode.commands.registerCommand('dbManager.refresh', () => {
      treeProvider.refresh();
    })
  );
}

export function deactivate(): Thenable<void> | undefined {
  const pending = connectionService?.disposeAll();
  connectionService = undefined;
  return pending;
}
