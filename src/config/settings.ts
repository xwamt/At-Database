import * as vscode from 'vscode';

/**
 * Centralized, clamped readers for the `atDatabase.*` user settings. Values
 * are re-read on every call so settings changes apply without a reload, and
 * clamped so a hand-edited settings.json cannot push them out of range.
 */

export function getQueryTimeoutMs(): number {
  const value = vscode.workspace.getConfiguration('atDatabase').get<number>('queryTimeoutMs', 30_000);
  return Math.min(Math.max(value, 1_000), 600_000);
}

export function getMaxRows(): number {
  const value = vscode.workspace.getConfiguration('atDatabase').get<number>('maxRows', 1_000);
  return Math.min(Math.max(value, 1), 100_000);
}

export function isMcpAutoStartEnabled(): boolean {
  return vscode.workspace.getConfiguration('atDatabase').get<boolean>('mcp.autoStart', true);
}

export function isMcpWriteAllowed(): boolean {
  return vscode.workspace.getConfiguration('atDatabase').get<boolean>('mcp.allowWrite', false);
}
