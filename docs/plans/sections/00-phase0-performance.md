# Phase 0:性能与响应性优化(实现计划)

> 目标读者:coding agent。本文的「现状」全部基于 **main** 分支真实代码(commit `d5cea43`)。
> 所有任务只涉及性能/响应性,不新增用户可见功能。测试统一使用 `npx vitest run`(配置见 `vitest.config.ts`,`vscode` 模块 alias 到 `test-fixtures/vscode.ts`),不依赖真实数据库。

---

## 0. 跳过判定(先做这一步)

分支 `cursor/perf-response-optimizations-bd7f` 可能已实现本章全部内容。**开工前必须先检查目标分支是否已包含这些改动**,已包含则整章 SKIP,不要重做。

逐项检查以下文件/符号是否存在(用 `rg` 在工作区检查,不要靠猜):

| # | 文件 | 符号/特征 | 对应任务 |
|---|------|-----------|----------|
| 1 | `src/db/schemaCache.ts` | `evictOldest`、`ERROR_TTL_MS`、`get` 返回缓存的 Promise(非 `async get`) | TASK-P0-01 |
| 2 | `src/tree/ConnectionsTreeProvider.ts` | catch 分支内**没有** `this._onDidChangeTreeData.fire()`;`fire(element)` 带参数 | TASK-P0-02 |
| 3 | `src/db/ConnectionService.ts` | `getOrCreatePooled`、`pendingPool`、`import type { Pool as PgPool } from 'pg'` | TASK-P0-03 |
| 4 | `src/db/withTimeout.ts` | 第 4 个参数 `onTimeout?: () => void` | TASK-P0-04 |
| 5 | `src/db/PgClient.ts` / `src/db/MysqlClient.ts` | `MAX_RESULT_ROWS`;**没有** `tryGetTotalCount` | TASK-P0-05 |
| 6 | `src/db/RedisClient.ts` | `REDIS_COLLECTION_PAGE_SIZE` | TASK-P0-06 |
| 7 | `src/db/RedisClient.ts` | `REDIS_BLOCKED_CLI_COMMANDS`、`assertCliCommandAllowed` | TASK-P0-07 |
| 8 | `src/webview/RedisBrowserPanel.ts` | `REDIS_PUBSUB_FLUSH_INTERVAL_MS`、`flushPubSubMessages` | TASK-P0-08 |
| 9 | `src/db/queryGuard.ts` | `atdb_limited`、`ALREADY_WRAPPED_RE` | TASK-P0-09 |
| 10 | `src/webview/QueryPanel.ts` | `buildSchemaColumnsQuery`、`groupSchemaColumns` | TASK-P0-10 |
| 11 | `src/webview/TableDataPanel.ts` | `activeDataPanels`、`buildProjectedSelect`、`buildCountCacheKey` | TASK-P0-11 |
| 12 | `src/db/diff/SchemaDiffService.ts` | `fetchSchemaMetadata`、`METADATA_PAGE_SIZE` | TASK-P0-12 |
| 13 | `src/db/export/DataExportService.ts` | `EXPORT_PAGE_SIZE`、`yieldEventLoop`;`src/db/import/DataImportService.ts` 调用 `client.executeUpdate` | TASK-P0-13 |
| 14 | `src/mcp/BridgeServer.ts` | `DEFAULT_QUERY_ROW_LIMIT`、`MAX_QUERY_ROW_LIMIT`、`TOOL_EXECUTION_TIMEOUT_MS` | TASK-P0-14 |
| 15 | `webview/components/dbx/DbxDataGrid.vue` | `shallowRef`、`quickFilterTimer`、`paintFrameHandle` | TASK-P0-15 |
| 16 | `esbuild.config.mjs` | `splitting: true`、`format: 'esm'`;`webview/utils/sqlFormat.ts` 用 `formatDialect`;`webview/views/TableDataView.vue` 用 `defineAsyncComponent` | TASK-P0-16 |
| 17 | `src/extension.ts` | `exportCsv` 命令中 `showSaveDialog` 在 `exportTableToCsv` **之前**;`mcpDelay = setTimeout` | TASK-P0-17 |

判定规则:
- 某行符号已存在 → 对应任务标记 SKIP,不要重做、不要"顺手重构"。
- **≥ 15 行命中** → 视为 perf 分支已合入,整章 SKIP。
- 部分命中 → 只做未命中的任务,并注意已存在实现的 API 约定(如 `withTimeout` 第 4 参)。

---

## 依赖关系总览

```
TASK-P0-01 (SchemaCache) ──> TASK-P0-02 (TreeView)
TASK-P0-04 (withTimeout) ──> TASK-P0-14 (MCP 超时,可选)
TASK-P0-09 (queryGuard)  ──> TASK-P0-05 (硬上限配合包装)、TASK-P0-14 (MCP limit)
TASK-P0-03 (连接池)      独立,但 TASK-P0-05/10/11/12 的查询都会经过它
TASK-P0-16 (ESM 拆分)    内含 SqlConsole 懒加载(依赖 splitting)
其余任务相互独立,可并行。
```

建议实现顺序:01 → 02 → 09 → 05 → 03 → 04 → 10 → 11 → 06 → 07 → 08 → 12 → 13 → 14 → 17 → 15 → 16。

---

### TASK-P0-01: SchemaCache 缓存 Promise:in-flight 去重 + 失败负缓存 + 容量上限
- Status: not-started
- Priority: P0
- Depends-on: 无
- Skip-if: `src/db/schemaCache.ts` 存在 `evictOldest` 或 `ERROR_TTL_MS`,且 `get` 不再是 `async` 函数

### Goal
同一 key 的并发加载只打一次数据库;连接失败后 8 秒内不再重试真实连接,树节点展开失败不再每次渲染都发起 TCP/SSH。

### Current behavior
`src/db/schemaCache.ts`:`SchemaCache.get<T>` 是 `async` 函数。命中且未过期返回 `hit.value`;否则 `await loader()` 成功后才 `entries.set(...)`。有两个问题:
1. **无 in-flight 去重**:loader 执行期间(可能数秒),同 key 的并发调用都 miss,各自再触发一次 loader(真实连接/查询)。`ConnectionsTreeProvider.getChildren` 展开多个节点时会并发命中同一 `${connectionId}:databases` key。
2. **失败不缓存**:`await loader()` 抛错直接向上抛,`entries` 不写入。配合 TASK-P0-02 描述的 TreeView 错误路径,每次树刷新都重连一次失败主机(30s 超时 × 无限次)。
另外 `entries` Map 无容量上限。

### Implementation
1. 修改 `src/db/schemaCache.ts` 的 `CacheEntry`:字段从 `value: T` 改为 `promise: Promise<unknown>`,保留 `expiresAt: number`。
2. 重写 `get`(去掉 `async`,签名改为 `get<T>(key, loader, ttlMs = 60_000, errorTtlMs = ERROR_TTL_MS): Promise<T>`):
   - 命中且 `hit.expiresAt > Date.now()` → 直接 `return hit.promise as Promise<T>`(in-flight entry 的 `expiresAt` 为 `Number.POSITIVE_INFINITY`,天然命中,实现去重)。
   - miss → 立即 `const entry = { promise: loader(), expiresAt: Number.POSITIVE_INFINITY }`,`entries.set(key, entry)`,再 `this.evictOldest()`。
   - 在 `entry.promise.then(成功 => entry.expiresAt = Date.now() + ttlMs, 失败 => entry.expiresAt = Date.now() + errorTtlMs)` 中设置真实 TTL。**注意**:失败分支必须给 rejection 挂 handler,否则产生 unhandledRejection;负缓存期内再次 `get` 返回同一个 rejected promise,re-await 会重新抛出原错误而不再调 loader。
   - 顶部加常量 `const MAX_ENTRIES = 200;`、`const ERROR_TTL_MS = 8_000;`。
3. 新增私有方法 `evictOldest()`:`while (this.entries.size > MAX_ENTRIES)` 删除 `this.entries.keys().next().value`(Map 插入序即 FIFO)。
4. 新增公开方法 `clear(): void`(`this.entries.clear()`),供 TASK-P0-17 中 `dbManager.refresh` 强制刷新用;同时在 `src/db/ConnectionService.ts` 增加透传方法 `clearSchemaCache(): void { this.schemaCache.clear(); }`。
5. `invalidateConnection` 保持不变(按 `${connectionId}:` 前缀删除)。
6. 检查调用方:`ConnectionService.getCachedSchema` 签名不变(返回 `Promise<T>`),无需改动调用点。

### Files
- modify: `src/db/schemaCache.ts`、`src/db/ConnectionService.ts`(仅加 `clearSchemaCache`)
- create: 无
- do-not-touch: `src/tree/ConnectionsTreeProvider.ts`(TASK-P0-02 处理)、`ConnectionService` 其余逻辑(TASK-P0-03 处理)

### Tests
修改 `test/db/schemaCache.test.ts`,新增断言:
- **in-flight 去重**:loader 返回一个手动控制的 pending promise,连续调用 `get(key, loader)` 两次,断言 loader 只被调用 1 次,两次返回同一结果。
- **负缓存**:loader `rejects`,第一次 `get` 抛错;立即第二次 `get` 仍抛同一错误且 loader 调用次数仍为 1;`vi.useFakeTimers()` 推进 8s 后第三次 `get` 重新调用 loader。
- **成功 TTL**:成功后 60s 内命中缓存,推进 61s 后重新加载。
- **容量上限**:写入 201 个 key,断言 `entries` 中最早的 key 被逐出(通过第 1 个 key 重新触发 loader 验证)。
- **无 unhandledRejection**:loader reject 后 `await vi.runAllTimersAsync()` 不产生未处理拒绝(可用 `process.on('unhandledRejection')` 计数或依赖 vitest 默认失败机制)。

### Acceptance
- [ ] `SchemaCache.get` 缓存 Promise,同 key 并发只调一次 loader
- [ ] 失败结果负缓存 8s,期间 re-throw 原错误且不调 loader
- [ ] 缓存条目上限 200,FIFO 逐出
- [ ] 新增 `clear()` 与 `ConnectionService.clearSchemaCache()`
- [ ] `npx vitest run test/db/schemaCache.test.ts` 全绿,全量测试不回归

### Out of scope
TreeView 的 fire 循环(TASK-P0-02);按 key 粒度自定义 TTL 配置。

---

### TASK-P0-02: TreeView 错误路径停止无限 fire() 循环
- Status: not-started
- Priority: P0
- Depends-on: TASK-P0-01
- Skip-if: `src/tree/ConnectionsTreeProvider.ts` 的 `getChildren` catch 分支中已无 `this._onDidChangeTreeData.fire()`,且 `EventEmitter` 泛型为 `vscode.TreeItem | undefined | void`

### Goal
连接失败时树只显示一次错误图标,不再进入「刷新 → 重连失败 → 再刷新」的死循环;`refresh()` 不再全树重建。

### Current behavior
`src/tree/ConnectionsTreeProvider.ts`:
- `_onDidChangeTreeData` 是 `vscode.EventEmitter<void>`,`refresh()` 调 `fire()` 无参数 → 整树刷新。
- `getChildren` 中 `ConnectionTreeItem` 的两个 catch 分支(Redis 分支约 98–103 行、SQL 分支约 118–123 行)执行 `element.setError(message)` 后调用 `this._onDidChangeTreeData.fire()`。**fire 无参数会让 VS Code 重新调用根节点 getChildren 并重建全部 TreeItem**,新的 `ConnectionTreeItem` 再次展开 → 再次连接失败(main 上 SchemaCache 不缓存失败)→ 再次 fire → 无限循环;每轮都是一次真实连接尝试(默认 30s 超时)。
- `RedisDatabaseTreeItem` / `RedisNamespaceFolderTreeItem` 的 catch 用 `showErrorMessage`,没有循环问题,但每次展开失败都会弹窗。

### Implementation
1. 修改 `src/tree/ConnectionsTreeProvider.ts`:
   - `_onDidChangeTreeData` 类型改为 `new vscode.EventEmitter<vscode.TreeItem | undefined | void>()`。
   - `refresh()` 改为 `this._onDidChangeTreeData.fire(undefined)`(语义不变,类型明确)。
   - 两个 `ConnectionTreeItem` catch 分支:保留 `element.setError(message)`,把 `this._onDidChangeTreeData.fire()` 改为 `this._onDidChangeTreeData.fire(element)` **或直接删除 fire 调用**。推荐做法:**删除 fire**,并加注释说明「此处 fire 会触发 getChildren 重入造成循环」;错误展示改为在 `setError` 之外同时返回一个错误提示子节点(见步骤 2),这样即使不 fire,用户也能看到失败原因。
   - 说明:`fire(element)` 定向刷新仍会让 VS Code 重新调用该 element 的 `getTreeItem`/`getChildren`,若连接持续失败依旧循环(只是范围小了)。**必须依赖 TASK-P0-01 的负缓存**:失败被缓存 8s,循环内的重试不会打到真实网络;但最稳妥仍是 catch 内不 fire。
2. 在 `src/tree/TreeItems.ts` 新增 `ErrorTreeItem`(或复用现有 item):`label = message`,`collapsibleState = None`,`iconPath = new vscode.ThemeIcon('error')`,`contextValue = 'connectionError'`。catch 分支 `return [new ErrorTreeItem(message)]` 替代 `return []`。
3. `clearError()` 路径不变:成功分支已有 `element.clearError()`。
4. 不改 `RedisDatabaseTreeItem`/`RedisNamespaceFolderTreeItem` 分支的 showErrorMessage 行为(它们本身不触发循环)。

### Files
- modify: `src/tree/ConnectionsTreeProvider.ts`、`src/tree/TreeItems.ts`
- create: `test/tree/ConnectionsTreeProvider.test.ts`
- do-not-touch: `src/db/schemaCache.ts`(TASK-P0-01)、`test-fixtures/vscode.ts` 中已有的 `EventEmitter`/`TreeItem` mock(够用)

### Tests
新建 `test/tree/ConnectionsTreeProvider.test.ts`(`vscode` 已 alias 到 fixture):
- 构造 fake `ConnectionManager`(`listConnections`/`getConnection` 返回内存数据)与 fake `ConnectionService`(`getCachedSchema` 直接调用 loader 或 rejects,`getConnectionStatus` 返回 `'ready'`)。
- **不循环**:让 `getCachedSchema` rejects,订阅 `provider.onDidChangeTreeData` 计数;调用 `provider.getChildren(connectionItem)`,断言事件触发次数为 0(若采用 `fire(element)` 方案则 ≤1 且参数为该 element),并断言返回的 children 含一个 `contextValue === 'connectionError'` 的节点。
- **错误展示**:失败后 `connectionItem.description` 等于错误消息(`setError` 生效)。
- **成功路径**:`getCachedSchema` resolves `['db1']`,断言返回 `DatabaseTreeItem` 且 `clearError` 已清空 description。
- 修改 `test/tree/TreeItems.test.ts`:补 `ErrorTreeItem` 的 label/contextValue/icon 断言。

### Acceptance
- [ ] `getChildren` 的 catch 分支不再触发无参 `fire()`
- [ ] 连接失败时返回错误子节点而非空数组,`setError` 仍生效
- [ ] `refresh()` 行为不变(全树刷新)
- [ ] 新增测试文件存在并通过;`npx vitest run test/tree` 全绿

### Out of scope
自动重试策略、断线重连 UI;`RedisKeysFolder` 相关路径。

---

### TASK-P0-03: 连接层池化(pg.Pool / mysql.createPool)+ 首连 Promise 去重 + 懒加载 pg 驱动
- Status: not-started
- Priority: P0
- Depends-on: 无(建议先于 TASK-P0-05/10/11/12 落地)
- Skip-if: `src/db/ConnectionService.ts` 存在 `getOrCreatePooled` 与 `pendingPool`;`src/db/PgClient.ts` 存在 `isPgPool`;`src/db/MysqlClient.ts` 存在 `isMysqlPool`

### Goal
并发查询不再串行排队在单条连接上,首连并发不再重复建连/泄漏连接,扩展激活不再同步加载 pg 驱动。

### Current behavior
`src/db/ConnectionService.ts`:
- `getPgClient`(约 133–159 行):`new Client({...}); await client.connect()`,每个 `${connectionId}:${db}` 池 key 只有**一条** `pg.Client`;所有查询共享这条连接,长查询阻塞其他面板。
- `getMysqlConnection`(约 161–189 行):同样是 `mysql.createConnection` 单连接。
- **首连竞态**:`getPgClient` 先 `this.pool.get(key)` 判空再 `await client.connect()` 再 `pool.set`。两个并发调用都 miss → 建两条连接,后 set 覆盖先 set,先前那条连接永不关闭(泄漏)。`getMysqlConnection`、`getRedisClient` 同样。
- 顶层 `import { Client } from 'pg'`、`import mysql from 'mysql2/promise'`、`import Redis from 'ioredis'` —— esbuild 中三者都是 `external`,`dist/extension.js` 加载时同步 `require`,拖慢激活。
`src/db/PgClient.ts` `connect()`(252–269 行):`options.pgClient && options.pooledDatabase === options.config.database` 时复用注入连接,否则自建 `Client` 并 `owned: true`。`src/db/MysqlClient.ts` `connect()`(308–324 行)同构。
`src/db/DbClient.ts` `DbConnectOptions`:`pgClient?: Client`、`mysqlConnection?: Connection`。

### Implementation
1. `src/db/DbClient.ts`:类型放宽——`pgClient?: Client | PgPool`(`import type { Pool as PgPool } from 'pg'`)、`mysqlConnection?: Connection | MysqlPool`(`import type { Pool as MysqlPool } from 'mysql2/promise'`)。仅类型导入,不影响运行时加载。
2. `src/db/ConnectionService.ts`:
   - `PooledSql` 接口:`pg?: PgPool; mysql?: MysqlPool; redis?: Redis; dispose(): Promise<void>`。
   - 新增 `private readonly pendingPool = new Map<string, Promise<PooledSql>>()` 与私有方法 `getOrCreatePooled(key: string, create: () => Promise<PooledSql>): Promise<PooledSql>`:先查 `this.pool.get(key)` 返回现成条目;再查 `pendingPool.get(key)` 返回 in-flight promise(**首连去重**);否则 `const creation = (async () => { const entry = await create(); this.pool.set(key, entry); return entry; })()`,`pendingPool.set(key, creation)`,`finally` 中仅当 `pendingPool.get(key) === creation` 时删除。create 失败时不得写入 `pool`。
   - `getPgClient` 改为返回 `PgPool`:`const { Pool } = await import('pg');`(**动态 import,懒加载驱动**)然后 `new Pool({ host, port, database, user, password, ssl, connectionTimeoutMillis, max: 5 })`。给 pool 挂 `pool.on('error', ...)` 记 logger 并调用新的 `evictPooled(key, entry => entry.pg === pool)`,防止 idle 连接错误导致进程崩溃。`dispose` 调 `pool.end()`。
   - `getMysqlConnection` 改名语义为返回 `MysqlPool`:`mysql.createPool({ ...同参, connectionLimit: 5, connectTimeout })`。`mysql2/promise` 的顶层 import 可以保留(main 已顶层 import;若追求一致可同样 `await import('mysql2/promise')`,注意保留类型 import)。`dispose` 调 `pool.end()`。
   - 新增私有 `evictPooled(key, matches)`:pool Map 中该 key 条目匹配时删除并 dispose。
   - `attachPooledClient` 不变(赋值 `driverOptions.pgClient = await this.getPgClient(...)`,类型已放宽)。
   - `getRedisClient` 也走 `getOrCreatePooled`(消除同样的首连竞态)。
3. `src/db/PgClient.ts`:
   - 顶层 `import { Client } from 'pg'` 改为 `import type { Client, Pool } from 'pg'` + 私有 `connect()` 中自建连接时 `const { Client } = await import('pg')`。
   - 新增 `function isPgPool(candidate: Client | Pool): candidate is Pool { return typeof (candidate as Pool).totalCount === 'number'; }`。
   - `connect()`:注入的是 Pool 时直接返回 `{ client: options.pgClient, owned: false }` —— `pg.Pool` 与 `Client` 的 `query()` 签名兼容,`PgSession.client` 类型改为「最小查询接口」`{ query(sql, params?): Promise<...> }`,事务除外。
   - **事务注意点**:`executeTransaction` 不能直接在 Pool 上跑(每条语句可能路由到不同连接)。注入 Pool 时需 `const pc = await pool.connect()`,在该 `PoolClient` 上执行 `runSqlTransaction`,`finally` 中 `pc.release()`。
4. `src/db/MysqlClient.ts`:
   - 新增 `function isMysqlPool(candidate: Connection | Pool): candidate is Pool { return typeof (candidate as Pool).getConnection === 'function'; }`。
   - `MysqlSession` 增加可选 `pool?: Pool` 字段;`connect()` 注入 Pool 时 `{ connection: shared, pool: shared, owned: false }`(mysql2 Pool 的 `query/execute` 与 Connection 兼容)。
   - **事务注意点**:`executeTransaction` 遇 Pool 时 `const conn = await pool.getConnection()`,在单条连接上执行事务语句,`finally` 中 `conn.release()`。抽私有方法 `runStatements(connection, statements)` 复用。
5. 全程不改 `withSql`/`withRedis` 的调用协议;`disposePoolForConnection`/`disposeAll` 逻辑不变(dispose 现在收敛为 `pool.end()`)。

### Files
- modify: `src/db/ConnectionService.ts`、`src/db/DbClient.ts`、`src/db/PgClient.ts`、`src/db/MysqlClient.ts`
- create: 无
- do-not-touch: `src/db/resolveConnect.ts`、`src/ssh/*`(隧道逻辑不动)、`esbuild.config.mjs` 的 `external` 列表

### Tests
- 修改 `test/db/ConnectionService.test.ts`:
  - **首连去重**:mock `pg`(`vi.mock('pg', ...)`)让 `Pool` 构造计数;并发调用 `getPgClient(resolved)` 两次,断言 Pool 只构造 1 次,两次返回同一实例。
  - **失败不缓存**:第一次构造抛错,两个并发调用都 reject;第三次调用重新构造成功。
  - **dispose**:`invalidateConnection` 后 `pool.end` 被调用。
- 修改 `test/db/PgClient.test.ts` / `test/db/MysqlClient.test.ts`:
  - 注入 fake Pool(带 `totalCount`/`getConnection` 特征字段),断言 `executeQuery` 不再自建连接(fake `Client`/`createConnection` 未被调用)。
  - **事务走独占连接**:fake Pool 的 `connect()`/`getConnection()` 返回可断言的 fake PoolClient,`executeTransaction` 后断言 `release()` 被调用,且 BEGIN/COMMIT 都发在该 client 上。

### Acceptance
- [ ] Pg/MySQL 池化(`max`/`connectionLimit` = 5),Redis 保持单客户端但首连去重
- [ ] 并发首连只建一个 Pool,失败不污染缓存
- [ ] 事务在 Pool 模式下走独占连接并正确 release
- [ ] `pg` 驱动通过动态 `import()` 懒加载,`src/db/ConnectionService.ts`、`src/db/PgClient.ts` 顶层无 `pg` 值导入
- [ ] `npx vitest run test/db` 全绿;`npm run typecheck` 通过

### Out of scope
连接池大小可配置化;SSH 隧道并发管理;Redis 集群模式。

---

### TASK-P0-04: withTimeout 支持 onTimeout 回调
- Status: not-started
- Priority: P1
- Depends-on: 无
- Skip-if: `src/db/withTimeout.ts` 的 `withTimeout` 已有第 4 个参数 `onTimeout`

### Goal
查询超时后调用方有机会释放/重建底层连接,超时的查询不再无限占用池中连接。

### Current behavior
`src/db/withTimeout.ts`:`withTimeout(promise, ms, message)` 超时仅 `reject(new Error(message))`,原 promise 继续在后台运行——对应的数据库连接仍被占用直到查询自然结束。调用方(`src/webview/QueryPanel.ts` 的 `executeAndReply`/`fetchPage`、`src/webview/TableDataPanel.ts` 的 `runSql`)拿不到任何钩子做清理。

### Implementation
1. 修改 `src/db/withTimeout.ts` 签名:`withTimeout<T>(promise, ms, message, onTimeout?: () => void)`。`setTimeout` 回调中先 `reject(new Error(message))` 再 `onTimeout?.()`。**注意**:`onTimeout` 抛错不得影响 reject(可 try/catch 吞掉或让其自然冒泡到 unhandled——按 perf 分支实现是直接调用,建议 try/catch 包裹更稳)。原 promise settle 时仍 `clearTimeout`。
2. 调用点接入(最小改动,只接 TableDataPanel 一处即可满足本任务;QueryPanel 可同步接):
   - `src/webview/TableDataPanel.ts` `runSql`:第 4 参传 `() => void connectionService.invalidateConnection(connection.id)`,超时后销毁该连接的池(下一次查询重建)。**注意**:`invalidateConnection` 也会清 SchemaCache,这是期望行为(连接状态未知)。
   - `src/webview/QueryPanel.ts` `executeAndReply` 与 `fetchPage` 中的 `withTimeout` 同样传入。
3. 不改超时时长(30s)与错误文案(`t('Query timed out after 30s')`)。

### Files
- modify: `src/db/withTimeout.ts`、`src/webview/TableDataPanel.ts`、`src/webview/QueryPanel.ts`
- create: 无
- do-not-touch: `src/db/ConnectionService.ts` 的池实现(TASK-P0-03)

### Tests
修改 `test/db/withTimeout.test.ts`:
- `vi.useFakeTimers()`:pending promise + 30ms 超时,推进 30ms 后断言 reject 且 `onTimeout` 被调用 1 次。
- promise 先 resolve → `onTimeout` 不被调用。
- promise 先 reject → `onTimeout` 不被调用,原错误透传。
- `onTimeout` 抛错不改变 reject 结果(仍是超时 Error)。
- 不传 `onTimeout` 时行为与旧版完全一致(回归)。

### Acceptance
- [ ] `withTimeout` 第 4 参可选,旧调用零改动兼容
- [ ] 超时先 reject 后触发回调;promise 正常 settle 不触发
- [ ] TableDataPanel/QueryPanel 超时后使连接失效
- [ ] `npx vitest run test/db/withTimeout.test.ts` 全绿

### Out of scope
真正的服务端查询取消(pg cancel / KILL QUERY);超时时长配置化。

---

### TASK-P0-05: 删除 executeQuery 自动 COUNT;结果行硬上限
- Status: not-started
- Priority: P0
- Depends-on: TASK-P0-09(建议先落 queryGuard 包装,保证上限语义一致)
- Skip-if: `src/db/PgClient.ts`、`src/db/MysqlClient.ts` 中不存在 `tryGetTotalCount`,且存在 `MAX_RESULT_ROWS`

### Goal
执行一条 SELECT 不再隐式多跑一次全表 COUNT(大表上耗时减半以上);任何查询最多向 webview 传输 5000 行,不再因大结果集卡死 extension host。

### Current behavior
- `src/db/PgClient.ts` `executeQuery`(30–56 行):每次先 `await this.tryGetTotalCount(client, normalizedSql, params)`——对不含 LIMIT/OFFSET 的 SQL 包一层 `SELECT COUNT(*)::bigint FROM (sql)` 执行(277–295 行)。即**每条无 LIMIT 的查询都是两次执行**,COUNT 可能全表扫描。`truncated: rows.length >= 1000` 是猜测值。
- `src/db/MysqlClient.ts` `executeQuery`(24–52 行)与 `tryGetTotalCount`(332–350 行):同构。
- 行数无硬上限:`ensureSelectLimit` 只对裸 `SELECT` 且不含 `\blimit \d+` 的 SQL 追加 LIMIT 1000(TASK-P0-09 之前,`WITH` 开头与内层含 LIMIT 的语句完全不设限),`rows` 全量进内存并整体 `postMessage` 给 webview。
- `totalCount` 消费方:`webview/components/dbx/DbxDataGrid.vue` 的 `totalPages`/footer;`TableDataPanel` 自己跑独立 `countSql`(不受影响);`QueryPanel` 的 executeQuery 路径依赖此隐式 COUNT(删除后 footer 不显示总数,属预期)。

### Implementation
1. `src/db/PgClient.ts`:
   - 删除 `tryGetTotalCount` 方法、`parseTotalCount` 函数、`stripTrailingSemicolon` 中仅为 COUNT 服务的调用(`normalizedSql` 变量一并清理)。
   - `executeQuery` 返回值:`totalCount` 字段不再填(保持 `QueryResult.totalCount?: number` 类型不动,留给 TableDataPanel 的显式 COUNT 用)。
   - 顶部加 `const MAX_RESULT_ROWS = 5000;`。取回 `result.rows` 后:`const rows = raw.length > MAX_RESULT_ROWS ? raw.slice(0, MAX_RESULT_ROWS) : raw;`,`truncated: raw.length > MAX_RESULT_ROWS`(替换掉 `rows.length >= 1000` 的猜测)。
   - **注意**:这是驱动取回后的兜底截断;第一道防线是 TASK-P0-09 的 `ensureSelectLimit` 包装(LIMIT 1000)。两者都要有——`executeUpdate` 路径、guard 绕过(如 `SHOW`、非 SELECT 返回行的语句)仍靠硬上限兜底。
2. `src/db/MysqlClient.ts`:同样删除 `tryGetTotalCount`/`parseTotalCount`,加 `MAX_RESULT_ROWS = 5000` 截断与真实 `truncated`。
3. 消费方检查(只验证,不需改):
   - `src/webview/TableDataPanel.ts`:`totalCount ?? dataResult.totalCount` 回退分支中 `dataResult.totalCount` 变为恒 undefined,逻辑仍正确。
   - `webview/views/QueryWorkspace.vue` / `DbxDataGrid.vue`:`totalCount === undefined` 时 footer 不显示总数、下一页按钮不禁用,现有模板已处理(`v-if="result.totalCount !== undefined"`)。
4. 全局搜索 `tryGetTotalCount` 确认无残留引用。

### Files
- modify: `src/db/PgClient.ts`、`src/db/MysqlClient.ts`
- create: 无
- do-not-touch: `src/db/sqlPagination.ts` 的 `parseTotalCount`(TableDataPanel 显式 COUNT 仍用)、`src/db/types.ts`

### Tests
修改 `test/db/PgClient.test.ts`、`test/db/MysqlClient.test.ts`(沿用现有 fake client/connection 注入模式):
- **不再自动 COUNT**:注入 fake `pgClient`/`mysqlConnection` 记录收到的 SQL;`executeQuery(options, 'SELECT * FROM t')` 后断言只执行了 1 条语句,且不含 `COUNT(*)`。
- **硬上限**:fake 返回 6000 行,断言 `result.rows.length === 5000`、`truncated === true`、`rowCount === 5000`。
- **不足上限**:返回 10 行时 `truncated === false`。
- **totalCount 为 undefined**:断言返回对象 `totalCount` 字段为 undefined。

### Acceptance
- [ ] Pg/MySQL `executeQuery` 均为单次执行,无隐式 COUNT
- [ ] 两个客户端都有 `MAX_RESULT_ROWS = 5000` 截断且 `truncated` 准确
- [ ] `rg tryGetTotalCount src/` 无结果
- [ ] `npx vitest run test/db/PgClient.test.ts test/db/MysqlClient.test.ts` 全绿,`test/webview` 不回归

### Out of scope
TableDataPanel 的显式 COUNT 缓存(TASK-P0-11);游标式流式读取。

---

### TASK-P0-06: Redis 大 key 分页读取
- Status: not-started
- Priority: P0
- Depends-on: 无
- Skip-if: `src/db/RedisClient.ts` 存在 `REDIS_COLLECTION_PAGE_SIZE`

### Goal
打开一个百万元素的 list/set/zset/hash key 时,面板秒开且只传第一页(200 个元素),不再把整个集合拉进扩展进程。

### Current behavior
`src/db/RedisClient.ts` `readKeyValue`(272–317 行)按类型全量读取:
- `hash` → `hgetall(key)`(全部 field)
- `list` → `lrange(key, 0, -1)`(全部元素)
- `set` → `smembers(key)`(全部成员)
- `zset` → `zrange(key, 0, -1, 'WITHSCORES')`(全部成员)
- `stream` → `xrange(key, '-', '+', 'COUNT', 100)`(已有 100 上限,OK)
`truncateHash/truncateStringArray/truncateZset` 只截断**单个元素的字符串长度**(256KB),不限制**元素数量**。`getKey` 返回的 `RedisKeyDetail`(`src/db/redisTypes.ts`)没有元素总数/分页字段。

### Implementation
1. `src/db/RedisClient.ts` 顶部加常量:`export const REDIS_COLLECTION_PAGE_SIZE = 200;`、`export const REDIS_STREAM_PAGE_SIZE = 100;`。
2. 改 `readKeyValue` 各分支为分页读取(第一页):
   - `list` → `lrange(key, 0, REDIS_COLLECTION_PAGE_SIZE - 1)`,总数用 `llen(key)`。
   - `set` → 用 `sscan(key, '0', 'COUNT', REDIS_COLLECTION_PAGE_SIZE)` 取第一批(**不要** `smembers`),总数用 `scard(key)`。注意 SSCAN 返回数量不精确,按返回值截到 PAGE_SIZE。
   - `zset` → `zrange(key, 0, REDIS_COLLECTION_PAGE_SIZE - 1, 'WITHSCORES')`,总数 `zcard(key)`。
   - `hash` → `hscan(key, '0', 'COUNT', REDIS_COLLECTION_PAGE_SIZE)` 第一批,总数 `hlen(key)`。
   - `stream` → 保持 `COUNT REDIS_STREAM_PAGE_SIZE`,总数 `xlen(key)`。
   - `string` 分支不变(`normalizeRedisString` 已有 256KB 截断)。
3. `src/db/redisTypes.ts` 的 `RedisKeyDetail` 增加可选字段:`totalElements?: number`(集合总元素数)。`truncated` 语义扩展为「元素数量或元素内容被截断」:当 `totalElements > 返回元素数` 时置 true。
4. `src/webview/RedisBrowserPanel.ts` `redisGet` 分支的 postMessage payload 加 `totalElements: detail.totalElements`;`webview/stores/redisBrowser.ts` 的 `RedisKeyDetailState`/`RedisKeyDetailMessage` 加同名可选字段;`webview/views/RedisBrowser.vue` 在 detail 头部展示「已加载 N / 共 M」(利用现有 truncated 提示位置,文案走 `t()`)。
5. **注意点**:ioredis 的 `sscan/hscan` 返回 `[cursor, string[]]`;hash 的扁平数组要按 `[field, value]` 对折;保持对每个元素继续套 `truncateString`/`normalizeRedisString`(内容截断逻辑不变)。

### Files
- modify: `src/db/RedisClient.ts`、`src/db/redisTypes.ts`、`src/webview/RedisBrowserPanel.ts`、`webview/stores/redisBrowser.ts`、`webview/views/RedisBrowser.vue`
- create: 无
- do-not-touch: `scanAllKeys`/`scanKeys`(key 扫描已有 COUNT 与 maxKeys)、`RedisPubSubManager`

### Tests
修改 `test/db/RedisClient.test.ts`(沿用现有注入 fake redis client 的模式:`options.redis` + `pooledDatabase`):
- fake client 实现 `type/ttl/llen/lrange/scard/sscan/zcard/zrange/hlen/hscan`,记录调用参数。
- **list**:`llen` 返回 1000,断言 `lrange` 被调用且 stop 参数为 199;`detail.totalElements === 1000`、`truncated === true`、`value.length === 200`。
- **set**:断言调用的是 `sscan` 而非 `smembers`。
- **hash**:`hscan` 扁平数组正确对折为 Record;`hlen` 大于返回数时 `truncated === true`。
- **zset**:WITHSCORES 解析不回归(member/score 对)。
- **小集合**:元素数 < 200 时 `truncated === false`(在无内容截断前提下)。

### Acceptance
- [ ] list/set/zset/hash 首屏最多读 200 元素,stream 100
- [ ] `RedisKeyDetail.totalElements` 返回集合总数,webview 有「已加载/总数」提示
- [ ] 不再调用 `smembers`/`hgetall`/`lrange 0 -1`/`zrange 0 -1`
- [ ] `npx vitest run test/db/RedisClient.test.ts test/webview/redisBrowserStore.test.ts` 全绿

### Out of scope
后续页的「加载更多」交互(仅首屏分页 + 总数提示);SCAN 游标透传到 UI。

---

### TASK-P0-07: Redis CLI 拒绝 KEYS/FLUSHALL 等危险命令 + 输出截断
- Status: not-started
- Priority: P0
- Depends-on: 无
- Skip-if: `src/db/RedisClient.ts` 存在 `REDIS_BLOCKED_CLI_COMMANDS` 与 `assertCliCommandAllowed`

### Goal
在内嵌 CLI 中误敲 `KEYS *`、`FLUSHALL`、`MONITOR` 时立即得到明确报错,而不是阻塞 Redis 服务端/挂死扩展;超大回包不再整包塞给 webview。

### Current behavior
`src/db/RedisClient.ts` `executeRawCommand`(403–422 行):`parseCommandTokens` 分词后直接 `session.client.call(command, ...args)`,**任何命令都放行**——`KEYS *` 在大库上阻塞服务端;`FLUSHALL`/`FLUSHDB` 一键清库无确认;`MONITOR`/`DEBUG SLEEP` 会挂死该连接;`SHUTDOWN` 直接停服。`formatRedisCliOutput` 递归格式化**无输出长度上限**,大数组回包会生成超大字符串并整体 postMessage(`src/webview/RedisBrowserPanel.ts` `redisExecuteCli` 分支)。

### Implementation
1. `src/db/RedisClient.ts` 顶部加:
   - `const REDIS_BLOCKED_CLI_COMMANDS = new Set(['KEYS', 'FLUSHALL', 'FLUSHDB', 'MONITOR', 'SHUTDOWN', 'DEBUG']);`
   - `export const REDIS_CLI_OUTPUT_MAX_CHARS = 1_000_000;`
2. 新增函数 `function assertCliCommandAllowed(tokens: string[]): void`:取 `tokens[0].toUpperCase()`,命中黑名单时 `throw new Error(...)`,错误文案说明替代方案(如 `KEYS` → 提示改用 `SCAN`)。在 `executeRawCommand` 中 `parseCommandTokens` 之后、`connect` **之前**调用(被拒命令连连接都不建)。**注意**:`executeRawCommand` 现有 catch 会把错误转成 `(error) ${msg}` 字符串返回,黑名单错误走同一路径即可,webview 现有 `isError: result.startsWith('(error)')` 判断自动生效。
3. 输出截断:`executeRawCommand` 中 `formatRedisCliOutput(result)` 之后,若 `formatted.length > REDIS_CLI_OUTPUT_MAX_CHARS`,截断到上限并追加 `\n... (output truncated)`。不改 `formatRedisCliOutput` 递归本身(截断放在出口,实现简单;若想在递归内提前止损可加可选 budget 参数,不强制)。
4. 可选加固:给 `client.call` 包 `withTimeout(…, 10_000, 'Redis command timed out after 10s')`(常量 `REDIS_COMMAND_TIMEOUT_MS = 10_000`),防未列入黑名单的阻塞命令挂死;超时错误同样落入 `(error)` 路径。

### Files
- modify: `src/db/RedisClient.ts`
- create: 无
- do-not-touch: `webview/views/RedisBrowser.vue` 的 CLI UI(错误展示复用现有 `(error)` 通道)、`parseCommandTokens`

### Tests
修改 `test/db/RedisClient.test.ts`:
- 对 `KEYS`、`keys`(小写)、`FLUSHALL`、`FLUSHDB`、`MONITOR`、`SHUTDOWN`、`DEBUG` 逐个断言:`executeRawCommand` 返回以 `(error)` 开头,且 fake client 的 `call` **未被调用**、`connect` 未发生(fake 计数)。
- `SCAN 0 COUNT 10` 等安全命令正常透传到 `call`。
- fake `call` 返回一个 200 万字符的字符串数组,断言返回值长度 ≤ `REDIS_CLI_OUTPUT_MAX_CHARS + 尾缀`,以 `(output truncated)` 结尾。
- 引号分词回归:`SET k "a b"` 仍正确(现有 `parseCommandTokens` 测试保留)。

### Acceptance
- [ ] 黑名单命令(大小写不敏感)在建连前被拒,返回 `(error)` 文案含替代建议
- [ ] CLI 输出超过 1,000,000 字符被截断并有明确标记
- [ ] 安全命令行为不变
- [ ] `npx vitest run test/db/RedisClient.test.ts` 全绿

### Out of scope
黑名单可配置化;`CONFIG`/`CLIENT KILL` 等更细粒度权限;MONITOR 的流式支持。

---

### TASK-P0-08: Redis pub/sub 消息微批转发
- Status: not-started
- Priority: P1
- Depends-on: 无
- Skip-if: `src/webview/RedisBrowserPanel.ts` 存在 `REDIS_PUBSUB_FLUSH_INTERVAL_MS` 或 `flushPubSubMessages`

### Goal
订阅高频 channel(如每秒数千条)时,webview 每 80ms 最多收到一次 postMessage,UI 不再被逐条消息打爆。

### Current behavior
- `src/webview/RedisBrowserPanel.ts` `redisPubSubInit` 分支(239–250 行):`pubSubManager.startSession(panelId, options, (msg) => { panel.webview.postMessage({ type: 'redisPubSubMessage', panelId, payload: msg }); })` —— **每条消息一次 postMessage**(跨进程序列化)。
- `src/db/RedisPubSubManager.ts` `startSession`(35–50 行):ioredis `message`/`pmessage` 事件逐条回调 `onMessage`。
- `webview/views/RedisBrowser.vue`(647 行起):每条 `redisPubSubMessage` 调 `store.addPubSubMessage`;`webview/stores/redisBrowser.ts` `addPubSubMessage`(251–256 行)`unshift` + 500 条上限,逐条触发响应式重渲染。

### Implementation
1. `src/webview/RedisBrowserPanel.ts`:
   - 顶部加 `const REDIS_PUBSUB_FLUSH_INTERVAL_MS = 80;`。
   - 在 `RedisBrowserPanel.open` 作用域内(panel 级)维护:`let pubSubBuffer: RedisPubSubMessage[] = []; let pubSubFlushTimer: ReturnType<typeof setTimeout> | undefined;`。
   - 定义 `const flushPubSubMessages = () => { pubSubFlushTimer = undefined; if (pubSubBuffer.length === 0) return; const batch = pubSubBuffer; pubSubBuffer = []; panel.webview.postMessage({ type: 'redisPubSubBatch', panelId, payload: batch }); };`
   - `startSession` 的回调改为:`pubSubBuffer.push(msg); if (!pubSubFlushTimer) { pubSubFlushTimer = setTimeout(flushPubSubMessages, REDIS_PUBSUB_FLUSH_INTERVAL_MS); }`。**注意**:buffer 也要设上限(如 2000 条,超过丢最旧),防 webview 卡顿期间无限增长。
   - `panel.onDidDispose` 中 `clearTimeout(pubSubFlushTimer)`。
2. `webview/views/RedisBrowser.vue`:`bridge.on('redisPubSubMessage', ...)` 改为监听 `'redisPubSubBatch'`,payload 为数组,调用新的 `store.addPubSubMessages(batch)`。
3. `webview/stores/redisBrowser.ts`:新增 `addPubSubMessages(msgs: RedisPubSubMessagePayload[]): void` —— 一次性 `pubSubMessages.value = [...msgs.slice().reverse(), ...pubSubMessages.value].slice(0, 500)`(单次赋值只触发一次响应式更新;保持现有「新消息在前、上限 500」语义)。保留旧 `addPubSubMessage` 供兼容或删除并修正调用点。
4. `src/db/RedisPubSubManager.ts` 不改(批处理放在 panel 层,manager 保持逐条回调的简单契约)。

### Files
- modify: `src/webview/RedisBrowserPanel.ts`、`webview/views/RedisBrowser.vue`、`webview/stores/redisBrowser.ts`
- create: 无
- do-not-touch: `src/db/RedisPubSubManager.ts`

### Tests
- 修改 `test/webview/redisBrowserStore.test.ts`:
  - `addPubSubMessages([m1, m2, m3])` 后 `pubSubMessages` 顺序为 `[m3, m2, m1, ...旧]`(与逐条 unshift 等价)。
  - 一次灌入 600 条,长度截为 500。
- 修改 `test/db/RedisPubSubManager.test.ts`:确认现有逐条回调契约不回归(不需新增)。
- 面板层微批逻辑若难以脱离 vscode 测试,可把「buffer + 定时 flush」抽为纯函数/小类(如 `createMicroBatcher(flush, intervalMs, maxBuffer)`)放 `src/utils/`,新建 `test/utils/microBatcher.test.ts` 用 fake timers 断言:80ms 窗口内 N 条消息只触发一次 flush、flush 后计时器清零、超上限丢弃最旧。

### Acceptance
- [ ] 高频消息按 ≤ 每 80ms 一次的频率批量 postMessage
- [ ] store 单次批量插入只触发一次响应式更新,500 条上限保持
- [ ] panel dispose 时清理定时器
- [ ] 相关 vitest 全绿

### Out of scope
消息持久化;订阅端背压协商;UI 虚拟滚动。

---

### TASK-P0-09: queryGuard 用子查询包装 LIMIT(覆盖 SELECT 与 WITH)
- Status: not-started
- Priority: P0
- Depends-on: 无
- Skip-if: `src/db/queryGuard.ts` 存在 `atdb_limited` 或 `ALREADY_WRAPPED_RE`

### Goal
`WITH ... SELECT` 与「内层子查询带 LIMIT」的查询也被强制限流,任何走 `executeQuery` 的语句最多返回 1000 行(第一道防线)。

### Current behavior
`src/db/queryGuard.ts` `ensureSelectLimit`(全文 13 行):
- `^select\b` 才处理 → **`WITH` 开头的 CTE 完全不设限**。
- `\blimit\s+\d+` 命中就跳过 → **`SELECT * FROM (SELECT ... LIMIT 5) t` 这类内层 LIMIT 会被误判为已限流**,外层实际无限制。
- 直接尾部追加 ` LIMIT ${limit}`。
调用点:`PgClient.executeQuery`、`MysqlClient.executeQuery`(均第 30/36 行附近)、TASK-P0-14 将在 `BridgeServer` 复用。

### Implementation
1. 重写 `src/db/queryGuard.ts` 的 `ensureSelectLimit(sql, limit = 1000)`:
   - `const trimmed = sql.trim().replace(/;+\s*$/, '');`(保留现有去分号)。
   - 前缀判断改为 `/^(select|with)\b/i`,不命中(INSERT/UPDATE/SHOW 等)原样返回 `trimmed`。
   - 幂等保护:顶部加 `const ALREADY_WRAPPED_RE = /^select\s+\*\s+from\s*\([\s\S]+\)\s+as\s+atdb_limited\s+limit\s+\d+\s*$/i;`,命中直接返回(防止分页 SQL 回流 `executeQuery` 时层层套娃——`TableDataPanel` 的 `rebuildSql` 输出会再次经过 guard)。
   - 其余情况一律返回 `` `SELECT * FROM (${trimmed}) AS atdb_limited LIMIT ${limit}` ``。**删除** `\blimit\s+\d+` 的跳过逻辑(外层包装对已带 LIMIT 的语句无害:`LIMIT 50` 内层生效,外层 1000 只是兜底)。
2. **注意点**:
   - 包装后 Pg 返回的列名保持不变(外层 `SELECT *` 透传);MySQL 对子查询要求别名,`AS atdb_limited` 已满足。
   - `WITH` 语句被包装为 `SELECT * FROM (WITH ... SELECT ...) AS atdb_limited LIMIT n` —— PostgreSQL 8.4+ 与 MySQL 8.0+ 均支持子查询内 CTE。
   - `limit` 参数化:TASK-P0-14 会以自定义 limit 调用,函数签名保持 `(sql, limit = DEFAULT_LIMIT)` 不变。
3. 检查两个客户端调用点无需改动(仍 `ensureSelectLimit(sql)`)。

### Files
- modify: `src/db/queryGuard.ts`
- create: 无
- do-not-touch: `src/db/sqlPagination.ts`(其 `atdb_page`/`atdb_count` 别名与本 guard 的 `atdb_limited` 独立)

### Tests
修改 `test/db/queryGuard.test.ts`:
- `SELECT * FROM t` → `SELECT * FROM (SELECT * FROM t) AS atdb_limited LIMIT 1000`。
- `WITH x AS (SELECT 1) SELECT * FROM x` → 被包装(此前不处理)。
- `SELECT * FROM (SELECT id FROM t LIMIT 5) sub` → **仍被包装**(内层 LIMIT 不再豁免)。
- 幂等:对上一条的输出再调一次 `ensureSelectLimit`,结果不变(不二次包装)。
- `INSERT INTO ...`、`UPDATE ...`、`SHOW TABLES` → 原样返回(仅去尾分号)。
- 自定义 limit:`ensureSelectLimit(sql, 100)` 输出 `LIMIT 100`。
- 尾分号:`SELECT 1;;` → 包装前分号被剥掉。

### Acceptance
- [ ] SELECT 与 WITH 一律外层包装 `atdb_limited` + LIMIT
- [ ] 对 guard 自身输出幂等
- [ ] 非查询语句不受影响
- [ ] `npx vitest run test/db/queryGuard.test.ts` 全绿,`test/db/PgClient.test.ts`/`MysqlClient.test.ts` 中受影响的 SQL 断言同步更新

### Out of scope
完整 SQL parser;对 `EXPLAIN`/`VALUES` 等语句的特判。

---

### TASK-P0-10: QueryPanel schemaContext 去 N+1:一条 information_schema 查询取全部列
- Status: not-started
- Priority: P0
- Depends-on: 无
- Skip-if: `src/webview/QueryPanel.ts` 存在 `buildSchemaColumnsQuery` 与 `groupSchemaColumns`

### Goal
打开查询面板时,自动补全的 schema 上下文从「1 + N 条查询」(100 表 = 101 条)降为固定 2 条(listTables + 一条全库列查询),面板就绪时间在多表库上从秒级降到百毫秒级。

### Current behavior
`src/webview/QueryPanel.ts` `loadSchemaContext`(278–294 行):`ready` 消息处理时调用——`client.listTables(options, database)` 之后,对**每个表**并发执行 `client.listColumns(options, database, table)`(`Promise.all(tables.map(...))`)。`PgClient.listColumns`/`MysqlClient.listColumns` 每次都是一条 `information_schema.columns WHERE table_name = ?` 查询;main 上池是单连接(见 TASK-P0-03),这些"并发"实际串行排队。

### Implementation
1. 在 `src/webview/QueryPanel.ts` 新增两个**导出**的纯函数(导出便于单测):
   - `export function buildSchemaColumnsQuery(driver: SupportedDriver, database: string): { sql: string; params: unknown[] }`:
     - postgresql → `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`,params `[]`。
     - mysql → `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = ? ORDER BY table_name, ordinal_position`,params `[database]`。
   - `export function groupSchemaColumns(rows: Array<Record<string, unknown>>, tables: string[]): Record<string, Array<{ name: string; dataType: string }>>`:按 `table_name` 分组;**注意** MySQL 的 information_schema 列名大小写在不同版本/配置下可能是 `TABLE_NAME`,取值时用大小写回退(参考 `MysqlClient.rowField` 的做法,本地实现 `readSchemaField(row, field)`);只保留 `tables` 集合内的表(排除 listTables 未返回的视图/系统表);结果保证每个 table key 都存在(缺省空数组)。
2. 重写 `loadSchemaContext`:
   - `const tables = await client.listTables(options, database);`
   - `const { sql, params } = buildSchemaColumnsQuery(connection.driver, database); const result = await client.executeQuery(options, sql, params);`
   - `const columns = groupSchemaColumns(result.rows, tables); return { tables, columns };`
   - **注意点 1**:`executeQuery` 会经过 TASK-P0-09 的 guard 包装并带 LIMIT 1000——大库列数可能超过 1000。规避:列查询直接绕开 guard 不可行(guard 在 client 内),因此**用 `ensureSelectLimit` 不可控的场景下改走更高的显式 LIMIT**:在 SQL 末尾自带 `LIMIT 50000`(guard 外层 1000 会截断!)。正确做法:**列上下文只是补全用途,超 1000 行截断可接受**;在 `groupSchemaColumns` 的注释中说明截断后果(部分表无补全),或在 catch/降级路径记录。二选一,推荐接受截断并写明。
   - **注意点 2**:整个 `ready` 处理要包 try/catch(main 上没有!schema 加载失败会导致 unhandled rejection 且 webview 永远收不到 schemaContext)——失败时 postMessage 空的 `{ tables: [], columns: {} }`。
3. 保持 postMessage 消息结构不变(`type: 'schemaContext'`)。

### Files
- modify: `src/webview/QueryPanel.ts`
- create: `test/webview/QueryPanel.test.ts`
- do-not-touch: `src/db/PgClient.ts`/`MysqlClient.ts` 的 `listColumns`(TableDataPanel/updateCell 仍在用)

### Tests
新建 `test/webview/QueryPanel.test.ts`(只测导出的纯函数,不实例化 panel):
- `buildSchemaColumnsQuery('postgresql', 'db')`:SQL 含 `table_schema = 'public'`、无参数;`('mysql', 'db')`:占位符 `?` + params `['db']`。
- `groupSchemaColumns`:小写行 `{ table_name, column_name, data_type }` 与大写行 `{ TABLE_NAME, ... }` 都能分组;不在 `tables` 列表中的行被丢弃;`tables` 中无列的表返回 `[]`;列顺序保持输入顺序。
- 集成路径(可选):fake `DbClient` 记录 `executeQuery`/`listColumns` 调用次数,直接调用导出的 `loadSchemaContext`(需将其导出),断言 `listColumns` 0 次、`executeQuery` 1 次。

### Acceptance
- [ ] schema 上下文总查询数 = 2(listTables + 列查询),`listColumns` 不再按表循环
- [ ] MySQL 大写列名兼容;失败时降级为空上下文且不产生 unhandled rejection
- [ ] `npx vitest run test/webview/QueryPanel.test.ts` 全绿

### Out of scope
补全上下文的持久化缓存;跨 schema(非 public)支持。

---

### TASK-P0-11: TableDataPanel 面板复用 + COUNT 缓存 + BLOB 列占位投影
- Status: not-started
- Priority: P0
- Depends-on: TASK-P0-05(totalCount 语义)、TASK-P0-09(guard 幂等,分页 SQL 回流安全)
- Skip-if: `src/webview/TableDataPanel.ts` 存在 `activeDataPanels`、`buildProjectedSelect`、`buildCountCacheKey` 中任意两个

### Goal
重复点击同一张表复用已开面板(秒回);翻页不再每页跑一次 COUNT;含 BLOB 列的表打开时只传字节数占位符,不传二进制内容。

### Current behavior
`src/webview/TableDataPanel.ts`:
- **无复用**:`open()` 每次 `createWebviewPanel`(82–91 行),同一表连点 N 次开 N 个面板,每个都全量加载(对比:`RedisBrowserPanel` 已有 `activePanels` Map + `reveal`)。
- **每页 COUNT**:`ready/reload`(140–143 行)与 `fetchPage`(197–200 行)都 `Promise.all([dataResult, countResult])`,`page.countSql` 是 `SELECT COUNT(*) FROM (SELECT * FROM (baseSql) atdb_page [WHERE...]) atdb_count` —— 同一 WHERE 条件下翻页,每页都重复全表 COUNT。
- **BLOB 全量传输**:`baseSql = buildSelectAllFromTable(...)` 即 `SELECT * FROM "t"`;`tableMeta.readOnlyColumns` 用 `isBinaryDataType`(`src/db/tableMeta.ts` 13–18 行)仅标记禁编辑,查询仍拉全部字节并 postMessage 到 webview。

### Implementation
1. **面板复用**(仿照 `src/webview/RedisBrowserPanel.ts` 的 `activePanels`):
   - 模块级 `const activeDataPanels = new Map<string, { panel: vscode.WebviewPanel; panelId: string }>();`,key 为 `` `${connection.id}:${database}:${table}` ``。
   - `open()` 开头:命中时 `existing.panel.reveal(vscode.ViewColumn.Active); return;`。
   - 创建成功后 `activeDataPanels.set(key, { panel, panelId })`;`panel.onDidDispose` 中 `activeDataPanels.delete(key)`(保留现有 `unregisterQueryPanel`)。
2. **COUNT 缓存**:
   - 新增导出纯函数 `export function buildCountCacheKey(options: RebuildSqlOptions): string`:序列化影响 COUNT 的字段——`customWhere`(trim 后)与 `filter`(column+value);**不含** offset/limit/sort/customOrderBy(它们不影响总数)。例如 `` `w:${customWhere ?? ''}|f:${filter?.column ?? ''}=${filter?.value ?? ''}` ``。
   - `open()` 作用域内 `const countCache = new Map<string, number | undefined>();`。
   - `ready/reload` 与 `fetchPage` 中:算 key,`countCache.has(key)` 则跳过 countSql 只跑 dataResult;miss 时照旧并行跑 COUNT 并 `countCache.set(key, totalCount)`。
   - **失效**:`message.type === 'reload'`、`commit` 成功后、`executeSql`/`confirmDestructive` 执行自定义 SQL 后,`countCache.clear()`(数据可能已变)。
3. **BLOB 占位投影**:
   - 新增导出纯函数 `export function buildProjectedSelect(driver: SupportedDriver, table: string, columns: Array<{ name: string; dataType: string }>): string`:无二进制列时返回 `buildSelectAllFromTable(driver, table)` 原样;有二进制列(用 `isBinaryDataType` 判断)时生成显式列清单——普通列 `quoteIdentifier(driver, name)`,二进制列替换为字节长度表达式并**别名回原列名**:postgresql → `('[BLOB ' || COALESCE(octet_length("col"), 0) || ' bytes]') AS "col"`,mysql → `` CONCAT('[BLOB ', COALESCE(LENGTH(`col`), 0), ' bytes]') AS `col` ``。
   - `open()` 中 `baseSql` 的构造延迟到 `columnMeta` 就绪后:`ready` 分支里 `listColumns` 之后计算 `baseSql = buildProjectedSelect(connection.driver, table, columnMeta)`(把 `const baseSql` 改为 `let`,初始值仍为 `buildSelectAllFromTable`,首次 ready 后覆盖)。`rebuildSql` 调用点不变(它包子查询,投影透明)。
   - **注意**:`commit` 后回读的 `` `${baseSql} LIMIT 50` `` 同样自动获得投影;`quoteIdentifier` 来自 `src/db/sqlIdentifiers.ts`,列名转义务必复用它。
4. 保持消息协议(`queryResult`/`pageResult`/`tableMeta`)不变。

### Files
- modify: `src/webview/TableDataPanel.ts`
- create: `test/webview/TableDataPanel.test.ts`
- do-not-touch: `src/db/sqlPagination.ts`、`webview/views/TableDataView.vue`(BLOB 占位对前端透明)

### Tests
新建 `test/webview/TableDataPanel.test.ts`(测导出纯函数):
- `buildCountCacheKey`:仅 offset/limit/sort 不同的两组 options key 相同;customWhere 或 filter 不同则 key 不同。
- `buildProjectedSelect`:
  - 无二进制列 → 与 `buildSelectAllFromTable` 输出一致。
  - postgresql 含 `bytea` 列 → 输出含 `octet_length("data")` 且 `AS "data"`,其余列被正确引用。
  - mysql 含 `longblob` 列 → 输出含 ``LENGTH(`data`)`` 与 ``AS `data` ``。
  - 列名含特殊字符(如 `weird"col`)时引号转义正确(依赖 `quoteIdentifier` 行为)。
- 面板复用若需集成测试:`test-fixtures/vscode.ts` 的 `createWebviewPanel` 当前返回 `{ dispose }` 极简对象,需扩展 fixture(加 `webview.postMessage/onDidReceiveMessage/reveal/onDidDispose`)后断言二次 `open` 不再调用 `createWebviewPanel`;若 fixture 改动过大,可只保留纯函数测试并在 Acceptance 中人工验证复用。

### Acceptance
- [ ] 同一 `connection:database:table` 二次打开 reveal 旧面板
- [ ] 相同 WHERE/filter 下翻页只有第一次跑 COUNT;reload/commit/自定义 SQL 后缓存失效
- [ ] 含 BLOB 列的表,发给 webview 的行里对应列是 `[BLOB n bytes]` 字符串
- [ ] `npx vitest run test/webview/TableDataPanel.test.ts` 全绿

### Out of scope
BLOB 单元格「点击下载」;COUNT 的跨面板共享;`EXPLAIN` 估算行数替代 COUNT。

---

### TASK-P0-12: SchemaDiff 批量抓取元数据
- Status: not-started
- Priority: P0
- Depends-on: 无
- Skip-if: `src/db/diff/SchemaDiffService.ts` 存在 `fetchSchemaMetadata` 或 `METADATA_PAGE_SIZE`

### Goal
对比两个各含 N 张表的库,从「每表 4–5 条查询 × 2 库(≈10N 条,串行)」降到每库固定几条批量查询,百表库对比从分钟级降到秒级。

### Current behavior
`src/db/diff/SchemaDiffService.ts` `compareSchemas`(63–165 行):对 `allTableNames` **逐表串行** `await connectionService.withSql(..., getTableStructure)`——两侧都存在的表要各查一次(141–150 行)。`PgClient.getTableStructure` 每次 4 条查询(columns/indexes/FK/PK),`MysqlClient.getTableStructure` 每次 5 条 + `SHOW CREATE TABLE`。N=100 时约 900–1100 条查询。

### Implementation
1. 在 `SchemaDiffService` 新增私有方法 `fetchSchemaMetadata(connId: string, db: string, driver: 'postgresql' | 'mysql', tables: string[]): Promise<Map<string, TableStructure>>`,**整库批量**抓取后在内存按表分组:
   - 定义模块级 SQL 常量(全部带 `table_name` 列、按库过滤、`ORDER BY table_name, ...`):
     - `MYSQL_COLUMNS_SQL`:`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = ?`
     - `MYSQL_INDEXES_SQL`:`information_schema.statistics`(含 `non_unique, index_name, column_name, seq_in_index`)
     - `MYSQL_FOREIGN_KEYS_SQL`:`information_schema.key_column_usage WHERE referenced_table_name IS NOT NULL`
     - `PG_COLUMNS_SQL` / `PG_INDEXES_SQL`(基于 `pg_class`/`pg_index`,加 `t.relname AS table_name`,参考 `PgClient.getTableStructure` 中的索引 SQL 改成不按表过滤)/ `PG_FOREIGN_KEYS_SQL`
   - 执行方式:`connectionService.withSql(connId, opt => client.executeQuery(opt, sql, params), { database: db })`,每库 3 条查询(columns/indexes/FKs)。
   - **分页护栏**:因 `executeQuery` 被 guard 限制 1000 行(TASK-P0-09),批量元数据必须**显式分页**:常量 `METADATA_PAGE_SIZE = 1000`、`METADATA_ROW_LIMIT = 500_000`;私有 `fetchAllMetadataRows(runQuery, sql, params)` 循环追加 `LIMIT ${PAGE} OFFSET ${page*PAGE}`(guard 对已包装语句幂等,或直接在 SQL 里带 LIMIT/OFFSET 让外层包装不影响结果),直到返回行数 < PAGE 或累计超 ROW_LIMIT。
   - 分组:`readRowField(row, field)` 做大小写回退(同 `MysqlClient.rowField` 思路);组装每表的 `TableStructure`(columns/indexes/foreignKeys/primaryKeyColumns;`primaryKeyColumns` 从 index 行中 `PRIMARY`/`indisprimary` 提取,复用 `src/db/primaryKeyColumns.ts` 的辅助函数);无行的表给 `emptyStructure()`(全空数组)。
   - **DDL 例外**:`SHOW CREATE TABLE` 无法批量。仅对「源有目标无」需要 CREATE 语句的表,按需逐表调 `client.getTableStructure`(通常是少数),或 MySQL 下逐表 `SHOW CREATE TABLE`;PG 侧 main 本来就没有 DDL(`structure.ddl` 为 undefined,fallback 注释行),维持现状。
2. 重写 `compareSchemas` 主流程:
   - `listTables` 两侧(不变)→ `const [srcMeta, tgtMeta] = await Promise.all([fetchSchemaMetadata(源), fetchSchemaMetadata(目标)]);`
   - 逐表循环改为纯内存:`srcMeta.get(tableName)` / `tgtMeta.get(tableName)`,`diffTableStructure` 调用与产出结构完全不变。
   - 「added」表的 CREATE DDL 走上述按需路径。
3. `diffTableStructure` 与所有导出接口(`SchemaDiffResult` 等)不动——`SchemaDiffPanel`、`BridgeServer.db_compare_schemas`、`test/webview/schemaDiffStore.test.ts` 不受影响。

### Files
- modify: `src/db/diff/SchemaDiffService.ts`
- create: 无
- do-not-touch: `src/webview/SchemaDiffPanel.ts`、`webview/stores/schemaDiff.ts`、`src/db/PgClient.ts`/`MysqlClient.ts` 的 `getTableStructure`

### Tests
修改 `test/db/SchemaDiffService.test.ts`:
- fake `ConnectionService.withSql` + fake client:`executeQuery` 按 SQL 关键字返回预置的 columns/indexes/FK 行集,记录调用次数。
- **查询数**:对比 10 张表的两库,断言 `executeQuery` 调用次数为常数级(每库 3 条 × 分页 1 页 = 6 次,外加 listTables 2 次),`getTableStructure` 仅对 added 表调用。
- **正确性**:预置「目标缺一列」的行集,断言 `diffTableStructure` 产出 `type: 'added'` 列与 `ALTER TABLE ... ADD COLUMN` 迁移 SQL(复用现有断言模式)。
- **分页**:fake 第一页返回恰好 1000 行,断言发起第二页查询(OFFSET 1000)。
- **大小写**:MySQL 行用大写键(`TABLE_NAME`)仍能正确分组。
- 保留现有 `diffTableStructure` 单测不动。

### Acceptance
- [ ] 对比查询数与表数量无关(常数条 + 分页数)
- [ ] diff 结果与逐表版本一致(列/索引/FK/迁移 SQL)
- [ ] 元数据分页,单库超 50 万行元数据时安全截断
- [ ] `npx vitest run test/db/SchemaDiffService.test.ts` 全绿

### Out of scope
跨 driver 对比;视图/触发器/序列的 diff;DDL 生成质量改进。

---

### TASK-P0-13: 导出分页读取 + 让出事件循环;导入改用 executeUpdate
- Status: not-started
- Priority: P1
- Depends-on: TASK-P0-09(导出分页 SQL 与 guard 兼容)
- Skip-if: `src/db/export/DataExportService.ts` 存在 `EXPORT_PAGE_SIZE` 与 `yieldEventLoop`;`src/db/import/DataImportService.ts` 的 `importCsv` 调用 `client.executeUpdate`

### Goal
导出 5 万行表时扩展 host 不再被单次大结果集 + 同步字符串拼接冻结;CSV 导入不再为每批 INSERT 白跑 LIMIT 包装与结果解析。

### Current behavior
- `src/db/export/DataExportService.ts`:
  - `exportTableToCsv`(39–53 行):一条 `SELECT * FROM t LIMIT 50000` 拉全部行(经 TASK-P0-05 后会被截到 5000/经 guard 截到 1000——**现状会静默丢数据,必须分页**),再 `exportToCsv` 同步拼 5 万行字符串,期间事件循环被完全占住。
  - `exportTableToSqlDump`(58–110 行):同样一次 `LIMIT 50000` + 同步批量 INSERT 拼接。
- `src/db/import/DataImportService.ts` `importCsv`(110–139 行):每批 100 行拼 INSERT 后调 `client.executeQuery(connectOptions, sql)` —— INSERT 走 `executeQuery` 会经过 `ensureSelectLimit`(无害但多余)、组装 QueryResult(浪费),且 main 的 Pg `executeQuery` 还会尝试 `tryGetTotalCount`。语义上应是 `executeUpdate`。

### Implementation
1. `src/db/export/DataExportService.ts` 顶部加常量:`const EXPORT_PAGE_SIZE = 5000; const EXPORT_MAX_ROWS = 50000;` 与辅助 `function yieldEventLoop(): Promise<void> { return new Promise((r) => setImmediate(r)); }`(浏览器无关代码,extension host 是 Node,`setImmediate` 可用)。
2. 重写 `exportTableToCsv`:
   - 在单次 `withSql` 回调内循环:`SELECT * FROM ${quotedTable} LIMIT ${EXPORT_PAGE_SIZE} OFFSET ${page * EXPORT_PAGE_SIZE}`,**显式 LIMIT ≤ guard 阈值以下不适用**——注意 TASK-P0-09 后 guard 会外层包 LIMIT 1000!因此 `EXPORT_PAGE_SIZE` 必须 ≤ 1000,或定义 `const GUARD_PAGE_FLOOR = 1000;` 并取 `Math.min(EXPORT_PAGE_SIZE, GUARD_PAGE_FLOOR)` 作为实际页大小(推荐后者,注释说明与 `queryGuard` 的耦合)。
   - 第一页产出 header;每页 `exportToCsv` 式地增量拼接到 `string[]`(复用 `escapeCsvCell`);页间 `await yieldEventLoop()` 让出事件循环;累计行数达 `EXPORT_MAX_ROWS` 或返回行数 < 页大小时停止。
   - **列序稳定性**:以第一页 `dataResult.columns` 为准,后续页按该列序取值。
3. 重写 `exportTableToSqlDump` 的 data 部分:同样分页循环 + 每页生成 INSERT 批(保留 `batchSize=100` 的批内分组)+ 页间 `yieldEventLoop()`;DDL 部分不变。
4. `src/db/import/DataImportService.ts`:`await client.executeQuery(connectOptions, sql)` 改为 `await client.executeUpdate(connectOptions, sql, [])`;`result.importedRows += chunk.length` 逻辑不变(也可用返回的 affectedRows,但 CSV 语义下 chunk.length 更直观,保持现状)。每批之间加 `await yieldEventLoop()`(从 export 模块导出该辅助或本地复制,避免循环依赖——推荐本地小函数)。
5. 不改 `parseCsv`/`escapeCsvCell`/`formatSqlLiteral`。

### Files
- modify: `src/db/export/DataExportService.ts`、`src/db/import/DataImportService.ts`
- create: 无
- do-not-touch: `src/extension.ts` 的导出命令(TASK-P0-17 处理 dialog 顺序)

### Tests
- 修改 `test/db/DataExportService.test.ts`:
  - fake client `executeQuery` 记录每次 SQL;总数据 2500 行、页大小 1000 → 断言发起 3 次分页查询(OFFSET 0/1000/2000),CSV 行数 = 2500 + header。
  - 最后一页不满页即停止(不发起第 4 次)。
  - 达 `EXPORT_MAX_ROWS` 上限截停。
  - 列序:第二页返回乱序键的行,CSV 仍按第一页列序输出。
  - `exportToCsv` 纯函数现有断言(RFC4180 转义)保留。
- 修改 `test/db/DataImportService.test.ts`:
  - fake client 同时实现 `executeQuery`/`executeUpdate` 并计数;`importCsv` 后断言 `executeUpdate` 被调用、`executeQuery` 0 次。
  - 错误批次仍记入 `errors` 且后续批次继续(现有行为)。

### Acceptance
- [ ] 导出按 ≤1000 行/页分页,页间让出事件循环,总量上限 50000
- [ ] SQL dump 数据段同样分页
- [ ] 导入 INSERT 走 `executeUpdate`
- [ ] `npx vitest run test/db/DataExportService.test.ts test/db/DataImportService.test.ts` 全绿

### Out of scope
流式写盘(现仍整串返回后由 extension.ts 写文件);导出进度 UI;keyset 分页(OFFSET 足够)。

---

### TASK-P0-14: MCP db_execute_query 的 limit 参数生效 + 工具执行超时
- Status: not-started
- Priority: P0
- Depends-on: TASK-P0-09(用 `ensureSelectLimit(sql, limit)` 实现)、TASK-P0-04(超时用 `withTimeout`)
- Skip-if: `src/mcp/BridgeServer.ts` 存在 `DEFAULT_QUERY_ROW_LIMIT` 或 `TOOL_EXECUTION_TIMEOUT_MS`

### Goal
MCP 客户端(agent)调 `db_execute_query` 默认最多拿 100 行、可通过 limit 参数调节(上限 1000),坏查询 30s 强制超时,不再把 5000 行结果或挂死连接回传给模型。

### Current behavior
- `src/mcp/toolCatalog.ts` `db_execute_query` 的 inputSchema **已声明** `limit` 参数(101–104 行,"Maximum rows to return (default: 100)"),但 `src/mcp/BridgeServer.ts` `executeTool` 的 `db_execute_query` 分支(227–239 行)**完全忽略** `args.limit`,直接 `client.executeQuery(opt, sql)` —— 行数只受 guard/客户端上限(1000/5000)约束,与文档不符。
- `/invoke` 处理(134–155 行)对 `executeTool` 无超时:一个挂住的查询会占住 HTTP 请求直到 `BRIDGE_REQUEST_TIMEOUT_MS`(30s,node server 层)才被砍,且底层查询继续跑。

### Implementation
1. `src/mcp/BridgeServer.ts` 顶部加常量:`const TOOL_EXECUTION_TIMEOUT_MS = 30_000; const DEFAULT_QUERY_ROW_LIMIT = 100; const MAX_QUERY_ROW_LIMIT = 1000;`,并 `import { ensureSelectLimit } from '../db/queryGuard'; import { withTimeout } from '../db/withTimeout';`。
2. `db_execute_query` 分支:
   - 解析 limit:`const requestedLimit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : DEFAULT_QUERY_ROW_LIMIT;` 再 `const limit = Math.min(Math.max(requestedLimit, 1), MAX_QUERY_ROW_LIMIT);`。
   - `const guardedSql = ensureSelectLimit(sql, limit);` 用 `guardedSql` 执行。
   - 执行后兜底截断:`if (rows.length > limit) return { ...queryResult, rows: rows.slice(0, limit), truncated: true };`(防御非 SELECT 返回行、guard 幂等分支等边界)。
3. `/invoke` 分支:`executeTool(...)` 包 `withTimeout(executeTool(...), TOOL_EXECUTION_TIMEOUT_MS, \`Tool '${name}' timed out after 30s\`)`,超时错误落入现有 `ok: false` 响应体(status 200 + error.message)。
4. `src/mcp/toolCatalog.ts` 不需要改(schema 已有 limit);如 description 与实现上限不符可把 `description` 补充 `max: 1000`(1 行改动,可选)。

### Files
- modify: `src/mcp/BridgeServer.ts`(可选:`src/mcp/toolCatalog.ts` 一行文案)
- create: 无
- do-not-touch: `@at-series/mcp-hub` 相关协议常量、`/health`、`/tools` 路由

### Tests
修改 `test/mcp/BridgeServer.test.ts`(沿用现有 `createBridgeRequestHandler` + fake services 模式):
- **默认 limit**:fake client `executeQuery` 记录收到的 SQL;invoke `db_execute_query` 不带 limit,断言 SQL 含 `LIMIT 100`(且被 `atdb_limited` 包装)。
- **自定义 limit**:`limit: 5` → SQL 含 `LIMIT 5`;`limit: 99999` → clamp 到 `LIMIT 1000`;`limit: 0`/负数 → clamp 到 1;`limit: 'abc'` → 落默认 100。
- **兜底截断**:fake 返回 200 行而 limit=100,响应 rows 长度 100 且 `truncated: true`。
- **超时**:fake `executeQuery` 返回永不 settle 的 promise,`vi.useFakeTimers()` 推进 30s,断言响应 `ok: false` 且 error.message 含 `timed out`。
- 现有鉴权/路由断言保留。

### Acceptance
- [ ] limit 默认 100、clamp 到 [1, 1000],经 `ensureSelectLimit` 注入 SQL
- [ ] 超 limit 行数被切片且 `truncated: true`
- [ ] 所有工具执行有 30s 超时,超时返回结构化错误
- [ ] `npx vitest run test/mcp/BridgeServer.test.ts` 全绿

### Out of scope
逐工具差异化超时;查询取消;分页游标式 MCP 协议。

---

### TASK-P0-15: DbxDataGrid 渲染性能:去 deep watch、shallowRef、查找防抖、rAF 合帧
- Status: not-started
- Priority: P0
- Depends-on: 无
- Skip-if: `webview/components/dbx/DbxDataGrid.vue` 已 import `shallowRef` 且存在 `quickFilterTimer` 或 `paintFrameHandle`

### Goal
5000 行结果集下,翻页/输入过滤词/框选不再触发对全部行数据的深遍历,画布每帧最多重绘一次,输入过滤不逐键全量过滤。

### Current behavior
`webview/components/dbx/DbxDataGrid.vue` `<script setup>`:
- `watch(() => props.result, ..., { immediate: true, deep: true })`(972–986 行):**deep: true 对整个 result(可能 5000 行 × N 列)做深遍历比较**;result 实际总是整对象替换,引用比较足够。
- `watch(() => [findQuery, visibleRowEntries, props.result?.columns], ..., { deep: true })`(988–995 行):同样 deep,且 `findQuery` 每键入一字符就同步跑 `syncFindMatches` → `findNavigableMatches` 全量扫描所有单元格。
- `watch(() => [editableRows, selection, currentSearchMatch, totalWidth], ..., { deep: true })`(997–1003 行):`editableRows` 是普通 `ref<EditableGridRow[]>`(167 行)——数组内每个单元格都被 Vue 深度代理,编辑一格触发全网格深比较。
- `findMatches = ref<GridSearchMatch[]>([])`(164 行):大匹配集全响应式。
- `quickFilterText`(259 行)直接被 `visibleRowEntries` computed 消费,**每键一次**全行 `String(val).toLowerCase().includes(q)`。
- 多处 `requestAnimationFrame(paintCanvas)`(471、980、1000、1007 行)各自排帧,同一帧内可能重复绘制;`onScrollerScroll`/`setScrollLeft` 则是**同步** `paintCanvas()`(462、478 行),滚动事件风暴下每事件一画。

### Implementation
1. **shallowRef**:`import { shallowRef } from 'vue'`;`editableRows`、`findMatches` 改为 `shallowRef`。**配套规则**:所有原地 mutate 的写法必须改为整体替换赋值——检查 `syncEditableRowsFromResult`、`submitEdit`(`applyCellEdit` 已返回新数组,OK)、`onAddRow`(`addBlankRow` 返回新数组,OK)、`onRollback`、`onGridKeydown` 的 `markRowDeleted`(返回新数组,OK)——现有代码均为 `editableRows.value = fn(...)` 形式,只需确认无 `editableRows.value.push/splice` 残留。
2. **rAF 合帧**:新增 `let paintFrameHandle: number | null = null;` 与 `function schedulePaint(): void { if (paintFrameHandle !== null) return; paintFrameHandle = requestAnimationFrame(() => { paintFrameHandle = null; paintCanvas(); }); }`。把所有 `requestAnimationFrame(paintCanvas)` 与热路径上的同步 `paintCanvas()`(`onScrollerScroll`、`setScrollLeft`、watch 回调)替换为 `schedulePaint()`;`onUnmounted` 里 `cancelAnimationFrame(paintFrameHandle)`。点击/编辑等一次性交互的同步 `paintCanvas()` 可保留或统一换,建议统一。
3. **去 deep watch**:
   - `watch(() => props.result, ...)` 去掉 `deep: true`(保留 `immediate: true`)。父组件(`QueryWorkspace.vue`/`TableDataView.vue`)都是整对象替换 result,引用触发足够;在 watch 上方加注释说明此约定。
   - 第二个 watch 改为 `watch([findQuery, visibleRowEntries, () => props.result?.columns], ...)` 去 `deep`(`visibleRowEntries` 是 computed,引用变化即触发)。
   - 第三个 watch 改为 `watch([editableRows, selection, currentSearchMatch, totalWidth], () => schedulePaint())` 去 `deep`(shallowRef 替换赋值后引用比较正确)。
4. **查找防抖**:`findQuery` 的匹配计算包一层防抖——`let findDebounceTimer: ReturnType<typeof setTimeout> | null = null;`,watch 到 `findQuery` 变化时 `clearTimeout` 后 `setTimeout(() => { syncFindMatches(); schedulePaint(); }, 150)`;`visibleRowEntries`/columns 变化仍立即同步(数据变了必须马上重算)。`onUnmounted` 清理 timer。
5. **快速过滤防抖**:模板的 `v-model="quickFilterText"` 改绑新 `quickFilterInput = ref('')`;`let quickFilterTimer` + `watch(quickFilterInput, next => { clearTimeout(...); quickFilterTimer = setTimeout(() => { quickFilterText.value = next; }, 200); })`;`visibleRowEntries` 继续消费 `quickFilterText`(内部值)。清空按钮同时清两个 ref。`onUnmounted` 清理。
6. 回归确认:编辑单元格、行删除标记、查找跳转、复制选区等交互仍触发重绘(它们都走被替换赋值的 shallowRef 或显式 `schedulePaint`)。

### Files
- modify: `webview/components/dbx/DbxDataGrid.vue`
- create: 无
- do-not-touch: `webview/lib/dbx/*`(纯函数层不动)、`canvasDataGridRenderer.ts`

### Tests
组件本身无挂载测试(仓库无 DOM 测试环境),验证下沉到纯函数与现有测试:
- `test/webview/gridSearch.test.ts`:补一条大输入(5000 行)下 `findNavigableMatches` 结果正确性的断言(防抖不改变结果,只改变时机)。
- `test/webview/gridEditState.test.ts`:确认 `applyCellEdit`/`markRowDeleted`/`addBlankRow`/`rollbackEdits` 均返回**新数组引用**(`expect(next).not.toBe(prev)`)——这是 shallowRef 方案的正确性前提,若现状已满足则显式固化断言。
- 手动验收(无自动化):打开 5000 行结果,输入过滤词与 Ctrl+F 查找,确认 UI 不逐键卡顿;DevTools Performance 中滚动期间每帧一次 `paintCanvas`。

### Acceptance
- [ ] 组件内无 `deep: true` watch;`editableRows`/`findMatches` 为 `shallowRef`
- [ ] 所有重绘经 `schedulePaint` 合帧,卸载时取消挂起帧
- [ ] 查找 150ms / 快速过滤 200ms 防抖,清空按钮行为正确
- [ ] `npx vitest run test/webview` 全绿(gridEditState 新引用断言通过)
- [ ] 手动验证 5000 行网格输入/滚动流畅

### Out of scope
行虚拟化重构(canvas 已按视口绘制);列宽拖拽;Web Worker 化查找。

---

### TASK-P0-16: webview 构建 ESM code splitting + SqlConsole 懒加载 + sql-formatter 按方言导入
- Status: not-started
- Priority: P1
- Depends-on: 无(SqlConsole 懒加载依赖本任务内的 splitting 步骤)
- Skip-if: `esbuild.config.mjs` 存在 `splitting: true`;`webview/utils/sqlFormat.ts` import `formatDialect`;`webview/views/TableDataView.vue` 用 `defineAsyncComponent`

### Goal
7 个 webview bundle 不再各自重复打包 Vue/主题/网格代码(共享代码抽成公共 chunk);表数据面板首屏不加载 CodeMirror + sql-formatter(点开 SQL 控制台才加载);sql-formatter 只保留一种方言语法(省约 279KB)。

### Current behavior
- `esbuild.config.mjs`(47–79 行):`webviewEntries` 7 个入口各自独立 `esbuild.context`,`format: 'iife'`、单 `outfile` —— Vue 运行时、`webview/lib/dbx/*`、主题 CSS-in-JS、CodeMirror 等被**复制进每个 bundle**;IIFE 不支持 code splitting 与动态 import 拆 chunk。
- `src/webview/html.ts`(63 行):`<script nonce src=...>` 无 `type="module"`,无法直接加载 ESM 产物。
- `webview/utils/sqlFormat.ts`:`import { format } from 'sql-formatter'` —— `format` 携带全部 ~20 种方言语法,tree-shaking 无法剔除。
- `webview/views/TableDataView.vue`(6 行):`import SqlConsole from '../components/dbx/SqlConsole.vue'` 静态导入,`SqlConsole.vue` 又静态引入 `@codemirror/*` 与 `formatSqlText`(sql-formatter),全部进入 `table-data.js` 首包,而 SQL 控制台默认 `showSqlConsole = false` 不显示。

### Implementation
1. `esbuild.config.mjs`:7 个 webview context 合并为**一个** context:
   - `entryPoints` 用对象形式:`{ 'connection-form': 'webview/connection-form/main.ts', 'query-workspace': ..., 'table-structure': ..., 'table-data': ..., 'redis-browser': ..., 'slow-query': ..., 'schema-diff': ... }`(key 即产物名,保持 `dist/webview/<name>.js` 路径不变——`src/webview/*Panel.ts` 都用 `vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', '<name>.js')` 引用)。
   - `outfile` 改 `outdir: 'dist/webview'`,加 `entryNames: '[name]'`、`chunkNames: 'chunks/[name]-[hash]'`、`format: 'esm'`、`splitting: true`,`platform: 'browser'`,`plugins: [vuePlugin]`。
   - extension context 不动(仍 cjs/node)。
   - **注意**:`contextConfigs` 数组由 8 个变 2 个;watch/rebuild 循环无需改。
2. `src/webview/html.ts`:script 标签加 `type="module"`(ESM 入口必需;CSP `script-src ${webview.cspSource} 'nonce-...'` 已允许扩展资源域,chunk 的相对 import 由 webview 资源服务解析,无需改 CSP)。**验证点**:chunks 目录在 `localResourceRoots: [context.extensionUri]` 之内(是,不用改 panel 代码)。
3. `webview/utils/sqlFormat.ts`:`import { formatDialect, sql } from 'sql-formatter';`,`format(sqlText, { language: 'sql', ... })` 改为 `formatDialect(sqlText, { dialect: sql, keywordCase: 'upper', linesBetweenQueries: 1 })`。参数名 `sql` 与导入符号冲突,把函数参数改名为 `sqlText`。
4. `webview/views/TableDataView.vue`:删除静态 `import SqlConsole`,改 `const SqlConsole = defineAsyncComponent(() => import('../components/dbx/SqlConsole.vue'));`(`defineAsyncComponent` 从 vue 导入)。模板用法不变(`v-if="showSqlConsole"` 首次为 true 时才拉 chunk)。
5. 检查 `.vscodeignore` / `scripts/package-variant.mjs`:确保 `dist/webview/chunks/**` 会被打进 vsix(若 ignore 规则按文件枚举需补一行)。
6. 构建验证:`npm run build` 后确认 `dist/webview/chunks/` 存在共享 chunk,`table-data.js` 体积显著小于改前,且不含 `sql-formatter`/`codemirror` 字样(`rg -c codemirror dist/webview/table-data.js` 为 0)。

### Files
- modify: `esbuild.config.mjs`、`src/webview/html.ts`、`webview/utils/sqlFormat.ts`、`webview/views/TableDataView.vue`、(如需)`.vscodeignore`
- create: 无
- do-not-touch: `src/webview/*Panel.ts` 的 script 路径常量(产物名不变)、extension bundle 配置

### Tests
- 修改 `test/webview/sqlFormat.test.ts`:现有格式化断言必须在 `formatDialect` 实现下全数通过(关键字大写、多语句间隔);新增一条含 MySQL 反引号标识符的 SQL 仍可格式化(standard sql dialect 的容错:失败时 catch 返回原文,断言不抛异常)。
- 构建冒烟(计入验收,非 vitest):`npm run build && node -e "const fs=require('fs');const s=fs.readFileSync('dist/webview/table-data.js','utf8');if(/sql-formatter|@codemirror/.test(s))process.exit(1)"`。
- `test/package.variants.test.ts` 若断言了 dist 文件清单,同步补 chunks 目录。

### Acceptance
- [ ] webview 构建为单 context ESM + splitting,共享代码进 `dist/webview/chunks/`
- [ ] `renderWebviewHtml` 输出 `type="module"` script,所有 7 个面板可正常打开(手动冒烟)
- [ ] `table-data.js` 首包不含 CodeMirror/sql-formatter;打开 SQL 控制台时按需加载
- [ ] `formatSqlText` 走 `formatDialect` 且现有格式化测试通过
- [ ] `npm run build`、`npm run typecheck`、`npx vitest run` 全绿

### Out of scope
extension bundle 的懒加载(TASK-P0-03 已处理 pg);CSS 拆分;vsix 体积预算 CI。

---

### TASK-P0-17: 导出命令先弹 showSaveDialog;MCP Bridge 延迟启动
- Status: not-started
- Priority: P1
- Depends-on: 无
- Skip-if: `src/extension.ts` 的 `dbManager.exportCsv` 处理器中 `showSaveDialog` 位于 `exportTableToCsv` 之前,且存在 `mcpDelay`(`setTimeout` 包裹 `bridgeServer.start()`)

### Goal
用户点导出后取消保存对话框时,零查询开销(不再白跑 5 万行导出);扩展激活关键路径不再与 MCP 桥启动/Hub 同步的 I/O 竞争。

### Current behavior
`src/extension.ts`:
- `dbManager.exportCsv`(329–353 行):先 `await exportService.exportTableToCsv(...)`(可能数十秒、5 万行),**之后**才 `showSaveDialog`;用户取消 → 全部工作白费。`dbManager.exportSqlDump`(354–378 行)同样。
- MCP 启动(486–518 行):`MCP_ENABLED` 时在 `activate` 同步流程里立刻 `void bridgeServer.start()`(HTTP server + FsBridgePublisher 写盘)、`void syncPackagedHub(context)`(文件复制)、`ensureAtSeriesConfigForCurrentIde`(读写用户配置)——三者与首次树加载抢 I/O。
- 另:`const redisClient = new RedisClient()` 在模块顶层(42 行),模块加载即执行(轻量,但顺手移入 activate 与 perf 分支对齐,可选)。

### Implementation
1. `dbManager.exportCsv` 处理器:把 `showSaveDialog`(`defaultUri: vscode.Uri.file(\`${item.table}.csv\`)`,filters 不变)移到 `exportTableToCsv` 之前;`if (!saveUri) return;` 提前退出;随后执行导出、`writeFile`、`showInformationMessage`(原文案不变)。
2. `dbManager.exportSqlDump`:同样把 `showSaveDialog`(`${item.table}_dump.sql`)前移。
3. MCP 延迟启动:`if (MCP_ENABLED)` 块内,把 `bridgeServer.start()`、`syncPackagedHub(context)`、`ensureAtSeriesConfigForCurrentIde(...)` 三个调用包进 `const mcpDelay = setTimeout(() => { ...原三段代码... }, 3_000);`(延迟时长 2–5s 皆可,定常量);`context.subscriptions.push({ dispose: () => { clearTimeout(mcpDelay); void bridgeServer.stop(); } })` —— **注意**:现有 dispose 只调 `bridgeServer.stop()`,必须补 `clearTimeout`,否则扩展在 3s 内被停用会在停用后启动服务器。`dbManager.installMcpConfig`/`uninstall` 命令注册不延迟(命令注册本身无 I/O)。
4. (可选,与 perf 分支对齐)`const redisClient = new RedisClient()` 移入 `activate` 函数体首行;`dbManager.refresh` 命令中加 `(sqlService as { clearSchemaCache?: () => void }).clearSchemaCache?.();`(配合 TASK-P0-01 的手动强刷)。

### Files
- modify: `src/extension.ts`
- create: 无
- do-not-touch: `src/mcp/BridgeServer.ts`(TASK-P0-14)、`src/db/export/DataExportService.ts`(TASK-P0-13)

### Tests
`extension.ts` 的命令处理器未被现有测试直接驱动(`test-fixtures/vscode.ts` 的 `commands.registerCommand` 是空实现)。验证策略:
- 扩展 `test-fixtures/vscode.ts` 的 `commands`:记录注册的 handler(`__getRegisteredCommand(name)`),使命令可在测试中手动调用——fixture 已有 `window.__setSaveDialogResult` 可注入对话框结果。
- 新建 `test/extension/exportCommands.test.ts`:
  - import `activate`,传入 fake `context`(`globalState/secrets/subscriptions/extensionUri`);fake `DataExportService` 通过 `vi.mock('../../src/db/export/DataExportService')` 计数 `exportTableToCsv` 调用。
  - **取消零开销**:不设置 saveDialog 结果(返回 undefined),调用 `dbManager.exportCsv` handler,断言 `exportTableToCsv` 未被调用。
  - **确认后执行**:`__setSaveDialogResult('/tmp/t.csv')` 后调用,断言先 dialog 后 export(用调用顺序数组断言),`workspace.fs.writeFile` 被调用(fixture 需补 `workspace.fs` stub)。
  - **MCP 延迟**:`vi.useFakeTimers()`,mock `BridgeServer`;activate 后立即断言 `start` 未被调用;推进 3s 后被调用;另一用例在推进前执行 `subscriptions` 中的 dispose,推进 3s 后 `start` 仍未被调用。
- 若 fixture 改造成本过高,退化方案:把「先 dialog 再导出」的流程抽成可注入依赖的导出函数(`runExportCsvCommand(deps, item)`)放 `src/extension.ts` 内并导出,直接对该函数做上述断言;MCP 延迟同理抽 `scheduleMcpStartup(start, delayMs)`。

### Acceptance
- [ ] 两个导出命令均为「先选路径,取消即零查询」
- [ ] MCP start/hub 同步/config 安装延迟 ≥2s 执行;扩展提前停用时定时器被清理
- [ ] `dbManager.installMcpConfig` 等命令仍即时可用
- [ ] 相关 vitest 全绿;`npm run build`(两个 variant)不回归

### Out of scope
导出进度条/取消 token;MCP 按需启动(首个请求触发);`syncPackagedHub` 的增量化。

---

## 完成定义(全章)

- [ ] 上述 17 个任务全部 `done` 或按「跳过判定」标记 SKIP
- [ ] `npx vitest run` 全量通过;`npm run typecheck` 通过;`npm run build` 与 `npm run build:base` 均成功
- [ ] `rg tryGetTotalCount src/`、`rg "smembers|hgetall" src/db/RedisClient.ts`、`rg "deep: true" webview/components/dbx/DbxDataGrid.vue` 均无命中
- [ ] 手动冒烟:7 个 webview 面板可打开;树上故意配置错误连接不再高频重连(观察输出面板)
