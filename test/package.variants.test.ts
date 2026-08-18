import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const baseManifest = JSON.parse(readFileSync('package.base.json', 'utf8'));
const mcpManifest = JSON.parse(readFileSync('package.mcp.json', 'utf8'));
const rootManifest = JSON.parse(readFileSync('package.json', 'utf8'));
const packageScript = readFileSync('scripts/package-variant.mjs', 'utf8');
const buildConfig = readFileSync('esbuild.config.mjs', 'utf8');
const vscodeIgnore = readFileSync('.vscodeignore', 'utf8');

describe('package variants configuration', () => {
  it('keeps base manifest cleanly configured without MCP specific commands', () => {
    expect(baseManifest.name).toBe('at-database');
    expect(baseManifest.displayName).toBe('%atDatabase.displayName%');
    expect(baseManifest.l10n).toBe('./l10n');
    expect(baseManifest.activationEvents).toContain('onView:dbManager.connections');
    expect(baseManifest.activationEvents).not.toContain('onStartupFinished');
    expect(JSON.stringify(baseManifest.contributes)).not.toContain('dbManager.installMcpConfig');
    expect(JSON.stringify(baseManifest.contributes)).not.toContain('dbManager.uninstallAtSeriesMcpConfig');
  });

  it('configures MCP manifest with MCP activation and configuration commands', () => {
    expect(mcpManifest.name).toBe('at-database-mcp');
    expect(mcpManifest.displayName).toBe('%atDatabase.displayNameMcp%');
    expect(mcpManifest.l10n).toBe('./l10n');
    expect(mcpManifest.activationEvents).toContain('onStartupFinished');
    expect(mcpManifest.activationEvents).toContain('onView:dbManager.connections');
    expect(JSON.stringify(mcpManifest.contributes.commands)).toContain('dbManager.installMcpConfig');
    expect(JSON.stringify(mcpManifest.contributes.commands)).toContain('dbManager.uninstallAtSeriesMcpConfig');
  });

  it('shares common database commands and menus across both manifests', () => {
    const commonCommands = [
      'dbManager.addConnection',
      'dbManager.editConnection',
      'dbManager.deleteConnection',
      'dbManager.newQuery',
      'dbManager.refresh',
      'dbManager.openTable',
      'dbManager.showTableStructure',
      'dbManager.openRedis',
      'dbManager.showSlowQueries',
      'dbManager.exportCsv',
      'dbManager.exportSqlDump',
      'dbManager.importCsv',
      'dbManager.compareSchema'
    ];

    for (const cmd of commonCommands) {
      expect(baseManifest.contributes.commands.some((c: { command: string }) => c.command === cmd)).toBe(true);
      expect(mcpManifest.contributes.commands.some((c: { command: string }) => c.command === cmd)).toBe(true);
    }

    expect(baseManifest.contributes.menus['view/item/context'].length).toBe(
      mcpManifest.contributes.menus['view/item/context'].length
    );
  });

  it('supports dual build variants in esbuild configuration', () => {
    expect(buildConfig).toContain('--variant=');
    expect(buildConfig).toContain("'base'");
    expect(buildConfig).toContain("'mcp'");
    expect(buildConfig).toContain('MCP_ENABLED');
  });

  it('stages and packages both variants with NLS and l10n localization assets', () => {
    expect(packageScript).toContain('package.base.json');
    expect(packageScript).toContain('package.mcp.json');
    expect(packageScript).toContain('package.nls.json');
    expect(packageScript).toContain('package.nls.zh-cn.json');
    expect(packageScript).toContain('l10n');
    expect(packageScript).toContain('bundle.l10n.zh-cn.json');
    expect(packageScript).toContain('RUNTIME_DEPENDENCIES');
    expect(packageScript).toContain('prunePackagedDependencies');
  });

  it('prunes development dependencies and non-runtime files in .vscodeignore', () => {
    expect(vscodeIgnore).toContain('.git/**');
    expect(vscodeIgnore).toContain('src/**');
    expect(vscodeIgnore).toContain('test/**');
    expect(vscodeIgnore).toContain('scripts/**');
    expect(vscodeIgnore).toContain('*.vsix');
    expect(vscodeIgnore).toContain('**/*.map');
  });
});
