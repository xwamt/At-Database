import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { SlowQueryService } from '../db/diagnostics/SlowQueryService';
import { getAllWebviewStrings, t } from '../i18n/t';
import { webviewStyles } from './assets';
import { renderWebviewHtml } from './html';
import { registerPanel } from './panelTracker';
import { themeBodyClass } from './theme';

interface SlowQueryMessage {
  type?: string;
  panelId?: string;
  connectionId?: string;
  processId?: string | number;
  mode?: 'query' | 'connection';
}

export class SlowQueryPanel {
  static open(
    context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    slowQueryService: SlowQueryService
  ): void {
    if (connection.driver === 'redis') {
      void vscode.window.showErrorMessage(t('This command is only available for SQL connections.'));
      return;
    }

    const panelId = randomUUID();
    const panel = vscode.window.createWebviewPanel(
      'dbSlowQuery',
      t('Diagnostics: {label}', { label: connection.label }),
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    registerPanel(panel);
    const themeClass = themeBodyClass();

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'slow-query.js'),
        styles: webviewStyles(context, 'slow-query')
      },
      {
        panelId,
        bodyAttributes: `class="${themeClass}" data-connection-id="${escapeAttr(connection.id)}" data-connection-label="${escapeAttr(connection.label)}" data-driver="${escapeAttr(connection.driver)}"`,
        strings: getAllWebviewStrings()
      }
    );

    const postDiagnostics = async () => {
      try {
        const diagnostics = await slowQueryService.getDiagnostics(
          connection.id,
          connection.driver as 'postgresql' | 'mysql'
        );
        panel.webview.postMessage({
          type: 'diagnosticsData',
          panelId,
          payload: diagnostics
        });
      } catch (err) {
        panel.webview.postMessage({
          type: 'diagnosticsError',
          panelId,
          message: err instanceof Error ? err.message : String(err)
        });
      }
    };

    panel.webview.onDidReceiveMessage(async (message: SlowQueryMessage) => {
      if (message.panelId !== panelId) {
        return;
      }

      if (message.type === 'fetchDiagnostics') {
        await postDiagnostics();
        return;
      }

      if (message.type === 'killProcess') {
        const procId = message.processId;
        const mode = message.mode ?? 'query';
        if (!procId) {
          return;
        }

        const confirmMsg =
          mode === 'connection'
            ? t('Are you sure you want to terminate connection {id}?', { id: String(procId) })
            : t('Are you sure you want to cancel running query for connection {id}?', { id: String(procId) });

        const confirmBtn = mode === 'connection' ? t('Kill Connection') : t('Cancel Query');
        const selected = await vscode.window.showWarningMessage(
          confirmMsg,
          { modal: true },
          confirmBtn,
          t('Cancel')
        );

        if (selected !== confirmBtn) {
          return;
        }

        try {
          await slowQueryService.killProcess(
            connection.id,
            connection.driver as 'postgresql' | 'mysql',
            procId,
            mode
          );
          void vscode.window.showInformationMessage(t('Process {id} action executed.', { id: String(procId) }));
          await postDiagnostics();
        } catch (err) {
          void vscode.window.showErrorMessage(
            t('Failed to kill process {id}: {error}', {
              id: String(procId),
              error: err instanceof Error ? err.message : String(err)
            })
          );
        }
      }
    });

    void postDiagnostics();
  }
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
