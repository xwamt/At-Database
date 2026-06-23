import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionConfig } from '../config/schema';
import type { PgClient } from '../db/PgClient';
import { createNonce } from '../utils/nonce';

interface QueryMessage {
  type?: string;
  sql?: unknown;
}

export class QueryPanel {
  static open(
    context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    manager: ConnectionManager,
    pg: PgClient,
    initialSql?: string
  ): void {
    const panel = vscode.window.createWebviewPanel(
      'dbQuery',
      `Query: ${connection.label}`,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    const scriptUri = panel.webview.asWebviewUri(
      vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'query-workspace.js')
    );
    const styleUri = panel.webview.asWebviewUri(
      vscode.Uri.joinPath(context.extensionUri, 'webview', 'query-workspace', 'index.css')
    );
    const nonce = createNonce();
    const escapedInitialSql = escapeAttr(initialSql ?? 'SELECT 1');

    panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${panel.webview.cspSource} 'nonce-${nonce}'; style-src ${panel.webview.cspSource} 'unsafe-inline'; font-src ${panel.webview.cspSource};">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${styleUri}">
</head>
<body data-initial-sql="${escapedInitialSql}">
  <div id="workspace">
    <div id="toolbar"><button id="run">Run (⌘↵)</button></div>
    <div id="editor"></div>
    <div id="status"></div>
    <div id="grid"></div>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;

    panel.webview.onDidReceiveMessage(async (message: QueryMessage) => {
      if (message.type !== 'executeQuery') {
        return;
      }

      const sql = String(message.sql ?? '');
      const password = await manager.getPassword(connection.id);
      try {
        const result = await pg.executeQuery({ config: connection, password }, sql);
        panel.webview.postMessage({ type: 'queryResult', result });
      } catch (error) {
        panel.webview.postMessage({
          type: 'queryError',
          message: error instanceof Error ? error.message : String(error)
        });
      }
    });
  }
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
