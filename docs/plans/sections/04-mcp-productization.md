# 04 · MCP 工具补全与产品化(MCP & Productization)

> **执行方式**:本节任务写给编码 Agent,自上而下逐个执行。每个任务完成后运行「验证」小节列出的命令,全部通过再进入下一个任务。
>
> **基线**:所有「现状」描述基于 `main`(commit `d5cea43`)。动手前先确认工作树内该文件与描述一致;若已被前序任务修改,以工作树为准。
>
> **测试命令**:`npm run typecheck` 与 `npm test`(Vitest,测试位于 `test/`)。
>
> **任务前缀**:`TASK-MCP-xx` 为 MCP Bridge 工具面,`TASK-PROD-xx` 为扩展产品化面。两组内部各自存在依赖(在任务头部标注),两组之间除显式标注外可并行。

---

## 0. 现状事实速览(基于 main)

实现任何任务前先了解这些既有事实,避免重复排查:

| 事实 | 位置 |
|---|---|
| MCP 工具目录共 **12 个工具**,是 Bridge 对外契约的唯一定义处 | `src/mcp/toolCatalog.ts` |
| 工具分发逻辑在 `executeTool()` 的 `switch`,错误只有裸 `Error.message`,无 code/hint | `src/mcp/BridgeServer.ts` L165–312 |
| `/invoke` 的 catch 只回传 `{ error: { message } }` | `src/mcp/BridgeServer.ts` L144–155 |
| HTTP 层有 `requestTimeout = 30_000`,但数据库调用本身没有超时包装 | `src/mcp/BridgeServer.ts` L26–28、L356 |
| `withTimeout(promise, ms, message)` 工具函数已存在 | `src/db/withTimeout.ts` |
| `ensureSelectLimit(sql, limit = 1000)` 只识别 `SELECT` 前缀;检测到已有 `LIMIT` 则不再追加(幂等) | `src/db/queryGuard.ts` |
| `PgClient.executeQuery` / `MysqlClient.executeQuery` 内部已调用 `ensureSelectLimit(sql)`(默认 1000) | `src/db/PgClient.ts` L36、`src/db/MysqlClient.ts` L30 |
| `db_execute_query` 的 catalog schema 声明了 `limit` 参数(描述写 default 100),但 BridgeServer 完全没读它 | `src/mcp/toolCatalog.ts` L101–104 vs `BridgeServer.ts` L227–239 |
| `ConnectionService.withRedis(connectionId, fn, overrides?)` 已支持 `overrides.database` 切换 DB index | `src/db/ConnectionService.ts` L117–131 |
| `RedisClient` 已有 `deleteKey`、`setTtl`(EXPIRE)、`getSlowLogs`、`resetSlowLogs`、`getClientList`、`testConnection` | `src/db/RedisClient.ts` |
| `SlowQueryService.getDiagnostics` 签名只接受 `'postgresql' | 'mysql'`;BridgeServer 对 redis 连接会强转 driver 后走 PG 分支直接报错 | `src/db/diagnostics/SlowQueryService.ts` L40–48、`BridgeServer.ts` L286–291 |
| `DataExportService` 已有 `exportTableToCsv` / `exportTableToSqlDump`,extension.ts 已实例化但**未**传入 BridgeServer | `src/db/export/DataExportService.ts`、`src/extension.ts` L96、L486–498 |
| README 的 MCP 工具表列了 8 个工具名,其中 4 个与 catalog 不一致、1 个(`db_export_table`)根本未实现 | `README.md` L66–75 |
| `publisher` 为 `"local"`,无 `repository` 字段;三份 manifest(`package.json` / `package.base.json` / `package.mcp.json`)各自维护 contributes | `package.json` L7 |
| 无 `CHANGELOG.md`、无 `.github/`(无 CI)、`@vscode/vsce` 不在 devDependencies(打包脚本靠猜路径,包括兄弟目录 `at-jumpserver-series`) | `scripts/package-variant.mjs` L149–161 |
| 打包 stage 只复制 README/LICENSE,**不含 NOTICE**(NOTICE 声明了 DBX Apache-2.0 归属,法律上必须随制品分发) | `scripts/package-variant.mjs` L113–125、`NOTICE` |
| `dbManager.deleteConnection` 无确认直接删除 | `src/extension.ts` L145–154 |
| contributes 无 `viewsWelcome`、无 `configuration`、无 `menus.commandPalette`(15 个命令全部暴露在命令面板) | `package.json` L20–188 |
| 连接表单只有 HTML `required` 属性,但按钮是 `type="button"`,原生校验不会触发;测试连接无超时、无取消,`testing` 状态可能永久卡住 | `webview/views/ConnectionForm.vue`、`src/webview/ConnectionFormPanel.ts` L160–216 |
| Webview i18n:`webview/i18n/en.json` 与 `zh-cn.json` key 数一致,但 `RedisBrowser.vue` 大量调用 `t('英文原文')`(原文当 key),依赖 `src/i18n/t.ts` 中的 "Direct phrase fallbacks" 区块兜底 | `webview/views/RedisBrowser.vue` L826–1214、`src/i18n/t.ts` L411–530 |
| `SqlConsole.vue` L51–82 的补全 `detail`/`info` 是硬编码中文;`VisualFilterBuilder.vue` L31–40 的 `tip` 含硬编码中文「值」 | 见各文件 |
| PG cancel:`SELECT pg_cancel_backend(...) AS result` 执行后不检查返回的布尔值,失败静默 | `src/db/diagnostics/SlowQueryService.ts` L57–68 |
| `digestNotice` 为服务层硬编码英文句子,未走 `t()` | `SlowQueryService.ts` L131、L208 |
| `webview/components/DataGrid/DataGrid.vue` 无任何 import(死代码);`src/db/redisKeyTree.ts` 与 `webview/utils/redisKeyTree.ts` 字节级相同(双实现) | `diff` 验证为 IDENTICAL |
| 面板层超时硬编码 `30_000` | `src/webview/QueryPanel.ts` L173–177、L251–255;`TableDataPanel.ts` L64–66 |

---

# A 部分:MCP 工具(TASK-MCP-01 ~ TASK-MCP-08)

> 目标态工具全集共 **19 个**,见文末附录 A 的汇总表与全量 inputSchema。
> 依赖顺序:MCP-01(错误结构)→ MCP-02(读写拆分)→ MCP-03(limit/timeout)→ MCP-04/05/06/07(新工具,内部无依赖可并行)→ MCP-08(README 生成,必须最后做)。

## TASK-MCP-01 · 统一工具错误结构 `{code, message, hint}`

**依赖**:无(其余 MCP 任务都建立在本任务之上)。

**现状**:`executeTool` 抛裸 `Error`,`/invoke` 的 catch(`BridgeServer.ts` L144–155)回传 `{ ok:false, error:{ message } }`。`Connection not found: xxx` 在 5 处 case 里重复出现,且不告诉 Agent 有哪些可用连接。

**变更文件**:
- 新建 `src/mcp/errors.ts`
- `src/mcp/BridgeServer.ts`
- 新建/扩展 `test/mcp/errors.test.ts`、`test/mcp/BridgeServer.test.ts`

**实现步骤**:

1. 新建 `src/mcp/errors.ts`:

```ts
export type McpErrorCode =
  | 'UNKNOWN_TOOL'
  | 'INVALID_ARGUMENT'
  | 'CONNECTION_NOT_FOUND'
  | 'UNSUPPORTED_DRIVER'
  | 'READ_ONLY_REJECTED'
  | 'TIMEOUT'
  | 'EXECUTION_ERROR';

export class McpToolError extends Error {
  constructor(
    readonly code: McpErrorCode,
    message: string,
    readonly hint?: string
  ) {
    super(message);
    this.name = 'McpToolError';
  }
}

export function toErrorPayload(err: unknown): { code: McpErrorCode; message: string; hint?: string } {
  if (err instanceof McpToolError) {
    return { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) };
  }
  return { code: 'EXECUTION_ERROR', message: err instanceof Error ? err.message : String(err) };
}
```

2. 在 `BridgeServer.ts` 顶部增加辅助函数(供所有 case 复用,替换 5 处重复的 `Connection not found` 判断):

```ts
async function requireConnection(
  services: BridgeServices,
  connId: string
): Promise<ConnectionConfig> {
  const connection = await services.connectionManager.getConnection(connId);
  if (connection) return connection;
  const all = await services.connectionManager.listConnections();
  const listing = all.map((c) => `${c.id} (${c.label}, ${c.driver})`).join('; ') || '(none configured)';
  throw new McpToolError(
    'CONNECTION_NOT_FOUND',
    `Connection not found: ${connId}`,
    `Available connections: ${listing}. Call db_list_connections for details.`
  );
}
```

   注意 `ConnectionConfig` 需要从 `../config/schema` 引入类型(现在 BridgeServer 未 import)。
3. `executeTool` 中所有 `if (!connection) throw new Error(...)` 改为 `const connection = await requireConnection(services, connId)`;`default` 分支抛 `new McpToolError('UNKNOWN_TOOL', \`Unknown tool: ${tool}\`, 'Call GET /tools for the catalog.')`。
4. `/invoke` 的 catch(L144–155)改为 `error: toErrorPayload(err)`。HTTP 状态保持 200(现状即如此,不破坏 Hub 协议)。
5. 后续任务新增的参数校验一律抛 `McpToolError('INVALID_ARGUMENT', ...)`,driver 不匹配抛 `UNSUPPORTED_DRIVER`。

**验证**:
- `test/mcp/BridgeServer.test.ts` 新增用例:调用不存在的 connectionId,断言 `error.code === 'CONNECTION_NOT_FOUND'` 且 `error.hint` 包含已配置连接的 id 与 label;调用未知工具名断言 `UNKNOWN_TOOL`。
- `npm run typecheck && npm test` 通过。

---

## TASK-MCP-02 · 拆分 `db_query`(read)与 `db_execute_query`(write),默认只读

**依赖**:TASK-MCP-01。

**现状**:只有一个 `db_execute_query`(catalog L81–108,risk `write`),任何 SQL 直接透传执行,没有只读校验,Agent 想「看一眼数据」也必须用 write 级工具。

**变更文件**:
- `src/db/queryGuard.ts`
- `src/mcp/toolCatalog.ts`
- `src/mcp/BridgeServer.ts`
- `package.json` / `package.base.json` / `package.mcp.json`(contributes.configuration,新增 `atDatabase.mcp.allowWrite`;若 TASK-PROD-12 已完成则只补条目)
- `src/extension.ts`
- `test/db/queryGuard.test.ts`、`test/mcp/*`

**实现步骤**:

1. `src/db/queryGuard.ts` 新增只读判定(剥掉前导空白与 `--` / `/* */` 注释后匹配首关键字):

```ts
const READ_ONLY_PREFIXES = /^(select|with|explain|show)\b/i;

export function isReadOnlyStatement(sql: string): boolean {
  const stripped = sql
    .replace(/^\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/)*/g, '')
    .trimStart();
  return READ_ONLY_PREFIXES.test(stripped);
}
```

   注意:`WITH ... INSERT/UPDATE/DELETE` 的 data-modifying CTE 在 PostgreSQL 合法。第一版按用户要求以前缀白名单放行 `WITH`,并在 `db_query` 的 description 中声明 server 端仍以连接账号权限为最终防线;如需更严可在函数内额外拒绝 `\b(insert|update|delete|merge)\b` 出现在 `with` 语句体内的情况(写成独立小函数便于测试)。
2. `toolCatalog.ts`:
   - 新增 `db_query`(risk `read`),schema 见下。
   - `db_execute_query` 保留(risk `write`),description 改为明确「用于 INSERT/UPDATE/DELETE/DDL;SELECT 请用 db_query;需要用户在设置 `atDatabase.mcp.allowWrite` 中放行」。
3. `BridgeServices` 接口(`BridgeServer.ts` L30–37)增加 `isWriteAllowed: () => boolean;`。`src/extension.ts` L486–498 构造 services 时传入:

```ts
isWriteAllowed: () =>
  vscode.workspace.getConfiguration('atDatabase').get<boolean>('mcp.allowWrite', false)
```

4. `executeTool` 中:
   - 新增 `case 'db_query'`:逻辑同现有 `db_execute_query`,但先 `if (!isReadOnlyStatement(sql)) throw new McpToolError('READ_ONLY_REJECTED', 'db_query only accepts SELECT / WITH / EXPLAIN / SHOW statements.', 'Use db_execute_query for write statements (requires atDatabase.mcp.allowWrite = true).')`。
   - 现有 `case 'db_execute_query'`:入口处 `if (!services.isWriteAllowed()) throw new McpToolError('READ_ONLY_REJECTED', 'Write queries are disabled by default.', 'Set "atDatabase.mcp.allowWrite": true in VS Code settings, or use db_query for read-only statements.')`。
5. 三份 manifest 增加配置项(说明文案进 `package.nls*.json`):

```json
"configuration": {
  "title": "AT Database",
  "properties": {
    "atDatabase.mcp.allowWrite": {
      "type": "boolean",
      "default": false,
      "description": "%atDatabase.config.mcpAllowWrite%"
    }
  }
}
```

**inputSchema 草案 — `db_query`**:

```json
{
  "type": "object",
  "properties": {
    "connectionId": { "type": "string", "description": "The unique ID or label of the connection" },
    "database": { "type": "string", "description": "Target database name (default: connection's configured database)" },
    "sql": { "type": "string", "description": "Read-only SQL statement. Only SELECT / WITH / EXPLAIN / SHOW are accepted." },
    "limit": { "type": "number", "minimum": 1, "maximum": 10000, "description": "Maximum rows to return (default: 100)" }
  },
  "required": ["connectionId", "sql"],
  "additionalProperties": false
}
```

**inputSchema 草案 — `db_execute_query`(修订版)**:

```json
{
  "type": "object",
  "properties": {
    "connectionId": { "type": "string", "description": "The unique ID or label of the connection" },
    "database": { "type": "string", "description": "Target database name" },
    "sql": { "type": "string", "description": "SQL statement to execute. Write statements require the atDatabase.mcp.allowWrite setting." },
    "limit": { "type": "number", "minimum": 1, "maximum": 10000, "description": "Maximum rows to return for statements that yield rows (default: 100)" }
  },
  "required": ["connectionId", "sql"],
  "additionalProperties": false
}
```

**验证**:
- `test/db/queryGuard.test.ts`:`isReadOnlyStatement` 对 `select`/`WITH x AS (...)`/`EXPLAIN`/`SHOW TABLES`/前导注释+SELECT 返回 true;对 `INSERT`/`UPDATE`/`DROP`/`TRUNCATE` 返回 false。
- BridgeServer 测试:`db_query` 传 `DELETE FROM t` 得 `READ_ONLY_REJECTED`;`db_execute_query` 在 `isWriteAllowed: () => false` 时得 `READ_ONLY_REJECTED`,`=> true` 时正常执行(mock services)。
- `test/mcp/toolCatalog.test.ts` 的工具名单断言补 `db_query`。

---

## TASK-MCP-03 · `ensureSelectLimit` 接入 `args.limit`;所有工具执行包 `withTimeout` 30s

**依赖**:TASK-MCP-01、TASK-MCP-02。

**现状**:catalog 声明的 `limit` 参数是死参数;行数上限实际由 Pg/Mysql client 内部的 `ensureSelectLimit(sql)`(默认 1000)决定,与 catalog 描述的「default: 100」不符。HTTP 层 30s 超时只会掐断 socket,Agent 收不到结构化错误。

**变更文件**:`src/mcp/BridgeServer.ts`、`src/db/queryGuard.ts`(可选:default 常量导出)、`test/mcp/BridgeServer.test.ts`。

**实现步骤**:

1. `BridgeServer.ts` 新增常量与辅助:

```ts
const MCP_TOOL_TIMEOUT_MS = 30_000;
const MCP_DEFAULT_ROW_LIMIT = 100;
const MCP_MAX_ROW_LIMIT = 10_000;

function clampLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return MCP_DEFAULT_ROW_LIMIT;
  return Math.min(Math.floor(n), MCP_MAX_ROW_LIMIT);
}
```

2. `db_query` / `db_execute_query`(以及后续 `db_sample_rows`)在调用 client 前预先注入 LIMIT:`const safeSql = ensureSelectLimit(sql, clampLimit(args.limit));`。因为 `ensureSelectLimit` 幂等(已含 `LIMIT` 不重复追加),client 内部的第二次调用不会覆盖(`queryGuard.ts` L8–10)。**不需要**改 `DbClient.executeQuery` 签名。
   - 顺带把 `ensureSelectLimit` 的 SELECT-only 判定扩为同时匹配 `WITH` 前缀(`/^(select|with)\b/i`),否则 `db_query` 放行的 CTE 查询不会被限流;`EXPLAIN`/`SHOW` 语法不接受 LIMIT,保持不注入。
3. `/invoke` 处理(L134–143)把执行包进超时:

```ts
const result = await withTimeout(
  executeTool(dependencies.services, name, args),
  MCP_TOOL_TIMEOUT_MS,
  `Tool ${name} timed out after ${MCP_TOOL_TIMEOUT_MS / 1000}s`
);
```

   `withTimeout` 从 `../db/withTimeout` 引入。超时错误在 catch 中识别(可让 `withTimeout` 的 message 以约定前缀开头,或在此处包一层转成 `McpToolError('TIMEOUT', ..., 'Narrow the query or add a LIMIT clause.')`)。推荐做法:catch 里 `if (err instanceof Error && err.message.startsWith('Tool ')) → TIMEOUT`;更干净的做法是给 `withTimeout` 传入一个 `new McpToolError('TIMEOUT', ...)` 工厂——但那要求改 `withTimeout` 签名,影响既有 3 个调用点,不做。
4. 注意:`withTimeout` 不会真正取消底层查询(见 `withTimeout.ts` 实现,只是 race)。在 `db_query`/`db_execute_query` 的 hint 里如实说明「query keeps running server-side; use db_get_slow_queries + kill to stop it」。

**验证**:BridgeServer 测试注入一个 `executeQuery` 永不 resolve 的 mock client,断言 `/invoke` 在超时后返回 `error.code === 'TIMEOUT'`(vitest 用 `vi.useFakeTimers()` 推进)。再断言传 `limit: 5` 时 mock 收到的 SQL 以 `LIMIT 5` 结尾、传 `limit: 999999` 被钳到 `LIMIT 10000`。

---

## TASK-MCP-04 · 新工具 `db_sample_rows`、`db_explain_query`、`db_test_connection`

**依赖**:TASK-MCP-01(错误结构)、TASK-MCP-03(clampLimit)。

**变更文件**:`src/mcp/toolCatalog.ts`、`src/mcp/BridgeServer.ts`、`test/mcp/*`。

**实现步骤**:

1. **`db_sample_rows`**(risk `read`):`requireConnection` → `quoteIdentifier(driver, table)`(从 `../db/sqlIdentifiers` 引入,extension.ts L34 已有同款用法)→ `withSql(connection.id, (opt) => client.executeQuery(opt, \`SELECT * FROM ${quoted} LIMIT ${n}\`), { database })`。`n = clampLimit(args.limit)`,但本工具默认 10、上限 100(单独 clamp,不复用 100/10000 那组常量)。driver 为 redis 时抛 `UNSUPPORTED_DRIVER`。
2. **`db_explain_query`**(risk `read`):
   - 先 `isReadOnlyStatement(sql)` 校验,否则 `READ_ONLY_REJECTED`(EXPLAIN ANALYZE 会真实执行语句,绝不能对写语句放行)。
   - PostgreSQL:`analyze === true` → `EXPLAIN (ANALYZE, BUFFERS) ${sql}`,否则 `EXPLAIN ${sql}`。
   - MySQL:`EXPLAIN ${sql}`(`analyze` 参数忽略并在返回里注明 `analyzeIgnored: true`,或对 MySQL 8.0.18+ 用 `EXPLAIN ANALYZE`——第一版取忽略,行为可预测)。
   - 返回 `{ plan: rows }`,rows 即 `executeQuery` 的行数组。
3. **`db_test_connection`**(risk `read`):`requireConnection` 后按 driver 分发:redis → `connectionService.withRedis(id, (opt) => redisClient.testConnection(opt))`;sql → `connectionService.withSql(id, (opt) => createDbClient(driver).testConnection(opt))`。整体包 `withTimeout(…, 10_000, ...)`。返回 `{ ok: true, driver, latencyMs }`(`Date.now()` 差值)。失败走统一错误结构,不需要特殊处理。

**inputSchema 草案 — `db_sample_rows`**:

```json
{
  "type": "object",
  "properties": {
    "connectionId": { "type": "string", "description": "The unique ID or label of the connection" },
    "database": { "type": "string", "description": "The database name" },
    "table": { "type": "string", "description": "The table name" },
    "limit": { "type": "number", "minimum": 1, "maximum": 100, "description": "Number of sample rows (default: 10)" }
  },
  "required": ["connectionId", "database", "table"],
  "additionalProperties": false
}
```

**inputSchema 草案 — `db_explain_query`**:

```json
{
  "type": "object",
  "properties": {
    "connectionId": { "type": "string", "description": "The unique ID or label of the connection" },
    "database": { "type": "string", "description": "Target database name" },
    "sql": { "type": "string", "description": "Read-only statement to explain (SELECT / WITH only)" },
    "analyze": { "type": "boolean", "description": "PostgreSQL only: run EXPLAIN (ANALYZE, BUFFERS). The statement is actually executed. Default: false" }
  },
  "required": ["connectionId", "sql"],
  "additionalProperties": false
}
```

**inputSchema 草案 — `db_test_connection`**:

```json
{
  "type": "object",
  "properties": {
    "connectionId": { "type": "string", "description": "The unique ID or label of the connection" }
  },
  "required": ["connectionId"],
  "additionalProperties": false
}
```

**验证**:三个工具各写一条 happy-path 与一条错误路径(redis 连接调 `db_sample_rows` → `UNSUPPORTED_DRIVER`;`db_explain_query` 传 `DELETE` → `READ_ONLY_REJECTED`)。`toolCatalog.test.ts` 名单断言更新。

---

## TASK-MCP-05 · 实现 `db_export_table`(接 `DataExportService`)

**依赖**:TASK-MCP-01。

**现状**:README L75 宣称此工具存在,catalog 中没有。`DataExportService` 完整可用(CSV 走 RFC 4180 转义,SQL dump 支持 DDL+批量 INSERT,内建 50 000 行上限),`extension.ts` L96 已实例化,但 `BridgeServices`(`BridgeServer.ts` L30–37)未包含它。

**变更文件**:`src/mcp/toolCatalog.ts`、`src/mcp/BridgeServer.ts`、`src/extension.ts`、`test/mcp/BridgeServer.test.ts`。

**实现步骤**:

1. `BridgeServices` 增加 `dataExportService: DataExportService;`(type import)。`extension.ts` L488–495 的 services 字面量加 `dataExportService: exportService`。BridgeServer 测试里的 services fixture 同步补 mock。
2. `executeTool` 新增 case:

```ts
case 'db_export_table': {
  const connection = await requireConnection(services, String(args.connectionId ?? ''));
  if (connection.driver === 'redis') {
    throw new McpToolError('UNSUPPORTED_DRIVER', 'db_export_table only supports SQL connections.');
  }
  const database = String(args.database ?? connection.database ?? '');
  const table = String(args.table ?? '');
  const format = args.format === 'sql' ? 'sql' : 'csv';
  const content = format === 'csv'
    ? await services.dataExportService.exportTableToCsv(connection.id, connection.driver, database, table)
    : await services.dataExportService.exportTableToSqlDump(connection.id, connection.driver, database, table, {
        includeDdl: args.includeDdl !== false,
        includeData: args.includeData !== false
      });
  const MAX_CHARS = 512 * 1024;
  const truncated = content.length > MAX_CHARS;
  return { format, truncated, content: truncated ? content.slice(0, MAX_CHARS) : content };
}
```

   截断是必须的:50 000 行 CSV 可能数十 MB,远超 `BRIDGE_MAX_BODY_BYTES` 语境下合理的响应体量。
3. catalog 新增条目(risk `read`;导出不改库)。

**inputSchema 草案 — `db_export_table`**:

```json
{
  "type": "object",
  "properties": {
    "connectionId": { "type": "string", "description": "The unique ID or label of the connection" },
    "database": { "type": "string", "description": "The database name" },
    "table": { "type": "string", "description": "The table name" },
    "format": { "type": "string", "enum": ["csv", "sql"], "description": "Export format (default: csv)" },
    "includeDdl": { "type": "boolean", "description": "SQL format only: include CREATE TABLE DDL (default: true)" },
    "includeData": { "type": "boolean", "description": "SQL format only: include INSERT statements (default: true)" }
  },
  "required": ["connectionId", "database", "table"],
  "additionalProperties": false
}
```

**验证**:mock `dataExportService`,断言 csv/sql 两种 format 的分发与参数透传;构造超过 512 KB 的返回断言 `truncated: true`;redis 连接断言 `UNSUPPORTED_DRIVER`。

---

## TASK-MCP-06 · 所有 `db_redis_*` 增加 `database` 参数;新增 `db_redis_delete`、`db_redis_expire`

**依赖**:TASK-MCP-01。

**现状**:5 个 redis 工具(scan/get/set/xadd/publish)只能操作连接配置里的默认 DB index。`withRedis` 的 `overrides.database` 早已支持切库(`ConnectionService.ts` L117–131),UI 的多 DB 标签页就是靠它,MCP 侧只是没接。删除 key 与设置 TTL 在 `RedisClient` 有现成方法(`deleteKey` L194、`setTtl` L185)但没有暴露为工具。

**变更文件**:`src/mcp/toolCatalog.ts`、`src/mcp/BridgeServer.ts`、`src/db/RedisClient.ts`(两个方法的返回值增强)、`test/db/RedisClient.test.ts`、`test/mcp/*`。

**实现步骤**:

1. BridgeServer 增加辅助:

```ts
function redisDbOverride(args: Record<string, unknown>): { database: string } | undefined {
  const raw = args.database;
  if (raw === undefined || raw === null || raw === '') return undefined;
  const index = Number(raw);
  if (!Number.isInteger(index) || index < 0) {
    throw new McpToolError('INVALID_ARGUMENT', `Invalid Redis database index: ${String(raw)}`, 'Pass a non-negative integer, e.g. 0.');
  }
  return { database: String(index) };
}
```

2. 5 个既有 case(L241–284)的 `withRedis(connId, fn)` 全部改为 `withRedis(connId, fn, redisDbOverride(args))`。catalog 中 5 个工具的 schema 各加 `database` 属性(草案见附录 A;`db_redis_publish` 也加,但 description 注明 Pub/Sub 频道在 Redis 中不按 DB 隔离,该参数仅决定连接会话的 SELECT)。
3. `RedisClient.deleteKey` 返回值改为 `Promise<number>`(`return await session.client.del(key);`),`setTtl` 改为 `Promise<boolean>`(`return (await session.client.expire(key, seconds)) === 1;`)。两处现有调用方(RedisBrowserPanel 等)不读返回值,类型收紧无破坏——用 `rg -n 'deleteKey\(|setTtl\(' src webview` 确认后再改。
4. 新 case:

```ts
case 'db_redis_delete': {
  const key = String(args.key ?? '');
  const deleted = await connectionService.withRedis(
    String(args.connectionId ?? ''), (opt) => redisClient.deleteKey(opt, key), redisDbOverride(args));
  return { deleted };  // number: 0 或 1
}

case 'db_redis_expire': {
  const key = String(args.key ?? '');
  const seconds = Number(args.seconds);
  if (!Number.isInteger(seconds) || seconds < 1) {
    throw new McpToolError('INVALID_ARGUMENT', 'seconds must be a positive integer.');
  }
  const applied = await connectionService.withRedis(
    String(args.connectionId ?? ''), (opt) => redisClient.setTtl(opt, key, seconds), redisDbOverride(args));
  return { applied };  // false = key 不存在
}
```

**inputSchema 草案 — `db_redis_delete`**(risk `write`):

```json
{
  "type": "object",
  "properties": {
    "connectionId": { "type": "string", "description": "The unique ID or label of the Redis connection" },
    "key": { "type": "string", "description": "The Redis key to delete" },
    "database": { "type": "string", "pattern": "^[0-9]+$", "description": "Redis DB index (default: connection's configured index)" }
  },
  "required": ["connectionId", "key"],
  "additionalProperties": false
}
```

**inputSchema 草案 — `db_redis_expire`**(risk `write`):

```json
{
  "type": "object",
  "properties": {
    "connectionId": { "type": "string", "description": "The unique ID or label of the Redis connection" },
    "key": { "type": "string", "description": "The Redis key name" },
    "seconds": { "type": "number", "minimum": 1, "description": "TTL in seconds (EXPIRE)" },
    "database": { "type": "string", "pattern": "^[0-9]+$", "description": "Redis DB index (default: connection's configured index)" }
  },
  "required": ["connectionId", "key", "seconds"],
  "additionalProperties": false
}
```

既有 5 个 redis 工具追加的公共属性(以 `db_redis_get` 为例,其余同型):

```json
"database": { "type": "string", "pattern": "^[0-9]+$", "description": "Redis DB index (default: connection's configured index)" }
```

**验证**:mock `connectionService.withRedis` 断言第三参 overrides 正确传递(`database: '3'`;缺省时 `undefined`;`database: 'abc'` → `INVALID_ARGUMENT`)。`RedisClient.test.ts` 用 ioredis mock 断言 `deleteKey` / `setTtl` 返回值。

---

## TASK-MCP-07 · `db_get_slow_queries` 支持 Redis

**依赖**:TASK-MCP-01。

**现状**:`BridgeServer.ts` L286–291 把 `connection.driver` 强转成 `'postgresql' | 'mysql'` 传给 `SlowQueryService.getDiagnostics`;对 redis 连接会落进 `getPgDiagnostics` 分支,对 Redis 会话执行 `pg_stat_activity` SQL,直接失败且报错信息误导。而 `RedisClient` 已有 `getSlowLogs(options, count = 100)` 与 `getClientList(options)`(L319、L369),UI 的 Slow Log 标签页正在用。

**变更文件**:`src/mcp/BridgeServer.ts`、`src/mcp/toolCatalog.ts`、`test/mcp/BridgeServer.test.ts`。

**实现步骤**:

1. `case 'db_get_slow_queries'` 改为按 driver 分发:

```ts
case 'db_get_slow_queries': {
  const connection = await requireConnection(services, String(args.connectionId ?? ''));
  if (connection.driver === 'redis') {
    const count = clampSlowlogCount(args.count);  // 默认 100,上限 128(SLOWLOG 默认容量)
    return await connectionService.withRedis(connection.id, async (opt) => ({
      driver: 'redis',
      slowLogs: await redisClient.getSlowLogs(opt, count),
      clients: await redisClient.getClientList(opt)
    }));
  }
  return await slowQueryService.getDiagnostics(connection.id, connection.driver);
}
```

   `connection.driver` 经 discriminated union 收窄后已是 `'postgresql' | 'mysql'`,原来的 `as` 强转删除。
2. catalog 更新 description(「MySQL/PostgreSQL 返回 processlist + digest;Redis 返回 SLOWLOG + CLIENT LIST」),schema 加可选 `count`。

**inputSchema 草案 — `db_get_slow_queries`(修订版)**:

```json
{
  "type": "object",
  "properties": {
    "connectionId": { "type": "string", "description": "The unique ID or label of the connection" },
    "count": { "type": "number", "minimum": 1, "maximum": 128, "description": "Redis only: number of SLOWLOG entries to fetch (default: 100)" }
  },
  "required": ["connectionId"],
  "additionalProperties": false
}
```

**验证**:redis 连接调用返回体含 `driver: 'redis'`、`slowLogs`、`clients` 三键;pg/mysql 路径行为与现状一致(既有测试不破)。

---

## TASK-MCP-08 · README 工具表与 catalog 对齐(以 `toolCatalog.ts` 为单一事实源 + 生成脚本)

**依赖**:TASK-MCP-02 ~ 07 全部完成(表要反映最终工具集)。

**现状**:README L66–75 的 8 行工具表是手写的,与 catalog(main 上 12 个工具)错位严重。**现名 vs 错名对照表**:

| README 中的名字(错) | catalog 实际名(main) | 说明 |
|---|---|---|
| `db_list_connections` | `db_list_connections` | 一致 |
| `db_list_tables` | `db_list_tables` | 一致 |
| `db_get_table_schema` | `db_get_table_structure` | **名称错误** |
| `db_execute_sql`(标 `exec`) | `db_execute_query`(risk `write`) | **名称、风险等级都错** |
| `db_redis_command`(标 `exec`) | 不存在 | 实际是 5 个独立工具:`db_redis_scan` / `db_redis_get` / `db_redis_set` / `db_redis_xadd` / `db_redis_publish` |
| `db_get_slow_queries` | `db_get_slow_queries` | 一致 |
| `db_schema_diff` | `db_compare_schemas` | **名称错误** |
| `db_export_table` | 不存在(TASK-MCP-05 实现) | README 宣称了未实现的功能 |
| (README 缺失) | `db_list_databases` | 漏列 |

另外 README L96「8 项 AI Agent 数据库工具」的计数也是错的。

**变更文件**:新建 `scripts/generate-mcp-docs.mjs`、`README.md`(插标记)、`package.json`(scripts)、新建 `test/mcp/readmeCatalog.test.ts`(或并入 CI 检查)。

**实现步骤**:

1. README 的工具表两端插入标记注释,标记之间的内容一律由脚本生成、禁止手改:

```markdown
<!-- MCP-TOOLS-BEGIN (generated by scripts/generate-mcp-docs.mjs — do not edit) -->
| MCP 工具名 | 风险等级 | 工具描述 |
|---|:---:|---|
...
<!-- MCP-TOOLS-END -->
```

2. `scripts/generate-mcp-docs.mjs`:用项目已有的 `esbuild`(devDependency)把 `src/mcp/toolCatalog.ts` bundle 成临时 ESM(`format: 'esm'`,external `@at-series/mcp-hub` 仅 type import 会被抹掉),`await import()` 拿到 `AT_DATABASE_TOOL_CATALOG`,渲染 `| \`name\` | \`risk\` | description |` 行,替换 README 标记区间;同时把「N 项 AI Agent 数据库工具」中的 N 替换为 `catalog.length`(给该句也加一对行内标记,如 `<!-- MCP-TOOL-COUNT -->12<!-- /MCP-TOOL-COUNT -->`)。
3. 支持 `--check` 模式:生成结果与 README 现内容不一致时 exit 1 并打印 diff 摘要(供 CI 用,见 TASK-PROD-02)。
4. `package.json` scripts 增加 `"docs:mcp": "node scripts/generate-mcp-docs.mjs"` 与 `"docs:mcp:check": "node scripts/generate-mcp-docs.mjs --check"`。
5. 执行 `npm run docs:mcp` 落盘一次,确认表中出现全部 19 个工具(附录 A 的清单)。

**验证**:`npm run docs:mcp:check` 通过;手动改坏 README 表中一行后 `--check` 失败;`npm test` 通过。

---

# B 部分:产品化(TASK-PROD-01 ~ TASK-PROD-16)

> 依赖顺序:PROD-01 → PROD-02(CI 要打包,先要 vsce/元数据);PROD-08/09 → PROD-10(扫描器要在 key 迁移后入 CI);其余互相独立。

## TASK-PROD-01 · 包元数据(publisher/repository)、CHANGELOG.md、NOTICE 进 VSIX、vsce 入 devDependencies

**现状**:三份 manifest `publisher` 均为 `"local"`,无 `repository`/`bugs`/`homepage`;无 `CHANGELOG.md`;`scripts/package-variant.mjs` L113–125 只复制 README/LICENSE,NOTICE(DBX Apache-2.0 归属声明,分发制品**必须**携带)不进 VSIX;L149–161 靠遍历候选路径(含兄弟目录 `../at-jumpserver-series`)找 vsce 二进制,`@vscode/vsce` 不在 devDependencies;vsce 调用带 `--allow-missing-repository` 与 `--skip-license`。

**变更文件**:`package.json`、`package.base.json`、`package.mcp.json`、新建 `CHANGELOG.md`、`scripts/package-variant.mjs`、`test/package.variants.test.ts`。

**实现步骤**:

1. 三份 manifest 统一加:

```json
"publisher": "at-series",
"repository": { "type": "git", "url": "https://github.com/xwamt/At-Database.git" },
"bugs": { "url": "https://github.com/xwamt/At-Database/issues" },
"homepage": "https://github.com/xwamt/At-Database#readme"
```

   `at-series` 为占位 publisher id,发布前需在 VS Code Marketplace 实际注册后回填;仓库 URL 取自 README L5 的 badge 链接。
2. 新建 `CHANGELOG.md`,采用 Keep a Changelog 结构,从 git log 回填两节:`## [0.1.1]`(Redis workspace expansion / slow log / CLI console / i18n polish,对应 `d5cea43`)与 `## [0.1.0]`(initial full-featured database client and MCP bridge,对应 `1a712f2`),顶部留 `## [Unreleased]`。
3. `package-variant.mjs` 在 L124(复制 README)旁增加:

```js
await cp(join(root, 'CHANGELOG.md'), join(stage, 'CHANGELOG.md'));
await cp(join(root, 'NOTICE'), join(stage, 'NOTICE'));
```

   注意 `.vscodeignore` L25 的 `node_modules/**/CHANGELOG*` 只匹配依赖目录,不会误伤根 CHANGELOG;`NOTICE` 未被任何 ignore 规则匹配,会随包发布。
4. `npm install -D @vscode/vsce`(取当前最新版)。`package-variant.mjs` 删除 `candidateVsceBins` 整段(L147–161),替换为:

```js
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const vsceBin = require.resolve('@vscode/vsce/vsce');
```

5. vsce 参数:repository 已补,去掉 `--allow-missing-repository`;LICENSE 会复制进 stage,去掉 `--skip-license`(若 vsce 因 LICENSE 文件名校验报错再恢复,并在 PR 描述注明原因)。
6. `test/package.variants.test.ts` 补断言:两份 variant manifest 的 `publisher` 非 `local`、含 `repository`。

**验证**:`npm run package:base && npm run package:mcp` 成功产出 VSIX;`unzip -l at-database-*.vsix | grep -E 'NOTICE|CHANGELOG'` 两文件都在;`npm test` 通过。

## TASK-PROD-02 · GitHub Actions:typecheck + test + 双变体 package

**依赖**:TASK-PROD-01(vsce 入依赖后 CI 才能打包)。

**变更文件**:新建 `.github/workflows/ci.yml`。

**实现步骤**:

1. 单 job 即可(项目无跨平台原生依赖,ssh2 的可选原生绑定走 fallback):

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: npm ci
      - run: npm run typecheck
      - run: npm test
      - run: npm run check:i18n        # TASK-PROD-10 落地后取消注释
      - run: npm run docs:mcp:check    # TASK-MCP-08 落地后取消注释
      - run: npm run package:base
      - run: npm run package:mcp
      - uses: actions/upload-artifact@v4
        with:
          name: vsix
          path: '*.vsix'
```

2. 两行注释项按依赖任务完成情况决定是否直接启用;若本任务先于它们执行,保留注释并在对应任务的步骤里回来打开。

**验证**:推分支后 workflow 全绿,artifact 含两个 `.vsix`。

## TASK-PROD-03 · 删除连接需要确认

**现状**:`src/extension.ts` L145–154 的 `dbManager.deleteConnection` 拿到 item 后直接 `invalidateConnection + deleteConnection`,误触即丢配置与密码(SecretStorage 同步清除)。

**变更文件**:`src/extension.ts`、`l10n/bundle.l10n.zh-cn.json`(及 zh-hans/zh 两份同步)、`test/extension/`(如有对应命令测试)。

**实现步骤**:

1. 在 invalidate 之前插入模态确认:

```ts
const confirm = await vscode.window.showWarningMessage(
  t('Delete connection "{label}"? Saved credentials will also be removed.', { label: item.connection.label }),
  { modal: true },
  t('Delete')
);
if (confirm !== t('Delete')) {
  return;
}
```

2. 三份 `l10n/bundle.l10n.*.json` 增加两条 key 的中文:`"Delete connection \"{label}\"? Saved credentials will also be removed."` → `删除连接 “{label}”?已保存的凭据也会一并清除。`;`"Delete"` → `删除`。

**验证**:`npm run typecheck`;`test/i18n/nls.test.ts` 若校验 bundle 完整性需通过;手测(F5)确认取消时连接保留。

## TASK-PROD-04 · `viewsWelcome` 空状态

**现状**:三份 manifest 的 contributes 均无 `viewsWelcome`;首次安装打开侧边栏是纯空白树,没有任何引导。

**变更文件**:`package.json`、`package.base.json`、`package.mcp.json`、`package.nls.json`、`package.nls.zh-cn.json`(及 zh-hans/zh)。

**实现步骤**:

1. 三份 manifest 的 `contributes` 增加:

```json
"viewsWelcome": [
  {
    "view": "dbManager.connections",
    "contents": "%atDatabase.viewsWelcome.empty%"
  }
]
```

2. `package.nls.json`:`"atDatabase.viewsWelcome.empty": "No database connections yet.\n[Add Connection](command:dbManager.addConnection)\nSupports PostgreSQL, MySQL and Redis, with optional SSH tunneling."`;zh 三份给对应中文(`还没有数据库连接。\n[新建连接](command:dbManager.addConnection)\n支持 PostgreSQL、MySQL 与 Redis,可选 SSH 隧道。`)。
3. 注意 viewsWelcome 仅在树 `getChildren` 返回空数组时展示,`ConnectionsTreeProvider` 无连接时的返回值需确认是 `[]` 而非占位节点(如有占位节点则删除)。

**验证**:F5 启动、清空连接,侧边栏出现引导文案且按钮可点;`npm test` 通过(`test/package.variants.test.ts` 若断言 contributes 结构需同步)。

## TASK-PROD-05 · 连接表单校验 + i18n 错误文案

**现状**:`ConnectionForm.vue` 的输入框带 `required` 属性,但提交按钮是 `type="button"` 且无 `<form>` submit 流程,原生校验永不触发;空 label/host/port 直接发给扩展层,由 zod(`src/config/schema.ts`)抛出英文技术错误(如 `String must contain at least 1 character(s)`)回显给用户。

**变更文件**:`webview/stores/connectionForm.ts`、`webview/views/ConnectionForm.vue`、`webview/i18n/en.json`、`webview/i18n/zh-cn.json`、`src/i18n/t.ts`(WEBVIEW_TRANSLATION_MAP)、`l10n/bundle.l10n.*.json`、`test/webview/connectionFormStore.test.ts`。

**实现步骤**:

1. store 增加纯函数校验(镜像 zod 规则,便于单测):

```ts
export interface FieldError { field: string; key: string; }

export function validateForm(state: FormState): FieldError[] {
  const errors: FieldError[] = [];
  if (!state.label.trim()) errors.push({ field: 'label', key: 'connectionForm.validation.labelRequired' });
  if (!state.host.trim()) errors.push({ field: 'host', key: 'connectionForm.validation.hostRequired' });
  if (!Number.isInteger(state.port) || state.port < 1 || state.port > 65535)
    errors.push({ field: 'port', key: 'connectionForm.validation.portRange' });
  if (state.driver !== 'redis') {
    if (!state.database.trim()) errors.push({ field: 'database', key: 'connectionForm.validation.databaseRequired' });
    if (!state.username.trim()) errors.push({ field: 'username', key: 'connectionForm.validation.usernameRequired' });
  }
  if (state.ssh.enabled) {
    if (!state.ssh.host.trim()) errors.push({ field: 'sshHost', key: 'connectionForm.validation.sshHostRequired' });
    if (!state.ssh.username.trim()) errors.push({ field: 'sshUsername', key: 'connectionForm.validation.sshUsernameRequired' });
    if (state.ssh.auth === 'privateKey' && !state.ssh.privateKeyPath?.trim())
      errors.push({ field: 'sshPrivateKeyPath', key: 'connectionForm.validation.privateKeyPathRequired' });
  }
  return errors;
}
```

2. `ConnectionForm.vue` 的 `submit()` 与 `testConnection()` 入口先跑校验;有错则不发消息,把 `errors` 存入 store,模板在对应 field 下渲染 `<span class="field-error">{{ t(err.key) }}</span>` 并给 input 加 `.invalid` 边框类;任一字段修改后清除该字段错误。
3. 8 个 `connectionForm.validation.*` key 写入 `webview/i18n/en.json`、`zh-cn.json`,并同步进 `WEBVIEW_TRANSLATION_MAP`(`src/i18n/t.ts`)与三份 `l10n/bundle.l10n.*.json`(注入链路是 map → `vscode.l10n.t` → webview,三处都要有,详见 `t.ts` L538–552)。示例中文:`labelRequired` → `请填写连接名称`;`portRange` → `端口需为 1–65535 的整数`。

**验证**:`connectionFormStore.test.ts` 覆盖每条规则与 redis/ssh 分支;手测空表单点保存出现内联错误、不再弹 zod 英文。

## TASK-PROD-06 · 测试连接超时 + 可取消

**现状**:`ConnectionFormPanel.ts` L161–216 的 testConnection 无超时(SSH 隧道或不通网段的 TCP 可挂数分钟),webview 侧 `store.state.testing = true` 后若无响应永久卡在「正在测试...」,按钮被 disable,无取消手段。

**变更文件**:`src/webview/ConnectionFormPanel.ts`、`webview/views/ConnectionForm.vue`、`webview/stores/connectionForm.ts`、`webview/i18n/*.json`、`src/i18n/t.ts`、`test/webview/ConnectionFormPanel.test.ts`。

**实现步骤**:

1. 扩展层:每次 test 生成自增 `requestId`,webview 消息 payload 带回;整个测试体包 `withTimeout(run(), 15_000, 'Connection test timed out after 15s')`(`withTimeout` 已有,`src/db/withTimeout.ts`);catch 后回发 `testResult` 时附 `requestId`。收到新 test 或 `cancelTest` 消息时记录「已作废的 requestId」,作废请求的迟到结果不再 postMessage。超时/取消路径都要走既有 finally(L210–214)清理未保存连接的隧道。
2. `FormMessage` 联合类型(L21)加 `{ type: 'cancelTest'; requestId: number }`。
3. webview 侧:testing 状态下「测试连接」按钮变为「取消」(发 `cancelTest`),收到与当前 requestId 匹配的 testResult 或本地取消时复位 `testing=false`;结果 payload 的 requestId 不匹配则忽略(解决旧响应覆盖新状态)。
4. 文案 key:`connectionForm.cancelTest`(`取消测试`)、超时错误消息 `Connection test timed out after {seconds}s`(l10n 三份 bundle 补中文)。注:真正的 socket 级取消不在本任务范围——`withTimeout` 只放弃等待,底层连接尝试由 finally 的 `tunnelManager.dispose` 与驱动自身超时收尾。

**验证**:`ConnectionFormPanel.test.ts` 用永不 resolve 的 client mock + fake timers,断言 15s 后收到 `ok:false` 且 message 含 timed out;发送 `cancelTest` 后迟到的成功结果不再回发。

## TASK-PROD-07 · 命令面板隐藏纯上下文命令

**现状**:contributes 无 `menus.commandPalette`,15 个命令全部出现在命令面板;其中 10 个必须从树节点右键触发,面板里执行只会弹「Please run this command from a ... item.」错误。

**变更文件**:`package.json`、`package.base.json`、`package.mcp.json`。

**实现步骤**:

1. 三份 manifest 的 `contributes.menus` 增加 `commandPalette` 数组,以下命令 `"when": "false"`:`dbManager.editConnection`、`dbManager.deleteConnection`、`dbManager.openTable`、`dbManager.showTableStructure`、`dbManager.openRedis`、`dbManager.showSlowQueries`、`dbManager.compareSchema`、`dbManager.exportCsv`、`dbManager.exportSqlDump`、`dbManager.importCsv`。
2. 保留在面板:`addConnection`、`newQuery`(无参时有 QuickPick 兜底,extension.ts L182–206)、`refresh`、`installMcpConfig`、`uninstallAtSeriesMcpConfig`(后两个仅 mcp variant 的 manifest 有)。
3. 样例:

```json
"commandPalette": [
  { "command": "dbManager.editConnection", "when": "false" },
  { "command": "dbManager.deleteConnection", "when": "false" }
]
```

**验证**:F5 打开命令面板搜 `AT Database`,仅剩 3–5 条;右键菜单不受影响(`view/item/context` 的 when 独立)。`test/package.variants.test.ts` 可加断言:三份 manifest 的 commandPalette 隐藏名单一致。

## TASK-PROD-08 · i18n:`RedisBrowser.vue` 英文原文 key 迁移为规范 key(补齐 zh-cn 链路)

**现状**:`RedisBrowser.vue` 有约 30 处 `t('英文原文')`(如 L826 `t('TTL')`、L845/L1186 `t('Append Stream Entry (XADD)')`、L1187 `t('Stream Key')`、L940 `t('No active subscriptions. Enter channel above to listen.')`)。这些原文 key 不在 `webview/i18n/en.json`(en 靠「key 即原文」兜底),中文靠 `src/i18n/t.ts` L411–530 的 "Direct phrase fallbacks" 区块 + l10n bundle 兜底——链路脆弱且无法被静态扫描(TASK-PROD-10 的前置)。规范 key(`redisBrowser.*`)在 en.json/zh-cn.json 已基本齐备。

**变更文件**:`webview/views/RedisBrowser.vue`、`webview/i18n/en.json`、`webview/i18n/zh-cn.json`、`src/i18n/t.ts`、`test/webview/redisBrowserStore.test.ts`(如涉及)。

**实现步骤**:

1. 逐个替换原文 key → 规范 key,对照表(左:现调用;右:目标 key,en.json 已有同义条目的直接复用):
   - `t('TTL')` → `redisBrowser.ttlLabel`;`t('Set')` → `redisBrowser.set`
   - `t('Append Stream Entry (XADD)')` → `redisBrowser.appendStream`;`t('Stream Key')` → `redisBrowser.streamKey`
   - `t('Entry ID (* for auto-generate)')` → `redisBrowser.entryId`;`t('Maxlen Trimming (Optional)')` → `redisBrowser.maxlen`
   - `t('Fields (Key-Value Pairs)')` → `redisBrowser.fields`;`t('Add Field')` → `redisBrowser.addField`;`t('Field name')` → `redisBrowser.fieldName`;`t('Field value')` → `redisBrowser.fieldValue`;`t('Execute XADD')` → `redisBrowser.executeXadd`
   - `t('Cancel')` → `redisBrowser.cancel`;`t('Refresh')` → `redisBrowser.refresh`;`t('Time')` → `redisBrowser.time`;`t('Channel')` → `redisBrowser.channel`;`t('Pattern')` → `redisBrowser.pattern`
   - `t('Value truncated at 256KB threshold.')` → `redisBrowser.valueTruncated`;`t('Channel (e.g. notifications)')` → `redisBrowser.channelPlaceholder`;`t('Subscribe')` → `redisBrowser.subscribe`;`t('Pattern (e.g. user.*)')` → `redisBrowser.patternPlaceholder`;`t('PSubscribe')` → `redisBrowser.psubscribe`;`t('Clear Messages')` → `redisBrowser.clearMessages`;`t('Active Subscriptions')` → `redisBrowser.activeSubscriptions`;`t('No active subscriptions. Enter channel above to listen.')` → `redisBrowser.noActiveSubscriptions`;`t('Message Payload')` → `redisBrowser.messagePayload`;`t('Listening for real-time messages...')` → `redisBrowser.listeningMessages`;`t('Publish to channel...')` → `redisBrowser.publishChannel`;`t('Payload message...')` → `redisBrowser.publishPayload`;`t('Publish Message')` → `redisBrowser.publishMessage`
   - 完整清单以 `rg -n "t\('[A-Z]" webview/views/RedisBrowser.vue` 的输出为准,不得遗漏。
2. 替换后 `rg -n "t\('[A-Z]" webview/views/RedisBrowser.vue` 应为空(所有 key 走 `redisBrowser.` 前缀小写命名)。
3. 若某原文没有现成规范 key,在 en.json、zh-cn.json、`WEBVIEW_TRANSLATION_MAP`、三份 l10n bundle 四处同步新增(注入链路见 `t.ts` L538–552)。
4. `src/i18n/t.ts` 的 "Direct phrase fallbacks"(L411–530)中**仅被 RedisBrowser 使用**的条目删除;被 QueryWorkspace 等其他视图仍引用的原文 key 保留,由 TASK-PROD-10 的扫描器暴露、后续任务收敛(本任务不扩大范围)。

**验证**:`npm run build` 后 F5 切中文 locale,Redis 面板 Stream/XADD/PubSub 区无英文残留;`npm test` 通过。

## TASK-PROD-09 · i18n:`SqlConsole.vue` / `VisualFilterBuilder.vue` 硬编码中文迁移

**现状**:`SqlConsole.vue` L51–82 的函数补全项 `detail`/`info` 为硬编码中文(约 40 条,如「聚合计数」「日期格式化」),英文 locale 下也显示中文;`VisualFilterBuilder.vue` L31–40 的 `tip` 字段含硬编码「值」(如 `'= 值'`、`"LIKE '%值%'"`)。

**变更文件**:`webview/components/dbx/SqlConsole.vue`、`webview/components/dbx/VisualFilterBuilder.vue`、`webview/i18n/en.json`、`webview/i18n/zh-cn.json`、`src/i18n/t.ts`、`l10n/bundle.l10n.*.json`。

**实现步骤**:

1. **SqlConsole**:补全数组是模块级常量、在 i18n 注入前求值,必须仿照 `VisualFilterBuilder` L31 的既有写法用 getter 惰性求值:

```ts
{ label: 'COUNT(*)', apply: 'COUNT(*)', get detail() { return t('sqlConsole.fn.countStar'); }, get info() { return t('sqlConsole.fn.countStarInfo'); } },
```

   为 40 余条 detail/info 建 `sqlConsole.fn.*` key;en.json 给英文(`Aggregate count`、`Date formatting`…),zh-cn.json 收编现有中文原文。key 命名以函数名小驼峰(`sqlConsole.fn.dateFormat`、`sqlConsole.fn.jsonExtract`)。
2. **VisualFilterBuilder**:`tip` 改为 `get tip() { return t('filterBuilder.tipEquals'); }` 等 10 条 `filterBuilder.tip*` key;en 例 `= value` / `LIKE '%value%'`,zh 保留 `= 值` / `LIKE '%值%'`。
3. 新 key 同步进 `WEBVIEW_TRANSLATION_MAP` 与三份 l10n bundle(链路要求同 TASK-PROD-05 步骤 3)。
4. 完成后 `rg -n '[\x{4e00}-\x{9fff}]' webview/components/dbx/` 应无输出(可把该命令写进 TASK-PROD-10 的脚本作为附加检查)。

**验证**:en/zh 两种 locale 下补全弹层与筛选器 tip 文案正确;`npm run build` 无 TS 报错。

## TASK-PROD-10 · CI 扫描 `t()` 缺失 key

**依赖**:TASK-PROD-08、TASK-PROD-09(否则原文 key 全部报缺,CI 无法启用)。

**变更文件**:新建 `scripts/check-i18n.mjs`、`package.json`(scripts)、`.github/workflows/ci.yml`(启用 PROD-02 里预留的注释行)。

**实现步骤**:

1. 脚本逻辑(纯 Node,无新依赖):
   - 递归读 `webview/**/*.{vue,ts}`,正则提取 `[^\w.]t\(\s*'([^']+)'` 与双引号变体的字面 key(忽略模板拼接的动态 key,正则捕获不到即跳过);
   - 断言每个 key 同时存在于 `webview/i18n/en.json`、`webview/i18n/zh-cn.json` 与 `src/i18n/t.ts` 导出的 `WEBVIEW_TRANSLATION_MAP`(map 用正则从源文件抓 `'key':` 即可,避免编译 TS);
   - 附加检查一:en.json 与 zh-cn.json 的 key 集合互为子集(双向 diff);
   - 附加检查二:`WEBVIEW_TRANSLATION_MAP` 的每个 value(英文原文)必须在三份 `l10n/bundle.l10n.*.json` 中有翻译条目;
   - 附加检查三(承接 PROD-09):`webview/components/dbx/` 与 `webview/views/` 下不得出现 CJK 字符字面量(允许 i18n json 本身);
   - 任一失败:打印 `文件:行 key` 列表,exit 1。
2. `package.json` scripts 加 `"check:i18n": "node scripts/check-i18n.mjs"`;取消 `ci.yml` 中对应注释。

**验证**:本地 `npm run check:i18n` 全绿;临时删掉 zh-cn.json 一个 key 复跑应失败。

## TASK-PROD-11 · SlowQuery:PG cancel 检查布尔返回值;`digestNotice` 走 `t()`

**现状**:① `SlowQueryService.killProcess`(L50–69)对 PG 执行 `SELECT pg_cancel_backend(pid) AS result` 后不读结果——`pg_cancel_backend` 对不存在/无权限的 pid 返回 `false` 而不抛错,用户点了 Cancel 实际什么都没发生也无提示。② `digestNotice`(L131、L208)是服务层硬编码英文,`SlowQueryView.vue` L178 直接展示,中文用户看到英文。

**变更文件**:`src/db/diagnostics/SlowQueryService.ts`、`src/webview/SlowQueryPanel.ts`、`webview/stores/slowQuery.ts`(仅类型)、`l10n/bundle.l10n.*.json`、`webview/i18n/*.json`、`src/i18n/t.ts`、`test/db/SlowQueryService.test.ts`。

**实现步骤**:

1. `killProcess` 返回 `Promise<boolean>`:MySQL 分支执行成功即 `true`(KILL 对不存在的 id 会抛 ER_NO_SUCH_THREAD,走异常路径);PG 分支读第一行:

```ts
const result = await client.executeQuery(options, sql);
const value = result.rows[0]?.result;
return value === true || value === 't' || value === 'true';
```

   (pg 驱动对 boolean 列通常返回 JS `true/false`,`'t'` 兜底字符串模式。)
2. `SlowQueryPanel.ts` L122 调用处接返回值:`false` 时 `vscode.window.showWarningMessage(t('Could not cancel process {id}: it may have already finished or you lack permission.', { id: String(procId) }))`,不刷新成功提示;l10n 三份 bundle 补中文(`无法取消进程 {id}:进程可能已结束,或当前账号权限不足。`)。
3. `digestNotice` 改传稳定 code:`SlowQueryDiagnostics.digestNotice?: string` 改为 `digestNoticeCode?: 'mysql_performance_schema_disabled' | 'pg_stat_statements_missing'`(L131/L208 赋 code)。`SlowQueryPanel.ts` 把 diagnostics 发给 webview 前映射:code → `t('MySQL performance_schema is not enabled or accessible.')` / `t('PostgreSQL pg_stat_statements extension is not enabled in this database.')`,以 `digestNotice`(已译字符串)字段下发——webview store(`slowQuery.ts` L36–72)与视图零改动。两句英文进三份 l10n bundle 配中文。
4. `SlowQueryService.test.ts`:PG cancel mock 返回 `{ rows: [{ result: false }] }` 断言 `killProcess` 返回 `false`;`true`/`'t'` 断言 `true`;digest 失败路径断言 `digestNoticeCode` 为对应枚举值。

**验证**:`npm test`;手测对已结束的 pid 点 Cancel 出现警告提示。

## TASK-PROD-12 · 用户设置:`atDatabase.queryTimeoutMs`、`atDatabase.maxRows`、`atDatabase.mcp.autoStart`

**现状**:无 `contributes.configuration`。超时硬编码 `30_000`(`QueryPanel.ts` L173–177、L251–255;`TableDataPanel.ts` L64–66);行数上限硬编码 `DEFAULT_LIMIT = 1000`(`queryGuard.ts` L1);MCP Bridge 在 mcp variant 下无条件启动(`extension.ts` L486–518)。

**变更文件**:三份 manifest、`package.nls*.json`、新建 `src/config/settings.ts`、`src/webview/QueryPanel.ts`、`src/webview/TableDataPanel.ts`、`src/extension.ts`、`test/config/settings.test.ts`(新建)。

**实现步骤**:

1. 三份 manifest 的 `configuration.properties`(与 TASK-MCP-02 的 `mcp.allowWrite` 合并在同一 `configuration` 块):

```json
"atDatabase.queryTimeoutMs": {
  "type": "number", "default": 30000, "minimum": 1000, "maximum": 600000,
  "description": "%atDatabase.config.queryTimeoutMs%"
},
"atDatabase.maxRows": {
  "type": "number", "default": 1000, "minimum": 1, "maximum": 100000,
  "description": "%atDatabase.config.maxRows%"
},
"atDatabase.mcp.autoStart": {
  "type": "boolean", "default": true,
  "description": "%atDatabase.config.mcpAutoStart%"
}
```

   `mcp.autoStart` 与 `mcp.allowWrite` 只进 `package.mcp.json`(base variant 无 MCP);`nls` 四份文件补描述文案。
2. 新建 `src/config/settings.ts` 收敛读取(带钳制,防手改 settings.json 越界):

```ts
import * as vscode from 'vscode';

export function getQueryTimeoutMs(): number {
  const v = vscode.workspace.getConfiguration('atDatabase').get<number>('queryTimeoutMs', 30_000);
  return Math.min(Math.max(v, 1_000), 600_000);
}
export function getMaxRows(): number {
  const v = vscode.workspace.getConfiguration('atDatabase').get<number>('maxRows', 1_000);
  return Math.min(Math.max(v, 1), 100_000);
}
export function isMcpAutoStartEnabled(): boolean {
  return vscode.workspace.getConfiguration('atDatabase').get<boolean>('mcp.autoStart', true);
}
```

3. 替换调用点:`QueryPanel.ts` 两处与 `TableDataPanel.ts` 一处的 `30_000` → `getQueryTimeoutMs()`(每次执行时读取,改设置即时生效,无需重载)。
4. `maxRows` 接入:面板执行 SQL 前用 `ensureSelectLimit(sql, getMaxRows())` 预注入(与 TASK-MCP-03 同一幂等技巧;`PgClient`/`MysqlClient` 是无 vscode 依赖的纯 DB 层,内部 1000 默认值保留作最后兜底,不引 vscode 进 db 层)。
5. `extension.ts` L486 改为 `if (MCP_ENABLED && isMcpAutoStartEnabled())`;关闭 autoStart 时仍注册 `installMcpConfig`/`uninstallAtSeriesMcpConfig` 两个命令(把命令注册移出 if 块或复制一份),仅跳过 `bridgeServer.start()` 与 hub 同步。
6. MCP 侧超时/行数常量(TASK-MCP-03)保持独立常量,不读用户设置——Bridge 的行为对 Agent 要可预期(如需联动,后续版本再议)。

**验证**:`settings.test.ts` mock `vscode.workspace.getConfiguration` 断言默认值与钳制;手测把 `queryTimeoutMs` 设为 1000 跑长查询,1 秒即报超时。

## TASK-PROD-13 · 死代码清理:删除 `DataGrid.vue`;`redisKeyTree` 双实现合并(合并部分可延至 0.3)

**现状**:① `webview/components/DataGrid/DataGrid.vue` 全仓库零 import(实际渲染走 `webview/components/dbx/DbxDataGrid.vue` + canvas renderer),纯死代码。② `src/db/redisKeyTree.ts` 与 `webview/utils/redisKeyTree.ts` 经 `diff` 验证字节级相同(91 行),分别被 `ConnectionsTreeProvider.ts`(L6)与 `RedisKeyTreeNodeItem.vue`(L3)引用,两份拷贝必然漂移。

**变更文件**:删除 `webview/components/DataGrid/`(整目录);合并部分涉及 `src/db/redisKeyTree.ts`、`webview/utils/redisKeyTree.ts`、`src/tree/ConnectionsTreeProvider.ts`、`webview/components/redis/RedisKeyTreeNodeItem.vue`、`test/webview/redisKeyTree.test.ts`、`test/tree/`。

**实现步骤**:

1. **删除 DataGrid.vue(0.2 必做)**:先 `rg -n "components/DataGrid" src webview test` 确认零引用,删除目录,`npm run build && npm test` 验证。
2. **合并 redisKeyTree(可标 0.3)**:新建 `src/shared/redisKeyTree.ts`(内容取现文件,双端无 vscode/DOM 依赖,可安全共享);`ConnectionsTreeProvider.ts` 改 import `../shared/redisKeyTree`;`RedisKeyTreeNodeItem.vue` 改 import `../../../src/shared/redisKeyTree`(esbuild bundle webview 时可跨目录解析;若 `tsconfig.json` 的 include 边界拦截,在 webview 侧保留仅 `export *` 的转发文件亦可);删除两份旧文件;`test/webview/redisKeyTree.test.ts` 的 import 路径同步。
3. 若第 2 步在当前迭代风险过高(打包边界验证不充分),允许推迟到 0.3,但必须在两份文件头部加注释互相指向:`// MIRROR: keep in sync with <另一路径> — merge tracked in TASK-PROD-13`。

**验证**:`npm run build`、`npm run package:base`、`npm run package:mcp` 全通过;Redis 树(侧边栏 + 面板内)手测展开正常。

## TASK-PROD-14 · SQLite 驱动(0.3,先记录实现切入点)

> 0.3 范围,本迭代不实现;下述切入点写给未来执行者,避免重新考古。

**实现切入点**:
1. **`src/config/schema.ts`**:`connectionConfigSchema` 是 `driver` 字段的 discriminated union(L53–56)。新增 `sqliteConnectionSchema`:`driver: z.literal('sqlite')`,以 `filePath: z.string().min(1)` 取代 host/port/username(`baseConnectionFields` 里 host/port 对 SQLite 无意义,不能直接复用,需要拆出不含 host/port 的 base 或给默认值)。
2. **`src/db/DbClient.ts` 的 `createDbClient`**:`SupportedDriver` 联合类型随 schema 自动扩展;工厂加 `if (driver === 'sqlite') return new SqliteClient();`。新建 `src/db/SqliteClient.ts` 实现 `DbClient` 接口的 10 个方法(`listDatabases` 返回 `['main']`;`getTableStructure` 走 `PRAGMA table_info` / `PRAGMA index_list` / `sqlite_master.sql` 拿 DDL)。
3. **`webview/components/connection/DriverTabs.vue`**:`drivers` 数组(L10–14)加第 4 项;`modelValue` 的联合类型三处同步。`ConnectionForm.vue` 按 driver 条件渲染:sqlite 显示文件路径输入(+浏览按钮,经扩展层 `showOpenDialog`),隐藏 host/port/credentials/SSL/SSH 区块。
4. **驱动选型**:`better-sqlite3`(原生模块,须评估 `scripts/package-variant.mjs` 的 `RUNTIME_DEPENDENCIES` 数组 L15 与多平台 prebuild 体积)或 `node:sqlite`(需扩展宿主 Node ≥ 22,受 `engines.vscode` 约束)。决策记录须写进 PR。
5. 外围:`sqlIdentifiers.ts`(双引号引用)、`sqlPagination.ts`(LIMIT/OFFSET 语法同 MySQL)、`ConnectionsTreeProvider` 图标(`tree/driverIcons.ts`)、MCP 工具的 driver 校验放行。

## TASK-PROD-15 · 只读连接(0.3,先记录实现切入点)

**实现切入点**:
1. **`src/config/schema.ts`**:`baseConnectionFields` 加 `readOnly: z.boolean().default(false)`(union 两个分支自动获得)。
2. **表单**:`ConnectionForm.vue` credentials 区加 checkbox(key `connectionForm.readOnly`);`stores/connectionForm.ts` 的 state/payload/hydrate 三处同步。
3. **强制点(全部要覆盖,缺一个就是假只读)**:
   - `QueryPanel` / `TableDataPanel` 执行前:非 `isReadOnlyStatement`(TASK-MCP-02 引入)且连接 readOnly → 拒绝并提示;
   - 网格 Commit 路径(`buildGridCommitStatements.ts` 产物的执行入口)与 CSV 导入(`DataImportService`)直接禁用;
   - MCP:`BridgeServer` 的 `db_execute_query`/`db_redis_set`/`db_redis_delete`/`db_redis_expire`/`db_redis_xadd`/`db_redis_publish` 对 readOnly 连接抛 `READ_ONLY_REJECTED`;
   - 树节点 `TreeItems.ts` 的 description 加 `(read-only)` 徽标。
4. 数据库账号权限仍是最终防线,UI 层 readOnly 定位为防误操作,文档如实描述。

## TASK-PROD-16 · 连接颜色标签(0.3,先记录实现切入点)

**实现切入点**:
1. **`src/config/schema.ts`**:`baseConnectionFields` 加 `color: z.enum(['red','orange','yellow','green','blue','purple','gray']).optional()`(枚举而非自由色值,便于映射 VS Code 主题色)。
2. **表单**:`ConnectionForm.vue` 加色板(7 个 swatch + 无色),写入 store payload。
3. **树渲染**:`src/tree/TreeItems.ts` 的 `ConnectionTreeItem` 用 `new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.red'))` 系列映射(`charts.*` 是全主题安全的语义色);`tree/driverIcons.ts` 现有 driver 图标逻辑需要与颜色徽标共存方案(颜色优先或双图标)。
4. **面板标题**:`QueryPanel`/`TableDataPanel` 等标题前缀已含连接 label,可选拼颜色 emoji(`🔴` 等)——争议大,默认不做,只做树。

---

# 附录 A · 目标态 MCP 工具全集(19 个)与 inputSchema 汇总

> 「不变」= schema 与 main 上 `src/mcp/toolCatalog.ts` 现状一致(行号见下),此处不重复贴。新增/修改工具的完整草案已在对应任务内,此表为对账用总览。

| # | 工具名 | risk | 状态 | schema 所在 |
|---|---|---|---|---|
| 1 | `db_list_connections` | read | 不变 | `toolCatalog.ts` L7–17 |
| 2 | `db_list_databases` | read | 不变 | `toolCatalog.ts` L18–34 |
| 3 | `db_list_tables` | read | 不变 | `toolCatalog.ts` L35–55 |
| 4 | `db_get_table_structure` | read | 不变 | `toolCatalog.ts` L56–80 |
| 5 | `db_query` | read | **新增** | TASK-MCP-02 |
| 6 | `db_execute_query` | write | **修改**(默认拒绝,受 `atDatabase.mcp.allowWrite` 门控;limit 生效) | TASK-MCP-02 / 03 |
| 7 | `db_sample_rows` | read | **新增** | TASK-MCP-04 |
| 8 | `db_explain_query` | read | **新增** | TASK-MCP-04 |
| 9 | `db_test_connection` | read | **新增** | TASK-MCP-04 |
| 10 | `db_export_table` | read | **新增** | TASK-MCP-05 |
| 11 | `db_redis_scan` | read | **修改**(+`database`) | TASK-MCP-06,全量草案见下 |
| 12 | `db_redis_get` | read | **修改**(+`database`) | 同上 |
| 13 | `db_redis_set` | write | **修改**(+`database`) | 同上 |
| 14 | `db_redis_delete` | write | **新增** | TASK-MCP-06 |
| 15 | `db_redis_expire` | write | **新增** | TASK-MCP-06 |
| 16 | `db_redis_xadd` | write | **修改**(+`database`) | 同下 |
| 17 | `db_redis_publish` | write | **修改**(+`database`,注明 Pub/Sub 不按 DB 隔离) | 同下 |
| 18 | `db_get_slow_queries` | read | **修改**(支持 Redis;+`count`) | TASK-MCP-07 |
| 19 | `db_compare_schemas` | read | 不变 | `toolCatalog.ts` L265–293 |

**既有 redis 工具加 `database` 后的完整 schema 草案**(TASK-MCP-06 的落地基准):

```json
{
  "db_redis_scan": {
    "type": "object",
    "properties": {
      "connectionId": { "type": "string", "description": "The unique ID or label of the Redis connection" },
      "pattern": { "type": "string", "description": "Pattern to search for (default: \"*\")" },
      "cursor": { "type": "string", "description": "Scan cursor (default: \"0\")" },
      "database": { "type": "string", "pattern": "^[0-9]+$", "description": "Redis DB index (default: connection's configured index)" }
    },
    "required": ["connectionId"],
    "additionalProperties": false
  },
  "db_redis_get": {
    "type": "object",
    "properties": {
      "connectionId": { "type": "string", "description": "The unique ID or label of the Redis connection" },
      "key": { "type": "string", "description": "The Redis key name" },
      "database": { "type": "string", "pattern": "^[0-9]+$", "description": "Redis DB index (default: connection's configured index)" }
    },
    "required": ["connectionId", "key"],
    "additionalProperties": false
  },
  "db_redis_set": {
    "type": "object",
    "properties": {
      "connectionId": { "type": "string", "description": "The unique ID or label of the Redis connection" },
      "key": { "type": "string", "description": "The Redis key name" },
      "value": { "description": "String or Record<string, string> for hash" },
      "type": { "type": "string", "enum": ["string", "hash"], "description": "Redis data type" },
      "database": { "type": "string", "pattern": "^[0-9]+$", "description": "Redis DB index (default: connection's configured index)" }
    },
    "required": ["connectionId", "key", "value", "type"],
    "additionalProperties": false
  },
  "db_redis_xadd": {
    "type": "object",
    "properties": {
      "connectionId": { "type": "string", "description": "The unique ID or label of the Redis connection" },
      "key": { "type": "string", "description": "Stream key name" },
      "fields": { "type": "object", "description": "Field-value pairs to append", "additionalProperties": { "type": "string" } },
      "entryId": { "type": "string", "description": "Stream entry ID (default: \"*\")" },
      "maxlen": { "type": "number", "description": "Optional MAXLEN threshold" },
      "approximate": { "type": "boolean", "description": "Whether to use approximate trimming (~)" },
      "database": { "type": "string", "pattern": "^[0-9]+$", "description": "Redis DB index (default: connection's configured index)" }
    },
    "required": ["connectionId", "key", "fields"],
    "additionalProperties": false
  },
  "db_redis_publish": {
    "type": "object",
    "properties": {
      "connectionId": { "type": "string", "description": "The unique ID or label of the Redis connection" },
      "channel": { "type": "string", "description": "Target channel name" },
      "message": { "type": "string", "description": "Message payload to publish" },
      "database": { "type": "string", "pattern": "^[0-9]+$", "description": "Session DB index. Note: Redis Pub/Sub channels are NOT scoped per database; this only affects the connection's SELECT." }
    },
    "required": ["connectionId", "channel", "message"],
    "additionalProperties": false
  }
}
```

**统一错误响应格式**(TASK-MCP-01 之后所有工具适用):

```json
{
  "ok": false,
  "name": "db_query",
  "error": {
    "code": "CONNECTION_NOT_FOUND",
    "message": "Connection not found: prod-pg",
    "hint": "Available connections: a1b2 (Local PG, postgresql); c3d4 (Cache, redis). Call db_list_connections for details."
  }
}
```
