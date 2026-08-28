# 第 3 章 · SQL 工作区、数据网格与导入导出

> 本章覆盖 SQL 查询工作区(QueryPanel / QueryWorkspace)、表数据面板(TableDataPanel / TableDataView)、数据网格(DbxDataGrid)以及 CSV/SQL 导入导出链路的改造任务。
> Redis、MCP、PostgreSQL schema 支持不在本章范围(见其他章节)。
>
> 基线:`main` 分支当前实现。所有文件路径均相对仓库根目录。

## 现状摘要(基于 main)

| 问题域 | 现状 | 位置 |
| --- | --- | --- |
| 多语句执行 | 整段 SQL 作为单条语句直接发给驱动,无拆分;MySQL 未开 `multipleStatements` 时多语句直接报错 | `src/webview/QueryPanel.ts` `executeAndReply()`、`src/db/MysqlClient.ts` |
| LIMIT 保护 | `ensureSelectLimit` 只匹配 `^select`,不认 `WITH`;对整段文本做正则,字符串/注释里的 `limit` 会误判;多语句时在整段末尾追加 LIMIT | `src/db/queryGuard.ts` |
| 危险语句检测 | `analyzeSqlSafety` 对整段原文做 `\bdrop\b` 等正则,字符串/注释误报;不识别 `ALTER ... DROP`;多语句只给一个整体结论;确认框展示整段 SQL | `src/safety/destructiveSql.ts`、`webview/views/QueryWorkspace.vue` 确认弹窗 |
| 结果导出 | 网格无导出按钮;导出只能从树节点命令走全表导出 | `webview/components/dbx/DbxDataGrid.vue`、`src/extension.ts` |
| NULL 语义 | `parseEditValue` 把 `''` 一律转成 `null`,无法输入空字符串,也无显式 Set NULL 入口 | `webview/lib/dbx/gridEditState.ts` 第 22-24 行 |
| 列宽 | `DEFAULT_COL_WIDTH = 160` 固定,不可拖拽 | `webview/components/dbx/DbxDataGrid.vue` 第 118、202-216 行 |
| 分页 | 只有上一页/下一页,无页码跳转 | `DbxDataGrid.vue` footer |
| CSV 导入 | 字符串拼接 INSERT,只转义单引号,MySQL 下反斜杠 `\` 被当转义符破坏数据;无进度、不可取消 | `src/db/import/DataImportService.ts` 第 110-136 行 |
| 导出 | 先跑全量查询再弹保存框;整表字符串驻留内存;`LIMIT 50000` 静默截断;无进度、不可取消 | `src/db/export/DataExportService.ts`、`src/extension.ts` 第 329-378 行 |
| 二进制列 | `SELECT *` 会把 BLOB/bytea 全量拉回,只是标记为只读列 | `src/webview/TableDataPanel.ts`、`src/db/tableMeta.ts` `isBinaryDataType` |
| 面板代码重复 | `escapeAttr` / `parseSort` / `parseFilter` / `parsePaginationOptions` 在 QueryPanel 与 TableDataPanel 各有一份;结果消息无 requestId,慢响应会覆盖新响应 | `src/webview/QueryPanel.ts`、`src/webview/TableDataPanel.ts` |
| EXPLAIN | 无按钮(SqlConsole 的补全词表里有 EXPLAIN 关键字,仅此而已) | `webview/views/QueryWorkspace.vue` |
| 查询取消 | 只有 30s `withTimeout`,超时后服务端查询仍在跑,无法主动取消 | `src/db/withTimeout.ts`、`PgClient` / `MysqlClient` |

## 任务索引

| ID | 标题 | 优先级 | 依赖 |
| --- | --- | --- | --- |
| TASK-SQL-01 | 新模块 `splitSqlStatements`:方言感知的 SQL 语句拆分 | Must | 无 |
| TASK-SQL-02 | QueryWorkspace 选区优先执行 | Must | 01 |
| TASK-SQL-03 | QueryPanel 多语句循环执行 + 多结果 Tab | Must | 01、04、05 |
| TASK-SQL-04 | queryGuard:识别 WITH、逐语句追加 LIMIT | Must | 01 |
| TASK-SQL-05 | destructiveSql:剥离字符串/注释、逐语句检测、ALTER DROP、确认框展示命中语句 | Must | 01 |
| TASK-SQL-06 | 结果网格 CSV/JSON 导出按钮 | Must | 无 |
| TASK-SQL-07 | NULL 与空字符串区分 + Set NULL 操作 | Must | 无 |
| TASK-SQL-08 | 数据网格列宽拖拽 | Must | 无 |
| TASK-SQL-09 | 分页页码跳转 | Must | 无 |
| TASK-SQL-10 | CSV 导入:参数化 INSERT、进度上报、可取消 | Must | 无 |
| TASK-SQL-11 | 导出:先选路径、流式写入、截断明示、进度可取消 | Must | 无 |
| TASK-SQL-12 | 二进制列 SELECT 占位(length/octet_length) | Must | 无 |
| TASK-SQL-13 | 面板公共代码收敛 + requestId 丢弃过期响应 | Must | 无 |
| TASK-SQL-14 | EXPLAIN 执行计划按钮 | Should | 01、13 |
| TASK-SQL-15 | 查询取消(pg_cancel_backend / KILL QUERY) | Should | 13 |

## 通用约定

- 每个任务按模板给出:**优先级 / 涉及文件 / 依赖 / 现状与问题 / 实现步骤 / 测试 / 验收标准**。
- 单元测试用 vitest,放在 `test/` 下与现有文件同目录同命名风格(如 `test/db/xxx.test.ts`),运行 `npx vitest run` 全绿后任务才算完成。
- 所有面向用户的新文案走 i18n:extension host 侧用 `src/i18n/t.ts` 的 `t()` 并补 `package.nls*.json`;webview 侧补 `webview/i18n/en.json` 与 `webview/i18n/zh-cn.json`。
- 不修改 Redis 相关面板与 MCP 相关代码。
- `SupportedDriver` 中 SQL 方言取值为 `'postgresql' | 'mysql'`(排除 `redis`),下文用 `SqlDialect` 指代。

---

### TASK-SQL-01 新模块 `splitSqlStatements`:方言感知的 SQL 语句拆分

- **优先级**:Must
- **涉及文件**:新建 `src/db/splitSqlStatements.ts`;新建 `test/db/splitSqlStatements.test.ts`
- **依赖**:无(本章多个任务的地基)
- **现状与问题**:仓库内没有任何 SQL 语句拆分能力。QueryPanel 把编辑器全文当一条语句执行;queryGuard 与 destructiveSql 都对整段原文做正则,字符串与注释内容会造成误判。

**实现步骤**

1. 新建 `src/db/splitSqlStatements.ts`,导出:

   ```typescript
   export type SqlDialect = 'postgresql' | 'mysql';

   export interface SqlStatementSlice {
     /** 语句原文(不含结尾分号),保留内部空白 */
     text: string;
     /** 在原始输入中的起止偏移(end 不含分号) */
     start: number;
     end: number;
   }

   export function splitSqlStatements(sql: string, dialect: SqlDialect): SqlStatementSlice[];

   /**
    * 返回与输入等长的字符串:注释与字符串字面量内部字符替换为空格,
    * 引号定界符本身保留。供 destructiveSql / queryGuard 做安全的正则匹配。
    */
   export function maskSqlStringsAndComments(sql: string, dialect: SqlDialect): string;
   ```

2. 用单趟字符扫描状态机实现,状态与转移规则:
   - `normal`:遇 `;` 结束当前语句;遇下列起始符进入对应状态。
   - `singleQuote`(两方言):`'...'`;`''` 是转义的单引号不结束状态;**dialect === 'mysql' 时 `\'` 与 `\\` 也是转义**(MySQL 默认非 `NO_BACKSLASH_ESCAPES`),postgresql 下反斜杠无特殊含义。
   - `doubleQuote`(仅 postgresql,标识符):`"..."`,`""` 转义。MySQL 的 `"` 默认也是字符串定界符,按字符串处理并支持 `\"` 转义。
   - `backtick`(仅 mysql,标识符):`` `...` ``,``` `` ``` 转义,不受反斜杠影响。
   - `lineComment`:`--`(两方言,MySQL 要求 `-- ` 后有空白或行尾,按宽松处理:`--` 即进入)与 mysql 的 `#`;至 `\n` 结束。
   - `blockComment`:`/* ... */`,不处理嵌套(两方言标准行为),未闭合时吞到文本结尾。
   - `dollarQuote`(仅 postgresql):`$tag$ ... $tag$`,tag 可为空(`$$`);用正则 `^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$` 在当前位置探测起始 tag,记录后扫描到相同 tag 才退出。函数体内的 `;` 不得结束语句。
3. `splitSqlStatements` 收尾:最后一条语句允许无分号;`text` 两端 trim 后为空的切片(纯注释/空白)丢弃,但 `start/end` 仍以原文偏移为准(供 TASK-SQL-02 选区映射、TASK-SQL-05 展示命中语句)。
4. `maskSqlStringsAndComments` 复用同一状态机:处于字符串/注释状态的字符输出空格,其余原样输出;保证输出与输入等长(偏移不变)。
5. 不引入第三方 SQL parser,保持零依赖;文件顶部注释写明"非完整语法解析器,只保证定界符正确性"。

**测试**(`test/db/splitSqlStatements.test.ts`)

- 基础:`'SELECT 1; SELECT 2'` → 2 条;结尾无分号;连续分号/纯空白段被丢弃。
- 字符串:`SELECT ';' ; SELECT 1` → 2 条且第 1 条含 `';'`;`'It''s'` 不提前结束;mysql 下 `'a\';b'` 为 1 条、postgresql 下 `'a\'` 后接 `;b'` 的行为差异各出一例。
- 注释:`-- drop;\nSELECT 1` → 1 条;`/* ; */ SELECT 1` → 1 条;mysql `# ;` 行注释。
- dollar-quote:`CREATE FUNCTION f() ... $$ BEGIN ...; END $$ LANGUAGE plpgsql; SELECT 1` → 2 条;带 tag `$body$ ; $body$`;mysql 方言下 `$$` 不特殊。
- backtick:`` SELECT `a;b` FROM t; SELECT 2 `` → 2 条(mysql)。
- `maskSqlStringsAndComments`:输出长度等于输入;`SELECT 'drop table x' -- drop` 掩码后不再含 `drop`(引号外)。

**验收标准**

- 上述测试全绿;`splitSqlStatements` 与 `maskSqlStringsAndComments` 均为纯函数,不 import vscode/驱动。
- 每个切片的 `sql.slice(start, end)` 与 `text`(未 trim 前)一致,偏移可用于选区与高亮。

---

### TASK-SQL-02 QueryWorkspace 选区优先执行

- **优先级**:Must
- **涉及文件**:`webview/views/QueryWorkspace.vue`;`webview/stores/queryWorkspace.ts`(状态文案);`webview/i18n/en.json`、`webview/i18n/zh-cn.json`
- **依赖**:TASK-SQL-01(不直接调用,但语义一致:选区内容仍可能是多语句,交由 host 拆分)
- **现状与问题**:`runQuery()`(QueryWorkspace.vue 第 92-106 行)始终取 `editorView.state.doc.toString()` 全文执行,选中部分语句无法单独执行——这是 SQL 工具的基础习惯(DataGrip/DBeaver 均如此)。

**实现步骤**

1. 在 `QueryWorkspace.vue` 中新增取 SQL 的辅助函数:

   ```typescript
   function resolveSqlToRun(): string {
     if (!editorView) return '';
     const { from, to } = editorView.state.selection.main;
     if (from !== to) {
       return editorView.state.sliceDoc(from, to);
     }
     return editorView.state.doc.toString();
   }
   ```

2. `runQuery()` 改为使用 `resolveSqlToRun()` 的返回值发送 `executeQuery`;`store.setSql` 仍保存**全文**(历史记录与 setState 持久化不受选区影响),但 `inferTableName` 与 `lastSqlByPanelId`(host 侧)以实际执行文本为准——即 `executeQuery` 消息的 `sql` 字段就是选区文本。
3. Run 按钮 title 与工具栏提示区分两种模式:有选区时按钮文案显示 `t('queryWorkspace.runSelection')`(如"执行选中"),无选区时保持 `t('queryWorkspace.run')`。用 `EditorView.updateListener`(已存在,第 202-206 行)里追加对 `update.selectionSet` 的监听,把"当前是否有非空选区"写入一个 `hasSelection` ref 驱动按钮文案。
4. `Mod-Enter` 键位(第 185-191 行 runBinding)自动获得同样行为,无需额外改动。
5. i18n 增加 `queryWorkspace.runSelection` 两语言词条。

**测试**

- `test/webview/queryWorkspaceStore.test.ts` 不需大改;新增轻量组件级测试不强求(CodeMirror 在 jsdom 上可运行):若添加,断言"构造带选区的 EditorState 时 `resolveSqlToRun` 返回选区文本"。最低要求:把 `resolveSqlToRun` 的核心判断抽成可测纯函数 `pickSqlToRun(fullText: string, selectionText: string): string` 放入 `webview/lib/dbx/` 并出 3 条用例(空选区回退全文、纯空白选区回退全文、正常选区)。

**验收标准**

- 选中一条语句按 Run/Cmd+Enter 只执行选中文本;无选区执行全文。
- 历史下拉仍记录全文;选区执行后再次打开面板,编辑器内容不丢。

---

### TASK-SQL-03 QueryPanel 多语句循环执行 + 多结果 Tab

- **优先级**:Must
- **涉及文件**:`src/webview/QueryPanel.ts`;`webview/stores/queryWorkspace.ts`;`webview/views/QueryWorkspace.vue`;`webview/i18n/*.json`;`test/webview/queryWorkspaceStore.test.ts`
- **依赖**:TASK-SQL-01(拆分)、TASK-SQL-04(逐语句 LIMIT)、TASK-SQL-05(逐语句安全检测)
- **现状与问题**:`executeQuery` 消息处理(QueryPanel.ts 第 196-232 行)把整段文本一次 `client.executeQuery`;PG 驱动多语句时 `pg` 返回结果数组但代码按单结果解析,MySQL 直接报语法错;结果区只有一个网格。

**实现步骤**

1. **host 侧循环执行**。`QueryPanel.ts` 的 `executeQuery` 分支改为:
   1. `const statements = splitSqlStatements(sql, connection.driver as SqlDialect);`
   2. 空数组 → 回 `queryError`("没有可执行的语句")。
   3. 整体先过 TASK-SQL-05 的 `analyzeSqlSafety(sql, dialect)`;若 `dangerous`,`requestConfirm` 消息携带 `findings`(命中语句列表),确认通过后再进入循环(`pendingConfirms` 存 `sql` 原文不变)。
   4. 顺序 `for` 循环执行每条 `statement.text`(经 TASK-SQL-04 `ensureSelectLimit` 逐条处理),每条独立 `withTimeout(30s)`。收集 `Array<{ statement: string; result?: QueryResult; error?: string }>`。任一条报错即**中止后续语句**,已完成的结果保留。
   5. 回发消息结构:单条语句保持现状(`{ type: 'queryResult', panelId, result }`,向后兼容);多条语句发 `{ type: 'queryResults', panelId, entries: [{ statement, result?, error? }] }`。
2. **分页基准**。`lastSqlByPanelId` 只在"恰好一条语句且以 SELECT/WITH 开头"时更新;多语句结果的网格禁用 `fetch-page`(见步骤 4),避免 `rebuildSql` 把多语句包进子查询。
3. **store 支持多结果**。`webview/stores/queryWorkspace.ts` 把 `result: QueryWorkspaceResult | null` 扩展为:

   ```typescript
   resultTabs: Array<{ statement: string; result: QueryWorkspaceResult | null; error?: string }>;
   activeTabIndex: number;
   ```

   保留 `result` 为 computed(`resultTabs[activeTabIndex]?.result ?? null`)以减小改动面。新增 action `applyQueryResults(entries)` 与 `setActiveTab(i)`。旧的 `applyQueryResult` 内部改写为单元素 `resultTabs`。
4. **视图 Tab 条**。`QueryWorkspace.vue` 的 `.workspace-grid` 上方渲染 tab 条(`v-if="store.resultTabs.length > 1"`):每个 tab 显示序号 + 语句前 40 字符(截断加 `…`),error 的 tab 加红点;点击切换 `activeTabIndex`。多 tab 状态下给 `DbxDataGrid` 传 `:paginated="false"`(DbxDataGrid 新增该 prop,false 时隐藏 footer 分页并不 emit `fetch-page`)。
5. **状态栏文案**。执行完成后 `statusText` 显示 `t('queryWorkspace.multiDone', { ok, failed })`(如"3 条成功,1 条失败")。
6. i18n 增加 tab 相关与统计文案词条。

**测试**

- `test/webview/queryWorkspaceStore.test.ts` 新增:`applyQueryResults` 填充 tabs、error entry 处理、`setActiveTab` 越界钳制、单结果兼容路径。
- `test/webview/panelRegistry.test.ts` 不变。host 侧循环逻辑抽纯函数 `runStatementsSequentially(statements, exec)`(新文件 `src/webview/runStatements.ts`,`exec` 为注入的执行器)并新建 `test/webview/runStatements.test.ts`:全部成功、中途失败即中止、结果顺序与语句一致。

**验收标准**

- `SELECT 1; SELECT 2` 在 PG 与 MySQL 上都得到 2 个结果 tab;第 2 条语法错误时第 1 个 tab 有数据、第 2 个 tab 显示错误、第 3 条不执行。
- 单条 SELECT 行为与现在完全一致(分页、排序、筛选、行内编辑可用)。
- 多语句结果下分页控件不出现。

---

### TASK-SQL-04 queryGuard:识别 WITH、逐语句追加 LIMIT

- **优先级**:Must
- **涉及文件**:`src/db/queryGuard.ts`;`src/db/PgClient.ts`(第 30-56 行)、`src/db/MysqlClient.ts`(对应 executeQuery);`test/db/queryGuard.test.ts`
- **依赖**:TASK-SQL-01
- **现状与问题**:

```1:12:src/db/queryGuard.ts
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

  三个缺陷:(a) `WITH ... SELECT` 不受保护;(b) `\blimit\b` 在子查询/字符串里出现就误认为已有 LIMIT;(c) 调用方(PgClient/MysqlClient)把**整段多语句文本**传进来,追加的 `LIMIT` 落在最后一条语句甚至注释后面。

**实现步骤**

1. 重写 `src/db/queryGuard.ts`:

   ```typescript
   import { maskSqlStringsAndComments, splitSqlStatements, type SqlDialect } from './splitSqlStatements';

   const DEFAULT_LIMIT = 1000;

   /** 对单条语句:SELECT/WITH 且顶层无 LIMIT/FETCH/FOR UPDATE 时,在末尾追加 LIMIT。 */
   export function ensureStatementLimit(statement: string, dialect: SqlDialect, limit = DEFAULT_LIMIT): string;

   /** 对整段文本:逐条拆分后分别处理再以 ';\n' 拼回。禁止把整段包进子查询。 */
   export function ensureSelectLimit(sql: string, dialect: SqlDialect, limit = DEFAULT_LIMIT): string;
   ```

2. `ensureStatementLimit` 逻辑:
   1. `masked = maskSqlStringsAndComments(statement, dialect)`,trim 并去尾分号。
   2. 首关键字判断:`/^\s*(select|with)\b/i` 之外(INSERT/UPDATE/EXPLAIN/SHOW/DDL 等)原样返回。**注意 `WITH ... INSERT/UPDATE/DELETE`(PG 支持)不能加 LIMIT**:masked 文本上做括号深度扫描,找到深度 0 处 CTE 定义结束后的主体首关键字,主体非 SELECT 则原样返回。
   3. 顶层 LIMIT 检测:在 masked 文本上逐 token 扫描,维护括号深度,深度 0 出现 `limit` 或 `fetch`(`FETCH FIRST n ROWS ONLY`)即视为已有限制;深度 0 出现 `for update/for share` 时把 LIMIT 插到 `FOR` 之前而非末尾(实现:记录深度 0 的 `\bfor\s+(update|share)\b` 首个匹配位置,LIMIT 文本插入该位置前)。
   4. 追加/插入 `LIMIT ${limit}`,基于**原文**(非 masked)拼接,masked 只用来定位。
3. `ensureSelectLimit`(保留旧名,签名加 `dialect`):`splitSqlStatements` 后逐条 `ensureStatementLimit`,`join(';\n')`。**明确写注释:多语句时绝不能 `SELECT * FROM (整段) sub LIMIT n`。**
4. 更新调用方:`PgClient.executeQuery` 第 36 行、`MysqlClient.executeQuery` 第 30 行改为 `ensureSelectLimit(sql, 'postgresql' | 'mysql')`。TASK-SQL-03 落地后 QueryPanel 传入的已是单条语句,客户端内的调用作为兜底保留。
5. `test/db/PgClient.test.ts` 第 7-9 行对 `ensureSelectLimit` 的旧断言同步更新签名。

**测试**(扩充 `test/db/queryGuard.test.ts`)

- `WITH t AS (SELECT 1) SELECT * FROM t` → 追加 LIMIT。
- `SELECT * FROM (SELECT 1 LIMIT 5) x` → 仍追加顶层 LIMIT(子查询 LIMIT 不算)。
- `SELECT '... limit 5 ...'` / `SELECT 1 -- limit 5` → 追加 LIMIT(字符串/注释不算)。
- `SELECT * FROM t FOR UPDATE` → `LIMIT 1000` 插在 `FOR UPDATE` 前。
- `WITH x AS (...) INSERT INTO ...`、`UPDATE ...`、`EXPLAIN SELECT 1` → 原样返回。
- 多语句 `SELECT 1; UPDATE t SET a=1; SELECT 2` → 第 1、3 条各自追加 LIMIT,第 2 条不动,且输出中不出现子查询包裹。

**验收标准**

- 上述用例全绿;`npx vitest run test/db` 全绿(含更新后的 PgClient/MysqlClient 用例)。
- 手工:在查询面板执行含 `WITH` 的大表查询,返回行数被限制在 1000。

---

### TASK-SQL-05 destructiveSql:剥离字符串/注释、逐语句检测、ALTER DROP、确认框展示命中语句

- **优先级**:Must
- **涉及文件**:`src/safety/destructiveSql.ts`;`src/webview/QueryPanel.ts`、`src/webview/TableDataPanel.ts`(requestConfirm 消息);`webview/views/QueryWorkspace.vue`、`webview/views/TableDataView.vue`(确认弹窗);`test/safety/destructiveSql.test.ts`
- **依赖**:TASK-SQL-01
- **现状与问题**:`analyzeSqlSafety`(destructiveSql.ts 第 9-32 行)在原文上匹配,`SELECT 'drop table users'` 或 `-- delete all` 会触发误报;`DELETE ...; UPDATE ...` 两条语句只要任意位置有 `where` 就都放行(整段一起匹配 `HAS_WHERE`);不识别 `ALTER TABLE ... DROP COLUMN`;确认框(QueryWorkspace.vue 第 414-428 行)展示整段 SQL 而非命中语句。

**实现步骤**

1. 重写 `src/safety/destructiveSql.ts`:

   ```typescript
   import { maskSqlStringsAndComments, splitSqlStatements, type SqlDialect } from '../db/splitSqlStatements';

   export interface SqlSafetyFinding {
     statementIndex: number;
     statement: string;   // 命中语句原文(trim 后,超 500 字符截断)
     reason: string;      // 如 'DROP statement' / 'ALTER ... DROP' / 'DELETE without WHERE'
   }

   export interface SqlSafetyAnalysis {
     dangerous: boolean;
     findings: SqlSafetyFinding[];
     /** 兼容旧调用方:第一条 finding 的 reason */
     reason?: string;
   }

   export function analyzeSqlSafety(sql: string, dialect: SqlDialect): SqlSafetyAnalysis;
   ```

2. 实现:`splitSqlStatements` 逐条处理;每条先 `maskSqlStringsAndComments` 得到 masked 文本,**所有正则只在 masked 上匹配**,`finding.statement` 用原文。
3. 检测规则(masked 文本,大小写不敏感):
   - `^\s*drop\b` → `DROP statement`(限语句首,避免 `SELECT ... FROM drop_log` 类误报;列名/表名中缝的 `drop` 不再命中,因为规则锚定语句首)。
   - `^\s*truncate\b` → `TRUNCATE statement`。
   - `^\s*alter\b[\s\S]*\bdrop\b` → `ALTER ... DROP`(覆盖 `DROP COLUMN` / `DROP CONSTRAINT` / `DROP INDEX` / `DROP PARTITION`)。
   - `^\s*delete\b` 且顶层(括号深度 0)无 `\bwhere\b` → `DELETE without WHERE`;`^\s*update\b` 同理。WHERE 检测复用 TASK-SQL-04 的深度扫描思路,避免子查询里的 WHERE 误放行外层无条件 DELETE。
   - `^\s*with\b` 开头的语句:定位深度 0 的主体关键字后按上面 DELETE/UPDATE 规则处理。
4. **调用方更新**:
   - `QueryPanel.ts` 第 202 行、`TableDataPanel.ts` 第 259 行改为 `analyzeSqlSafety(sql, connection.driver as SqlDialect)`;`requestConfirm` 消息 payload 增加 `findings`(数组),保留原有 `sql`、`reason` 字段。
   - `QueryWorkspace.vue` 与 `TableDataView.vue` 的确认弹窗:`confirmRequest` 类型加 `findings?: SqlSafetyFinding[]`;渲染改为——有 findings 时列出每条 `reason + <pre>命中语句</pre>`,不再整段展示;无 findings(旧消息)时回退展示 `sql`。
5. i18n:弹窗标题下加说明文案 `t('queryWorkspace.matchedStatements', { count })`("以下 N 条语句需要确认")。

**测试**(重写 `test/safety/destructiveSql.test.ts`)

- 误报回归:`SELECT 'drop table x'`、`SELECT 1 -- drop`、`SELECT * FROM backup_dropped` → `dangerous: false`。
- `ALTER TABLE t DROP COLUMN c` → 命中 `ALTER ... DROP`;`ALTER TABLE t ADD COLUMN c int` → 安全。
- 逐语句:`DELETE FROM a WHERE id=1; DELETE FROM b` → `dangerous: true` 且 findings 只有 1 条、`statementIndex === 1`、`statement` 为第二条原文。
- 子查询 WHERE:`DELETE FROM a USING (SELECT 1 WHERE true) s` 顶层无 WHERE → 命中。
- dollar-quote 函数体内的 `DROP` 文本(在字符串态)不命中。

**验收标准**

- 测试全绿;确认弹窗只显示命中语句而非整段脚本;`SELECT 'DROP'` 不再弹确认框。
- `reason` 字段仍存在,未改造的旧消费方不炸。

---

### TASK-SQL-06 结果网格 CSV/JSON 导出按钮

- **优先级**:Must
- **涉及文件**:新建 `src/db/export/csv.ts`(纯函数抽取);`src/db/export/DataExportService.ts`;`webview/components/dbx/DbxDataGrid.vue`;`webview/views/QueryWorkspace.vue`、`webview/views/TableDataView.vue`;`src/webview/QueryPanel.ts`、`src/webview/TableDataPanel.ts`;`webview/i18n/*.json`;`test/db/DataExportService.test.ts`、新建 `test/db/csv.test.ts`
- **依赖**:无
- **现状与问题**:导出入口只有树节点右键的 `dbManager.exportCsv`(整表);查询结果与表数据网格里当前看到的数据无法导出。CSV 序列化逻辑(`exportToCsv` / `escapeCsvCell`)是 `DataExportService` 私有方法,webview 消息链路无法复用。

**实现步骤**

1. **抽取纯函数**:新建 `src/db/export/csv.ts`,把 `DataExportService.exportToCsv` 与 `escapeCsvCell`(DataExportService.ts 第 21-34、112-132 行)原样迁移为模块级导出函数 `rowsToCsv(columns, rows)` / `escapeCsvCell(value)`;`DataExportService` 改为调用该模块(方法签名不变,内部委托)。
2. **JSON 序列化**:同文件加 `rowsToJson(rows: Array<Record<string, unknown>>): string`,`JSON.stringify(rows, replacer, 2)`,replacer 处理 `bigint`(转字符串)与 `Date`(ISO 字符串),避免 `TypeError: Do not know how to serialize a BigInt`。
3. **网格按钮**:`DbxDataGrid.vue` 的 `.dbx-topbar-actions`(第 1147 行起)加"导出"下拉按钮(lucide `Download` 图标 + 两个菜单项 CSV/JSON,样式复用 `.dbx-context-menu`),点击 emit `export-results`,payload `{ format: 'csv' | 'json' }`。按钮在 `result?.rows.length` 为 0 时 disabled。**两种 context('results' 与 'table')都显示。**
4. **视图转发**:`QueryWorkspace.vue`、`TableDataView.vue` 监听 `@export-results`,postMessage:

   ```typescript
   { type: 'exportResults', panelId, format, columns: result.columns.map(c => c.name), rows: result.rows }
   ```

   注:导出的是**当前页/当前结果集**(webview 内存中的 rows),不重查数据库;全表导出仍走树节点命令(TASK-SQL-11)。
5. **host 处理**:`QueryPanel.ts` 与 `TableDataPanel.ts` 各加 `exportResults` 消息分支:
   1. 校验 `rows` 为数组且长度 > 0。
   2. `vscode.window.showSaveDialog`,默认文件名 `query-result.csv` / `.json`(TableData 用 `${table}.csv`),filters 按 format。
   3. `format === 'csv'` 用 `rowsToCsv`,否则 `rowsToJson`;`vscode.workspace.fs.writeFile` 写入(UTF-8,CSV 前置 BOM `\uFEFF` 以兼容 Excel)。
   4. 成功后 `showInformationMessage(t('Export completed: {path}'))`。
6. i18n:`dbxGrid.export`、`dbxGrid.exportCsv`、`dbxGrid.exportJson` 词条。

**测试**

- `test/db/csv.test.ts`:`rowsToCsv` 迁移后行为不变(引号/逗号/换行转义、null → 空、对象 → JSON);`rowsToJson` 对 bigint、Date、null 的输出。
- `test/db/DataExportService.test.ts`:现有用例保持全绿(验证委托无回归)。

**验收标准**

- 查询工作区与表数据页的网格工具栏均出现导出按钮;导出的 CSV 用 Excel/numbers 打开列对齐、含表头;JSON 为数组且可 `JSON.parse`。
- 空结果时按钮禁用;取消保存对话框不产生文件、不报错。

---

### TASK-SQL-07 NULL 与空字符串区分 + Set NULL 操作

- **优先级**:Must
- **涉及文件**:`webview/lib/dbx/gridEditState.ts`;`webview/components/dbx/DbxDataGrid.vue`;`webview/views/QueryWorkspace.vue`、`webview/views/TableDataView.vue`(update-cell payload 类型);`src/webview/QueryPanel.ts`(`handleUpdateCell` 无需逻辑改动,确认 value 透传 null);`webview/i18n/*.json`;`test/webview/gridEditState.test.ts`
- **依赖**:无
- **现状与问题**:

```22:24:webview/lib/dbx/gridEditState.ts
function parseEditValue(rawValue: string): CellValue {
  return rawValue === '' ? null : rawValue;
}
```

  用户在单元格里清空文本会把值写成 NULL,想把 `'abc'` 改成空字符串 `''` 做不到;反过来也没有显式"置 NULL"的入口。`collectPendingChanges` 的 insert 分支(第 183-189 行)跳过 null 值,这个行为要保留(让数据库默认值生效)。

**实现步骤**

1. **gridEditState**:
   1. `applyCellEdit` 签名改为 `applyCellEdit(rows, rowIndex, colIndex, rawValue: string | null)`;`parseEditValue` 改为恒等透传(`null` 显式表示 NULL,`''` 就是空字符串),或直接删掉该函数。
   2. update 分支的 `values[col] = row.data[colIndex]`(第 196-201 行)天然支持 null,不需要动;确认 `valuesEqual` 对 `null === null` 成立(现即如此)。
2. **编辑器打开语义**(DbxDataGrid.vue `onCanvasDoubleClick` 第 711-729 行):`editingCell` 增加 `wasNull: boolean` 字段,记录打开时原值是否为 null;`submitEdit`(第 842-874 行)中:若 `wasNull && value === ''`(用户没输入任何内容)则视为未修改直接关闭编辑器,**不**把 NULL 覆盖成 `''`。用户想把 NULL 改成空串:先输入任意字符再删除?不可行——改为编辑器内 `Esc` 取消、`Enter` 提交当前文本(`''` 即空串),NULL→'' 通过"先点 Set Empty"不必要,简单规则即可:`wasNull && value === ''` → no-op;其余情况按字面提交。
3. **Set NULL 入口**(DbxDataGrid.vue):
   1. 右键上下文菜单(第 1261-1270 行,现在只有 Copy)追加"Set NULL"项:仅当 `selection.mode === 'cell'` 且该列可编辑(复用 `canCellBeEdited`)且 `editable` 时显示。
   2. 点击后:staged 模式 `editableRows = applyCellEdit(rows, sourceRow, originalCol, null)`;immediate 模式 emit `update-cell` 且 `value: null`。
   3. `UpdateCellPayload.value` 类型 `string` → `string | null`;`QueryWorkspace.vue` `handleUpdateCell` 与 host `handleUpdateCell`(QueryPanel.ts 第 339-391 行)的 `message.value` 本就是 `unknown` 透传给 `buildUpdateCellStatement`,参数化后 null 会作为 SQL NULL 绑定——检查 `src/db/sqlUpdate.ts` 确认 null 参数生成 `SET col = $1`/`?` 且驱动将 null 绑定为 NULL(pg/mysql2 均支持),如有 `String(value)` 强转则移除。
   4. 渲染:确认 `displayCellValue`(`webview/lib/dbx/cellValue.ts`)对 null 显示 `NULL` 占位(如已有则不动;没有则补上灰斜体 `NULL` 文案,canvas 渲染側 `formatCell` 已走此函数)。
4. i18n:`dbxGrid.setNull` 词条。

**测试**(扩充 `test/webview/gridEditState.test.ts`)

- `applyCellEdit(rows, 0, 0, '')` 后 `data[0] === ''`(不再是 null),且与原值 `'abc'` 相比 dirty。
- `applyCellEdit(rows, 0, 0, null)` 后 `data[0] === null`、dirty;原值本为 null 时不 dirty。
- `collectPendingChanges`:update 变更里 `values.col === null` 正常出现;insert 行为回归(null 列被跳过)。

**验收标准**

- 表数据页把某单元格改成空字符串,提交后数据库中为 `''`(手工 `SELECT col IS NULL` 验证 false)。
- 右键 Set NULL 后提交,数据库中为 NULL;NULL 单元格双击后直接回车不产生任何 UPDATE。

---

### TASK-SQL-08 数据网格列宽拖拽

- **优先级**:Must
- **涉及文件**:`webview/components/dbx/DbxDataGrid.vue`;可选新建 `webview/lib/dbx/columnSizing.ts`;`test/webview/` 新建 `columnSizing.test.ts`
- **依赖**:无
- **现状与问题**:`columnWidths` computed(DbxDataGrid.vue 第 202-216 行)所有列固定 `DEFAULT_COL_WIDTH = 160`(视口富余时平均拉伸),长文本列/窄 id 列都不可调,canvas 渲染与 DOM 表头共用该宽度数组。

**实现步骤**

1. 新建 `webview/lib/dbx/columnSizing.ts` 纯函数模块:

   ```typescript
   export const MIN_COL_WIDTH = 60;
   export const MAX_COL_WIDTH = 800;

   export function resolveColumnWidths(input: {
     columnNames: string[];
     overrides: Record<string, number>;   // 拖拽产生的列宽
     viewportWidth: number;               // canvasViewportWidth - ROW_NUM_WIDTH
     defaultWidth: number;                // 160
   }): number[];

   export function clampColumnWidth(width: number): number;
   ```

   规则:有 override 的列用 override(clamp 后);无 override 的列用 defaultWidth;仅当**没有任何 override**时保留现有"富余平均拉伸"逻辑(与现状一致),一旦用户拖过任意列即进入精确宽度模式,总宽不足出横向滚动(已有 hscroll 机制)。
2. `DbxDataGrid.vue`:
   1. 加 `const columnWidthOverrides = ref<Record<string, number>>({});`,`columnWidths` computed 改为调用 `resolveColumnWidths`。
   2. 表头每个 `.dbx-header-cell`(第 1179-1193 行)内部末尾加 `<div class="dbx-col-resizer" @pointerdown.stop.prevent="startColResize(idx, $event)" />`,样式:绝对定位右缘 5px 宽、`cursor: col-resize`、hover 高亮(header cell 需 `position: relative`)。`@pointerdown.stop` 防止触发 `toggleSort`。
   3. 拖拽实现与既有横向滚动条拖拽(`startHScrollDrag` 等,第 496-558 行)同模式:`startColResize` 记录 `{ colIdx, startX: e.clientX, startWidth: columnWidths.value[colIdx] }` 并 `setPointerCapture`;`pointermove` 时 `overrides[colName] = clampColumnWidth(startWidth + e.clientX - startX)`;`pointerup` 结束。window 级 move/up 监听挂在 onMounted(已有同类监听可并列)。
   4. 重绘:`columnWidths` 变化已被现有 `watch(totalWidth …)`(第 997-1003 行)覆盖,确认拖拽过程 `requestAnimationFrame(paintCanvas)` 生效即可;编辑器定位 `computeCellEditorRect` 使用 `columnWidths`,自动正确。
   5. `props.result` 列集合变化时(切换查询)清空 `columnWidthOverrides`。
3. 双击 resizer 恢复默认:`delete overrides[colName]`。

**测试**(`test/webview/columnSizing.test.ts`)

- 无 override + 富余视口 → 平均拉伸(与现网格现状数值一致,含余数给最后一列)。
- 有单列 override → 该列取 override,其余取 160,不再拉伸。
- clamp:低于 60 取 60,高于 800 取 800。

**验收标准**

- 拖表头分隔线列宽实时变化,canvas 单元格、表头、单元格编辑器三者对齐;拖到极窄/极宽被钳制。
- 双击分隔线恢复默认宽;点击表头排序不受 resizer 影响(拖拽不触发 toggleSort)。

---

### TASK-SQL-09 分页页码跳转

- **优先级**:Must
- **涉及文件**:`webview/components/dbx/DbxDataGrid.vue`;`webview/i18n/*.json`
- **依赖**:无
- **现状与问题**:footer(DbxDataGrid.vue 第 1274-1297 行)只有 prev/next 按钮与 `currentPage / totalPages` 文本,大表想到第 200 页只能连点。

**实现步骤**

1. footer 的 `{{ currentPage }} / {{ totalPages }}` 改成:`<input class="dbx-page-input" type="number" min="1" :max="totalPages" v-model.number="pageInput" @keydown.enter="jumpToPage" @blur="syncPageInput" /> <span>/ {{ totalPages }}</span>`。
2. script 侧:

   ```typescript
   const pageInput = ref(1);
   watch(currentPage, (p) => { pageInput.value = p; });

   function jumpToPage(): void {
     const target = Math.max(1, Math.min(totalPages.value, Math.trunc(Number(pageInput.value) || 1)));
     pageInput.value = target;
     const nextOffset = (target - 1) * limit.value;
     if (nextOffset === offset.value) return;
     offset.value = nextOffset;
     requestPage();
   }
   ```

   `syncPageInput` 在 blur 时把非法输入(空、NaN、越界)回写为 `currentPage`。
3. `totalCount` 未知(`result.totalCount === undefined`,如自定义 SQL 结果)时输入框隐藏,保持现状按钮行为。
4. 样式:`.dbx-page-input { width: 52px; }` 复用 `.dbx-select` 的边框变量;隐藏 number spinner(`appearance: textfield`)。

**测试**

- 该逻辑主体在组件内,抽 `clampPage(raw: unknown, totalPages: number): number` 到 `webview/lib/dbx/columnSizing.ts` 同级新增或 `gridRowStatus.ts` 附近的工具文件,vitest 覆盖:NaN→1、0→1、超上限→totalPages、小数截断。

**验收标准**

- 输入页码回车后网格加载对应 offset 的数据,`currentPage` 与输入一致;非法输入自动纠正;`fetch-page` 的 payload offset = (page-1)*limit。

---

### TASK-SQL-10 CSV 导入:参数化 INSERT、进度上报、可取消

- **优先级**:Must
- **涉及文件**:`src/db/import/DataImportService.ts`;`src/extension.ts`(`dbManager.importCsv` 命令,第 379-418 行);`src/db/sqlInsert.ts`(可选复用 placeholder 逻辑);`test/db/DataImportService.test.ts`;`package.nls*.json`
- **依赖**:无
- **现状与问题**:

```113:125:src/db/import/DataImportService.ts
        const valueClauses = chunk.map((row) => {
          const cells = headers.map((_, colIdx) => {
            const rawVal = row[colIdx];
            if (rawVal === undefined || rawVal === '') {
              return 'NULL';
            }
            const escaped = rawVal.replace(/'/g, "''");
            return `'${escaped}'`;
          });
          return `(${cells.join(', ')})`;
        });

        const sql = `INSERT INTO ${quotedTable} (${quotedCols}) VALUES\n  ${valueClauses.join(',\n  ')};`;
```

  只转义了单引号:MySQL 默认把 `\` 当转义符,`C:\tmp` 会被写坏,`\'` 更会造成语法错/注入面;整个导入无进度、无法取消;命令侧 `await importService.importCsv(...)` 期间 UI 无任何反馈。

**实现步骤**

1. **参数化改造** `DataImportService.importCsv`:
   1. 删除字符串拼接;每个 batch 生成:

      ```typescript
      import { placeholder } from '../sqlIdentifiers';
      // sql:   INSERT INTO t (c1, c2) VALUES ($1, $2), ($3, $4)   -- pg
      //        INSERT INTO t (c1, c2) VALUES (?, ?), (?, ?)        -- mysql
      const params: unknown[] = [];
      const valueClauses = chunk.map((row) => {
        const marks = headers.map((_, colIdx) => {
          const rawVal = row[colIdx];
          params.push(rawVal === undefined || rawVal === '' ? null : rawVal);
          return placeholder(driver, params.length);
        });
        return `(${marks.join(', ')})`;
      });
      ```

   2. 执行改为 `client.executeQuery(connectOptions, sql, params)`(pg/mysql2 驱动绑定参数,反斜杠、引号、NUL 字节全部由驱动处理)。
   3. `'' → NULL` 行为保留为默认,但加选项 `options?: { emptyStringAsNull?: boolean }`(默认 true),为 TASK-SQL-07 语义留口子;文档注释写明 CSV 无法区分 `''` 与 NULL。
2. **进度与取消**:`importCsv` 签名追加:

   ```typescript
   export interface ImportProgressHooks {
     onBatch?(done: number, total: number): void;
     isCancelled?(): boolean;
   }
   async importCsv(connectionId, driver, database, table, csvContent, batchSize = 100, hooks?: ImportProgressHooks): Promise<ImportResult>
   ```

   每个 batch 执行前检查 `hooks?.isCancelled?.()`,为 true 则 break;每个 batch 后调 `onBatch(result.importedRows, result.totalRows)`。`ImportResult` 增加 `cancelled: boolean` 字段。**service 不 import vscode**,保持纯依赖注入。
3. **命令侧包 withProgress**(`src/extension.ts` `dbManager.importCsv`):

   ```typescript
   const importResult = await vscode.window.withProgress(
     {
       location: vscode.ProgressLocation.Notification,
       title: t('Importing {file} into {table}…', { file: baseName, table: item.table }),
       cancellable: true
     },
     (progress, token) =>
       importService.importCsv(connection.id, driver, item.database, item.table, csvText, 100, {
         isCancelled: () => token.isCancellationRequested,
         onBatch: (done, total) =>
           progress.report({
             message: `${done}/${total}`,
             increment: (100 * 100) / total   // 每批 batchSize 行对应的百分比,首次调用前记录上批 done 计算 delta
           })
       })
   );
   ```

   increment 实现细节:闭包记录 `lastDone`,`increment = ((done - lastDone) / total) * 100`。
4. 结束提示三分支:全部成功 / 有失败(现有两条文案)/ `cancelled === true` 时 `showWarningMessage(t('Import cancelled: {count} rows imported before cancel.'))`。
5. 每批错误处理保持现状(记录 `errors` 继续下一批),错误行号从 `i + 1` 修正为 `i + 2`(CSV 首行是表头,报给用户的应是文件行号)。

**测试**(扩充 `test/db/DataImportService.test.ts`)

- 参数化:mock client 断言收到的 sql 含 `($1, $2)`(pg)/`(?, ?)`(mysql)且 `params` 数组与单元格值一致;含 `\` 和 `'` 的值原样出现在 params 中、不出现在 sql 里。
- `''` → params 中为 null;`emptyStringAsNull: false` 时为 `''`。
- 取消:`isCancelled` 在第 2 批返回 true → 只执行 1 批、`cancelled === true`、`importedRows` 等于第一批行数。
- `onBatch` 调用次数与批数一致、参数单调递增。
- 现有 parseCsv 用例保持全绿。

**验收标准**

- 导入含 `C:\tmp\x`、`it's`、多行文本的 CSV 到 MySQL,数据库中值与文件逐字节一致。
- 导入 1 万行文件时通知区出现进度条与 `done/total` 文案,点通知上的取消按钮后导入停止并提示已导入行数。

---

### TASK-SQL-11 导出:先选路径、流式写入、截断明示、进度可取消

- **优先级**:Must
- **涉及文件**:`src/db/export/DataExportService.ts`;`src/extension.ts`(`dbManager.exportCsv`、`dbManager.exportSqlDump`,第 329-378 行);`test/db/DataExportService.test.ts`;`package.nls*.json`
- **依赖**:TASK-SQL-06(`src/db/export/csv.ts` 的 `rowsToCsv`/`escapeCsvCell`)
- **现状与问题**:命令先 `await exportService.exportTableToCsv(...)`(整表最多 5 万行查询 + 全量字符串驻留内存)**再**弹 `showSaveDialog`——用户取消保存时白跑一次大查询;`LIMIT 50000` 截断后没有任何提示;导出期间无进度、不可取消。

**实现步骤**

1. **命令流程反转**(`src/extension.ts` 两个导出命令):第一步就 `showSaveDialog`,拿不到 `saveUri` 直接 return;之后才建立连接查询。
2. **流式导出 API**:`DataExportService` 新增:

   ```typescript
   export interface ExportProgressHooks {
     onRows?(written: number): void;
     isCancelled?(): boolean;
   }
   export interface ExportFileResult {
     rowCount: number;
     truncated: boolean;   // 达到 maxRows 上限
     cancelled: boolean;
   }

   async exportTableToCsvFile(
     connectionId: string, driver: 'postgresql' | 'mysql',
     database: string, table: string, filePath: string,
     options?: { maxRows?: number; pageSize?: number },   // 默认 50_000 / 5_000
     hooks?: ExportProgressHooks
   ): Promise<ExportFileResult>
   ```

   实现:
   1. `const stream = createWriteStream(filePath, { encoding: 'utf8' })`(`node:fs`);先写 BOM + 表头行。
   2. 分页拉取:`SELECT * FROM ${quotedTable} LIMIT ${pageSize} OFFSET ${offset}`,循环直到返回行数 < pageSize 或累计达 `maxRows`;每页把行经 `rowsToCsv` 的行序列化部分(抽 `rowToCsvLine(colNames, row)` 复用 `escapeCsvCell`)逐行 `stream.write`,write 返回 false 时 `await once(stream, 'drain')` 背压。
   3. 每页后调 `hooks.onRows(累计)` 并检查 `isCancelled`;取消时关闭流并**删除半成品文件**(`fs.promises.unlink`),返回 `cancelled: true`。
   4. 首页前执行 `SELECT COUNT(*)` 获取总数,用于判断 `truncated = total > maxRows` 以及给命令层报进度分母;COUNT 失败时降级为"页拉满 maxRows 即 truncated"。
   5. 结束 `await finished(stream)`(`node:stream/promises`)。
   6. 说明:分页无 ORDER BY 时快照一致性有限,注释里写明"大表导出期间并发写入可能导致重复/缺行,可后续用游标改进",本任务不引入游标。
   7. `exportTableToSqlDumpFile` 同构改造(DDL 头 + 分页 batch INSERT 写流),复用现有 `formatSqlLiteral`。
3. **旧 API 处理**:保留 `exportTableToCsv` / `exportTableToSqlDump` 字符串版(测试与潜在调用方仍在用),内部改为小数据路径;命令不再调用它们。
4. **withProgress + 取消**(两个导出命令):

   ```typescript
   const outcome = await vscode.window.withProgress(
     { location: vscode.ProgressLocation.Notification, title: t('Exporting {table}…'), cancellable: true },
     (progress, token) =>
       exportService.exportTableToCsvFile(connection.id, driver, item.database, item.table, saveUri.fsPath, {}, {
         isCancelled: () => token.isCancellationRequested,
         onRows: (written) => progress.report({ message: t('{count} rows written', { count: String(written) }) })
       })
   );
   ```

5. **截断明示**:`outcome.truncated` 为 true 时用 `showWarningMessage(t('Export truncated: first {max} of {total} rows written to {path}.'))` 替代成功提示;`cancelled` 提示导出已取消且文件未保留;正常完成保持 `Export completed: {path}`。

**测试**(扩充 `test/db/DataExportService.test.ts`)

- mock client 分页返回 3 页数据:文件内容(用临时目录真实写文件或注入可捕获的 stream 工厂)= 表头 + 全部行;`onRows` 递增;`rowCount` 正确。
- `maxRows` 小于总数 → `truncated: true` 且文件恰好 maxRows 行。
- 第 2 页前 `isCancelled` 返回 true → `cancelled: true`、目标文件不存在。
- 旧字符串 API 回归用例保持全绿。

**验收标准**

- 导出命令先弹保存框;取消保存框不触碰数据库。
- 导出 6 万行表:进度通知实时刷新行数,完成后弹"已截断,仅导出前 50000 行"警告;文件行数 = 表头 + 50000。
- 导出过程中点取消:命令结束、半成品文件被删除。

---

### TASK-SQL-12 二进制列 SELECT 占位(length/octet_length)

- **优先级**:Must
- **涉及文件**:新建 `src/db/sqlSelectColumns.ts`;`src/webview/TableDataPanel.ts`;`src/db/sqlIdentifiers.ts`(只读,复用 `quoteIdentifier`、`buildSelectAllFromTable` 参考);`test/db/` 新建 `sqlSelectColumns.test.ts`
- **依赖**:无(与 TASK-SQL-13 无耦合)
- **现状与问题**:TableDataPanel 的 `baseSql = buildSelectAllFromTable(...)`(第 53 行)对含 BLOB/bytea 的表做 `SELECT *`,每页 50 行也可能拉回上百 MB;二进制列已被 `isBinaryDataType` 标记为只读(第 128-131 行),但数据仍全量传输并塞进 webview 消息。

**实现步骤**

1. 新建 `src/db/sqlSelectColumns.ts`:

   ```typescript
   import { quoteIdentifier } from './sqlIdentifiers';
   import { isBinaryDataType } from './tableMeta';
   import type { SupportedDriver } from './DbClient';

   /**
    * 生成列投影:普通列原样,二进制列用字节长度占位并保持原列名别名。
    *   postgresql: octet_length("payload") AS "payload"
    *   mysql:      length(`payload`) AS `payload`
    */
   export function buildSelectColumnsClause(
     driver: SupportedDriver,
     columns: Array<{ name: string; dataType: string }>
   ): string;

   export function buildSelectFromTable(
     driver: SupportedDriver,
     table: string,
     columns: Array<{ name: string; dataType: string }>
   ): string;   // `SELECT <clause> FROM <quotedTable>`
   ```

   实现要点:PG 用 `octet_length`,MySQL 用 `length`(两者都返回字节数,对 NULL 返回 NULL——NULL 语义自动保留);列名一律 `quoteIdentifier`;`columns` 为空时回退 `SELECT *`。
2. `TableDataPanel.ts`:
   1. `baseSql` 从常量改为惰性:`ready/reload` 分支拿到 `columnMeta` 后计算 `baseSql = buildSelectFromTable(connection.driver, table, columnMeta)`,存入闭包变量;`fetchPage`、`commit` 后刷新等所有引用点使用该变量(commit 分支第 304 行的 `${baseSql} LIMIT 50` 一并生效)。
   2. `rebuildSql` 把 baseSql 包进子查询 `(...) AS atdb_page`,别名保持原列名,WHERE/ORDER BY/筛选不受影响,无需改 `sqlPagination.ts`。
3. **展示格式**:二进制列现在返回数字(字节数)。`enrichQueryResult`(`src/db/enrichResult.ts`)在列 meta 上已带 dataType;webview 侧 `TableDataView.vue` 已把二进制列放入 `readOnlyColumns`。在 `webview/lib/dbx/cellValue.ts` 的 `displayCellValue` 不动,改由 TableDataPanel 在 postMessage 前无需转换——保持数字即可,但为可读性在网格表头 dataType 已显示类型(如 `bytea`),验收按"显示字节数数字"即可;若产品要求 `(1024 bytes)` 文案,在 `buildSelectColumnsClause` 里 CONCAT 会破坏 NULL 语义与排序,不做。
4. 自定义 SQL(SqlConsole `executeSql`)不改写用户 SQL——用户显式 `SELECT *` 拉 BLOB 属自担行为,不在本任务范围。

**测试**(`test/db/sqlSelectColumns.test.ts`)

- PG:`[{id,int4},{payload,bytea}]` → `SELECT "id", octet_length("payload") AS "payload" FROM "t"`。
- MySQL:blob/longblob/varbinary → `` length(`payload`) AS `payload` ``。
- 无二进制列 → 全列名投影(不出现 length);空列数组 → `SELECT *`。
- 与 `rebuildSql` 组合:`rebuildSql('postgresql', buildSelectFromTable(...), {limit:50,offset:0}, cols)` 生成的 SQL 语法上仍以 `SELECT * FROM (` 开头且含占位列(快照断言)。

**验收标准**

- 打开含 BLOB 列的表:页面加载消息体积不再包含二进制内容,BLOB 列显示字节数,NULL 行显示 NULL;该列不可编辑(既有 readOnlyColumns 行为)。
- 排序/筛选其他列不报错;`test/db` 全绿。

---

### TASK-SQL-13 面板公共代码收敛 + requestId 丢弃过期响应

- **优先级**:Must
- **涉及文件**:新建 `src/webview/panelMessages.ts`;`src/webview/QueryPanel.ts`;`src/webview/TableDataPanel.ts`;`webview/stores/queryWorkspace.ts`;`webview/views/QueryWorkspace.vue`、`webview/views/TableDataView.vue`;`webview/components/dbx/DbxDataGrid.vue`(fetch-page payload 加 requestId 透传);新建 `test/webview/panelMessages.test.ts`
- **依赖**:无(TASK-SQL-14/15 依赖本任务的 requestId 通道)
- **现状与问题**:两处重复——`escapeAttr`、`parseSort`、`parseFilter`、`parsePaginationOptions` 在 QueryPanel.ts(第 270-337 行)与 TableDataPanel.ts(第 331-365 行)几乎逐行相同;更重要的是 `queryResult`/`pageResult` 消息没有 requestId:快速连点分页或连续执行两次查询时,先发慢返回的旧响应会覆盖新响应(`QueryWorkspace.vue` 第 226-247 行仅按 panelId 过滤)。

**实现步骤**

1. **抽公共模块** `src/webview/panelMessages.ts`:迁移 `escapeAttr`、`parseSort`、`parseFilter`、`parsePaginationOptions`(合并两版差异:TableDataPanel 版多 `customWhere/customOrderBy`,统一保留超集)、`parsePkPayload`、`parseGridChanges`。QueryPanel/TableDataPanel 改 import,删除本地副本。行为零变化。
2. **requestId 通道(webview → host → webview 回显)**:
   1. webview 发起 `executeQuery` / `fetchPage` / `executeSql` / `reload` 时生成 `requestId = crypto.randomUUID()`,存入各自 store/组件的 `latestRequestId.query` 与 `latestRequestId.page`(两类互不干扰:执行新查询要作废在途分页,规则见 3)。
   2. host 侧两个 Panel 在对应分支把 `message.requestId` 原样回显到 `queryResult` / `queryResults` / `pageResult` / `customSqlResult` / `queryError` payload(`executeAndReply` 加 `requestId` 参数)。
   3. webview 收到消息时:`payload.requestId` 存在且 ≠ 对应 `latestRequestId` → 直接丢弃(不更新 store、不清 loading——loading 由发起方生成新 requestId 时已重置);`requestId` 缺失(旧 host)→ 兼容放行。执行新查询时同时刷新 query 与 page 两个 latestRequestId(分页在途响应作废)。
   4. `DbxDataGrid` 不感知 requestId:由 `QueryWorkspace.vue` / `TableDataView.vue` 在 `handleFetchPage` 转发处注入。
3. **纯函数抽取供测试**:`webview/lib/dbx/` 新建 `staleResponse.ts`:

   ```typescript
   export function shouldAcceptResponse(latest: string | null, incoming: string | undefined): boolean {
     if (incoming === undefined) return true; // 兼容无 requestId 的旧消息
     return incoming === latest;
   }
   ```

4. `handleUpdateCell` 已有独立 requestId 机制(pendingCellEdits),不动。

**测试**

- `test/webview/panelMessages.test.ts`:迁移后的 parse 函数用例(非法 sort dir 拒绝、filter 非字符串拒绝、customWhere 透传、parseGridChanges 异常输入过滤)——可从两个 Panel 的隐式行为整理为显式断言。
- `staleResponse` 用例:latest 匹配接受、不匹配丢弃、undefined 兼容接受。
- `test/webview/queryWorkspaceStore.test.ts` 补:模拟"旧 requestId 的 pageResult 后到" → store.result 不被覆盖。

**验收标准**

- 快速连点下一页 5 次,网格最终展示的一定是最后一次请求的页(可在 host 侧人为给前几页加延迟验证)。
- 执行新查询后,上一查询的慢响应不会闪现覆盖新结果。
- 两个 Panel 文件不再包含重复的 parse/escape 定义;`npx vitest run` 全绿。

---

### TASK-SQL-14 EXPLAIN 执行计划按钮

- **优先级**:Should(0.3 里程碑可延后,但实现步骤如下,随时可做)
- **涉及文件**:`webview/views/QueryWorkspace.vue`;`webview/stores/queryWorkspace.ts`;`src/webview/QueryPanel.ts`;`webview/i18n/*.json`;新建 `src/db/explainSql.ts` 与 `test/db/explainSql.test.ts`
- **依赖**:TASK-SQL-01(取首条/选区语句)、TASK-SQL-13(requestId)
- **现状与问题**:无任何执行计划入口;慢查询只能靠用户手敲 `EXPLAIN`。

**实现步骤**

1. 新建 `src/db/explainSql.ts`:

   ```typescript
   import { splitSqlStatements, maskSqlStringsAndComments, type SqlDialect } from './splitSqlStatements';

   /** 返回 null 表示该语句不支持 EXPLAIN(非 SELECT/WITH/UPDATE/DELETE/INSERT)。 */
   export function buildExplainSql(sql: string, dialect: SqlDialect): string | null;
   ```

   规则:取拆分后的**第一条**语句;masked 后首关键字 ∈ {select, with, insert, update, delete} 才允许;PG 生成 `EXPLAIN ${stmt}`(默认 TEXT 格式,不用 ANALYZE——不能对用户 DML 真执行),MySQL 生成 `EXPLAIN ${stmt}`;已以 `explain` 开头的语句原样返回。
2. **host**:QueryPanel 加 `explainQuery` 消息分支:`buildExplainSql(sql, dialect)` 为 null 时回 `queryError`(t('EXPLAIN is only available for DML/SELECT statements.'));否则直接 `executeAndReply`(EXPLAIN 输出经既有 QueryResult 通道,PG 是单列 `QUERY PLAN` 多行,MySQL 是表格)。**不过 `analyzeSqlSafety`**(EXPLAIN 本身只读)、**不过 `ensureSelectLimit`**(TASK-SQL-04 的首关键字判断已天然跳过 explain)。
3. **webview**:工具栏 Run 按钮旁加 `EXPLAIN` 按钮(`:disabled="store.running"`);点击取 `resolveSqlToRun()`(TASK-SQL-02 的选区优先逻辑)postMessage `{ type: 'explainQuery', panelId, requestId, sql }`;结果走现有 `queryResult` 渲染进网格(多语句 tab 不需要,EXPLAIN 恒单结果);`statusText` 显示 `t('queryWorkspace.explainDone')`。
4. i18n 词条:按钮文案、错误与完成提示。

**测试**(`test/db/explainSql.test.ts`)

- `SELECT 1` → `EXPLAIN SELECT 1`;`WITH t AS (...) SELECT ...` → 加前缀;`EXPLAIN SELECT 1` → 原样。
- `CREATE TABLE ...`、空串 → null。
- 多语句 `SELECT 1; SELECT 2` → 只 EXPLAIN 第一条。
- 字符串里的 `select`(`SET x = 'select'` 之类)不影响首关键字判断。

**验收标准**

- 编辑器有选区时 EXPLAIN 作用于选区语句;PG 网格显示 QUERY PLAN 行,MySQL 显示 id/select_type/... 列。
- 对 DDL 点 EXPLAIN 得到友好错误提示而非驱动语法错。

---

### TASK-SQL-15 查询取消(pg_cancel_backend / KILL QUERY)

- **优先级**:Should
- **涉及文件**:`src/db/DbClient.ts`(接口);`src/db/PgClient.ts`;`src/db/MysqlClient.ts`;新建 `src/db/runningQueries.ts` 与 `test/db/runningQueries.test.ts`;`src/webview/QueryPanel.ts`;`webview/views/QueryWorkspace.vue`;`webview/i18n/*.json`
- **依赖**:TASK-SQL-13(requestId 标识在途查询)
- **现状与问题**:`withTimeout` 30 秒只是客户端放弃等待,服务端查询继续消耗资源;webview 的 Run 按钮在 `store.running` 期间只是禁用,用户无法主动终止长查询。

**实现步骤**

1. **暴露后端会话标识**。`DbClient` 接口增加可选能力:

   ```typescript
   export interface QueryCancellationHandle {
     driver: SupportedDriver;
     backendId: number;          // pg: processID;mysql: threadId
   }
   export interface DbClient {
     // ...
     executeQuery(options, sql, params?, onSession?: (handle: QueryCancellationHandle) => void): Promise<QueryResult>;
     cancelQuery?(options: DbConnectOptions, handle: QueryCancellationHandle): Promise<void>;
   }
   ```

   - `PgClient.executeQuery`:`connect` 后、发查询前调 `onSession?.({ driver: 'postgresql', backendId: session.client.processID! })`(`pg.Client` 连接后有 `processID`);`cancelQuery` 用**新建的独立连接**执行 `SELECT pg_cancel_backend($1)`。
   - `MysqlClient.executeQuery`:mysql2 connection 的 `threadId`;`cancelQuery` 新连接执行 `KILL QUERY ?`。KILL QUERY 只杀语句不断连接,符合语义。
2. **在途查询注册表**。新建 `src/db/runningQueries.ts`(纯 Map,不 import vscode):

   ```typescript
   registerRunningQuery(key: string, entry: { handle: QueryCancellationHandle; connectionId: string }): void;
   takeRunningQuery(key: string): entry | undefined;   // 取出并删除
   clearRunningQuery(key: string): void;
   ```

   key 用 `${panelId}:${requestId}`。
3. **host 接线**(QueryPanel):
   1. 执行查询时把 `onSession` 回调传进 `client.executeQuery`,session 建立即 `registerRunningQuery`;`finally` 中 `clearRunningQuery`。
   2. 新消息分支 `cancelQuery`:`takeRunningQuery(key)` 拿到 handle 后 `connectionService.withSql(connection.id, (opts) => client.cancelQuery!(opts, handle))`;找不到(已完成)则忽略。被取消的原查询会以驱动错误 reject(PG: `57014 canceling statement due to user request`;MySQL: `ER_QUERY_INTERRUPTED`),在 `executeAndReply` 的 catch 里识别这两类错误码,把 `queryError` 文案替换为 `t('Query cancelled.')`。
   3. `executeTransaction` / commit 路径不接取消(事务中断风险高,超出范围)。
4. **webview**:`store.running === true` 时 Run 按钮变为"取消"(红色样式,复用 `.dbx-button.primary.danger`),点击 postMessage `{ type: 'cancelQuery', panelId, requestId: latestRequestId.query }`;收到 `queryError`(cancelled 文案)后 `running` 复位(现有 `applyQueryError` 已处理)。
5. 多语句循环(TASK-SQL-03)中:取消标志置位后,当前语句被杀、后续语句不再执行(循环里检查取消状态)。

**测试**

- `test/db/runningQueries.test.ts`:register/take/clear 语义,take 幂等(第二次 undefined)。
- `test/db/PgClient.test.ts` / `MysqlClient.test.ts`:mock 驱动,断言 `onSession` 在查询前被调、`cancelQuery` 发出的 SQL 为 `pg_cancel_backend`/`KILL QUERY` 且参数为 backendId。
- 错误码归一化函数(`isQueryCancelledError(err, driver)`)抽到 `runningQueries.ts` 并出用例(PG code 57014、MySQL errno 1317/3024)。

**验收标准**

- PG 执行 `SELECT pg_sleep(60)` 后点取消:1 秒内 UI 恢复、状态栏显示"查询已取消",`pg_stat_activity` 中该查询消失。
- MySQL 执行 `SELECT SLEEP(60)` 同样可取消;取消后再次执行查询功能正常(连接未被杀死)。
- 查询正常完成后点取消(竞态)无副作用、无错误弹窗。

---

## 建议实施顺序

1. **地基**:TASK-SQL-01 → 04 → 05(纯函数层,互相解锁,测试成本最低)。
2. **执行链路**:TASK-SQL-13(requestId/公共模块)→ 02 → 03(多语句 + 多 tab)。
3. **网格体验**:TASK-SQL-07 → 08 → 09 → 06(彼此独立,可并行)。
4. **导入导出**:TASK-SQL-10、11(独立)、12(独立)。
5. **Should 项**:TASK-SQL-14、15(依赖 1、2 完成后随时可插入)。

每完成一个任务:`npx vitest run` 全绿 → 手工冒烟(对应验收标准) → 提交一个独立 commit。
