import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import { parseConnectionConfig, type ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { DbClient, SupportedDriver } from '../db/DbClient';
import type { RedisClient } from '../db/RedisClient';
import { toDriverOptions } from '../db/resolveConnect';
import type { HostKeyStore } from '../ssh/HostKeyStore';
import type { HostKeyPrompts } from '../ssh/sshConnect';
import type { SshTunnelDeps } from '../ssh/SshTunnel';
import type { SshTunnelManager } from '../ssh/SshTunnelManager';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import { registerPanel } from './panelTracker';

type FormMessage =
  | { type: 'submit'; payload: Record<string, unknown> }
  | { type: 'testConnection'; payload: Record<string, unknown> };

function parsePayloadToConfig(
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
    host: String(payload.host ?? '127.0.0.1'),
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

  if (payload.ssh && typeof payload.ssh === 'object') {
    const ssh = payload.ssh as Record<string, unknown>;
    input.ssh = {
      enabled: Boolean(ssh.enabled),
      host: String(ssh.host ?? ''),
      port: typeof ssh.port === 'number' ? ssh.port : Number(ssh.port || 22),
      username: String(ssh.username ?? ''),
      auth: ssh.auth === 'key' ? 'key' : 'password',
      ...(ssh.privateKeyPath ? { privateKeyPath: String(ssh.privateKeyPath) } : {})
    };
  }

  return parseConnectionConfig(input);
}

function buildTunnelDeps(
  manager: ConnectionManager,
  hostKeyStore: HostKeyStore,
  prompts: HostKeyPrompts,
  payload: Record<string, unknown>
): SshTunnelDeps {
  return {
    secrets: {
      getSshPassword: async (id) => {
        if (payload.sshPassword) {
          return String(payload.sshPassword);
        }
        return manager.getSshPassword(id);
      },
      getSshPassphrase: async (id) => {
        if (payload.sshPassphrase) {
          return String(payload.sshPassphrase);
        }
        return manager.getSshPassphrase(id);
      }
    },
    hostKeyStore,
    prompts
  };
}

function initialConnectionPayload(existing: ConnectionConfig): Record<string, unknown> {
  return {
    id: existing.id,
    label: existing.label,
    driver: existing.driver,
    host: existing.host,
    port: existing.port,
    database: existing.database,
    ...(existing.username !== undefined ? { username: existing.username } : {}),
    ssl: existing.ssl,
    sslAllowInvalidCert: existing.sslAllowInvalidCert,
    ...(existing.ssh ? { ssh: existing.ssh } : {})
  };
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
    existing?: ConnectionConfig
  ): void {
    const panelId = randomUUID();
    const panel = vscode.window.createWebviewPanel(
      'dbConnectionForm',
      existing ? `Edit: ${existing.label}` : 'Add Connection',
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
          : ''
      }
    );

    panel.webview.onDidReceiveMessage(async (message: FormMessage) => {
      if (message.type === 'testConnection' || message.type === 'submit') {
        const payload = message.payload ?? {};
        const config = parsePayloadToConfig(payload, existing?.id);
        const password = payload.password ? String(payload.password) : undefined;
        const wasSaved = Boolean(existing?.id);

        if (message.type === 'testConnection') {
          try {
            const endpoint = await tunnelManager.ensureTunnel(
              config,
              buildTunnelDeps(manager, hostKeyStore, prompts, payload)
            );
            const options = toDriverOptions({
              config,
              password: password ?? (await manager.getPassword(config.id)),
              resolvedHost: endpoint.host,
              resolvedPort: endpoint.port
            });

            if (config.driver === 'redis') {
              if (wasSaved) {
                await connectionService.withRedis(config.id, (redisOptions) =>
                  redisClient.testConnection(redisOptions)
                );
              } else {
                await redisClient.testConnection(options);
              }
            } else {
              await getClient(config.driver).testConnection(options);
            }

            panel.webview.postMessage({
              type: 'testResult',
              payload: { ok: true, message: 'Connected' }
            });
          } catch (error) {
            panel.webview.postMessage({
              type: 'testResult',
              payload: {
                ok: false,
                message: error instanceof Error ? error.message : String(error)
              }
            });
          } finally {
            if (!wasSaved) {
              tunnelManager.dispose(config.id);
            }
          }
          return;
        }

        await manager.saveConnection(config, password);
        if (payload.sshPassword) {
          await manager.saveSshPassword(config.id, String(payload.sshPassword));
        }
        if (payload.sshPassphrase) {
          await manager.saveSshPassphrase(config.id, String(payload.sshPassphrase));
        }
        onSaved(config.id);
        panel.dispose();
      }
    });
  }
}
