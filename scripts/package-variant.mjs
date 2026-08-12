import { spawnSync } from 'node:child_process';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const variant = process.argv[2];
if (variant !== 'base') {
  throw new Error('Usage: node scripts/package-variant.mjs base');
}

const root = process.cwd();
const stage = join(root, '.package-work', variant);
const manifestName = 'package.base.json';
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
  'example',
  'examples',
  '.github',
  'doc',
  'docs',
  'coverage',
  'benchmark',
  'benchmarks'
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
        if (maps && entry.name.endsWith('.map')) {
          return true;
        }
        if (declarations && entry.name.endsWith('.d.ts')) {
          return true;
        }
        if (markdown && entry.name.toLowerCase().endsWith('.md')) {
          return true;
        }
        return false;
      })
      .map((entry) => rm(join(entry.parentPath, entry.name), { force: true }))
  );
}

async function prunePackagedDependencies(directory) {
  await prunePackagedTree(directory, {
    maps: true,
    markdown: true,
    dependencyDirs: true
  });
}

await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
await cp(join(root, 'dist'), join(stage, 'dist'), { recursive: true });
await prunePackagedTree(join(stage, 'dist'), { maps: true });
await cp(join(root, 'media'), join(stage, 'media'), { recursive: true });
await mkdir(join(stage, 'webview', 'theme'), { recursive: true });
await cp(join(root, 'webview', 'theme'), join(stage, 'webview', 'theme'), { recursive: true });
await cp(join(root, '.vscodeignore'), join(stage, '.vscodeignore'));
await writeFile(join(stage, 'package.json'), `${JSON.stringify(createPackagedManifest(manifest), null, 2)}\n`, 'utf8');
await writeFile(join(stage, 'README.md'), '# AT Database\n', 'utf8');

const install = spawnSync(
  process.platform === 'win32' ? 'cmd' : 'npm',
  process.platform === 'win32'
    ? ['/c', 'npm', 'install', '--omit=dev', '--omit=optional', '--package-lock=false', '--ignore-scripts']
    : ['install', '--omit=dev', '--omit=optional', '--package-lock=false', '--ignore-scripts'],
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

const result = spawnSync(
  process.platform === 'win32' ? 'cmd' : 'npx',
  process.platform === 'win32'
    ? [
        '/c',
        'npx',
        '@vscode/vsce',
        'package',
        '--allow-missing-repository',
        '--no-rewrite-relative-links'
      ]
    : [
        '@vscode/vsce',
        'package',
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
