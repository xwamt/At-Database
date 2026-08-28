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

  it('publishes with a real publisher and repository metadata in every manifest', () => {
    for (const manifest of [rootManifest, baseManifest, mcpManifest]) {
      expect(manifest.publisher).toBeTruthy();
      expect(manifest.publisher).not.toBe('local');
      expect(manifest.repository?.url).toContain('github.com/xwamt/At-Database');
      expect(manifest.bugs?.url).toContain('/issues');
      expect(manifest.homepage).toBeTruthy();
    }
  });

  it('shows a welcome view on the empty connections tree in every manifest', () => {
    for (const manifest of [rootManifest, baseManifest, mcpManifest]) {
      const welcome = manifest.contributes.viewsWelcome;
      expect(welcome).toHaveLength(1);
      expect(welcome[0].view).toBe('dbManager.connections');
      expect(welcome[0].contents).toBe('%atDatabase.viewsWelcome.empty%');
    }
  });

  it('hides the same tree-context commands from the command palette in every manifest', () => {
    const expectedHidden = [
      'dbManager.editConnection',
      'dbManager.deleteConnection',
      'dbManager.openTable',
      'dbManager.showTableStructure',
      'dbManager.openRedis',
      'dbManager.showSlowQueries',
      'dbManager.compareSchema',
      'dbManager.exportCsv',
      'dbManager.exportSqlDump',
      'dbManager.importCsv'
    ];
    for (const manifest of [rootManifest, baseManifest, mcpManifest]) {
      const palette = manifest.contributes.menus.commandPalette as Array<{ command: string; when: string }>;
      expect(palette.map((entry) => entry.command).sort()).toEqual([...expectedHidden].sort());
      for (const entry of palette) {
        expect(entry.when).toBe('false');
      }
    }
    // Globally useful commands stay reachable from the palette.
    for (const kept of ['dbManager.addConnection', 'dbManager.newQuery', 'dbManager.refresh']) {
      expect(rootManifest.contributes.menus.commandPalette.some((e: { command: string }) => e.command === kept)).toBe(false);
    }
  });

  it('contributes query settings everywhere and MCP settings only to MCP-capable manifests', () => {
    for (const manifest of [rootManifest, baseManifest, mcpManifest]) {
      const properties = manifest.contributes.configuration.properties;
      expect(properties['atDatabase.queryTimeoutMs'].default).toBe(30000);
      expect(properties['atDatabase.maxRows'].default).toBe(1000);
    }
    for (const manifest of [rootManifest, mcpManifest]) {
      const properties = manifest.contributes.configuration.properties;
      expect(properties['atDatabase.mcp.autoStart'].default).toBe(true);
      expect(properties['atDatabase.mcp.allowWrite'].default).toBe(false);
    }
    expect(baseManifest.contributes.configuration.properties['atDatabase.mcp.autoStart']).toBeUndefined();
    expect(baseManifest.contributes.configuration.properties['atDatabase.mcp.allowWrite']).toBeUndefined();
  });

  it('stages CHANGELOG and NOTICE into the VSIX and resolves vsce from devDependencies', () => {
    expect(packageScript).toContain("cp(join(root, 'CHANGELOG.md'), join(stage, 'CHANGELOG.md'))");
    expect(packageScript).toContain("cp(join(root, 'NOTICE'), join(stage, 'NOTICE'))");
    expect(packageScript).toContain("require.resolve('@vscode/vsce/vsce')");
    expect(packageScript).not.toContain('at-jumpserver-series');
    expect(packageScript).not.toContain('--allow-missing-repository');
    expect(packageScript).not.toContain('--skip-license');
    expect(rootManifest.devDependencies['@vscode/vsce']).toBeTruthy();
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
