import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const variant = process.argv[2];
if (!['base', 'mcp'].includes(variant)) {
  throw new Error('Usage: node scripts/package-variant.mjs base|mcp');
}

const root = process.cwd();
const stage = join(root, '.package-work', variant);
const manifestName = variant === 'base' ? 'package.base.json' : 'package.mcp.json';
const manifest = JSON.parse(await readFile(join(root, manifestName), 'utf8'));
const rootManifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const RUNTIME_DEPENDENCIES = ['pg', 'mysql2', 'ioredis', 'ssh2'];

function createPackagedManifest(sourceManifest) {
  const dependencySource = {
    ...(rootManifest.dependencies ?? {}),
    ...(sourceManifest.dependencies ?? {})
  };
  return {
    ...sourceManifest,
    dependencies: Object.fromEntries(
      Object.entries(dependencySource).filter(([name]) => RUNTIME_DEPENDENCIES.includes(name))
    )
  };
}

const PRUNE_DEPENDENCY_DIRS = new Set([
  'test',
  'tests',
  '__tests__',
  'example',
  'examples',
  'typings',
  '.github',
  '.vscode',
  '.idea',
  'doc',
  'docs',
  'coverage',
  'benchmark',
  'benchmarks',
  '@types',
  'undici-types'
]);

async function prunePackagedTree(directory, options = {}) {
  const { maps = false, declarations = false, markdown = false, dependencyDirs = false } = options;
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });

  if (dependencyDirs) {
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && PRUNE_DEPENDENCY_DIRS.has(entry.name))
        .map((entry) => rm(join(entry.parentPath, entry.name), { recursive: true, force: true }))
    );
  }

  await Promise.all(
    entries
      .filter((entry) => {
        if (!entry.isFile()) {
          return false;
        }
        const lower = entry.name.toLowerCase();
        if (maps && (lower.endsWith('.map') || lower.endsWith('.js.map'))) {
          return true;
        }
        if (declarations && (lower.endsWith('.d.ts') || lower.endsWith('.d.ts.map') || lower.endsWith('.tsbuildinfo') || lower.endsWith('.flow'))) {
          return true;
        }
        if (markdown && (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.startsWith('changelog') || lower.startsWith('history') || lower.startsWith('readme') || lower.startsWith('authors') || lower.endsWith('.txt') || lower.endsWith('.yml') || lower.endsWith('.yaml') || lower.startsWith('.eslint') || lower.startsWith('.prettier') || lower === '.editorconfig')) {
          return true;
        }
        return false;
      })
      .map((entry) => rm(join(entry.parentPath, entry.name), { force: true }))
  );
}

async function prunePackagedDependencies(directory) {
  // Strip peerDependencies from mysql2 package.json to prevent npm list from failing on dev type peers
  const mysql2PkgPath = join(directory, 'mysql2', 'package.json');
  try {
    const pkg = JSON.parse(await readFile(mysql2PkgPath, 'utf8'));
    delete pkg.peerDependencies;
    await writeFile(mysql2PkgPath, JSON.stringify(pkg, null, 2), 'utf8');
  } catch {}

  await prunePackagedTree(directory, {
    maps: true,
    declarations: true,
    markdown: true,
    dependencyDirs: true
  });
}

await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
await cp(join(root, 'dist'), join(stage, 'dist'), { recursive: true });
await prunePackagedTree(join(stage, 'dist'), { maps: true });

if (variant === 'mcp') {
  await access(join(stage, 'dist', 'hub.js'));
  await access(join(stage, 'dist', 'hub-version.json'));
} else {
  await rm(join(stage, 'dist', 'hub.js'), { force: true });
  await rm(join(stage, 'dist', 'hub-version.json'), { force: true });
}

await cp(join(root, 'media'), join(stage, 'media'), { recursive: true });
await mkdir(join(stage, 'webview', 'theme'), { recursive: true });
await cp(join(root, 'webview', 'theme'), join(stage, 'webview', 'theme'), { recursive: true });
await mkdir(join(stage, 'l10n'), { recursive: true });
await cp(join(root, 'package.nls.json'), join(stage, 'package.nls.json')).catch(() => {});
for (const locale of ['zh-cn', 'zh-hans', 'zh']) {
  await cp(join(root, 'package.nls.zh-cn.json'), join(stage, `package.nls.${locale}.json`)).catch(() => {});
  await cp(join(root, 'l10n', 'bundle.l10n.zh-cn.json'), join(stage, 'l10n', `bundle.l10n.${locale}.json`)).catch(() => {});
}
await cp(join(root, '.vscodeignore'), join(stage, '.vscodeignore'));
await writeFile(join(stage, 'package.json'), `${JSON.stringify(createPackagedManifest(manifest), null, 2)}\n`, 'utf8');
await cp(join(root, 'README.md'), join(stage, 'README.md'));
await cp(join(root, 'LICENSE'), join(stage, 'LICENSE')).catch(() => {});

const install = spawnSync(
  process.platform === 'win32' ? 'cmd' : 'npm',
  process.platform === 'win32'
    ? ['/c', 'npm', 'install', '--omit=dev', '--omit=optional', '--package-lock=false', '--ignore-scripts', '--prefer-offline', '--no-audit']
    : ['install', '--omit=dev', '--omit=optional', '--package-lock=false', '--ignore-scripts', '--prefer-offline', '--no-audit'],
  { cwd: stage, stdio: 'inherit' }
);
if (install.status !== 0) {
  process.exit(install.status ?? 1);
}

const nodeModulesDir = join(stage, 'node_modules');
try {
  await prunePackagedDependencies(nodeModulesDir);
} catch (error) {
  if (error?.code !== 'ENOENT') {
    throw error;
  }
}

import { existsSync } from 'node:fs';

const candidateVsceBins = [
  join(root, 'node_modules', '@vscode', 'vsce', 'vsce'),
  join(root, 'node_modules', '.bin', 'vsce'),
  join(root, '..', 'node_modules', '@vscode', 'vsce', 'vsce'),
  join(root, '..', 'node_modules', '.bin', 'vsce'),
  join(root, '..', 'at-jumpserver-series', 'node_modules', '@vscode', 'vsce', 'vsce'),
  join(root, '..', 'at-jumpserver-series', 'node_modules', '.bin', 'vsce')
];

const vsceBin = candidateVsceBins.find((bin) => existsSync(bin));
if (!vsceBin) {
  throw new Error('Could not locate @vscode/vsce binary in node_modules or sibling workspace directories.');
}

const result = spawnSync(
  process.execPath,
  [
    vsceBin,
    'package',
    '--skip-license',
    '--allow-missing-repository',
    '--no-rewrite-relative-links'
  ],
  { cwd: stage, stdio: 'inherit' }
);
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

const vsixName = `${manifest.name}-${manifest.version}.vsix`;
await cp(join(stage, vsixName), join(root, vsixName));
