import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { RedisClient } from '../db/RedisClient';

export class RedisBrowserPanel {
  static open(
    _context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    _connectionService: ConnectionService,
    _redisClient?: RedisClient,
    _initialKey?: string
  ): void {
    const panel = vscode.window.createWebviewPanel(
      'dbRedisBrowser',
      `Redis: ${connection.label}`,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    const keyHint = _initialKey
      ? `<p>Selected key: <code>${escapeHtml(_initialKey)}</code></p>`
      : '';
    panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Redis Browser</title></head>
<body>
  <h1>Redis Browser</h1>
  <p>Connection: ${escapeHtml(connection.label)}</p>
  ${keyHint}
  <p><em>Full browser UI coming in a later task.</em></p>
</body>
</html>`;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
