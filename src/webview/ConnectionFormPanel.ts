import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import { parseConnectionConfig, type ConnectionConfig } from '../config/schema';
import type { DbClient, SupportedDriver } from '../db/DbClient';
import { renderWebviewHtml } from './html';
import { registerPanel } from './panelTracker';

type FormMessage =
  | { type: 'submit'; payload: Record<string, unknown> }
  | { type: 'testConnection'; payload: Record<string, unknown> };

export class ConnectionFormPanel {
  static open(
    context: vscode.ExtensionContext,
    manager: ConnectionManager,
    getClient: (driver: SupportedDriver) => DbClient,
    onSaved: () => void,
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
        style: vscode.Uri.joinPath(context.extensionUri, 'webview', 'theme', 'ide-variables.css')
      },
      {
        panelId,
        bodyAttributes: existing
          ? `data-initial-connection="${encodeURIComponent(
              JSON.stringify({
                id: existing.id,
                label: existing.label,
                driver: existing.driver,
                host: existing.host,
                port: existing.port,
                database: existing.database,
                username: existing.username,
                ssl: existing.ssl
              })
            )}"`
          : ''
      }
    );

    panel.webview.onDidReceiveMessage(async (message: FormMessage) => {
      if (message.type === 'testConnection' || message.type === 'submit') {
        const payload = message.payload ?? {};
        const driver: SupportedDriver = payload.driver === 'mysql' ? 'mysql' : 'postgresql';
        const config = parseConnectionConfig({
          id: existing?.id ?? randomUUID(),
          label: String(payload.label ?? ''),
          driver,
          host: String(payload.host ?? '127.0.0.1'),
          port: Number(payload.port ?? (driver === 'mysql' ? 3306 : 5432)),
          database: String(payload.database ?? (driver === 'mysql' ? 'mysql' : 'postgres')),
          username: String(payload.username ?? (driver === 'mysql' ? 'root' : 'postgres')),
          ssl: Boolean(payload.ssl)
        });
        const password = payload.password ? String(payload.password) : undefined;
        const client = getClient(config.driver);

        if (message.type === 'testConnection') {
          try {
            await client.testConnection({ config, password: password ?? (await manager.getPassword(config.id)) });
            panel.webview.postMessage({ type: 'testResult', payload: { ok: true, message: 'Connected' } });
          } catch (error) {
            panel.webview.postMessage({
              type: 'testResult',
              payload: {
                ok: false,
                message: error instanceof Error ? error.message : String(error)
              }
            });
          }
          return;
        }

        await manager.saveConnection(config, password);
        onSaved();
        panel.dispose();
      }
    });
  }
}
