import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const variantArg = process.argv.find((arg) => arg.startsWith('--variant=')) ?? '--variant=base';
const variant = variantArg.split('=')[1];
if (variant !== 'base') throw new Error('M1 only supports base variant');

const common = { bundle: true, sourcemap: true, minify: false };

const contextConfigs = [
  esbuild.context({
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    external: ['vscode', 'pg']
  }),
  esbuild.context({
    ...common,
    entryPoints: ['webview/connection-form/index.ts'],
    outfile: 'dist/webview/connection-form.js',
    platform: 'browser',
    format: 'iife'
  }),
  esbuild.context({
    ...common,
    entryPoints: ['webview/query-workspace/index.ts'],
    outfile: 'dist/webview/query-workspace.js',
    platform: 'browser',
    format: 'iife'
  })
];

const contexts = await Promise.all(contextConfigs);
if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
} else {
  await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
}
