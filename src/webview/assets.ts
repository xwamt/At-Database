import * as vscode from 'vscode';

const THEME_STYLE = ['webview', 'theme', 'ide-variables.css'] as const;

export function webviewStyles(
  context: vscode.ExtensionContext,
  bundleName: string
): vscode.Uri[] {
  return [
    vscode.Uri.joinPath(context.extensionUri, ...THEME_STYLE),
    vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', `${bundleName}.css`)
  ];
}
