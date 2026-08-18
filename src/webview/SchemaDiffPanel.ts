import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { SchemaDiffService } from '../db/diff/SchemaDiffService';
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
    diffService: SchemaDiffService
  ): void {
    const panelId = randomUUID();
    const panel = vscode.window.createWebviewPanel(
      'dbSchemaDiff',
      t('Schema Diff: {src} -> {tgt}', { src: sourceDb, tgt: targetDb }),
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
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'schema-diff.js'),
        styles: webviewStyles(context, 'schema-diff')
      },
      {
        panelId,
        bodyAttributes: `class="${themeClass}" data-src-conn="${escapeAttr(sourceConnection.id)}" data-src-db="${escapeAttr(sourceDb)}" data-tgt-conn="${escapeAttr(targetConnection.id)}" data-tgt-db="${escapeAttr(targetDb)}" data-driver="${escapeAttr(sourceConnection.driver)}"`,
        strings: getAllWebviewStrings()
      }
    );

    const runDiff = async () => {
      try {
        const result = await diffService.compareSchemas(
          sourceConnection.id,
          sourceDb,
          targetConnection.id,
          targetDb,
          sourceConnection.driver as 'postgresql' | 'mysql'
        );
        panel.webview.postMessage({
          type: 'diffResult',
          panelId,
          payload: result
        });
      } catch (err) {
        panel.webview.postMessage({
          type: 'diffError',
          panelId,
          message: err instanceof Error ? err.message : String(err)
        });
      }
    };

    panel.webview.onDidReceiveMessage(async (message: SchemaDiffMessage) => {
      if (message.panelId !== panelId) {
        return;
      }

      if (message.type === 'runDiff') {
        await runDiff();
      }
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
