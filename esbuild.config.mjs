import * as esbuild from 'esbuild';
import vue3 from 'esbuild-plugin-vue3';

const watch = process.argv.includes('--watch');
const variantArg = process.argv.find((arg) => arg.startsWith('--variant=')) ?? '--variant=base';
const variant = variantArg.split('=')[1];
if (variant !== 'base') throw new Error('M1 only supports base variant');

const common = { bundle: true, sourcemap: true, minify: false };
const vuePlugin = vue3();

const webviewEntries = [
  ['webview/connection-form/main.ts', 'dist/webview/connection-form.js'],
  ['webview/query-workspace/main.ts', 'dist/webview/query-workspace.js'],
  ['webview/table-structure/main.ts', 'dist/webview/table-structure.js'],
  ['webview/table-data/main.ts', 'dist/webview/table-data.js'],
  ['webview/redis-browser/main.ts', 'dist/webview/redis-browser.js']
];

const contextConfigs = [
  esbuild.context({
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    external: ['vscode', 'pg', 'mysql2', 'ssh2', 'ioredis']
  }),
  ...webviewEntries.map(([entry, outfile]) =>
    esbuild.context({
      ...common,
      entryPoints: [entry],
      outfile,
      platform: 'browser',
      format: 'iife',
      plugins: [vuePlugin]
    })
  )
];

const contexts = await Promise.all(contextConfigs);
if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
} else {
  await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
}
