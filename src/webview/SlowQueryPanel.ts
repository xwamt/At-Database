import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { SlowQueryService } from '../db/diagnostics/SlowQueryService';
import { createNoopLogger, type Logger } from '../diagnostics/logger';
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
    slowQueryService: SlowQueryService,
    logger: Logger = createNoopLogger()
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
        // Diagnostics are cheap to re-fetch: let VS Code discard the webview
        // context when hidden; the view re-requests data when it reloads.
        retainContextWhenHidden: false,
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
        logger.info(`Fetching diagnostics for [${connection.driver}] ${connection.label}`);
        const diagnostics = await slowQueryService.getDiagnostics(
          connection.id,
          connection.driver as 'postgresql' | 'mysql'
        );
        logger.info(
          `Diagnostics loaded for ${connection.label}: ${diagnostics.processes.length} processes, ${diagnostics.slowQueries.length} slow queries`
        );
        panel.webview.postMessage({
          type: 'diagnosticsData',
          panelId,
          payload: diagnostics
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        logger.error(`Failed to fetch diagnostics for ${connection.label}: ${errMsg}`);
        panel.webview.postMessage({
          type: 'diagnosticsError',
          panelId,
          message: errMsg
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
          logger.info(`Terminating ${mode} ${procId} on ${connection.label}`);
          const applied = await slowQueryService.killProcess(
            connection.id,
            connection.driver as 'postgresql' | 'mysql',
            procId,
            mode
          );
          if (!applied) {
            // pg_cancel_backend/pg_terminate_backend return false without
            // raising when the pid is gone or not cancellable by this role.
            logger.warn(`Server declined to terminate ${mode} ${procId} on ${connection.label}`);
            void vscode.window.showWarningMessage(
              t('Could not cancel process {id}: it may have already finished or you lack permission.', {
                id: String(procId)
              })
            );
            await postDiagnostics();
            return;
          }
          logger.info(`Successfully terminated ${mode} ${procId} on ${connection.label}`);
          void vscode.window.showInformationMessage(t('Process {id} action executed.', { id: String(procId) }));
          await postDiagnostics();
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          logger.error(`Failed to kill process ${procId} on ${connection.label}: ${errMsg}`);
          void vscode.window.showErrorMessage(
            t('Failed to kill process {id}: {error}', {
              id: String(procId),
              error: errMsg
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
