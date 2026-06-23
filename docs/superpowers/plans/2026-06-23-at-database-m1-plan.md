# AT Database M1 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付可安装的 `at-database-0.1.0.vsix`，在 Cursor 中连接本地 PostgreSQL、浏览库表、执行 SELECT、在只读网格中查看结果。

**Architecture:** Extension Host（TypeScript）负责连接配置、TreeView Schema 懒加载、`pg` 查询执行；Webview 用轻量 TS + CodeMirror 6（对齐 AT Terminal 模式，M2 再 fork DBX Vue 组件替换网格/表单）。消息经 `postMessage` JSON 协议传递。M1 不含 SSH、MySQL、Redis、内联编辑、危险 SQL 确认。

**Tech Stack:** TypeScript、VS Code Extension API、esbuild、vitest、`pg`、`@codemirror/*`、zod

**设计规格:** `docs/superpowers/specs/2026-06-23-at-database-design.md`

---

## 文件结构（M1 结束时）

| 文件 | 职责 |
| --- | --- |
| `src/extension.ts` | 激活、注册命令/TreeView/Webview |
| `src/buildFlags.ts` | `MCP_ENABLED = false`（预留） |
| `src/config/schema.ts` | `ConnectionConfig` zod 模型 |
| `src/config/ConnectionManager.ts` | globalState + SecretStorage CRUD |
| `src/db/PgClient.ts` | PG 连接池、查询、元数据 |
| `src/db/types.ts` | `QueryResult`、`ColumnMeta` |
| `src/tree/ConnectionsTreeProvider.ts` | 连接/库/表懒加载树 |
| `src/tree/TreeItems.ts` | TreeItem 子类 |
| `src/webview/html.ts` | CSP HTML 模板 |
| `src/webview/ConnectionFormPanel.ts` | 连接表单 Webview 宿主 |
| `src/webview/QueryPanel.ts` | 查询编辑器 Webview 宿主 |
| `src/utils/nonce.ts` | CSP nonce |
| `webview/connection-form/index.ts` | 表单 UI + postMessage |
| `webview/connection-form/index.css` | IDE 主题变量 |
| `webview/query-workspace/index.ts` | CodeMirror + 只读结果表 |
| `webview/query-workspace/index.css` | IDE 主题变量 |
| `esbuild.config.mjs` | extension + 2 个 webview bundle |
| `package.base.json` | 扩展 manifest |
| `scripts/package-variant.mjs` | VSIX 打包 |
| `test/config/schema.test.ts` | 配置解析测试 |
| `test/db/PgClient.test.ts` | 查询结果格式化测试（mock） |
| `test-fixtures/vscode.ts` | vitest vscode mock |

---

## Task 1: 项目脚手架

**Files:**
- Create: `package.json`, `package.base.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.vscodeignore`, `src/buildFlags.ts`, `src/extension.ts`, `test-fixtures/vscode.ts`, `NOTICE`

- [ ] **Step 1: 初始化 package.json**

```json
{
  "name": "at-database",
  "displayName": "AT Database",
  "description": "Daily database client for VS Code — PostgreSQL, MySQL, Redis.",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "build": "node esbuild.config.mjs",
    "build:base": "node esbuild.config.mjs --variant=base",
    "watch": "node esbuild.config.mjs --watch",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "package:base": "npm run build:base && node scripts/package-variant.mjs base"
  },
  "dependencies": {
    "pg": "^8.16.0",
    "zod": "^3.25.76"
  },
  "devDependencies": {
    "@codemirror/lang-sql": "^6.10.0",
    "@codemirror/state": "^6.6.0",
    "@codemirror/view": "^6.43.0",
    "@types/node": "^20.19.0",
    "@types/pg": "^8.11.14",
    "@types/vscode": "^1.85.0",
    "codemirror": "^6.0.2",
    "esbuild": "^0.25.0",
    "typescript": "^5.9.0",
    "vitest": "^3.2.0"
  }
}
```

- [ ] **Step 2: 创建 package.base.json**

```json
{
  "name": "at-database",
  "displayName": "AT Database",
  "description": "Daily database client for VS Code.",
  "version": "0.1.0",
  "publisher": "local",
  "icon": "media/at-database-icon.png",
  "engines": { "vscode": "^1.85.0" },
  "categories": ["Other"],
  "activationEvents": ["onView:dbManager.connections"],
  "main": "./dist/extension.js",
  "contributes": {
    "viewsContainers": {
      "activitybar": [{
        "id": "dbManager",
        "title": "AT Database",
        "icon": "media/at-database-activity.svg"
      }]
    },
    "views": {
      "dbManager": [{
        "id": "dbManager.connections",
        "name": "Connections"
      }]
    },
    "commands": [
      { "command": "dbManager.addConnection", "title": "AT Database: Add Connection", "icon": "$(add)" },
      { "command": "dbManager.editConnection", "title": "AT Database: Edit Connection" },
      { "command": "dbManager.deleteConnection", "title": "AT Database: Delete Connection" },
      { "command": "dbManager.newQuery", "title": "AT Database: New Query" },
      { "command": "dbManager.refresh", "title": "AT Database: Refresh", "icon": "$(refresh)" },
      { "command": "dbManager.openTable", "title": "AT Database: Open Table" }
    ],
    "menus": {
      "view/title": [
        { "command": "dbManager.addConnection", "when": "view == dbManager.connections", "group": "navigation" },
        { "command": "dbManager.refresh", "when": "view == dbManager.connections", "group": "navigation" }
      ],
      "view/item/context": [
        { "command": "dbManager.editConnection", "when": "view == dbManager.connections && viewItem == connection", "group": "management@1" },
        { "command": "dbManager.deleteConnection", "when": "view == dbManager.connections && viewItem == connection", "group": "management@2" },
        { "command": "dbManager.newQuery", "when": "view == dbManager.connections && viewItem == connection", "group": "open@1" },
        { "command": "dbManager.openTable", "when": "view == dbManager.connections && viewItem == table", "group": "open@1" }
      ]
    }
  }
}
```

- [ ] **Step 3: 创建 tsconfig.json、vitest.config.ts、test-fixtures/vscode.ts`**

`tsconfig.json` 复制 `~/项目/At-Terminal/tsconfig.json`。

`vitest.config.ts`：

```typescript
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['test/**/*.test.ts']
  },
  resolve: {
    alias: {
      vscode: resolve(process.cwd(), 'test-fixtures/vscode.ts')
    }
  }
});
```

`test-fixtures/vscode.ts` 最小 mock：

```typescript
export class Uri {
  static file(path: string) { return { fsPath: path }; }
  static joinPath(base: { fsPath: string }, ...parts: string[]) {
    return { fsPath: [base.fsPath, ...parts].join('/').replace(/\/+/g, '/') };
  }
}
export const workspace = { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) };
export const window = { createTreeView: () => ({ dispose: () => {} }), showErrorMessage: async () => {} };
export const commands = { registerCommand: () => ({ dispose: () => {} }) };
export class EventEmitter<T> {
  private listener?: (e: T) => void;
  event = (listener: (e: T) => void) => { this.listener = listener; return { dispose: () => {} }; };
  fire(value: T) { this.listener?.(value); }
}
export class TreeItem {
  constructor(public label: string, public collapsibleState: number) {}
}
export enum TreeItemCollapsibleState { None = 0, Collapsed = 1, Expanded = 2 }
```

- [ ] **Step 4: 创建最小 extension.ts 与 buildFlags.ts**

`src/buildFlags.ts`：

```typescript
export const MCP_ENABLED = false;
```

`src/extension.ts`：

```typescript
import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('dbManager.refresh', () => {
      void vscode.window.showInformationMessage('AT Database activated');
    })
  );
}

export function deactivate(): void {}
```

- [ ] **Step 5: 创建 .gitignore 与 .vscodeignore**

`.gitignore`：`node_modules/`, `dist/`, `.package-work/`, `*.vsix`

`.vscodeignore`：`src/**`, `test/**`, `webview/**`, `esbuild.config.mjs`, `tsconfig.json`, `vitest.config.ts`, `.package-work/**`

- [ ] **Step 6: 创建 NOTICE**

```
AT Database
Copyright 2026

This product includes UI patterns referenced from DBX (https://github.com/t8y2/dbx),
licensed under the Apache License 2.0.
```

- [ ] **Step 7: 安装依赖并验证**

```bash
cd ~/项目/At-db
npm install
npm run typecheck
```

Expected: 无类型错误（需先 `npm install` 生成 node_modules）

- [ ] **Step 8: 创建占位图标**

在 `media/` 下放置 `at-database-icon.png`（128×128）和 `at-database-activity.svg`（可从 AT Terminal 图标改色，或临时复制后替换）。

- [ ] **Step 9: Commit**

```bash
git init
git add .
git commit -m "chore: scaffold at-database extension project"
```

---

## Task 2: 构建与打包流水线

**Files:**
- Create: `esbuild.config.mjs`, `scripts/package-variant.mjs`
- Modify: `package.json`（确保 scripts 已存在）

- [ ] **Step 1: 创建 esbuild.config.mjs**

```javascript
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
```

- [ ] **Step 2: 创建 webview 占位入口**

`webview/connection-form/index.ts`：

```typescript
declare const acquireVsCodeApi: () => { postMessage(m: unknown): void };
acquireVsCodeApi();
```

`webview/query-workspace/index.ts`：同上。

- [ ] **Step 3: 创建 scripts/package-variant.mjs**

复制 `~/项目/At-Terminal/scripts/package-variant.mjs`，修改：
- `manifestName` → 仅 `package.base.json`
- `RUNTIME_DEPENDENCIES` → `['pg']`
- 删除 mcp-server 相关 rm
- 删除 `docs/mcp` 复制（M1 无）
- webview 复制保留

- [ ] **Step 4: 构建并打包**

```bash
npm run build:base
npm run package:base
ls -la at-database-0.1.0.vsix
```

Expected: 生成 `at-database-0.1.0.vsix`

- [ ] **Step 5: Commit**

```bash
git add esbuild.config.mjs scripts/ webview/
git commit -m "chore: add esbuild and vsix packaging"
```

---

## Task 3: 连接配置模型与 ConnectionManager

**Files:**
- Create: `src/config/schema.ts`, `src/config/ConnectionManager.ts`, `test/config/schema.test.ts`

- [ ] **Step 1: 写失败测试**

`test/config/schema.test.ts`：

```typescript
import { describe, expect, it } from 'vitest';
import { parseConnectionConfig, parseConnectionConfigList } from '../../src/config/schema';

describe('parseConnectionConfig', () => {
  it('parses postgresql connection without secrets', () => {
    const config = parseConnectionConfig({
      id: 'pg-1',
      label: 'local',
      driver: 'postgresql',
      host: '127.0.0.1',
      port: 5432,
      database: 'postgres',
      username: 'postgres',
      ssl: false
    });
    expect(config.driver).toBe('postgresql');
    expect(config.port).toBe(5432);
  });

  it('rejects unsupported driver in M1', () => {
    expect(() =>
      parseConnectionConfig({
        id: 'r1',
        label: 'redis',
        driver: 'redis',
        host: '127.0.0.1',
        port: 6379
      })
    ).toThrow();
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

```bash
npm test -- test/config/schema.test.ts
```

Expected: FAIL — module not found

- [ ] **Step 3: 实现 schema.ts**

```typescript
import { z } from 'zod';

const connectionConfigSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  driver: z.literal('postgresql'),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  database: z.string().min(1),
  username: z.string().min(1),
  ssl: z.boolean().default(false)
});

export type ConnectionConfig = z.infer<typeof connectionConfigSchema>;

export function parseConnectionConfig(input: unknown): ConnectionConfig {
  return connectionConfigSchema.parse(input);
}

export function parseConnectionConfigList(input: unknown): ConnectionConfig[] {
  return z.array(connectionConfigSchema).parse(input);
}
```

- [ ] **Step 4: 实现 ConnectionManager.ts**

```typescript
import { parseConnectionConfig, parseConnectionConfigList, type ConnectionConfig } from './schema';

const CONNECTIONS_KEY = 'dbManager.connections';
const PASSWORD_PREFIX = 'dbManager.password.';

export interface ExtensionMemento {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void>;
}

export interface SecretStore {
  get(key: string): Thenable<string | undefined>;
  store(key: string, value: string): Thenable<void>;
  delete(key: string): Thenable<void>;
}

export class ConnectionManager {
  constructor(
    private readonly globalState: ExtensionMemento,
    private readonly secrets: SecretStore
  ) {}

  async listConnections(): Promise<ConnectionConfig[]> {
    return parseConnectionConfigList(this.globalState.get<unknown[]>(CONNECTIONS_KEY, []));
  }

  async getConnection(id: string): Promise<ConnectionConfig | undefined> {
    return (await this.listConnections()).find((c) => c.id === id);
  }

  async saveConnection(config: ConnectionConfig, password?: string): Promise<void> {
    const parsed = parseConnectionConfig(config);
    const all = await this.listConnections();
    const next = [...all.filter((c) => c.id !== parsed.id), parsed].sort((a, b) =>
      a.label.localeCompare(b.label)
    );
    await this.globalState.update(CONNECTIONS_KEY, next);
    if (password !== undefined) {
      await this.secrets.store(this.passwordKey(parsed.id), password);
    }
  }

  async deleteConnection(id: string): Promise<void> {
    const all = await this.listConnections();
    await this.globalState.update(
      CONNECTIONS_KEY,
      all.filter((c) => c.id !== id)
    );
    await this.secrets.delete(this.passwordKey(id));
  }

  async getPassword(id: string): Promise<string | undefined> {
    return this.secrets.get(this.passwordKey(id));
  }

  passwordKey(id: string): string {
    return `${PASSWORD_PREFIX}${id}`;
  }
}
```

- [ ] **Step 5: 运行测试**

```bash
npm test -- test/config/schema.test.ts
```

Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/config/ test/config/
git commit -m "feat: add connection config schema and manager"
```

---

## Task 4: PostgreSQL 客户端

**Files:**
- Create: `src/db/types.ts`, `src/db/PgClient.ts`, `src/db/queryGuard.ts`, `test/db/queryGuard.test.ts`, `test/db/PgClient.test.ts`

- [ ] **Step 1: 写 queryGuard 测试**

`test/db/queryGuard.test.ts`：

```typescript
import { describe, expect, it } from 'vitest';
import { ensureSelectLimit } from '../../src/db/queryGuard';

describe('ensureSelectLimit', () => {
  it('appends LIMIT when missing', () => {
    expect(ensureSelectLimit('SELECT * FROM users')).toBe('SELECT * FROM users LIMIT 1000');
  });

  it('keeps existing LIMIT', () => {
    expect(ensureSelectLimit('SELECT * FROM users LIMIT 10')).toBe('SELECT * FROM users LIMIT 10');
  });
});
```

- [ ] **Step 2: 运行确认失败**

```bash
npm test -- test/db/queryGuard.test.ts
```

- [ ] **Step 3: 实现 types.ts 与 queryGuard.ts**

`src/db/types.ts`：

```typescript
export interface ColumnMeta {
  name: string;
  dataType: string;
}

export interface QueryResult {
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}
```

`src/db/queryGuard.ts`：

```typescript
const DEFAULT_LIMIT = 1000;

export function ensureSelectLimit(sql: string, limit = DEFAULT_LIMIT): string {
  const trimmed = sql.trim().replace(/;+\s*$/, '');
  if (!/^select\b/i.test(trimmed)) {
    return trimmed;
  }
  if (/\blimit\s+\d+/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed} LIMIT ${limit}`;
}
```

- [ ] **Step 4: 实现 PgClient.ts**

```typescript
import { Client } from 'pg';
import type { ConnectionConfig } from '../config/schema';
import { ensureSelectLimit } from './queryGuard';
import type { QueryResult } from './types';

export interface PgConnectOptions {
  config: ConnectionConfig;
  password?: string;
  timeoutMs?: number;
}

export class PgClient {
  async testConnection(options: PgConnectOptions): Promise<void> {
    const client = await this.connect(options);
    try {
      await client.query('SELECT 1');
    } finally {
      await client.end();
    }
  }

  async executeQuery(options: PgConnectOptions, sql: string): Promise<QueryResult> {
    const safeSql = ensureSelectLimit(sql);
    const client = await this.connect(options);
    try {
      const result = await client.query(safeSql);
      const columns = (result.fields ?? []).map((f) => ({
        name: f.name,
        dataType: String(f.dataTypeID)
      }));
      const rows = (result.rows ?? []) as Record<string, unknown>[];
      return {
        columns,
        rows,
        rowCount: rows.length,
        truncated: rows.length >= 1000
      };
    } finally {
      await client.end();
    }
  }

  async listDatabases(options: PgConnectOptions): Promise<string[]> {
    const client = await this.connect(options);
    try {
      const result = await client.query(
        "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname"
      );
      return result.rows.map((r) => String(r.datname));
    } finally {
      await client.end();
    }
  }

  async listTables(options: PgConnectOptions, database: string): Promise<string[]> {
    const client = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
         ORDER BY table_name`
      );
      return result.rows.map((r) => String(r.table_name));
    } finally {
      await client.end();
    }
  }

  private async connect(options: PgConnectOptions): Promise<Client> {
    const { config, password, timeoutMs = 30_000 } = options;
    const client = new Client({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.username,
      password: password ?? '',
      ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: timeoutMs
    });
    await client.connect();
    return client;
  }
}
```

- [ ] **Step 5: PgClient 单元测试（mock 边界）**

`test/db/PgClient.test.ts` 仅测试 `ensureSelectLimit` 集成导出或跳过需真实 PG 的集成测试，在文件头注释：

```typescript
// Integration tests requiring local PostgreSQL: test/db/PgClient.integration.test.ts (manual)
```

- [ ] **Step 6: 运行测试**

```bash
npm test
```

Expected: 全部 PASS

- [ ] **Step 7: Commit**

```bash
git add src/db/ test/db/
git commit -m "feat: add PostgreSQL client and select limit guard"
```

---

## Task 5: Webview 基础设施与 IDE 主题

**Files:**
- Create: `src/utils/nonce.ts`, `src/webview/html.ts`, `webview/connection-form/index.css`, `webview/query-workspace/index.css`

- [ ] **Step 1: 复制 nonce 与 html 工具**

`src/utils/nonce.ts` 复制 `~/项目/At-Terminal/src/utils/nonce.ts`。

`src/webview/html.ts` 复制 `~/项目/At-Terminal/src/webview/html.ts`（`renderWebviewHtml` 不变）。

- [ ] **Step 2: 创建 IDE 主题 CSS**

`webview/query-workspace/index.css`：

```css
:root {
  --atdb-bg: var(--vscode-editor-background);
  --atdb-fg: var(--vscode-editor-foreground);
  --atdb-border: var(--vscode-panel-border, #444);
  --atdb-header-bg: var(--vscode-editorGroupHeader-tabsBackground, var(--atdb-bg));
  --atdb-row-alt: var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.1));
  --atdb-input-bg: var(--vscode-input-background);
  --atdb-input-fg: var(--vscode-input-foreground);
  --atdb-button-bg: var(--vscode-button-background);
  --atdb-button-fg: var(--vscode-button-foreground);
}

html, body {
  margin: 0;
  padding: 0;
  height: 100%;
  background: var(--atdb-bg);
  color: var(--atdb-fg);
  font-family: var(--vscode-font-family, system-ui);
  font-size: var(--vscode-font-size, 13px);
}

#workspace {
  display: flex;
  flex-direction: column;
  height: 100vh;
}

#editor {
  flex: 1 1 40%;
  min-height: 120px;
  border-bottom: 1px solid var(--atdb-border);
  overflow: auto;
}

#toolbar {
  display: flex;
  gap: 8px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--atdb-border);
}

#toolbar button {
  background: var(--atdb-button-bg);
  color: var(--atdb-button-fg);
  border: none;
  padding: 4px 12px;
  cursor: pointer;
}

#grid {
  flex: 1 1 60%;
  overflow: auto;
}

#grid table {
  border-collapse: collapse;
  width: 100%;
}

#grid th, #grid td {
  border: 1px solid var(--atdb-border);
  padding: 4px 8px;
  text-align: left;
  white-space: nowrap;
}

#grid tr:nth-child(even) {
  background: var(--atdb-row-alt);
}

#status {
  padding: 4px 8px;
  font-size: 12px;
  opacity: 0.8;
}
```

`webview/connection-form/index.css`：复用相同 `:root` 变量，加表单样式：

```css
/* include same :root as query-workspace */
form { padding: 16px; display: grid; gap: 12px; max-width: 480px; }
label { display: grid; gap: 4px; }
input, select { background: var(--atdb-input-bg); color: var(--atdb-input-fg); border: 1px solid var(--atdb-border); padding: 6px 8px; }
.actions { display: flex; gap: 8px; }
```

- [ ] **Step 3: Commit**

```bash
git add src/utils/ src/webview/html.ts webview/**/*.css
git commit -m "feat: add webview html helper and IDE theme variables"
```

---

## Task 6: 连接表单 Webview

**Files:**
- Create: `src/webview/ConnectionFormPanel.ts`, `webview/connection-form/index.ts`
- Modify: `src/extension.ts`

- [ ] **Step 1: 实现 ConnectionFormPanel.ts**

```typescript
import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import { parseConnectionConfig, type ConnectionConfig } from '../config/schema';
import type { PgClient } from '../db/PgClient';
import { renderWebviewHtml } from './html';

type FormMessage =
  | { type: 'submit'; payload: Record<string, unknown> }
  | { type: 'testConnection'; payload: Record<string, unknown> };

export class ConnectionFormPanel {
  static open(
    context: vscode.ExtensionContext,
    manager: ConnectionManager,
    pg: PgClient,
    onSaved: () => void,
    existing?: ConnectionConfig
  ): void {
    const panel = vscode.window.createWebviewPanel(
      'dbConnectionForm',
      existing ? `Edit: ${existing.label}` : 'Add Connection',
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [context.extensionUri] }
    );

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'connection-form.js'),
        style: vscode.Uri.joinPath(context.extensionUri, 'webview', 'connection-form', 'index.css')
      },
      renderFormBody(existing)
    );

    panel.webview.onDidReceiveMessage(async (message: FormMessage) => {
      if (message.type === 'testConnection' || message.type === 'submit') {
        const payload = message.payload ?? {};
        const config = parseConnectionConfig({
          id: existing?.id ?? randomUUID(),
          label: String(payload.label ?? ''),
          driver: 'postgresql',
          host: String(payload.host ?? '127.0.0.1'),
          port: Number(payload.port ?? 5432),
          database: String(payload.database ?? 'postgres'),
          username: String(payload.username ?? 'postgres'),
          ssl: Boolean(payload.ssl)
        });
        const password = payload.password ? String(payload.password) : undefined;

        if (message.type === 'testConnection') {
          try {
            await pg.testConnection({ config, password: password ?? (await manager.getPassword(config.id)) });
            panel.webview.postMessage({ type: 'testResult', ok: true, message: 'Connected' });
          } catch (error) {
            panel.webview.postMessage({
              type: 'testResult',
              ok: false,
              message: error instanceof Error ? error.message : String(error)
            });
          }
          return;
        }

        await manager.saveConnection(config, password);
        onSaved();
        panel.dispose();
      }
    });
  }
}

function renderFormBody(existing?: ConnectionConfig): string {
  return `
<form id="form">
  <label>Label <input name="label" value="${escapeAttr(existing?.label ?? '')}" required /></label>
  <label>Host <input name="host" value="${escapeAttr(existing?.host ?? '127.0.0.1')}" required /></label>
  <label>Port <input name="port" type="number" value="${existing?.port ?? 5432}" required /></label>
  <label>Database <input name="database" value="${escapeAttr(existing?.database ?? 'postgres')}" required /></label>
  <label>Username <input name="username" value="${escapeAttr(existing?.username ?? 'postgres')}" required /></label>
  <label>Password <input name="password" type="password" value="" placeholder="${existing ? '(unchanged)' : ''}" /></label>
  <label><input name="ssl" type="checkbox" ${existing?.ssl ? 'checked' : ''} /> SSL</label>
  <div class="actions">
    <button type="button" id="test">Test Connection</button>
    <button type="submit">Save</button>
  </div>
  <div id="test-status"></div>
</form>`;
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}
```

- [ ] **Step 2: 实现 webview/connection-form/index.ts**

```typescript
declare const acquireVsCodeApi: () => { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();

const form = document.querySelector<HTMLFormElement>('#form');
const testBtn = document.querySelector<HTMLButtonElement>('#test');
const testStatus = document.querySelector<HTMLElement>('#test-status');

function payloadFromForm(): Record<string, unknown> {
  const data = new FormData(form!);
  return {
    label: data.get('label'),
    host: data.get('host'),
    port: Number(data.get('port')),
    database: data.get('database'),
    username: data.get('username'),
    password: data.get('password'),
    ssl: (form?.querySelector<HTMLInputElement>('[name=ssl]'))?.checked ?? false
  };
}

form?.addEventListener('submit', (e) => {
  e.preventDefault();
  vscode.postMessage({ type: 'submit', payload: payloadFromForm() });
});

testBtn?.addEventListener('click', () => {
  vscode.postMessage({ type: 'testConnection', payload: payloadFromForm() });
});

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.type === 'testResult' && testStatus) {
    testStatus.textContent = message.ok ? `✓ ${message.message}` : `✗ ${message.message}`;
  }
});
```

- [ ] **Step 3: 在 extension.ts 注册 addConnection / editConnection 命令**

 wiring `ConnectionManager`, `PgClient`, `ConnectionFormPanel`, 保存后 refresh tree（Task 7 实现 tree 后接上）。

- [ ] **Step 4: 构建并手动验证**

```bash
npm run build:base
```

F5 启动 Extension Development Host → `AT Database: Add Connection` → 填本地 PG → Test → Save。

- [ ] **Step 5: Commit**

```bash
git add src/webview/ConnectionFormPanel.ts webview/connection-form/ src/extension.ts
git commit -m "feat: add PostgreSQL connection form webview"
```

---

## Task 7: Connections TreeView（懒加载 Schema）

**Files:**
- Create: `src/tree/TreeItems.ts`, `src/tree/ConnectionsTreeProvider.ts`
- Modify: `src/extension.ts`

- [ ] **Step 1: 实现 TreeItems.ts**

```typescript
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';

export class ConnectionTreeItem extends vscode.TreeItem {
  constructor(public readonly connection: ConnectionConfig) {
    super(connection.label, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'connection';
    this.id = `conn:${connection.id}`;
    this.iconPath = new vscode.ThemeIcon('database');
  }
}

export class DatabaseTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string
  ) {
    super(database, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'database';
    this.id = `db:${connectionId}:${database}`;
  }
}

export class TableTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string,
    public readonly table: string
  ) {
    super(table, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'table';
    this.id = `table:${connectionId}:${database}:${table}`;
    this.iconPath = new vscode.ThemeIcon('table');
  }
}
```

- [ ] **Step 2: 实现 ConnectionsTreeProvider.ts**

```typescript
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { PgClient } from '../db/PgClient';
import { ConnectionTreeItem, DatabaseTreeItem, TableTreeItem } from './TreeItems';

export class ConnectionsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(
    private readonly manager: ConnectionManager,
    private readonly pg: PgClient
  ) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (!element) {
      const connections = await this.manager.listConnections();
      return connections.map((c) => new ConnectionTreeItem(c));
    }
    if (element instanceof ConnectionTreeItem) {
      const password = await this.manager.getPassword(element.connection.id);
      const databases = await this.pg.listDatabases({ config: element.connection, password });
      return databases.map((db) => new DatabaseTreeItem(element.connection.id, db));
    }
    if (element instanceof DatabaseTreeItem) {
      const connection = await this.manager.getConnection(element.connectionId);
      if (!connection) return [];
      const password = await this.manager.getPassword(connection.id);
      const tables = await this.pg.listTables(
        { config: connection, password },
        element.database
      );
      return tables.map(
        (table) => new TableTreeItem(element.connectionId, element.database, table)
      );
    }
    return [];
  }
}
```

- [ ] **Step 3: 在 extension.ts 注册 TreeView 与 refresh**

```typescript
const treeProvider = new ConnectionsTreeProvider(connectionManager, pgClient);
context.subscriptions.push(
  vscode.window.createTreeView('dbManager.connections', { treeDataProvider: treeProvider })
);
// addConnection/editConnection/deleteConnection 回调中 treeProvider.refresh()
```

- [ ] **Step 4: 手动验证**

保存连接后 TreeView 展开 → 看到 database → 看到 tables。

- [ ] **Step 5: Commit**

```bash
git add src/tree/ src/extension.ts
git commit -m "feat: add connections tree with lazy schema loading"
```

---

## Task 8: 查询 Webview（CodeMirror + 只读网格）

**Files:**
- Create: `src/webview/QueryPanel.ts`, `webview/query-workspace/index.ts`
- Modify: `src/extension.ts`

- [ ] **Step 1: 实现 QueryPanel.ts**

```typescript
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionConfig } from '../config/schema';
import type { PgClient } from '../db/PgClient';
import { renderWebviewHtml } from './html';

export class QueryPanel {
  static open(
    context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    manager: ConnectionManager,
    pg: PgClient,
    initialSql?: string
  ): void {
    const panel = vscode.window.createWebviewPanel(
      'dbQuery',
      `Query: ${connection.label}`,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'query-workspace.js'),
        style: vscode.Uri.joinPath(context.extensionUri, 'webview', 'query-workspace', 'index.css')
      },
      `<div id="workspace">
        <div id="toolbar"><button id="run">Run (⌘↵)</button></div>
        <div id="editor"></div>
        <div id="status"></div>
        <div id="grid"></div>
      </div>
      <script nonce="placeholder">window.__INITIAL_SQL__ = ${JSON.stringify(initialSql ?? 'SELECT 1')}</script>`
    );

    panel.webview.onDidReceiveMessage(async (message) => {
      if (message.type !== 'executeQuery') return;
      const sql = String(message.sql ?? '');
      const password = await manager.getPassword(connection.id);
      try {
        const result = await pg.executeQuery({ config: connection, password }, sql);
        panel.webview.postMessage({ type: 'queryResult', result });
      } catch (error) {
        panel.webview.postMessage({
          type: 'queryError',
          message: error instanceof Error ? error.message : String(error)
        });
      }
    });
  }
}
```

注意：`renderWebviewHtml` 的 nonce 需与内联 script 一致——M1 简化方案：把 `initialSql` 放到 `data-initial-sql` attribute 在 body 上，避免内联 script。

- [ ] **Step 2: 实现 webview/query-workspace/index.ts**

```typescript
import { EditorView, keymap } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { sql } from '@codemirror/lang-sql';
import { defaultKeymap } from '@codemirror/commands';

declare const acquireVsCodeApi: () => { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();

const editorEl = document.querySelector<HTMLElement>('#editor')!;
const gridEl = document.querySelector<HTMLElement>('#grid')!;
const statusEl = document.querySelector<HTMLElement>('#status')!;
const runBtn = document.querySelector<HTMLButtonElement>('#run')!;

const initialSql = document.body.dataset.initialSql ?? 'SELECT 1';

const view = new EditorView({
  state: EditorState.create({
    doc: initialSql,
    extensions: [
      sql(),
      keymap.of([
        ...defaultKeymap,
        {
          key: 'Mod-Enter',
          run: () => {
            runQuery();
            return true;
          }
        }
      ]),
      EditorView.lineWrapping
    ]
  }),
  parent: editorEl
});

function runQuery(): void {
  const sqlText = view.state.doc.toString();
  statusEl.textContent = 'Running...';
  vscode.postMessage({ type: 'executeQuery', sql: sqlText });
}

runBtn.addEventListener('click', runQuery);

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (msg.type === 'queryResult') {
    renderGrid(msg.result);
    statusEl.textContent = `${msg.result.rowCount} row(s)${msg.result.truncated ? ' (truncated)' : ''}`;
  }
  if (msg.type === 'queryError') {
    statusEl.textContent = `Error: ${msg.message}`;
    gridEl.innerHTML = '';
  }
});

function renderGrid(result: {
  columns: { name: string }[];
  rows: Record<string, unknown>[];
}): void {
  const headers = result.columns.map((c) => `<th>${escapeHtml(c.name)}</th>`).join('');
  const body = result.rows
    .map(
      (row) =>
        `<tr>${result.columns.map((c) => `<td>${escapeHtml(String(row[c.name] ?? ''))}</td>`).join('')}</tr>`
    )
    .join('');
  gridEl.innerHTML = `<table><thead><tr>${headers}</tr></thead><tbody>${body}</tbody></table>`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
```

- [ ] **Step 3: 注册命令**

- `dbManager.newQuery` → 选连接 → `QueryPanel.open`
- `dbManager.openTable` → 从 `TableTreeItem` 取 connectionId/database/table → 打开 QueryPanel，`initialSql = SELECT * FROM "${table}" LIMIT 100`

- [ ] **Step 4: 端到端手动测试**

1. 添加 PG 连接  
2. 展开表 → Open Table  
3. 修改 SQL → Cmd+Enter  
4. 网格显示结果  

- [ ] **Step 5: Commit**

```bash
git add src/webview/QueryPanel.ts webview/query-workspace/ src/extension.ts
git commit -m "feat: add query workspace with CodeMirror and readonly grid"
```

---

## Task 9: 收尾、打包与 M1 验收

**Files:**
- Create: `README.md`
- Modify: `src/extension.ts`（deactivate 清理）

- [ ] **Step 1: deactivate 钩子**

```typescript
export function deactivate(): void {
  // M1: no persistent pools
}
```

- [ ] **Step 2: 全量检查**

```bash
npm run typecheck
npm test
npm run package:base
```

Expected: `at-database-0.1.0.vsix` 生成，零测试失败。

- [ ] **Step 3: 安装到 Cursor 验收**

```bash
cursor --install-extension ~/项目/At-db/at-database-0.1.0.vsix
```

验收清单：
- [ ] 活动栏出现 AT Database
- [ ] 添加 PostgreSQL 连接（Test + Save）
- [ ] TreeView 懒加载库和表
- [ ] 双击表或 Open Table 打开查询 Tab
- [ ] Cmd+Enter 执行 SELECT，只读网格展示
- [ ] 切换 IDE 主题，Webview 颜色跟随

- [ ] **Step 4: 写 README.md**

包含：安装 VSIX、开发命令、M1 范围说明、M2 预告。

- [ ] **Step 5: Commit**

```bash
git add README.md
git commit -m "docs: add README and complete M1 milestone"
```

---

## Spec 覆盖自检（M1）

| 规格要求 | 对应 Task |
| --- | --- |
| 扩展脚手架 | Task 1–2 |
| 连接表单 + SecretStorage | Task 3, 6 |
| TreeView 连接/库/表懒加载 | Task 7 |
| Query Webview + CodeMirror + 只读网格 | Task 5, 8 |
| `pg` 驱动 + SELECT | Task 4 |
| IDE 主题 CSS 基线 | Task 5 |
| VSIX 打包 | Task 2, 9 |
| SSH / MySQL / Redis | 不在 M1（M2/M3） |
| MCP 预留 | `buildFlags.ts` MCP_ENABLED=false |
| Fork DBX Vue | M2 替换 webview 时进行 |

---

## 执行方式

Plan complete and saved to `docs/superpowers/plans/2026-06-23-at-database-m1-plan.md`.

**两种执行选项：**

1. **Subagent-Driven（推荐）** — 每个 Task 派一个子 agent，Task 之间做审查，迭代快  
2. **Inline Execution** — 在本会话按 Task 顺序直接实现，每 2–3 个 Task 设检查点

你想用哪种方式开始实现？
