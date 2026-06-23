import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('dbManager.refresh', () => {
      void vscode.window.showInformationMessage('AT Database activated');
    })
  );
}

export function deactivate(): void {}
