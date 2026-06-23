# AT Database M2 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付 `at-database-0.2.0.vsix`：DBX 风格 Vue Webview + PG/MySQL 日常查改（补全、分页网格、内联编辑、结构面板、危险 SQL 确认）。

**Architecture:** Extension Host 扩展 `DbClient`/`safety`/Panel 注册表；Webview 选择性 Fork DBX Vue 组件，经 `vscode-bridge` 替代 Tauri；每查询一个 VS Code `WebviewPanel`；垂直切片每 Task 可打包验收。

**Tech Stack:** TypeScript、Vue 3、Pinia、esbuild + esbuild-plugin-vue3、`pg`、`mysql2`、CodeMirror 6、zod、vitest

**设计规格:** `docs/superpowers/specs/2026-06-23-at-database-m2-design.md`

---

## 文件结构（M2 结束时）

| 路径 | 职责 |
| --- | --- |
| `webview/adapters/vscode-bridge.ts` | postMessage 请求/响应 |
| `webview/theme/ide-variables.css` | DBX class → `--vscode-*` |
| `webview/views/ConnectionForm.vue` | Fork DBX 连接表单 |
| `webview/views/QueryWorkspace.vue` | Fork DBX 查询工作区 |
| `webview/views/TableStructure.vue` | Fork DBX 表结构 |
| `webview/components/DataGrid/` | Fork DBX 网格 |
| `src/db/DbClient.ts` | 驱动统一接口 |
| `src/db/MysqlClient.ts` | mysql2 实现 |
| `src/safety/destructiveSql.ts` | 危险 SQL 检测 |
| `src/webview/panelRegistry.ts` | Query Panel 状态与 8 上限 |
| `src/webview/TableStructurePanel.ts` | 结构面板宿主 |
| `test/safety/destructiveSql.test.ts` | 安全检测测试 |
| `test/db/MysqlClient.test.ts` | MySQL mock 测试 |

---

## Task 1: Vue 构建链与版本基线

**Files:**
- Modify: `package.json`, `package.base.json`, `esbuild.config.mjs`, `tsconfig.json`
- Create: `webview/shims-vue.d.ts`

- [ ] **Step 1: 版本升至 0.2.0**

`package.json` 与 `package.base.json` 的 `version` 改为 `"0.2.0"`。

- [ ] **Step 2: 添加 Vue 依赖**

```json
"dependencies": {
  "pg": "^8.16.0",
  "mysql2": "^3.14.0",
  "zod": "^3.25.76",
  "vue": "^3.5.13",
  "pinia": "^3.0.1"
},
"devDependencies": {
  "esbuild-plugin-vue3": "^0.4.2",
  "@types/mysql": "^2.15.27",
  ...
}
```

- [ ] **Step 3: 创建 `webview/shims-vue.d.ts`**

```typescript
declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}
```

- [ ] **Step 4: 更新 `tsconfig.json` include**

在 `include` 增加 `"webview/**/*.vue"`。

- [ ] **Step 5: 更新 `esbuild.config.mjs`**

```javascript
import * as esbuild from 'esbuild';
import { vue3 } from 'esbuild-plugin-vue3';

const vuePlugin = vue3();

const webviewEntries = [
  ['webview/connection-form/main.ts', 'dist/webview/connection-form.js'],
  ['webview/query-workspace/main.ts', 'dist/webview/query-workspace.js'],
  ['webview/table-structure/main.ts', 'dist/webview/table-structure.js']
];

// extension context: external ['vscode', 'pg', 'mysql2']
// each webview: plugins: [vuePlugin], format: 'iife', platform: 'browser'
```

保留 M1 的 `connection-form/index.ts` 路径改为 `main.ts`（Task 2 创建）。

- [ ] **Step 6: 创建占位 Vue 入口（3 个）**

`webview/connection-form/main.ts`：

```typescript
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from '../views/ConnectionFormShell.vue';

createApp(App).use(createPinia()).mount('#app');
```

`ConnectionFormShell.vue`（临时）：

```vue
<template><div id="app">AT Database M2 loading…</div></template>
```

`query-workspace/main.ts`、`table-structure/main.ts` 同理占位。

- [ ] **Step 7: 验证构建**

```bash
npm install
npm run build:base
npm run typecheck
```

Expected: `dist/webview/*.js` 三个文件生成，typecheck 通过。

- [ ] **Step 8: Commit**

```bash
git add package.json package.base.json esbuild.config.mjs tsconfig.json webview/
git commit -m "chore: add Vue 3 build pipeline for M2 webviews"
```

---

## Task 2: vscode-bridge 与 IDE 主题基线

**Files:**
- Create: `webview/adapters/vscode-bridge.ts`, `webview/theme/ide-variables.css`, `test/webview/vscode-bridge.test.ts`
- Modify: `src/extension.ts`, `src/webview/html.ts`

- [ ] **Step 1: 写 bridge 失败测试**

`test/webview/vscode-bridge.test.ts`：

```typescript
import { describe, expect, it, vi } from 'vitest';
import { createBridge } from '../../webview/adapters/vscode-bridge';

describe('createBridge', () => {
  it('resolves post with matching requestId', async () => {
    const postMessage = vi.fn();
    const bridge = createBridge({ postMessage });
    const promise = bridge.post<{ ok: boolean }>('ping', { x: 1 });
    const sent = postMessage.mock.calls[0][0];
    expect(sent.type).toBe('ping');
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'ping', requestId: sent.requestId, payload: { ok: true } }
    }));
    await expect(promise).resolves.toEqual({ ok: true });
  });
});
```

- [ ] **Step 2: 实现 `webview/adapters/vscode-bridge.ts`**

```typescript
import { randomUUID } from '../utils/uuid';

export interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

export function createBridge(api: VsCodeApi) {
  const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  window.addEventListener('message', (event) => {
    const msg = event.data as { type?: string; requestId?: string; payload?: unknown; error?: string };
    if (!msg?.requestId) return;
    const entry = pending.get(msg.requestId);
    if (!entry) return;
    pending.delete(msg.requestId);
    if (msg.error) entry.reject(new Error(msg.error));
    else entry.resolve(msg.payload);
  });

  return {
    post<T>(type: string, payload?: unknown): Promise<T> {
      const requestId = randomUUID();
      return new Promise<T>((resolve, reject) => {
        pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject });
        api.postMessage({ type, requestId, payload });
      });
    },
    on(type: string, handler: (payload: unknown) => void) {
      const listener = (event: MessageEvent) => {
        const msg = event.data;
        if (msg?.type === type && !msg.requestId) handler(msg.payload ?? msg);
      };
      window.addEventListener('message', listener);
      return () => window.removeEventListener('message', listener);
    },
    getState<T>(): T | undefined {
      return api.getState() as T | undefined;
    },
    setState<T>(state: T): void {
      api.setState(state);
    }
  };
}
```

`webview/utils/uuid.ts`：`export function randomUUID() { return crypto.randomUUID(); }`

- [ ] **Step 3: 创建 `webview/theme/ide-variables.css`**

扩展 M1 变量并增加 DBX 常用 class 映射（示例）：

```css
:root {
  --atdb-bg: var(--vscode-editor-background);
  --atdb-fg: var(--vscode-editor-foreground);
  --atdb-border: var(--vscode-panel-border, #444);
  --atdb-input-bg: var(--vscode-input-background);
  --atdb-input-fg: var(--vscode-input-foreground);
  --atdb-button-bg: var(--vscode-button-background);
  --atdb-button-fg: var(--vscode-button-foreground);
  --atdb-list-hover: var(--vscode-list-hoverBackground);
  --atdb-badge-bg: var(--vscode-badge-background);
  --atdb-badge-fg: var(--vscode-badge-foreground);
}
.dbx-surface { background: var(--atdb-bg); color: var(--atdb-fg); }
.dbx-border { border-color: var(--atdb-border); }
```

- [ ] **Step 4: Extension 广播主题**

`src/extension.ts` 增加：

```typescript
const panels: vscode.WebviewPanel[] = [];

function broadcastTheme(): void {
  for (const panel of panels) {
    panel.webview.postMessage({ type: 'themeChanged' });
  }
}

context.subscriptions.push(
  vscode.window.onDidChangeActiveColorTheme(() => broadcastTheme())
);
```

各 Panel 创建时 `panels.push(panel)`，`onDidDispose` 时移除。

- [ ] **Step 5: `html.ts` 支持 body 根节点**

`renderWebviewHtml` 的 body 改为：

```html
<body data-panel-id="${panelId}">
  <div id="app"></div>
  ...
</body>
```

- [ ] **Step 6: 测试与提交**

```bash
npm test -- test/webview/vscode-bridge.test.ts
git add webview/adapters webview/theme webview/utils test/webview src/extension.ts src/webview/html.ts
git commit -m "feat: add vscode-bridge and IDE theme broadcast"
```

---

## Task 3: DbClient 抽象与 PgClient 重构

**Files:**
- Create: `src/db/DbClient.ts`
- Modify: `src/db/PgClient.ts`, `src/tree/ConnectionsTreeProvider.ts`, `src/extension.ts`

- [ ] **Step 1: 定义 `DbClient.ts`**

```typescript
import type { ConnectionConfig } from '../config/schema';
import type { QueryResult, TableStructure } from './types';

export interface DbConnectOptions {
  config: ConnectionConfig;
  password?: string;
  timeoutMs?: number;
}

export interface DbClient {
  testConnection(options: DbConnectOptions): Promise<void>;
  executeQuery(options: DbConnectOptions, sql: string): Promise<QueryResult>;
  executeUpdate(options: DbConnectOptions, sql: string, params: unknown[]): Promise<number>;
  listDatabases(options: DbConnectOptions): Promise<string[]>;
  listTables(options: DbConnectOptions, database: string): Promise<string[]>;
  listColumns(options: DbConnectOptions, database: string, table: string): Promise<{ name: string; dataType: string }[]>;
  getTableStructure(options: DbConnectOptions, database: string, table: string): Promise<TableStructure>;
}

export function createDbClient(driver: ConnectionConfig['driver']): DbClient {
  if (driver === 'postgresql') return new PgClient();
  if (driver === 'mysql') return new MysqlClient();
  throw new Error(`Unsupported driver: ${driver}`);
}
```

- [ ] **Step 2: 扩展 `types.ts`**

```typescript
export interface TableStructure {
  columns: { name: string; dataType: string; nullable: boolean; defaultValue?: string }[];
  indexes: { name: string; columns: string[]; unique: boolean }[];
  foreignKeys: {
    name: string;
    columns: string[];
    referencedTable: string;
    referencedColumns: string[];
  }[];
}
```

- [ ] **Step 3: `PgClient` 实现 `DbClient`**

为 `PgClient` 增加 `executeUpdate`、`listColumns`、`getTableStructure`（查询 `information_schema` + `pg_index` / `pg_constraint`）。

- [ ] **Step 4: TreeView 使用 `createDbClient`**

`ConnectionsTreeProvider` 构造函数改为接收 `getClient: (driver) => DbClient` 或内部 `createDbClient(connection.driver)`。

- [ ] **Step 5: 测试 + 提交**

```bash
npm run typecheck && npm test
git add src/db/
git commit -m "refactor: introduce DbClient abstraction for multi-driver"
```

---

## Task 4: Fork DBX ConnectionForm

**Files:**
- Create: `webview/views/ConnectionForm.vue`, `webview/stores/connectionForm.ts`, `webview/i18n/en.json`
- Modify: `webview/connection-form/main.ts`, `src/webview/ConnectionFormPanel.ts`
- Remove: M1 `renderFormBody()` HTML 字符串方式

- [ ] **Step 1: 获取 DBX 源码参考**

```bash
git clone --depth 1 https://github.com/t8y2/dbx.git /tmp/dbx-ref
```

在 DBX `apps/desktop/src` 中定位 Connection 表单相关 `.vue` 文件（搜索 `connection`、`ConnectionForm`）。

- [ ] **Step 2: Fork 并改造**

复制组件到 `webview/views/ConnectionForm.vue` 及依赖的 `components/connection/*`：

- 删除所有 `@tauri-apps/*` import
- `invoke('test_connection')` → `bridge.post('testConnection', payload)`
- `invoke('save_connection')` → `bridge.post('submit', payload)`
- `bridge.on('testResult', ...)` 更新 UI 状态
- Tailwind 色 class → `ide-variables.css` 中的 `.dbx-*` class
- 驱动下拉仅 `postgresql` | `mysql`

- [ ] **Step 3: 更新 `ConnectionFormPanel.ts`**

```typescript
panel.webview.html = renderWebviewHtml(panel.webview, {
  script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'connection-form.js'),
  style: vscode.Uri.joinPath(context.extensionUri, 'webview', 'theme', 'ide-variables.css')
}, ''); // body 仅 <div id="app"></div>，由 html.ts 提供
```

消息处理保留 M1 逻辑，`testConnection`/`submit` payload 由 Vue 经 bridge 发送（带 `requestId` 的用 fire-and-forget 变体：test 用 `bridge.on` 监听 `testResult`）。

- [ ] **Step 4: 构建与手工验证**

```bash
npm run build:base
```

F5 → Add Connection → 确认 DBX 风格表单（非裸 `<input>` 列表）。

- [ ] **Step 5: Commit**

```bash
git add webview/views webview/stores webview/i18n webview/connection-form src/webview/ConnectionFormPanel.ts
git commit -m "feat: fork DBX ConnectionForm vue webview"
```

---

## Task 5: Fork DBX QueryWorkspace + DataGrid（DBX 视觉，只读查询）

**Files:**
- Create: `webview/views/QueryWorkspace.vue`, `webview/components/DataGrid/*`, `webview/stores/queryWorkspace.ts`
- Modify: `webview/query-workspace/main.ts`, `src/webview/QueryPanel.ts`, `src/webview/panelRegistry.ts`

- [ ] **Step 1: 创建 `panelRegistry.ts`**

```typescript
const MAX_QUERY_PANELS = 8;
const registry = new Map<string, { connectionId: string; connection: ConnectionConfig }>();

export function registerQueryPanel(panelId: string, connection: ConnectionConfig): void {
  if (registry.size >= MAX_QUERY_PANELS) {
    throw new Error('MAX_PANELS');
  }
  registry.set(panelId, { connectionId: connection.id, connection });
}

export function getQueryPanel(panelId: string) { return registry.get(panelId); }
export function unregisterQueryPanel(panelId: string) { registry.delete(panelId); }
```

`QueryPanel.open` 捕获 `MAX_PANELS` → `showWarningMessage`。

- [ ] **Step 2: Fork QueryWorkspace + DataGrid**

从 `/tmp/dbx-ref` 复制 QueryWorkspace、DataGrid、SqlEditor 相关组件。

改造要点：

- **移除** DBX 内嵌多 Tab 栏（VS Code Panel 承担）
- `execute` → `bridge.post` 不适用；改用 `api.postMessage({ type: 'executeQuery', panelId, sql })`（单向，结果走 `bridge.on('queryResult')`）
- `data-initial-sql` 从 `document.body.dataset.initialSql` 注入 CodeMirror doc
- DataGrid M2 此步先 **只读**（无 inline edit）

- [ ] **Step 3: 更新 `QueryPanel.ts`**

```typescript
const panelId = randomUUID();
registerQueryPanel(panelId, connection);
panel.webview.html = renderWebviewHtml(..., `data-initial-sql="${escapeAttr(initialSql ?? 'SELECT 1')}"`);
panel.webview.onDidReceiveMessage(async (msg) => {
  if (msg.type === 'executeQuery') { ... pg.executeQuery ... postMessage queryResult }
});
panel.onDidDispose(() => unregisterQueryPanel(panelId));
```

- [ ] **Step 4: 删除 M1 `webview/query-workspace/index.ts`**

入口改为 `main.ts` + Vue。

- [ ] **Step 5: 验证 + 提交**

```bash
npm run build:base && npm run typecheck
git commit -m "feat: fork DBX QueryWorkspace and readonly DataGrid"
```

---

## Task 6: MySQL 驱动与 TreeView

**Files:**
- Create: `src/db/MysqlClient.ts`, `test/db/MysqlClient.test.ts`
- Modify: `src/config/schema.ts`, `test/config/schema.test.ts`, `scripts/package-variant.mjs`

- [ ] **Step 1: 扩展 schema**

```typescript
const driverSchema = z.enum(['postgresql', 'mysql']);
// port default: pg 5432, mysql 3306 — 在 parse 后按 driver 校验
```

更新 `schema.test.ts`：mysql 配置解析通过；redis 仍 reject。

- [ ] **Step 2: 实现 `MysqlClient.ts`**

使用 `mysql2/promise`：

```typescript
import mysql from 'mysql2/promise';

export class MysqlClient implements DbClient {
  // connect: { host, port, database, user, password, ssl }
  // listTables: information_schema.tables WHERE table_schema = database
  // getTableStructure: SHOW INDEX, information_schema.KEY_COLUMN_USAGE
}
```

- [ ] **Step 3: `package-variant.mjs`**

`RUNTIME_DEPENDENCIES = ['pg', 'mysql2']`

- [ ] **Step 4: ConnectionForm 与 TreeView 支持 mysql**

`createDbClient(connection.driver)` 在 Tree 懒加载路径生效。

- [ ] **Step 5: Mock 测试**

`test/db/MysqlClient.test.ts` 测试 `ensureSelectLimit` 集成或 mock `mysql2` createConnection。

- [ ] **Step 6: Commit**

```bash
npm test && git add src/db/MysqlClient.ts src/config/ test/db/ scripts/
git commit -m "feat: add MySQL driver and schema support"
```

---

## Task 7: 编辑器增强（补全、历史、格式化）

**Files:**
- Modify: `webview/views/QueryWorkspace.vue`, `src/webview/QueryPanel.ts`, `src/db/DbClient.ts` 使用处

- [ ] **Step 1: Extension 在 `ready` 时发送 schemaContext**

```typescript
if (msg.type === 'ready') {
  const columns = await client.listColumns(...); // 当前库表聚合或按需
  panel.webview.postMessage({ type: 'schemaContext', payload: { tables, columns } });
}
```

- [ ] **Step 2: CodeMirror 补全 extension**

在 QueryWorkspace 中注册 `@codemirror/autocomplete`，source 来自 `schemaContext` store。

- [ ] **Step 3: SQL 历史**

Pinia store：`history: string[]`，每次成功 `executeQuery` push；工具栏下拉插入。

`getState/setState` 持久化 `history` + `sql`。

- [ ] **Step 4: 格式化**

方案 A（M2）：Webview 内用 `sql-formatter` 包：

```bash
npm install sql-formatter
```

工具栏 Format → 本地 `format(sql)` 更新 doc。

- [ ] **Step 5: 验证 + 提交**

```bash
npm run build:base
git commit -m "feat: add SQL completion history and format"
```

---

## Task 8: 网格分页、排序、筛选

**Files:**
- Modify: `src/webview/QueryPanel.ts`, `webview/components/DataGrid/*`, `src/db/PgClient.ts`, `src/db/MysqlClient.ts`

- [ ] **Step 1: 扩展 `executeQuery` 返回 `totalCount`**

首次查询执行 `SELECT COUNT(*) FROM (<sql>) q` 或驱动游标（注意性能，M2 可 LIMIT 子查询）。

- [ ] **Step 2: 实现 `fetchPage` 消息**

```typescript
if (msg.type === 'fetchPage') {
  const { panelId, offset, limit, sort, filter } = msg;
  const sql = rebuildSql(baseSql, { offset, limit, sort, filter });
  const result = await client.executeQuery(..., sql);
  panel.webview.postMessage({ type: 'pageResult', panelId, result });
}
```

`rebuildSql` 在 `src/db/sqlPagination.ts`：列名白名单校验。

- [ ] **Step 3: DataGrid 接 fetchPage**

Fork 的 DataGrid 分页器 → `bridge` 发 `fetchPage`；排序/筛选变更重置 offset。

- [ ] **Step 4: 测试 `sqlPagination.ts`**

```typescript
it('rejects unknown sort column', () => {
  expect(() => rebuildSql('SELECT a FROM t', { sort: { column: 'evil;--', dir: 'asc' } }, ['a']))
    .toThrow();
});
```

- [ ] **Step 5: Commit**

```bash
git commit -m "feat: add server-side grid pagination sort and filter"
```

---

## Task 9: 危险 SQL 确认

**Files:**
- Create: `src/safety/destructiveSql.ts`, `test/safety/destructiveSql.test.ts`
- Modify: `src/webview/QueryPanel.ts`, `webview/views/QueryWorkspace.vue`

- [ ] **Step 1: 写失败测试**

```typescript
import { analyzeSqlSafety } from '../../src/safety/destructiveSql';

describe('analyzeSqlSafety', () => {
  it('flags DELETE without WHERE', () => {
    expect(analyzeSqlSafety('DELETE FROM users').dangerous).toBe(true);
  });
  it('allows SELECT', () => {
    expect(analyzeSqlSafety('SELECT 1').dangerous).toBe(false);
  });
});
```

- [ ] **Step 2: 实现 `destructiveSql.ts`**

```typescript
export function analyzeSqlSafety(sql: string): { dangerous: boolean; reason?: string } {
  const trimmed = sql.trim().replace(/;+\s*$/, '');
  if (/\bdrop\b/i.test(trimmed)) return { dangerous: true, reason: 'DROP statement' };
  if (/\btruncate\b/i.test(trimmed)) return { dangerous: true, reason: 'TRUNCATE statement' };
  if (/\bdelete\b/i.test(trimmed) && !/\bwhere\b/i.test(trimmed)) {
    return { dangerous: true, reason: 'DELETE without WHERE' };
  }
  if (/\bupdate\b/i.test(trimmed) && !/\bwhere\b/i.test(trimmed)) {
    return { dangerous: true, reason: 'UPDATE without WHERE' };
  }
  return { dangerous: false };
}
```

- [ ] **Step 3: QueryPanel 确认流**

```typescript
const pendingConfirms = new Map<string, { sql: string; panelId: string }>();

async function runQuery(panelId: string, sql: string) {
  const safety = analyzeSqlSafety(sql);
  if (safety.dangerous) {
    const requestId = randomUUID();
    pendingConfirms.set(requestId, { sql, panelId });
    panel.webview.postMessage({ type: 'requestConfirm', requestId, sql, reason: safety.reason });
    return;
  }
  await executeAndReply(panelId, sql);
}

// on confirmDestructive: approved → executeAndReply
```

- [ ] **Step 4: QueryWorkspace 确认对话框**

Fork DBX 确认 modal 或 VS Code 风格 modal div；`approved` → `postMessage confirmDestructive`。

- [ ] **Step 5: Commit**

```bash
npm test -- test/safety/
git commit -m "feat: add destructive SQL confirmation flow"
```

---

## Task 10: 内联编辑

**Files:**
- Modify: `webview/components/DataGrid/*`, `src/webview/QueryPanel.ts`, `src/db/PgClient.ts`, `src/db/MysqlClient.ts`

- [ ] **Step 1: `updateCell` 消息处理**

```typescript
if (msg.type === 'updateCell') {
  const { table, pk, column, value } = msg;
  const whitelist = await client.listColumns(..., table);
  if (!whitelist.some((c) => c.name === column)) throw new Error('Invalid column');
  const sets = `"${column}" = $1`;
  const where = Object.keys(pk).map((k, i) => `"${k}" = $${i + 2}`).join(' AND ');
  const sql = `UPDATE "${table}" SET ${sets} WHERE ${where}`;
  await client.executeUpdate(..., sql, [value, ...Object.values(pk)]);
  panel.webview.postMessage({ type: 'cellUpdated', ... });
}
```

MySQL 使用 `` ` `` 标识符。

- [ ] **Step 2: DataGrid 可编辑单元格**

Fork DBX inline edit 交互；blur/Enter 触发 `updateCell`。

- [ ] **Step 3: 测试 executeUpdate mock**

- [ ] **Step 4: Commit**

```bash
git commit -m "feat: add inline cell editing with parameterized updates"
```

---

## Task 11: TableStructure 面板

**Files:**
- Create: `src/webview/TableStructurePanel.ts`, `webview/views/TableStructure.vue`, `webview/table-structure/main.ts`
- Modify: `package.base.json`, `src/extension.ts`

- [ ] **Step 1: 注册命令**

`package.base.json`：

```json
{ "command": "dbManager.showTableStructure", "title": "AT Database: Show Table Structure" }
```

菜单：`viewItem == table` 时显示。

- [ ] **Step 2: Fork TableStructure.vue**

三 Tab：Columns / Indexes / Foreign Keys；`ready` → `getTableStructure` → `structureResult`。

- [ ] **Step 3: `TableStructurePanel.open`**

类似 QueryPanel，独立 WebviewPanel。

- [ ] **Step 4: esbuild 第三入口已在 Task 1 配置**

- [ ] **Step 5: Commit**

```bash
git commit -m "feat: add DBX table structure panel"
```

---

## Task 12: M2 收尾与验收

**Files:**
- Modify: `README.md`, `NOTICE`, `package.json`, `package.base.json`

- [ ] **Step 1: 全量检查**

```bash
npm run typecheck
npm test
npm run package:base
ls -la at-database-0.2.0.vsix
```

- [ ] **Step 2: 更新 README**

- M2 scope：DBX UI、MySQL、内联编辑、危险 SQL、结构面板
- M3 preview：Redis、SSH

- [ ] **Step 3: NOTICE 补充 DBX fork 文件列表**

- [ ] **Step 4: 手工验收清单**（见 M2 设计 §11）

- [ ] **Step 5: Commit**

```bash
git add README.md NOTICE
git commit -m "docs: complete M2 milestone at-database-0.2.0"
```

---

## Spec 覆盖自检（M2）

| 规格要求 | Task |
| --- | --- |
| Vue 构建链 | 1 |
| vscode-bridge + 主题 | 2 |
| DbClient 抽象 | 3 |
| DBX ConnectionForm | 4 |
| DBX QueryWorkspace + DataGrid | 5 |
| MySQL | 6 |
| 补全 / 历史 / 格式化 | 7 |
| 分页 / 排序 / 筛选 | 8 |
| 危险 SQL | 9 |
| 内联编辑 | 10 |
| TableStructure | 11 |
| 0.2.0 打包验收 | 12 |
| VS Code 多 Panel + 8 上限 | 5 |
| Redis / SSH | 不在 M2 |

---

## 执行方式

Plan complete and saved to `docs/superpowers/plans/2026-06-23-at-database-m2-plan.md`.

**两种执行选项：**

1. **Subagent-Driven（推荐）** — 每 Task 派子 agent + 两阶段审查  
2. **Inline Execution** — 本会话按 Task 顺序执行，每 2–3 Task 检查点

你想用哪种方式开始 M2 实现？
