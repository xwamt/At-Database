import * as esbuild from 'esbuild';
import vue3 from 'esbuild-plugin-vue3';

const watch = process.argv.includes('--watch');
const variantArg = process.argv.find((arg) => arg.startsWith('--variant=')) ?? '--variant=mcp';
const variant = variantArg.split('=')[1];
if (!['base', 'mcp'].includes(variant)) {
  throw new Error(`Unknown build variant: ${variant}`);
}
const mcpEnabled = variant === 'mcp';

function stubMcpHubPlugin() {
  return {
    name: 'stub-mcp-hub',
    setup(build) {
      build.onResolve({ filter: /^@at-series\/mcp-hub$/ }, () => ({
        path: '@at-series/mcp-hub',
        namespace: 'stub-mcp-hub'
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-mcp-hub' }, async () => {
        const real = await import('@at-series/mcp-hub');
        const names = Object.keys(real).filter(
          (name) => name !== 'default' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
        );
        return {
          contents: names.map((name) => `export const ${name} = undefined;`).join('\n'),
          loader: 'js'
        };
      });
    }
  };
}

const isProduction = !watch;

const common = {
  bundle: true,
  sourcemap: !isProduction,
  minify: isProduction,
  treeShaking: true,
  define: {
    MCP_ENABLED: JSON.stringify(mcpEnabled)
  }
};
const vuePlugin = vue3();

// Keys become the output file names in dist/webview (see entryNames below).
const webviewEntryPoints = {
  'connection-form': 'webview/connection-form/main.ts',
  'query-workspace': 'webview/query-workspace/main.ts',
  'table-structure': 'webview/table-structure/main.ts',
  'table-data': 'webview/table-data/main.ts',
  'redis-browser': 'webview/redis-browser/main.ts',
  'slow-query': 'webview/slow-query/main.ts',
  'schema-diff': 'webview/schema-diff/main.ts'
};

const extensionPlugins = mcpEnabled ? [] : [stubMcpHubPlugin()];

const contextConfigs = [
  esbuild.context({
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    external: ['vscode', 'pg', 'mysql2', 'ssh2', 'ioredis'],
    plugins: extensionPlugins
  }),
  // Single ESM context with code splitting: shared code (Vue, grid, theme)
  // is emitted once into dist/webview/chunks instead of duplicated into
  // every IIFE bundle, and dynamic imports become lazy-loaded chunks.
  esbuild.context({
    ...common,
    entryPoints: webviewEntryPoints,
    outdir: 'dist/webview',
    entryNames: '[name]',
    chunkNames: 'chunks/[name]-[hash]',
    platform: 'browser',
    format: 'esm',
    splitting: true,
    plugins: [vuePlugin]
  })
];

const contexts = await Promise.all(contextConfigs);
if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
} else {
  await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
}
