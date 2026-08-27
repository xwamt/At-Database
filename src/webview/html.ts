import * as vscode from 'vscode';
import { createNonce } from '../utils/nonce';

export interface WebviewAsset {
  script: vscode.Uri;
  /** Theme / global styles loaded before the bundle CSS. */
  styles?: vscode.Uri[];
}

export interface WebviewHtmlOptions {
  panelId?: string;
  bodyAttributes?: string;
  bodyExtra?: string;
  strings?: Record<string, string>;
}

export function renderWebviewHtml(
  webview: vscode.Webview,
  asset: WebviewAsset,
  options: WebviewHtmlOptions = {}
): string {
  const nonce = createNonce();
  const styleTags = (asset.styles ?? [])
    .map((style) => `<link rel="stylesheet" href="${webview.asWebviewUri(style)}">`)
    .join('\n  ');
  const panelIdAttr = options.panelId ? ` data-panel-id="${escapeAttr(options.panelId)}"` : '';
  const bodyAttributes = options.bodyAttributes ?? '';
  const bodyExtra = options.bodyExtra ?? '';
  const stringsScript = options.strings
    ? `<script nonce="${nonce}">window.__AT_DB_STRINGS__ = ${JSON.stringify(options.strings).replace(/</g, '\\u003c')};</script>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${webview.cspSource} 'nonce-${nonce}'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource};">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  ${styleTags}
  <style>
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      box-sizing: border-box;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    #app {
      width: 100%;
      height: 100%;
      overflow: hidden;
    }
  </style>
</head>
<body${panelIdAttr}${bodyAttributes ? ` ${bodyAttributes}` : ''}>
  <div id="app"></div>
  ${bodyExtra}
  ${stringsScript}
  <script type="module" nonce="${nonce}" src="${webview.asWebviewUri(asset.script)}"></script>
</body>
</html>`;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
