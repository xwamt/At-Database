import * as vscode from 'vscode';

export type VsCodeThemeClass = 'vscode-light' | 'vscode-dark';

export function themeBodyClass(): VsCodeThemeClass {
  const kind = vscode.window.activeColorTheme.kind;
  if (kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast) {
    return 'vscode-dark';
  }
  return 'vscode-light';
}
