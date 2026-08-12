import * as vscode from 'vscode';
import { themeBodyClass } from './theme';

const panels: vscode.WebviewPanel[] = [];

export function registerPanel(panel: vscode.WebviewPanel): void {
  panels.push(panel);
  panel.onDidDispose(() => unregisterPanel(panel));
}

export function unregisterPanel(panel: vscode.WebviewPanel): void {
  const index = panels.indexOf(panel);
  if (index >= 0) {
    panels.splice(index, 1);
  }
}

export function broadcastTheme(): void {
  const themeClass = themeBodyClass();
  for (const panel of panels) {
    panel.webview.postMessage({ type: 'themeChanged', themeClass });
  }
}
