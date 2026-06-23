# AT Database 设计规格

> 状态：已评审（Grill Me 2026-06-23）  
> 仓库：`~/项目/At-db`  
> 关联参考：`~/项目/At-Terminal`（VSIX 打包与 Webview 模式）  
> 上游参考：[t8y2/dbx](https://github.com/t8y2/dbx)（Vue UI 组件 fork 来源，Apache-2.0）

---

## 1. 摘要

**AT Database** 是 AT 系列中的独立 VS Code 扩展，面向开发者的**日常查库工具**。用户在 IDE 内管理数据库连接、浏览 Schema、编写 SQL、查看/编辑结果，并对 Redis 使用专用 key 浏览器。

- **不是** DBX 桌面版的完整复刻。
- **是** 在 VS Code / Cursor / Kiro 中可安装的 `at-database.vsix`，视觉跟随 IDE 主题，交互对标 DBX 精简版。
- **后端** 使用 Node.js 逐步实现；**前端** fork DBX Vue 组件并替换 Tauri 通信层。
- **MCP / Agent** 第一期不做，架构预留第二期 `at-database-mcp` 变体。

**第一期验收标准：** 打出 `at-database.vsix`，在 Cursor 中稳定自用一周。

---

## 2. 产品决策（Grill Me 结论）

| 维度 | 决策 |
| --- | --- |
| 产品定位 | 开发者日常查库工具 |
| 与 AT Terminal | 独立扩展，活动栏并列，不合并、不运行时依赖 |
| 目标 IDE | VS Code、Cursor、Kiro（兼容 VSIX 即可） |
| 数据库（第一期） | PostgreSQL、MySQL、Redis |
| UI 布局 | 混合式：TreeView + Webview |
| 视觉风格 | 跟随 IDE 主题（`--vscode-*` CSS 变量） |
| 前端代码来源 | Fork DBX `apps/desktop` Vue 组件，Tauri → `postMessage` |
| 后端 | Node.js（`pg`、`mysql2`、`ioredis`），逐步扩展 |
| SSH 隧道 | 第一期必须；at-database 独立实现（`ssh2`，可参考 AT Terminal） |
| 多连接 | 多连接并存；每个查询 Tab 绑定一个连接 |
| 写安全 | 危险 SQL（DELETE/DROP/TRUNCATE 等）弹窗确认；内联编辑直接提交 |
| 连接管理 | 基础表单（含 SSH 字段、测试连接、保存） |
| MCP | 第二期；第一期仅预留接口与目录结构 |
| 时间 | 无硬 deadline |
| 仓库 | `~/项目/At-db` |

### 2.1 第一期功能清单

| 模块 | 范围 |
| --- | --- |
| 连接管理 | 基础表单、SecretStorage 存密码、测试连接、SSH 隧道配置 |
| TreeView | 连接 → 库/DB → 表；Redis 连接 → key 树（pattern 搜索） |
| SQL 编辑器 | CodeMirror 6：高亮、metadata 补全、历史、格式化、多 Tab |
| 结果网格 | 虚拟滚动、排序、筛选、分页、内联编辑 |
| Schema 面板 | 表结构详情、列、索引、外键；无 ER 图 |
| Redis UI | key 浏览、pattern 搜索、value 展示与编辑、TTL 编辑 |
| 打包 | `at-database.vsix`（第一期仅 base 变体） |

### 2.2 明确不做（第一期）

- AI 写 SQL / AI 助手
- ER 图
- Schema diff
- 数据迁移 / 数据对比
- DBeaver / Navicat 连接导入
- 独立 stdio MCP server（第二期）

---

## 3. 架构

### 3.1 总体结构

```
┌─ VS Code Extension Host (Node/TS) ─────────────────────────────┐
│  extension.ts                                                   │
│  ├── config/          连接配置、SecretStorage、持久化            │
│  ├── tree/            ConnectionsTreeProvider、Schema 懒加载   │
│  ├── ssh/             SSH 隧道（ssh2，独立实现）               │
│  ├── db/              PG / MySQL / Redis 驱动与查询执行        │
│  ├── webview/         Panel 生命周期、HTML、消息路由           │
│  ├── safety/          危险 SQL 检测与确认                      │
│  └── mcp/             [预留] Bridge、server.ts（第二期）       │
└───────────────────────────┬────────────────────────────────────┘
                            │ postMessage (JSON)
┌───────────────────────────▼────────────────────────────────────┐
│  Webview (Vue 3, fork 自 DBX)                                   │
│  ├── adapters/vscode-bridge.ts                                  │
│  ├── views/QueryWorkspace.vue    SQL 编辑器 + 结果网格          │
│  ├── views/RedisBrowser.vue      Redis 专用面板                 │
│  ├── views/ConnectionForm.vue    连接表单                       │
│  ├── views/TableStructure.vue    Schema 详情                      │
│  └── theme/ide-variables.css     --vscode-* 主题映射            │
└────────────────────────────────────────────────────────────────┘
```

### 3.2 与 AT Terminal 的关系

| 项 | 策略 |
| --- | --- |
| 扩展 ID | 独立：`at-database`（不与 `at-terminal` 共享 publisher 下的同一包） |
| 活动栏 | 新建 `dbManager` container，图标与命名遵循 AT 系列视觉规范 |
| 代码复用 | **参考** AT Terminal 的 `esbuild.config.mjs`、`package-variant.mjs`、`renderWebviewHtml`、TreeView 模式；**不** npm 依赖 at-terminal |
| SSH | 可参考 `At-Terminal/src/ssh/*` 实现思路，在 At-db 内独立维护 |
| MCP 安装命令 | 第二期仿 `AT Terminal: Install MCP Config` |

### 3.3 与 DBX 的关系

| 可 fork | 需重写 |
| --- | --- |
| Vue 组件结构与模板 | 全部 `@tauri-apps/*` 调用 |
| CodeMirror 6 SQL 配置 | Pinia store 中与 Tauri 耦合的部分 |
| 虚拟滚动网格逻辑 | 主题：Tailwind 硬编码色 → `--vscode-*` |
| Redis 浏览器交互 | 连接配置数据源（改为 Extension globalState） |
| — | 后端（Rust `dbx-core` 不直接使用） |

**许可证：** DBX 为 Apache-2.0；fork 的 Vue 文件保留版权声明，在 `NOTICE` 中注明来源。

---

## 4. UI 设计

### 4.1 布局（混合式）

```
活动栏 [AT Database]
│
├─ 侧边栏 TreeView「Connections」
│    ├─ 🟢 prod-pg
│    │    ├─ public
│    │    │    ├─ users
│    │    │    └─ orders
│    │    └─ ...
│    ├─ 🟢 local-mysql
│    └─ 🟢 cache-redis
│         └─ keys (pattern: *)
│
└─ 编辑区（WebviewPanel Tab）
     ├─ Query: prod-pg          ← SQL 编辑器 + 结果网格
     ├─ Query: local-mysql
     └─ Redis: cache-redis      ← Redis 专用 Webview
```

**交互规则：**

- 双击表 → 打开/聚焦该连接的 Query Tab，预填 `SELECT * FROM ... LIMIT 100`。
- 右键表 →「查看结构」→ 侧边或 Webview 内打开 `TableStructure` 面板。
- 新建查询 → 命令 `AT Database: New Query`，选择已保存连接。
- 每个 Query Tab 顶部显示绑定的 `connectionId`；不可在 Tab 内切换连接（避免状态混乱）。

### 4.2 主题策略

Webview 内**禁止**使用 DBX 固定 dark 色板作为主色。统一通过 CSS 变量映射：

```css
:root {
  --atdb-bg: var(--vscode-editor-background);
  --atdb-fg: var(--vscode-editor-foreground);
  --atdb-border: var(--vscode-panel-border);
  --atdb-list-hover: var(--vscode-list-hoverBackground);
  --atdb-input-bg: var(--vscode-input-background);
  --atdb-button-bg: var(--vscode-button-background);
}
```

监听 `vscode.env` 主题变化（通过 Extension 向 Webview `postMessage` `{ type: 'themeChanged' }`）刷新 CodeMirror 主题。

**Fork 后第一轮专项工作：** 建立 `theme/ide-variables.css` 与组件级 class 替换清单，在 port DBX 组件前完成。

### 4.3 Webview 安全

沿用 AT Terminal 模式（`At-Terminal/src/webview/html.ts`）：

- CSP：`default-src 'none'`；`script-src` 带 nonce；`style-src` 允许 `unsafe-inline`。
- `localResourceRoots`: `[extensionUri]`。
- 所有资源通过 `webview.asWebviewUri` 加载。
- `postMessage` 仅传 JSON 可序列化数据。

---

## 5. 数据与状态

### 5.1 连接配置模型

```typescript
interface ConnectionConfig {
  id: string;
  label: string;
  driver: 'postgresql' | 'mysql' | 'redis';
  host: string;
  port: number;
  database?: string;        // PG/MySQL；Redis 可选 db index
  username?: string;
  ssl?: boolean;
  ssh?: {
    enabled: boolean;
    host: string;
    port: number;
    username: string;
    auth: 'password' | 'privateKey';
    // password / privateKeyPath 存 SecretStorage，此处不存明文
  };
  color?: string;           // 第一期可选，UI 标记用
}
```

- **持久化：** `connectionId → ConnectionConfig` 存 `globalState`；密码/私钥 passphrase 存 `SecretStorage`。
- **内存：** `ConnectionPool` 按 `connectionId` 缓存客户端；断开/扩展 deactivate 时释放。

### 5.2 查询 Tab 状态

```typescript
interface QueryTabState {
  tabId: string;
  connectionId: string;
  sql: string;
  history: string[];
  result?: GridResult;
  pagination: { offset: number; limit: number };
}
```

Tab 状态由 Extension 持有；Webview 通过 `getState` / `setState`（`acquireVsCodeApi().getState()`）做崩溃恢复。

### 5.3 Schema 懒加载

TreeView 采用三级懒加载，避免一次拉全库：

1. `listDatabases(connectionId)`
2. `listTables(connectionId, database, schema?)`
3. `listColumns(connectionId, table)` — 用于 TreeView 展开或结构面板

Schema 元数据在 Extension 内短期缓存（TTL 60s，连接级失效）。

---

## 6. 后端（Node.js）设计

### 6.1 驱动与依赖

| 驱动 | npm 包 | 第一期能力 |
| --- | --- | --- |
| PostgreSQL | `pg` | 连接、查询、元数据、内联 UPDATE |
| MySQL | `mysql2` | 同上 |
| Redis | `ioredis` | key 扫描、GET/SET、TTL、类型展示 |
| SSH | `ssh2` | Local port forward → 数据库连 localhost 隧道口 |

### 6.2 查询执行流程

```
Webview: executeQuery { connectionId, sql, tabId }
    → Extension: safety.check(sql) 
        → 若危险且未确认 → postMessage confirmDestructive
    → Extension: db.execute(connectionId, sql)
    → Extension: postMessage queryResult { columns, rows, rowCount, truncated }
```

- 默认 `LIMIT` 保护：无 LIMIT 的 SELECT 自动追加 `LIMIT 1000`（可配置）。
- 大结果集：服务端分页；网格虚拟滚动只渲染当前页。
- 超时：默认 30s，可 per-query 覆盖。

### 6.3 SSH 隧道

```
用户配置 ssh.enabled
    → Extension 建立 ssh2 forwardOut
    → 本地随机端口 → 远程 DB host:port
    → pg/mysql/ioredis 连接 127.0.0.1:localPort
```

- 每个 `connectionId` 最多一条隧道；重连时复用或重建。
- 隧道失败时 TreeView 节点显示错误状态，查询 Tab 禁用执行。

### 6.4 Redis 专用 API

| 操作 | 说明 |
| --- | --- |
| `scanKeys(pattern, cursor)` | SCAN 分页，禁止 `KEYS *` 在生产默认路径 |
| `getKey(key)` | 按类型返回 string/hash/list/set/zset/stream 结构 |
| `setKey(key, value, ttl?)` | 写 value |
| `deleteKey(key)` | 需确认（复用危险操作流） |
| `setTtl(key, seconds)` | TTL 编辑 |

Redis 使用独立 Webview 路由，不走 SQL 编辑器。

---

## 7. 消息协议（Webview ↔ Extension）

### 7.1 Webview → Extension

| type | payload | 说明 |
| --- | --- | --- |
| `ready` | `{ panelId }` | Webview 就绪 |
| `executeQuery` | `{ connectionId, sql, tabId }` | 执行 SQL |
| `confirmDestructive` | `{ requestId, approved }` | 危险 SQL 用户确认 |
| `updateCell` | `{ connectionId, table, pk, column, value }` | 内联编辑 |
| `fetchPage` | `{ tabId, offset, limit, sort?, filter? }` | 网格翻页 |
| `redisScan` | `{ connectionId, pattern, cursor }` | Redis key 扫描 |
| `redisGet` / `redisSet` / `redisSetTtl` | ... | Redis 操作 |
| `saveConnection` | `{ config }` | 保存连接 |
| `testConnection` | `{ config }` | 测试连接 |

### 7.2 Extension → Webview

| type | payload | 说明 |
| --- | --- | --- |
| `queryResult` | `{ tabId, columns, rows, ... }` | 查询结果 |
| `queryError` | `{ tabId, message }` | 错误 |
| `requestConfirm` | `{ requestId, sql, reason }` | 危险操作确认 |
| `schemaContext` | `{ tables, columns }` | 编辑器自动补全 |
| `themeChanged` | `{}` | 主题变更 |
| `connectionTestResult` | `{ ok, message }` | 测试连接结果 |

---

## 8. 错误处理

| 场景 | 行为 |
| --- | --- |
| 连接失败 | TreeView 节点标红；通知 + 结构化的 `connectionTestResult` |
| 查询超时 | 返回 partial + timeout 标记；不冻结 Webview |
| SSH 断开 | 自动重试 1 次；失败则标记连接断开，提示重连 |
| Webview 崩溃 | `retainContextWhenHidden: true` 仅用于 Query Tab；连接表单可 false |
| 内联编辑冲突 | 乐观锁：带 `rowVersion` 或 PK 条件 UPDATE；失败提示刷新 |
| Redis 大 key | value 超过 256KB 截断展示，提示「过大」 |

---

## 9. 打包与工程

### 9.1 目录结构（目标）

```
At-db/
├── docs/
│   └── superpowers/
│       ├── specs/          # 本文档
│       └── plans/          # 实现计划（下一步）
├── media/                  # 图标、活动栏 SVG
├── src/
│   ├── extension.ts
│   ├── buildFlags.ts       # __AT_DATABASE_MCP_ENABLED__
│   ├── config/
│   ├── tree/
│   ├── ssh/
│   ├── db/
│   ├── safety/
│   ├── webview/
│   └── mcp/                # 预留
├── webview/                # Vue 3 源码（fork DBX）
│   ├── adapters/
│   ├── components/
│   ├── views/
│   └── theme/
├── test/
├── esbuild.config.mjs
├── package.json
├── package.base.json       # 第一期仅此
├── package.mcp.json        # 预留
├── scripts/package-variant.mjs
├── .vscodeignore
├── NOTICE                  # DBX Apache-2.0 归属
└── README.md
```

### 9.2 构建命令（对齐 AT Terminal）

```bash
npm install
npm run typecheck
npm test
npm run package:base    # → at-database-<version>.vsix
```

第二期增加 `package:mcp`。

### 9.3 `package.base.json` 要点

```json
{
  "name": "at-database",
  "displayName": "AT Database",
  "publisher": "local",
  "engines": { "vscode": "^1.85.0" },
  "main": "./dist/extension.js",
  "activationEvents": [
    "onView:dbManager.connections"
  ],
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
    }
  }
}
```

---

## 10. 里程碑

无硬 deadline，按三个可交付里程碑推进。每个里程碑结束都应能打出可安装的 VSIX。

### M1 — 能用的 VSIX（PostgreSQL 主路径）

- [ ] 扩展脚手架、esbuild、package-variant
- [ ] 连接表单 Webview + SecretStorage
- [ ] TreeView：连接 + PG 库表懒加载
- [ ] Query Webview：CodeMirror + 执行 + **只读**网格
- [ ] `pg` 驱动 + 基础 `SELECT`
- [ ] IDE 主题 CSS 变量基线

**出口标准：** Cursor 中连接 PG、浏览表、执行 SELECT、看结果。

### M2 — 日常 SQL 主力

- [ ] MySQL 驱动与元数据
- [ ] 编辑器：metadata 补全、历史、格式化、多 Tab
- [ ] 网格：排序、筛选、分页、**内联编辑**
- [ ] Schema 结构面板（列、索引、外键）
- [ ] 危险 SQL 确认
- [ ] 多连接 + 每 Tab 绑定连接

**出口标准：** PG + MySQL 日常查改数据可替代现有 GUI 客户端。

### M3 — 完整第一期

- [ ] Redis 全量 UI（key 树、pattern、value、TTL）
- [ ] SSH 隧道（ssh2 独立实现）
- [ ] 稳定性：断线重连、超时、错误恢复
- [ ] 自用一周问题清零

**出口标准：** 满足本文档 §2 第一期功能清单与验收标准。

### 第二期（不在本 spec 实现范围，仅预留）

- [ ] `package.mcp.json` + stdio MCP server
- [ ] `languageModelTools` 或 Bridge 回连扩展
- [ ] `AT Database: Install MCP Config`

---

## 11. 测试策略

| 层级 | 内容 |
| --- | --- |
| 单元测试 | `safety/` 危险 SQL 检测、`config/` 序列化、路径工具 |
| 集成测试 | `db/` 对 testcontainers 或 mock driver 的查询与元数据 |
| Webview | 消息协议 schema 测试；网格/编辑器纯函数测试 |
| 手工 | Cursor 安装 VSIX 全链路；SSH 隧道连内网 PG |

不追求第一期 E2E 自动化全覆盖；M3 前补齐核心路径集成测试。

---

## 12. 风险与对策

| 风险 | 对策 |
| --- | --- |
| Fork DBX Vue 与 IDE 主题冲突 | M1 前完成 `ide-variables.css`；port 组件前先做 1 个示范页 |
| Scope 膨胀 | 严格遵循 §2.2；新功能先进 backlog |
| Webview 内存 | 限制同时打开 Query Tab 数量（默认 8）；大结果强制分页 |
| VSIX 体积 | 仅打包必要依赖；Redis/PG/MySQL 纯 JS 驱动 |
| SSH + 三库驱动复杂度高 | M3 再做 SSH；M1/M2 先直连本地库验证 UI |

---

## 13. Spec 自检

- [x] 无 TBD / 占位章节
- [x] 架构与 Grill Me 决策一致
- [x] 范围限定为单项目第一期；MCP 明确为第二期
- [x] 「基础连接表单」与「SSH 第一期」已用 §5.1 字段模型澄清
- [x] 「Fork DBX」与「跟随 IDE 主题」的张力在 §4.2、§12 已说明

---

## 14. 下一步

用户评审本文档后，使用 **writing-plans** 技能生成实现计划：

`docs/superpowers/plans/2026-06-23-at-database-m1-plan.md`（建议从 M1 开始）
