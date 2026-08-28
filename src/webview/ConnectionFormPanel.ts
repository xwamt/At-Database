import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import { parseConnectionConfig, type ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { DbClient, SupportedDriver } from '../db/DbClient';
import type { RedisClient } from '../db/RedisClient';
import { toDriverOptions } from '../db/resolveConnect';
import { withTimeout } from '../db/withTimeout';
import { createNoopLogger, type Logger } from '../diagnostics/logger';
import { getAllWebviewStrings, t } from '../i18n/t';
import type { HostKeyStore } from '../ssh/HostKeyStore';
import type { HostKeyPrompts } from '../ssh/sshConnect';
import type { SshTunnelDeps } from '../ssh/SshTunnel';
import type { SshTunnelManager } from '../ssh/SshTunnelManager';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import { registerPanel } from './panelTracker';

type FormMessage =
  | { type: 'submit'; payload: Record<string, unknown> }
  | { type: 'testConnection'; payload: Record<string, unknown>; requestId?: number }
  | { type: 'cancelTest'; requestId?: number };

export const TEST_CONNECTION_TIMEOUT_MS = 15_000;

export function parsePayloadToConfig(
  payload: Record<string, unknown>,
  existingId?: string
): ConnectionConfig {
  const sshRaw = payload.ssh as Record<string, unknown> | undefined;
  const sshEnabled = Boolean(sshRaw?.enabled);
  const driver: SupportedDriver =
    payload.driver === 'mysql' ? 'mysql' : payload.driver === 'redis' ? 'redis' : 'postgresql';

  const input: Record<string, unknown> = {
    id: existingId ?? randomUUID(),
    label: String(payload.label ?? ''),
    driver,
    host: String(payload.host ?? '').trim() || '127.0.0.1',
    port: Number(
      payload.port ?? (driver === 'mysql' ? 3306 : driver === 'redis' ? 6379 : 5432)
    ),
    database: String(
      payload.database ?? (driver === 'mysql' ? 'mysql' : driver === 'redis' ? '0' : 'postgres')
    ),
    ssl: Boolean(payload.ssl),
    sslAllowInvalidCert: Boolean(payload.sslAllowInvalidCert)
  };

  if (payload.username !== undefined && payload.username !== '') {
    input.username = payload.username;
  }

  if (payload.database !== undefined && payload.database !== '') {
    input.database = payload.database;
  }

  if (sshEnabled && sshRaw) {
    input.ssh = {
      enabled: true,
      host: String(sshRaw.host ?? ''),
      port: typeof sshRaw.port === 'number' ? sshRaw.port : Number(sshRaw.port || 22),
      username: String(sshRaw.username ?? ''),
      auth: sshRaw.auth === 'privateKey' ? 'privateKey' : 'password',
      privateKeyPath: sshRaw.privateKeyPath ? String(sshRaw.privateKeyPath) : undefined
    };
  }

  return parseConnectionConfig(input);
}

function initialConnectionPayload(connection: ConnectionConfig): Record<string, unknown> {
  return {
    id: connection.id,
    label: connection.label,
    driver: connection.driver,
    host: connection.host,
    port: connection.port,
    database: connection.database,
    username: connection.username,
    ssl: connection.ssl,
    sslAllowInvalidCert: connection.sslAllowInvalidCert,
    ssh: connection.ssh
      ? {
          enabled: connection.ssh.enabled,
          host: connection.ssh.host,
          port: connection.ssh.port,
          username: connection.ssh.username,
          auth: connection.ssh.auth,
          privateKeyPath: connection.ssh.privateKeyPath
        }
      : undefined
  };
}

function buildTunnelDeps(
  manager: ConnectionManager,
  hostKeyStore: HostKeyStore,
  prompts: HostKeyPrompts,
  payload: Record<string, unknown>
): SshTunnelDeps {
  return {
    secrets: {
      getSshPassword: async (connectionId: string) => {
        if (payload.sshPassword !== undefined && payload.sshPassword !== '') {
          return String(payload.sshPassword);
        }
        return manager.getSshPassword(connectionId);
      },
      getSshPassphrase: async (connectionId: string) => {
        if (payload.sshPassphrase !== undefined && payload.sshPassphrase !== '') {
          return String(payload.sshPassphrase);
        }
        return manager.getSshPassphrase(connectionId);
      }
    },
    hostKeyStore,
    prompts
  };
}

export interface ConnectionTestDeps {
  manager: ConnectionManager;
  getClient: (driver: SupportedDriver) => DbClient;
  tunnelManager: SshTunnelManager;
  hostKeyStore: HostKeyStore;
  prompts: HostKeyPrompts;
  connectionService: ConnectionService;
  redisClient: RedisClient;
  logger: Logger;
}

/**
 * Runs a connection test with a hard {@link TEST_CONNECTION_TIMEOUT_MS} cap.
 * The timeout only stops the wait: the underlying attempt is wound down by
 * the finally-block tunnel disposal and the driver's own connect timeout.
 * Exported for tests.
 */
export async function runConnectionTest(
  deps: ConnectionTestDeps,
  payload: Record<string, unknown>,
  existingId?: string
): Promise<{ ok: boolean; message: string }> {
  let config: ConnectionConfig | undefined;
  let wasSaved = false;
  try {
    config = parsePayloadToConfig(payload, existingId);
    const testConfig = config;
    const password = payload.password ? String(payload.password) : undefined;
    wasSaved = Boolean(existingId);

    deps.logger.info(`Testing connection [${testConfig.driver}] ${testConfig.host}:${testConfig.port}`);

    const run = async (): Promise<void> => {
      const endpoint = await deps.tunnelManager.ensureTunnel(
        testConfig,
        buildTunnelDeps(deps.manager, deps.hostKeyStore, deps.prompts, payload)
      );
      const options = toDriverOptions({
        config: testConfig,
        password: password ?? (await deps.manager.getPassword(testConfig.id)),
        resolvedHost: endpoint.host,
        resolvedPort: endpoint.port
      });

      if (testConfig.driver === 'redis') {
        if (wasSaved) {
          await deps.connectionService.withRedis(testConfig.id, (redisOptions) =>
            deps.redisClient.testConnection(redisOptions)
          );
        } else {
          await deps.redisClient.testConnection(options);
        }
      } else {
        await deps.getClient(testConfig.driver).testConnection(options);
      }
    };

    await withTimeout(
      run(),
      TEST_CONNECTION_TIMEOUT_MS,
      t('Connection test timed out after {seconds}s', { seconds: TEST_CONNECTION_TIMEOUT_MS / 1000 })
    );

    deps.logger.info(`Test connection successful for [${testConfig.driver}] ${testConfig.host}:${testConfig.port}`);
    return { ok: true, message: t('Connected') };
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    deps.logger.error(`Test connection failed: ${errMsg}`);
    return { ok: false, message: errMsg };
  } finally {
    if (config && !wasSaved) {
      deps.tunnelManager.dispose(config.id);
    }
  }
}

export class ConnectionFormPanel {
  static open(
    context: vscode.ExtensionContext,
    manager: ConnectionManager,
    getClient: (driver: SupportedDriver) => DbClient,
    onSaved: (connectionId: string) => void,
    tunnelManager: SshTunnelManager,
    hostKeyStore: HostKeyStore,
    prompts: HostKeyPrompts,
    connectionService: ConnectionService,
    redisClient: RedisClient,
    existing?: ConnectionConfig,
    logger: Logger = createNoopLogger()
  ): void {
    const panelId = randomUUID();
    const panel = vscode.window.createWebviewPanel(
      'dbConnectionForm',
      existing ? t('Edit: {label}', { label: existing.label }) : t('Add Connection'),
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [context.extensionUri] }
    );

    registerPanel(panel);

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'connection-form.js'),
        styles: webviewStyles(context, 'connection-form')
      },
      {
        panelId,
        bodyAttributes: existing
          ? `data-initial-connection="${encodeURIComponent(
              JSON.stringify(initialConnectionPayload(existing))
            )}"`
          : '',
        strings: getAllWebviewStrings()
      }
    );

    // Cancelled or superseded test requests: their late results are dropped.
    const cancelledTests = new Set<number>();
    let localTestCounter = 0;

    panel.webview.onDidReceiveMessage(async (message: FormMessage) => {
      if (message.type === 'cancelTest') {
        if (typeof message.requestId === 'number') {
          cancelledTests.add(message.requestId);
        }
        return;
      }

      if (message.type === 'testConnection') {
        const requestId =
          typeof message.requestId === 'number' ? message.requestId : ++localTestCounter;
        const result = await runConnectionTest(
          {
            manager,
            getClient,
            tunnelManager,
            hostKeyStore,
            prompts,
            connectionService,
            redisClient,
            logger
          },
          message.payload ?? {},
          existing?.id
        );
        if (cancelledTests.delete(requestId)) {
          return;
        }
        panel.webview.postMessage({
          type: 'testResult',
          payload: { ...result, requestId }
        });
        return;
      }

      if (message.type === 'submit') {
        try {
          const payload = message.payload ?? {};
          const config = parsePayloadToConfig(payload, existing?.id);
          const password = payload.password ? String(payload.password) : undefined;

          logger.info(`Saving connection [${config.driver}] label="${config.label}" id=${config.id}`);
          await manager.saveConnection(config, password);
          if (payload.sshPassword) {
            await manager.saveSshPassword(config.id, String(payload.sshPassword));
          }
          if (payload.sshPassphrase) {
            await manager.saveSshPassphrase(config.id, String(payload.sshPassphrase));
          }
          onSaved(config.id);
          panel.dispose();
        } catch (error) {
          const errMsg = error instanceof Error ? error.message : String(error);
          logger.error(`Save connection failed: ${errMsg}`);
          void vscode.window.showErrorMessage(t('Save connection failed: {error}', { error: errMsg }));
          panel.webview.postMessage({
            type: 'saveResult',
            payload: { ok: false, message: errMsg }
          });
        }
        return;
      }
    });
  }
}
