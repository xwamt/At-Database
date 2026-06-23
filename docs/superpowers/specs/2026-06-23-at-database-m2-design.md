# AT Database M2 设计规格

> 状态：已评审（Brainstorming 2026-06-23，用户批准）  
> 仓库：`~/项目/At-db`  
> 上游规格：`docs/superpowers/specs/2026-06-23-at-database-design.md`  
> M1 基线：`docs/superpowers/plans/2026-06-23-at-database-m1-plan.md`（已交付 `0.1.0`）  
> DBX 参考：[t8y2/dbx](https://github.com/t8y2/dbx) `apps/desktop/src`（Apache-2.0，选择性 Fork）

---

## 1. 摘要

**M2 目标：** 在 M1 可安装 VSIX 基础上，交付 **`at-database-0.2.0.vsix`**，实现 **PG + MySQL 日常查改**，Webview **视觉与交互对齐 DBX 精简版**（选择性 Fork Vue 组件），并跟随 IDE 主题。

**范围决策（用户确认）：**

| 维度 | 决策 |
| --- | --- |
| 里程碑范围 | **全量 M2** — 单里程碑内同时完成 DBX UI + 原设计文档 M2 全部功能 |
| DBX 集成 | **选择性 Fork** — 独立组件 + `vscode-bridge`，不 Fork `App.vue` 整壳 |
| 查询 Tab | **VS Code 原生多 Panel** — 每查询一个 `WebviewPanel`，Extension 绑定 `connectionId` |
| 实施顺序 | **垂直切片** — 每阶段可打出可安装 VSIX |

**出口标准：** PG + MySQL 日常查改可替代独立 GUI 客户端；连接表单、查询工作区、结果网格具备 DBX 风格；危险 SQL 有确认流。

---

## 2. 功能范围

### 2.1 纳入 M2

| 模块 | 能力 |
| --- | --- |
| **DBX UI** | Fork `ConnectionForm`、`QueryWorkspace`、`DataGrid`、`TableStructure`；`ide-variables.css`；`vscode-bridge` |
| **MySQL** | `mysql2` 驱动、连接表单、TreeView 懒加载、查询执行 |
| **编辑器** | Schema 元数据补全、SQL 历史（Panel 级）、格式化 |
| **结果网格** | 列排序、筛选、服务端分页、内联编辑（PK 条件 UPDATE） |
| **结构面板** | 列、索引、外键（右键表 → 查看结构） |
| **安全** | 危险 SQL（DELETE/DROP/TRUNCATE/无 WHERE UPDATE 等）确认流 |
| **多连接** | 多 Panel 并存；每 Panel 固定 `connectionId`；默认最多 8 个 Query Panel |
| **主题** | Webview 监听 `themeChanged`，跟随 `--vscode-*` |

### 2.2 明确不做（M3 或更晚）

- Redis UI 与 `ioredis`
- SSH 隧道（`ssh2`）
- 断线自动重连、高级错误恢复
- MCP 变体 / `package.mcp.json`
- ER 图、Schema diff、AI 写 SQL、数据迁移
- DBX 中文 i18n（M2 仅 `en`；zh 可 M3 补）

---

## 3. 架构

### 3.1 Extension Host（扩展 M1）

```
src/
├── extension.ts              # Panel 注册表、命令、主题广播
├── config/
│   ├── schema.ts             # driver: postgresql | mysql
│   └── ConnectionManager.ts  # 不变接口，schema 扩展
├── db/
│   ├── types.ts
│   ├── DbClient.ts           # 统一接口
│   ├── PgClient.ts           # 实现 DbClient
│   ├── MysqlClient.ts        # 实现 DbClient
│   └── queryGuard.ts
├── safety/
│   └── destructiveSql.ts     # 检测 + requestId
├── tree/
│   ├── ConnectionsTreeProvider.ts  # 按 driver 分发
│   └── TreeItems.ts
└── webview/
    ├── html.ts
    ├── ConnectionFormPanel.ts
    ├── QueryPanel.ts
    ├── TableStructurePanel.ts   # 新增
    └── panelRegistry.ts         # panelId → connectionId
```

### 3.2 Webview（Vue 3，选择性 Fork DBX）

```
webview/
├── adapters/
│   └── vscode-bridge.ts      # 替代 @tauri-apps/*
├── theme/
│   └── ide-variables.css     # --vscode-* 映射 + DBX class 替换
├── i18n/
│   └── en.json               # M2 仅英文
├── stores/                   # 瘦身 Pinia，数据源走 bridge
├── composables/              # fork 自 DBX，去 Tauri
├── components/               # DataGrid、SqlEditor 等
├── views/
│   ├── ConnectionForm.vue
│   ├── QueryWorkspace.vue
│   └── TableStructure.vue
├── connection-form/
│   ├── main.ts               # createApp 入口
│   └── index.html            # 或由 Extension html.ts 注入
├── query-workspace/
│   └── main.ts
└── table-structure/
    └── main.ts
```

### 3.3 构建

- **Extension：** 现有 `esbuild.config.mjs`（CJS，`external: vscode, pg, mysql2`）
- **Webview：** 每个入口 `main.ts` → `dist/webview/<name>.js`（IIFE），使用 `esbuild-plugin-vue` 或 Vite 子构建输出至 `dist/webview/`
- **打包：** `package-variant.mjs` 的 `RUNTIME_DEPENDENCIES` 扩展为 `['pg', 'mysql2']`；版本 `0.2.0`

---

## 4. DBX 选择性 Fork

### 4.1 Fork 清单

| DBX 来源 (`apps/desktop/src`) | AT-db 目标 | 必改项 |
| --- | --- | --- |
| Connection 相关组件 / 表单视图 | `views/ConnectionForm.vue` | Tauri → bridge；Tailwind → `ide-variables` |
| QueryWorkspace / SqlEditor | `views/QueryWorkspace.vue` | 去掉多连接 Tab 栏（VS Code Panel 承担） |
| DataGrid 及子组件 | `components/DataGrid/*` | 分页/排序消息走 `fetchPage` |
| TableStructure 相关 | `views/TableStructure.vue` | 只读展示 |
| `composables/useSql*` 等 | `composables/` | 去掉 `invoke` |
| `stores/*` | `stores/` | 状态源改 Extension 回传 |
| `styles/*` | 合并入 `theme/ide-variables.css` | 禁止硬编码 dark 色板 |
| `App.vue` | **不 fork** | — |
| `i18n/*` | `i18n/en.json` 子集 | M2 仅 en |

### 4.2 `vscode-bridge.ts` 契约

```typescript
export interface BridgeRequest {
  type: string;
  requestId?: string;
  payload?: unknown;
}

export const bridge = {
  post<T>(type: string, payload?: unknown): Promise<T>;
  on(type: string, handler: (msg: unknown) => void): () => void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
};
```

- 所有原 `invoke('...')` / `listen('...')` 替换为 `bridge.post` / `bridge.on`
- Extension 侧对需响应的消息带 `requestId` 回传

### 4.3 主题策略

- Webview 内主色一律 `var(--atdb-*)`，映射 `--vscode-*`（延续 M1 `ide-variables` 基线并扩展 DBX 组件 class）
- Extension 在 `onDidChangeActiveColorTheme` 时向所有活跃 Panel `postMessage({ type: 'themeChanged' })`
- CodeMirror 主题随 `themeChanged` 重建或切换 extension theme

---

## 5. 数据模型

### 5.1 连接配置（扩展 M1）

```typescript
interface ConnectionConfig {
  id: string;
  label: string;
  driver: 'postgresql' | 'mysql';
  host: string;
  port: number;
  database: string;
  username: string;
  ssl?: boolean;
  color?: string;           // 可选，TreeView 标记
}
```

- 密码仍存 `SecretStorage`；M2 不含 SSH 字段（M3 再加）

### 5.2 Panel 注册表

```typescript
interface QueryPanelState {
  panelId: string;
  connectionId: string;
  sql: string;
  history: string[];
}
```

- Extension：`Map<string, QueryPanelState>`（key = `panelId`）
- Webview：`acquireVsCodeApi().getState/setState` 做崩溃恢复
- 新建 Panel 时检查数量 ≤ 8

### 5.3 查询结果（扩展 M1）

```typescript
interface QueryResult {
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
  rowCount: number;
  totalCount?: number;      // 分页用
  truncated: boolean;
}
```

### 5.4 表结构

```typescript
interface TableStructure {
  columns: { name: string; dataType: string; nullable: boolean; defaultValue?: string }[];
  indexes: { name: string; columns: string[]; unique: boolean }[];
  foreignKeys: { name: string; columns: string[]; referencedTable: string; referencedColumns: string[] }[];
}
```

---

## 6. 后端行为

### 6.1 `DbClient` 接口

| 方法 | 说明 |
| --- | --- |
| `testConnection` | 连通性 |
| `executeQuery` | SELECT；经 `queryGuard` + `safety` |
| `executeUpdate` | 参数化 UPDATE（内联编辑） |
| `listDatabases` | PG: `pg_database`；MySQL: `SHOW DATABASES` |
| `listTables` | `information_schema` |
| `listColumns` | 补全与结构面板 |
| `getTableStructure` | 列 + 索引 + 外键 |

### 6.2 危险 SQL（`safety/destructiveSql.ts`）

**检测（满足任一即危险）：**

- `DROP`, `TRUNCATE`, `ALTER`（不区分大小写，词边界）
- `DELETE` 且无 `WHERE`
- `UPDATE` 且无 `WHERE`
- 可选：多语句 `;` 分隔的第二句起一律危险

**流程：**

```
executeQuery → analyze(sql) → safe? → execute
                            → danger? → requestConfirm { requestId, sql, reason }
Webview 确认 → confirmDestructive { requestId, approved: true } → execute
```

### 6.3 分页与网格

- 首次 `executeQuery`：应用 `ensureSelectLimit`；返回 `totalCount`（`COUNT(*)` 子查询或驱动支持）
- `fetchPage { panelId, offset, limit, sort?, filter? }`：Extension 重写 SQL 或缓存上次查询上下文
- 排序/筛选：M2 服务端实现（列名白名单来自 `columns`）

### 6.4 内联编辑

```
updateCell { connectionId, table, pk: Record<string, unknown>, column, value }
→ 参数化 UPDATE "table" SET column = $1 WHERE pk_col = $2 ...
→ 成功 postMessage cellUpdated；失败 postMessage cellError
```

- 列名、表名来自 schema 元数据白名单，禁止客户端任意标识符

---

## 7. 消息协议（M2 完整）

### 7.1 Webview → Extension

| type | payload | 说明 |
| --- | --- | --- |
| `ready` | `{ panelId }` | Webview 就绪 |
| `submit` / `testConnection` | ConnectionForm 载荷 | 同 M1，经 bridge |
| `executeQuery` | `{ panelId, sql }` | 执行 SQL |
| `confirmDestructive` | `{ requestId, approved }` | 危险 SQL 确认 |
| `fetchPage` | `{ panelId, offset, limit, sort?, filter? }` | 分页 |
| `updateCell` | `{ connectionId, table, pk, column, value }` | 内联编辑 |
| `getTableStructure` | `{ connectionId, database, table }` | 结构面板 |
| `formatSql` | `{ panelId, sql }` | 格式化 |

### 7.2 Extension → Webview

| type | payload | 说明 |
| --- | --- | --- |
| `testResult` | `{ ok, message }` | 连接测试 |
| `queryResult` | `{ panelId, result }` | 查询结果 |
| `queryError` | `{ panelId, message }` | 错误 |
| `requestConfirm` | `{ requestId, sql, reason }` | 危险操作 |
| `schemaContext` | `{ tables, columns }` | 补全 |
| `themeChanged` | `{}` | 主题变更 |
| `pageResult` | `{ panelId, result }` | 分页 |
| `structureResult` | `{ structure }` | 表结构 |
| `formatResult` | `{ panelId, sql }` | 格式化结果 |
| `cellUpdated` / `cellError` | — | 内联编辑结果 |

---

## 8. UI 与交互

### 8.1 连接表单（DBX `ConnectionForm`）

- 驱动下拉：`PostgreSQL` / `MySQL`（M2 仅二者）
- 分组：General / SSL；不含 SSH（灰显或隐藏）
- Test Connection / Save；错误 inline 展示

### 8.2 查询工作区（DBX `QueryWorkspace`）

- **无** DBX 式顶栏多 Tab（由 VS Code Panel 承担）
- 工具栏：Run、Format、History 下拉
- CodeMirror 6：SQL 高亮、补全、`Mod-Enter` 执行
- 下方 DataGrid：排序、筛选、分页、可编辑单元格

### 8.3 结构面板

- 命令：`dbManager.showTableStructure`（TreeView 表右键）
- 独立 `WebviewPanel`：`Table: conn / db / table`
- 三 Tab：Columns / Indexes / Foreign Keys

### 8.4 Panel 标题与限制

- Query：`Query: ${connection.label}`
- 同连接可开多个 Panel（不同 SQL）
- 超过 8 个 Query Panel：`showWarningMessage` 提示关闭旧 Tab

---

## 9. 测试策略

| 层级 | 内容 |
| --- | --- |
| 单元 | `destructiveSql.ts` 各模式；`schema` mysql；`queryGuard` |
| 单元 | `panelRegistry` 数量限制；`bridge` requestId 配对（mock） |
| 集成 | `MysqlClient` mock driver 或 testcontainers（可选 CI） |
| Webview | 排序/筛选纯函数；格式化快照 |
| 手工 | PG+MySQL 全链路；危险 SQL；内联编辑；主题切换；8 Panel 限制 |

---

## 10. 风险与对策

| 风险 | 对策 |
| --- | --- |
| DBX Pinia/Tauri 耦合 | 选择性 fork；逐 store 替换；bridge 单点适配 |
| Tailwind 与 IDE 主题冲突 | Task 0 完成 class 替换清单；禁止新硬编码色 |
| VSIX 体积 | 按 entry 分包；生产 minify webview |
| SQL 注入（内联编辑） | 参数化 + 标识符白名单 |
| 全量 M2 周期长 | 垂直切片；每 Task 结束可 `package:base` |
| mysql2 原生依赖 | `package-variant` 打包时含运行时 dep；文档注明平台 |

---

## 11. 里程碑验收清单

- [ ] `at-database-0.2.0.vsix` 可安装
- [ ] 连接表单为 DBX 风格（PG + MySQL）
- [ ] 查询区 DBX 风格网格（非 HTML `<table>`）
- [ ] PG + MySQL：连接、树、SELECT、内联 UPDATE
- [ ] 补全 / 历史 / 格式化可用
- [ ] 排序 / 筛选 / 分页可用
- [ ] 表结构面板可用
- [ ] DELETE/DROP 等触发确认
- [ ] 主题切换 Webview 跟随
- [ ] 最多 8 个 Query Panel 限制生效

---

## 12. Spec 自检

- [x] 无 TBD / 占位章节
- [x] 与用户批准的 Brainstorming 决策一致（全量 M2、选择性 Fork、VS Code 多 Panel）
- [x] 与总设计文档 M2 §10 对齐并显式纳入 DBX UI
- [x] M3 边界清晰（Redis、SSH、稳定性）
- [x] 消息协议与内联编辑安全策略已写明

---

## 13. 下一步

使用 **writing-plans** 生成：

`docs/superpowers/plans/2026-06-23-at-database-m2-plan.md`

执行方式推荐 **subagent-driven-development**（垂直切片，Task 间两阶段审查）。
