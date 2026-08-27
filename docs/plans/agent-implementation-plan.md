# AT Database — Agent 实现总计划

本文是 **coding agent 的入口**。不要凭 README 或记忆实现功能；按任务 ID 打开对应章节，严格按该任务的 Implementation / Files / Tests / Acceptance 执行。做完一项，把该任务 Status 改为 `done`，再开下一项。

**基线代码**：`main`（文档撰写时为 `d5cea43`）。  
**不要在 `main` 上直接改**；从 `main` 拉功能分支（命名 `cursor/<topic>-bd7f`）。

---

## 1. 开工前必读（60 秒）

1. 读本节冲突表，避免两个章节对同一文件给出互相矛盾的终态。
2. 用 `rg` 跑 [Phase 0 跳过判定表](./sections/00-phase0-performance.md#0-跳过判定先做这一步)。  
   - **≥15 项命中** → 性能已在工作树（常见于已合入 `cursor/perf-response-optimizations-bd7f`）→ **整章 Phase 0 SKIP**。  
   - 部分命中 → 只做未命中的 `TASK-P0-*`。
3. 一次只做一个 `TASK-*`。改完跑该任务列出的 `vitest` 文件，再 `npx tsc --noEmit`。
4. 面向用户的字符串必须走 i18n（extension：`src/i18n/t.ts` + `package.nls*.json`；webview：`webview/i18n/en.json` 与 `zh-cn.json` 同步）。
5. **批量元数据 SQL 禁止走 `DbClient.executeQuery`**（`ensureSelectLimit` 会截到 1000 行）。在 `PgClient`/`MysqlClient` 内直接 `session.client.query`。
6. 三份 manifest 同步改：`package.json`、`package.base.json`、`package.mcp.json`。

### 1.1 章节与文件

| 章 | 文件 | 任务前缀 | 何时做 |
|---|---|---|---|
| 0 | [sections/00-phase0-performance.md](./sections/00-phase0-performance.md) | `TASK-P0-*` | 工作树尚未含性能优化时 |
| 1 | [sections/01-postgres-schema-ddl-diff.md](./sections/01-postgres-schema-ddl-diff.md) | `TASK-PG-*` | 0.2 正确性 |
| 2 | [sections/02-redis-browser.md](./sections/02-redis-browser.md) | `TASK-RD-*` | 0.2 Redis 名实 |
| 3 | [sections/03-sql-workspace-import-export.md](./sections/03-sql-workspace-import-export.md) | `TASK-SQL-*` | 0.2 SQL/网格/导入导出 |
| 4 | [sections/04-mcp-productization.md](./sections/04-mcp-productization.md) | `TASK-MCP-*` / `TASK-PROD-*` | 0.2 MCP + 可发布 |

### 1.2 终态冲突（后章覆盖前章）

同一文件上，**编号更大的产品任务覆盖 Phase 0 的过渡实现**：

| 主题 | Phase 0（过渡） | 产品终态（以这个为准） |
|---|---|---|
| `queryGuard` | TASK-P0-09 整段包装 `atdb_limited` | TASK-SQL-01 + **TASK-SQL-04**：先拆句，再逐句包装；禁止把多语句包进一个子查询 |
| Redis CLI 危险命令 | TASK-P0-07 一律拒绝 KEYS/FLUSHALL | **TASK-RD-05**：确认后执行；SELECT/SUBSCRIBE/MULTI 仍拒绝（防污染池） |
| Redis 大 key | TASK-P0-06 首页截断 | **TASK-RD-02**：cursor/count 加载更多 |
| 导出 | TASK-P0-13 / P0-17 分页 + 先选路径 | **TASK-SQL-11**：流式 `writeStream` + 进度 + 取消 + 截断明示 |
| 导入 | TASK-P0-13 `executeUpdate` | **TASK-SQL-10**：参数化 INSERT + 进度 token |
| Schema Diff 批量 | TASK-P0-12 | **TASK-PG-11**：带 schema、禁止 executeQuery、四条批量 SQL |
| TableData 复用 / BLOB | TASK-P0-11 | 与 TASK-SQL-12 / TASK-SQL-13 合并时保留 P0-11 行为并补 requestId |
| MCP limit/timeout | TASK-P0-14 | **TASK-MCP-02/03**：再拆 `db_query`（read）与 `db_execute_query`（write） |
| 结构面板复用 | （无） | TASK-PG-12 |

实现顺序上：若 Phase 0 未合入，可先做 P0 让产品能用，再在后续任务里按上表升级，**不要在 P0 里提前做产品终态**（以免和章节步骤分叉）。若 Phase 0 已 SKIP，直接按产品终态做 SQL-04 / RD-05 等。

---

## 2. 推荐实施顺序（一次发布 0.2）

把下面当成 sprint backlog。括号内是任务 ID，打开对应章节定位全文。

### Sprint A — 地基（无 UI 也能测）

1. `TASK-P0-01` SchemaCache（若未 SKIP）
2. `TASK-P0-02` 树错误循环
3. `TASK-SQL-01` `splitSqlStatements` + `maskSqlStringsAndComments`
4. `TASK-PG-01` `listSchemas` + 元数据方法 schema 尾参

### Sprint B — PostgreSQL 名实（用户立刻能感到）

5. `TASK-PG-02` → `TASK-PG-03` 树 Schema 层 + 限定名  
6. `TASK-PG-05` → `TASK-PG-06` → `TASK-PG-07` DDL 合成接入三处  
7. `TASK-PG-08` 视图进树  
8. `TASK-PG-10` Diff 索引 modified；`TASK-PG-11` 批量 + schema；`TASK-PG-09` 保存 .sql

### Sprint C — SQL 工作区与数据

9. `TASK-SQL-04` / `TASK-SQL-05` guard + 危险 SQL  
10. `TASK-SQL-02` / `TASK-SQL-03` 选区与多结果 tab  
11. `TASK-SQL-07` NULL；`TASK-SQL-08` 列宽；`TASK-SQL-09` 页码  
12. `TASK-SQL-06` 结果导出；`TASK-SQL-10` / `TASK-SQL-11` 导入导出；`TASK-SQL-12` BLOB 占位  
13. `TASK-SQL-13` requestId + 公共 parse

### Sprint D — Redis 回归与写入

14. `TASK-RD-01` 恢复 key 面板（纯模板接线，逻辑已在）  
15. `TASK-RD-02` 集合分页；`TASK-RD-03` hash/TTL/KEEPTTL  
16. `TASK-RD-04` 集合写入 + 新建 key  
17. `TASK-RD-05` CLI 确认；`TASK-RD-06` 树截断提示

### Sprint E — MCP 与可发布

18. `TASK-MCP-01` → `TASK-MCP-02` → `TASK-MCP-03` 错误结构、只读查询、limit  
19. `TASK-MCP-05` `db_export_table`；`TASK-MCP-06` redis database/delete/expire  
20. `TASK-MCP-04` sample/explain/test；`TASK-MCP-07` Redis 慢日志；`TASK-MCP-08` README 生成  
21. `TASK-PROD-01`～`TASK-PROD-07` 元数据/CI/确认/空状态/表单/命令面板  
22. `TASK-PROD-08`～`TASK-PROD-12` i18n 与设置  
23. `TASK-PROD-13` 删死代码（`DataGrid.vue`）

### 明确推迟到 0.3（文档里已有切入点，0.2 不要做）

- `TASK-SQL-14` EXPLAIN、`TASK-SQL-15` 查询取消  
- `TASK-RD-07` JSON 视图、`TASK-RD-08` MEMORY USAGE  
- `TASK-PROD-14` SQLite、`TASK-PROD-15` 只读连接、`TASK-PROD-16` 颜色标签  
- `TASK-PG-04` 可与 B 并行，但非阻塞发布  
- `TASK-PG-12` 手测即可，勿大改 `retainContextWhenHidden`

---

## 3. 任务全表

### Phase 0 — 性能（17）

| ID | 标题 |
|---|---|
| TASK-P0-01 | SchemaCache in-flight 去重 + 负缓存 |
| TASK-P0-02 | TreeView 停止错误路径无限 `fire()` |
| TASK-P0-03 | `pg.Pool` / `mysql.createPool` + 首连去重 + 懒加载驱动 |
| TASK-P0-04 | `withTimeout` 的 `onTimeout` |
| TASK-P0-05 | 去掉自动 COUNT；行数硬上限 |
| TASK-P0-06 | Redis 大 key 有界读取 |
| TASK-P0-07 | CLI 危险命令黑名单（终态见 RD-05） |
| TASK-P0-08 | Pub/Sub 微批 |
| TASK-P0-09 | queryGuard 包装 LIMIT（终态见 SQL-04） |
| TASK-P0-10 | QueryPanel 一条 SQL 拉全库列 |
| TASK-P0-11 | TableData 面板复用 + COUNT 缓存 + BLOB 占位 |
| TASK-P0-12 | SchemaDiff 批量元数据（终态见 PG-11） |
| TASK-P0-13 | 导出分页 / 导入 executeUpdate（终态见 SQL-10/11） |
| TASK-P0-14 | MCP `limit` + 超时（终态见 MCP-03） |
| TASK-P0-15 | 网格 shallowRef / 防抖 / rAF |
| TASK-P0-16 | ESM splitting + SqlConsole 懒加载 + `formatDialect` |
| TASK-P0-17 | 导出先选路径；MCP 延迟启动 |

### PostgreSQL（12）

| ID | 标题 |
|---|---|
| TASK-PG-01 | `listSchemas` + schema 尾参 |
| TASK-PG-02 | 树 Database→Schema→Table |
| TASK-PG-03 | `"schema"."table"` 限定名全链路 |
| TASK-PG-04 | 补全按 schema |
| TASK-PG-05 | 列类型/注释/tableDetails |
| TASK-PG-06 | CREATE TABLE 纯函数合成器 |
| TASK-PG-07 | DDL 接到结构面板 / dump / Diff |
| TASK-PG-08 | 视图进树 |
| TASK-PG-09 | Diff 保存 `.sql` |
| TASK-PG-10 | 索引 modified → DROP+CREATE |
| TASK-PG-11 | Diff schema + 批量 information_schema |
| TASK-PG-12 | TableStructurePanel 复用 |

### Redis（8）

| ID | 标题 |
|---|---|
| TASK-RD-01 | 恢复 key 面板 UI（0.1.1 回归） |
| TASK-RD-02 | 集合分页加载更多 |
| TASK-RD-03 | hash HDEL、SET KEEPTTL、TTL=0、PERSIST |
| TASK-RD-04 | list/set/zset/stream 写入 + 新建 Key |
| TASK-RD-05 | CLI 确认 + 禁止污染池 |
| TASK-RD-06 | 树 1 万 key 截断提示 |
| TASK-RD-07 | JSON 视图（0.3） |
| TASK-RD-08 | MEMORY USAGE（0.3） |

### SQL 工作区 / 网格 / 导入导出（15）

| ID | 标题 |
|---|---|
| TASK-SQL-01 | `splitSqlStatements` |
| TASK-SQL-02 | 执行选区 |
| TASK-SQL-03 | 多语句 + 多结果 tab |
| TASK-SQL-04 | queryGuard 逐句 LIMIT |
| TASK-SQL-05 | destructiveSql 剥字面量 + ALTER DROP |
| TASK-SQL-06 | 结果 CSV/JSON 导出 |
| TASK-SQL-07 | NULL vs 空串 |
| TASK-SQL-08 | 列宽拖拽 |
| TASK-SQL-09 | 页码跳转 |
| TASK-SQL-10 | 参数化导入 + 进度取消 |
| TASK-SQL-11 | 流式导出 + 截断明示 |
| TASK-SQL-12 | 二进制列 length 占位 |
| TASK-SQL-13 | requestId + 面板公共模块 |
| TASK-SQL-14 | EXPLAIN（0.3） |
| TASK-SQL-15 | 查询取消（0.3） |

### MCP（8）+ 产品化（16）

| ID | 标题 |
|---|---|
| TASK-MCP-01 | `{code, message, hint}` |
| TASK-MCP-02 | `db_query` read vs `db_execute_query` write |
| TASK-MCP-03 | `args.limit` + withTimeout |
| TASK-MCP-04 | sample / explain / test_connection |
| TASK-MCP-05 | `db_export_table` |
| TASK-MCP-06 | redis `database` + delete/expire |
| TASK-MCP-07 | 慢查询支持 Redis |
| TASK-MCP-08 | README 由 catalog 生成 |
| TASK-PROD-01 | publisher / CHANGELOG / NOTICE / vsce |
| TASK-PROD-02 | GitHub Actions |
| TASK-PROD-03 | 删除连接确认 |
| TASK-PROD-04 | viewsWelcome |
| TASK-PROD-05 | 连接表单校验 i18n |
| TASK-PROD-06 | 测试连接超时可取消 |
| TASK-PROD-07 | 隐藏上下文命令 |
| TASK-PROD-08～10 | Redis/SqlConsole i18n + CI 扫 key |
| TASK-PROD-11 | PG cancel 布尔值；digestNotice |
| TASK-PROD-12 | `atDatabase.*` 设置 |
| TASK-PROD-13 | 删 DataGrid.vue |
| TASK-PROD-14～16 | SQLite / 只读 / 颜色（0.3） |

---

## 4. Agent 执行协议

对任意 `TASK-X-nn`：

```
1. 打开对应章节，搜索任务 ID。
2. 执行 Skip-if：命中则把 Status 改为 skipped，停止。
3. 确认 Depends-on 的任务已是 done/skipped。
4. 只改 Files 列出的路径；不要顺手重构 Out of scope。
5. 按 Implementation 编号逐步改；伪代码/SQL 草案以文档为准。
6. 补 Tests 列出的用例，运行指定 vitest 文件至全绿。
7. npx tsc --noEmit。
8. 勾选 Acceptance；把任务 Status 改为 done。
9. git commit（一条任务一次 commit，message 用 feat/fix/perf + 任务 ID）。
```

提示词示例（给后续 agent）：

> 只实现 `docs/plans/agent-implementation-plan.md` 第 2 节当前未完成的第一项。打开该 TASK 的章节全文，严格按 Implementation 做，不要扩大范围。不要改 main。

---

## 5. 背景（为何是这些任务）

这是 0.1.x **初始产品**：后端服务往往比 UI/文档完整。审查结论（不必再分析一遍）：

- README / 0.1.1 发布说明有多处名实不符：PG 无 DDL、非 public schema 失明、Redis 面板 key 树回归、MCP 工具名与 catalog 不一致。
- 性能问题已单独拆成 Phase 0；另一分支 `cursor/perf-response-optimizations-bd7f` 可能已落地，用跳过表判断。
- 0.2 目标是「可发布 + 宣传功能在 PG/Redis/SQL/MCP 上可用」，不是新驱动或 ER 图。

详细证据与行号在各章 Current 小节，不要复制到业务 PR 里。
