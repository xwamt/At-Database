import { describe, expect, it } from 'vitest';
import { resolveMcpInstallerTarget } from '../../src/mcp/McpConfigInstaller';

describe('McpConfigInstaller', () => {
  it('resolves installer target for supported host apps', () => {
    expect(resolveMcpInstallerTarget('cursor')).toBe('cursor');
    expect(resolveMcpInstallerTarget('kiro')).toBe('kiro');
    expect(resolveMcpInstallerTarget('continue', '/workspace')).toBe('continue');
    expect(resolveMcpInstallerTarget('continue')).toBeUndefined();
    expect(resolveMcpInstallerTarget('vscode')).toBeUndefined();
    expect(resolveMcpInstallerTarget('other')).toBeUndefined();
  });
});
