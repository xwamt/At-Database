import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import { parseConnectionConfig, type ConnectionConfig } from '../config/schema';
import type { PgClient } from '../db/PgClient';
import { renderWebviewHtml } from './html';

type FormMessage =
  | { type: 'submit'; payload: Record<string, unknown> }
  | { type: 'testConnection'; payload: Record<string, unknown> };

export class ConnectionFormPanel {
  static open(
    context: vscode.ExtensionContext,
    manager: ConnectionManager,
    pg: PgClient,
    onSaved: () => void,
    existing?: ConnectionConfig
  ): void {
    const panel = vscode.window.createWebviewPanel(
      'dbConnectionForm',
      existing ? `Edit: ${existing.label}` : 'Add Connection',
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [context.extensionUri] }
    );

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'connection-form.js'),
        style: vscode.Uri.joinPath(context.extensionUri, 'webview', 'connection-form', 'index.css')
      },
      renderFormBody(existing)
    );

    panel.webview.onDidReceiveMessage(async (message: FormMessage) => {
      if (message.type === 'testConnection' || message.type === 'submit') {
        const payload = message.payload ?? {};
        const config = parseConnectionConfig({
          id: existing?.id ?? randomUUID(),
          label: String(payload.label ?? ''),
          driver: 'postgresql',
          host: String(payload.host ?? '127.0.0.1'),
          port: Number(payload.port ?? 5432),
          database: String(payload.database ?? 'postgres'),
          username: String(payload.username ?? 'postgres'),
          ssl: Boolean(payload.ssl)
        });
        const password = payload.password ? String(payload.password) : undefined;

        if (message.type === 'testConnection') {
          try {
            await pg.testConnection({ config, password: password ?? (await manager.getPassword(config.id)) });
            panel.webview.postMessage({ type: 'testResult', ok: true, message: 'Connected' });
          } catch (error) {
            panel.webview.postMessage({
              type: 'testResult',
              ok: false,
              message: error instanceof Error ? error.message : String(error)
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

function renderFormBody(existing?: ConnectionConfig): string {
  return `
<form id="form">
  <label>Label <input name="label" value="${escapeAttr(existing?.label ?? '')}" required /></label>
  <label>Host <input name="host" value="${escapeAttr(existing?.host ?? '127.0.0.1')}" required /></label>
  <label>Port <input name="port" type="number" value="${existing?.port ?? 5432}" required /></label>
  <label>Database <input name="database" value="${escapeAttr(existing?.database ?? 'postgres')}" required /></label>
  <label>Username <input name="username" value="${escapeAttr(existing?.username ?? 'postgres')}" required /></label>
  <label>Password <input name="password" type="password" value="" placeholder="${existing ? '(unchanged)' : ''}" /></label>
  <label><input name="ssl" type="checkbox" ${existing?.ssl ? 'checked' : ''} /> SSL</label>
  <div class="actions">
    <button type="button" id="test">Test Connection</button>
    <button type="submit">Save</button>
  </div>
  <div id="test-status"></div>
</form>`;
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}
