import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { SchemaDiffResult, SchemaDiffService } from '../db/diff/SchemaDiffService';
import { createNoopLogger, type Logger } from '../diagnostics/logger';
import { getAllWebviewStrings, t } from '../i18n/t';
import { webviewStyles } from './assets';
import { renderWebviewHtml } from './html';
import { registerPanel } from './panelTracker';
import { themeBodyClass } from './theme';

interface SchemaDiffMessage {
  type?: string;
  panelId?: string;
  sourceConnId?: string;
  sourceDb?: string;
  targetConnId?: string;
  targetDb?: string;
}

export class SchemaDiffPanel {
  static open(
    context: vscode.ExtensionContext,
    sourceConnection: ConnectionConfig,
    targetConnection: ConnectionConfig,
    sourceDb: string,
    targetDb: string,
    diffService: SchemaDiffService,
    logger: Logger = createNoopLogger(),
    sourceSchema?: string,
    targetSchema?: string
  ): void {
    const panelId = randomUUID();
    const panel = vscode.window.createWebviewPanel(
      'dbSchemaDiff',
      t('Schema Diff: {src} -> {tgt}', { src: sourceDb, tgt: targetDb }),
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        // Diff results are cheap to re-fetch: let VS Code discard the webview
        // context when hidden and re-run the diff when it becomes visible again.
        retainContextWhenHidden: false,
        localResourceRoots: [context.extensionUri]
      }
    );

    registerPanel(panel);
    const themeClass = themeBodyClass();

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'schema-diff.js'),
        styles: webviewStyles(context, 'schema-diff')
      },
      {
        panelId,
        bodyAttributes: `class="${themeClass}" data-src-conn="${escapeAttr(sourceConnection.id)}" data-src-db="${escapeAttr(sourceDb)}" data-tgt-conn="${escapeAttr(targetConnection.id)}" data-tgt-db="${escapeAttr(targetDb)}" data-driver="${escapeAttr(sourceConnection.driver)}"`,
        strings: getAllWebviewStrings()
      }
    );

    // Extension-side copy of the last diff so "save .sql" never depends on
    // the webview echoing potentially large SQL back over the message bridge.
    let lastResult: SchemaDiffResult | null = null;

    const runDiff = async () => {
      try {
        logger.info(`Comparing schemas: ${sourceDb} (${sourceConnection.label}) -> ${targetDb} (${targetConnection.label})`);
        const result = await diffService.compareSchemas(
          sourceConnection.id,
          sourceDb,
          targetConnection.id,
          targetDb,
          sourceConnection.driver as 'postgresql' | 'mysql',
          sourceSchema,
          targetSchema
        );
        lastResult = result;
        logger.info(`Schema comparison complete: ${result.tables.length} tables compared`);
        panel.webview.postMessage({
          type: 'diffResult',
          panelId,
          payload: result
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        logger.error(`Schema comparison failed: ${errMsg}`);
        panel.webview.postMessage({
          type: 'diffError',
          panelId,
          message: errMsg
        });
      }
    };

    panel.webview.onDidReceiveMessage(async (message: SchemaDiffMessage) => {
      if (message.panelId !== panelId) {
        return;
      }

      if (message.type === 'runDiff') {
        await runDiff();
        return;
      }

      if (message.type === 'saveMigrationSql') {
        const sqlText = lastResult?.migrationSql ?? '';
        if (!sqlText.trim()) {
          void vscode.window.showWarningMessage(t('No migration SQL to save.'));
          return;
        }
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(`${sourceDb}_to_${targetDb}_migration.sql`),
          filters: { 'SQL Files': ['sql'] }
        });
        if (saveUri) {
          await vscode.workspace.fs.writeFile(saveUri, Buffer.from(sqlText, 'utf8'));
          void vscode.window.showInformationMessage(
            t('Export completed: {path}', { path: saveUri.fsPath })
          );
        }
        return;
      }
    });

    // Without retainContextWhenHidden the webview reloads with empty state
    // when re-shown; re-run the diff on the hidden -> visible transition.
    let wasVisible = panel.visible;
    panel.onDidChangeViewState(() => {
      if (panel.visible && !wasVisible) {
        void runDiff();
      }
      wasVisible = panel.visible;
    });

    void runDiff();
  }
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
