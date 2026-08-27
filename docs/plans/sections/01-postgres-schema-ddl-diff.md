# 01 — PostgreSQL:Schema 支持 / DDL 合成 / 视图 / Schema Diff 补全

> 本章为 coding agent 实现文档。任务模板与 00 章一致:`TASK-PG-xx`,含 Goal / Current / Implementation / Files / Tests / Acceptance / Out of scope / Skip-if / Depends-on。
>
> **范围**:功能正确性(schema 维度、DDL 合成、视图、Diff 能力)。**性能类改造(缓存、批量补全预取、连接复用等)不在本章**,见 00 章;本章唯一涉及"批量"的地方(TASK-PG-11)是 Schema Diff 的正确性 + N+1 消除,属于 Diff 功能自身的实现方式。
>
> 所有 Current 描述基于 `main` 分支真实代码(commit `d5cea43`)。若工作分支已包含 00 章改动,注意各任务的 Skip-if 条款。

---

## 0. 全局约定

- **仓库**:`/workspace`,TypeScript(VS Code 扩展)+ Vue 3 webview,测试框架 vitest(`npm test` = `vitest run`)。
- **测试不连真库**:所有 DB 客户端测试通过 `vi.mock('pg')` / `vi.mock('mysql2/promise')` 模拟驱动,断言 SQL 文本与参数、mock 查询结果形状(参考 `test/db/MysqlClient.test.ts` 的写法)。`SchemaDiffService` 直接 mock `DbClient` 与 `ConnectionService.withSql`(参考 `test/db/SchemaDiffService.test.ts`)。
- **i18n**:extension 侧用户可见文案走 `t()`(`src/i18n/t.ts`),webview 文案需要同时在 `src/i18n/t.ts` 的 master dictionary 与 `webview/i18n/en.json`、`webview/i18n/zh-cn.json` 增加条目;扩展清单文案在 `package.nls*.json` / `l10n/`。
- **一个关键陷阱**:`DbClient.executeQuery` 会经过 `ensureSelectLimit`(`src/db/queryGuard.ts`)给无 LIMIT 的 SELECT 追加 `LIMIT 1000`。**任何批量元数据查询都不得通过 `executeQuery` 走**,必须在 `PgClient`/`MysqlClient` 内部直接使用 session 的 `client.query(...)` / `connection.query(...)`(与现有 `getTableStructure` 的做法一致)。
- **标识符引用**:PG 用 `quoteIdentifier('postgresql', x)` → `"x"`(内部 `"` 翻倍);MySQL → `` `x` ``。限定名一律 `"schema"."table"`,不要把 `schema.table` 整体塞给 `quoteIdentifier`(会变成 `"schema.table"` 单个标识符)。
- **任务依赖图**:

```
TASK-PG-01 (DbClient 接口 + PG/MySQL 实现)
 ├── TASK-PG-02 (树:Database→Schema→Table)
 │    └── TASK-PG-03 (限定名 quoting + 命令链路)
 │         └── TASK-PG-08 (视图进树 + 只读)
 ├── TASK-PG-04 (QueryPanel 补全按 schema)
 └── TASK-PG-11 (Diff schema 参数 + 批量拉取)
TASK-PG-05 (PG 列/表元数据增强)
 └── TASK-PG-06 (DDL 合成器纯函数)
      └── TASK-PG-07 (DDL 接入三处消费点)
TASK-PG-09 (Diff 保存 .sql)      — 独立
TASK-PG-10 (Diff 索引 modified)  — 独立
TASK-PG-12 (结构面板复用)        — 独立
```

建议实现顺序:01 → 02 → 03 → 05 → 06 → 07 → 08 → 04 → 10 → 11 → 09 → 12。

---

## TASK-PG-01:DbClient 增加 `listSchemas`,schema 参数贯穿 PG 元数据方法

### Goal

`DbClient` 接口新增 `listSchemas(options, database)`;`listTables` / `listColumns` / `isView` / `getTableStructure` 增加可选尾参 `schema?: string`。PgClient 用该参数替换所有硬编码的 `'public'`;MysqlClient 忽略该参数(MySQL 的 schema 即 database)。

### Current

- `src/db/DbClient.ts:27-45`:接口无 `listSchemas`,四个元数据方法均无 schema 参数。
- `src/db/PgClient.ts` 中 `'public'` 硬编码共 7 处:
  - `listTables`(75 行 `WHERE table_schema = 'public'`);
  - `listColumns`(119 行);
  - `isView`(142 行);
  - `getTableStructure` 内 columns 查询(165 行)、索引查询(180 行 `ns.nspname = 'public'`)、FK 查询(198 行)、PK 查询参数(204 行 `[table, 'public']`)。
- `src/db/primaryKeyColumns.ts:28-37`:`PG_PRIMARY_KEY_COLUMNS_SQL` 已参数化(`$1`=table、`$2`=schema),只是调用方写死 `'public'`。
- `MysqlClient` 各方法已以 `database` 作为 `table_schema` 过滤,无需 schema 概念。
- 调用点清单(改签名后需过编译,但**本任务不改变它们的行为**,不传 schema 即回落 `'public'`):
  - `src/tree/ConnectionsTreeProvider.ts:190`(listTables)
  - `src/webview/QueryPanel.ts:287,290,361`(listTables/listColumns)
  - `src/webview/TableDataPanel.ts:119,122,124,294`(listColumns/getTableStructure/isView)
  - `src/webview/TableStructurePanel.ts:78`(getTableStructure)
  - `src/db/diff/SchemaDiffService.ts:75,82,98,143,148`(listTables/getTableStructure)
  - `src/db/export/DataExportService.ts:74`(getTableStructure)
  - `src/mcp/BridgeServer.ts:208,222`(listTables/getTableStructure)

### Implementation

1. **接口**(`src/db/DbClient.ts`):

```ts
export interface DbClient {
  // ...现有成员不动...
  listSchemas(options: DbConnectOptions, database: string): Promise<string[]>;
  listTables(options: DbConnectOptions, database: string, schema?: string): Promise<string[]>;
  listColumns(
    options: DbConnectOptions,
    database: string,
    table: string,
    schema?: string
  ): Promise<Array<{ name: string; dataType: string }>>;
  isView(options: DbConnectOptions, database: string, table: string, schema?: string): Promise<boolean>;
  getTableStructure(
    options: DbConnectOptions,
    database: string,
    table: string,
    schema?: string
  ): Promise<TableStructure>;
}
```

2. **PgClient.listSchemas**:新方法,连接到目标 database(与 `listTables` 相同的 `{ ...options, config: { ...options.config, database } }` 模式),SQL 草案:

```sql
SELECT n.nspname AS schema_name
FROM pg_catalog.pg_namespace n
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
  AND n.nspname NOT LIKE 'pg_temp_%'
  AND n.nspname NOT LIKE 'pg_toast_temp_%'
ORDER BY (n.nspname <> 'public'), n.nspname
```

   说明:用 `pg_namespace` 而不是 `information_schema.schemata`,因为后者按权限过滤规则在不同版本上不一致;`ORDER BY (n.nspname <> 'public')` 让 `public` 恒排第一(false < true)。返回 `result.rows.map((r) => String(r.schema_name))`。

3. **PgClient 其余方法**:统一在方法体开头 `const targetSchema = schema ?? 'public';`,然后:
   - `listTables`:`WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,参数 `[targetSchema]`(TASK-PG-08 会再改 table_type 过滤)。
   - `listColumns`:`WHERE table_schema = $2 AND table_name = $1`,参数 `[table, targetSchema]`。
   - `isView`:同上加 `$2`。
   - `getTableStructure`:columns 查询 `table_schema = $2`、索引查询 `ns.nspname = $2`、FK 查询 `tc.table_schema = $2`(三处各自追加第二个参数 `targetSchema`),PK 查询参数改 `[table, targetSchema]`。
4. **MysqlClient**:
   - `listSchemas(options, database)`:直接 `return [database];`(不发 SQL)。树层(TASK-PG-02)对 MySQL 不会调用它,提供实现只为接口完整、防御性调用不炸。
   - 其余方法签名加 `schema?: string` 但忽略(`void schema;` 或直接不引用),行为不变。
5. **调用点**:上面清单的调用点全部无需改动(可选参数),仅确认 `npm run typecheck`/build 通过。
6. **MCP(可选,不强制)**:`src/mcp/BridgeServer.ts` 的 `db_list_tables`/`db_get_table_structure` 如果顺手,可从 `args.schema` 透传:`client.listTables(opt, database, typeof args.schema === 'string' && args.schema ? args.schema : undefined)`;`src/mcp/toolCatalog.ts` 相应工具的 inputSchema 增加可选 `schema` 字段。不做也不阻塞本章其他任务。

### Files

- `src/db/DbClient.ts`(接口)
- `src/db/PgClient.ts`(listSchemas + 6 处 'public' 参数化)
- `src/db/MysqlClient.ts`(listSchemas 桩 + 签名)
- (可选)`src/mcp/BridgeServer.ts`、`src/mcp/toolCatalog.ts`

### Tests

新建/扩充 `test/db/PgClient.test.ts`(现在只有一个 queryGuard 冒烟用例,保留它)。mock `pg`:

```ts
const { clientMock, ClientCtor } = vi.hoisted(() => {
  const clientMock = {
    connect: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(),
    end: vi.fn().mockResolvedValue(undefined)
  };
  return { clientMock, ClientCtor: vi.fn(() => clientMock) };
});
vi.mock('pg', () => ({ Client: ClientCtor }));
```

用例(mock 返回形状均为 `{ rows: [...] }`):

1. `listSchemas` 返回 `[{ schema_name: 'public' }, { schema_name: 'sales' }]` → `['public', 'sales']`;断言 SQL 含 `pg_namespace` 且过滤 `pg_toast`。
2. `listTables(opts, 'app')` 不传 schema → 断言 `query` 第二参数为 `['public']`;传 `'sales'` → `['sales']`。
3. `listColumns(opts, 'app', 'users', 'sales')` → 断言参数 `['users', 'sales']`,返回 `[{ name, dataType }]` 映射正确。
4. `getTableStructure(opts, 'app', 'users', 'sales')`:`query` 被调用 4 次(columns/indexes/FK/PK 并行),逐一断言每次调用的参数数组里 schema 为 `'sales'`(PK 那次为 `['users', 'sales']`)。
5. `MysqlClient.listSchemas` 返回 `[database]` 且 `connection.query` 未被调用。

### Acceptance

- `npm test` 全绿;`npm run build`(或 tsc)无类型错误。
- `PgClient` 源码中不再出现字符串字面量 `'public'` 作为 SQL 过滤值(只允许出现在 `schema ?? 'public'` 默认值中)。
- 所有既有调用点不传 schema 时行为与 main 完全一致(回归:`test/db/DbClient.test.ts`、`test/db/SchemaDiffService.test.ts` 不需要修改即通过)。

### Out of scope

- 树的 schema 层(TASK-PG-02)、限定名 quoting(TASK-PG-03)、listTables 返回视图(TASK-PG-08)。
- schema 级缓存 key 设计(TASK-PG-02)。

### Skip-if

- 工作分支上 `DbClient` 已有 `listSchemas` 且 PgClient 已参数化 schema → 跳过,仅核对签名与本章一致(尾参可选、默认 public)。

### Depends-on

- 无。

---

## TASK-PG-02:连接树 PG 增加 Schema 层(Database → Schema → Table),MySQL 不变

### Goal

PG 连接展开为 Connection → Database → **Schema** → Table 四层;MySQL 保持 Connection → Database → Table 三层。`TableTreeItem` 携带 `schema`,右键命令(打开表 / 表结构 / 导出 / 导入)全部拿到 schema。

### Current

- `src/tree/ConnectionsTreeProvider.ts:180-199`:`DatabaseTreeItem` 展开直接 `client.listTables(...)` → `TableTreeItem(connectionId, database, table)`,缓存 key `${connectionId}:${database}:tables`。
- `src/tree/TreeItems.ts:39-67`:`DatabaseTreeItem`(contextValue `database`)、`TableTreeItem`(contextValue `table`,id `table:${connectionId}:${database}:${table}`,command `dbManager.openTable`)。均不含 driver/schema 信息 —— **注意 `DatabaseTreeItem` 目前不知道 driver**,Provider 里是通过 `manager.getConnection(element.connectionId)` 现查的(182 行),schema 分层判断可以继续用这个模式。
- `src/extension.ts` 五个命令 handler(209/231/329/354/379 行)只读 `item.database`/`item.table`。
- `package.json` `view/item/context`(130-186 行)按 `viewItem == table` 挂菜单。

### Implementation

1. **`SchemaTreeItem`**(`src/tree/TreeItems.ts` 新增):

```ts
export class SchemaTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string,
    public readonly schema: string
  ) {
    super(schema, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'schema';
    this.id = `schema:${connectionId}:${database}:${schema}`;
    this.iconPath = new vscode.ThemeIcon('symbol-namespace');
  }
}
```

2. **`TableTreeItem` 增加 schema**(可选参数放最后,避免大改调用点):

```ts
export class TableTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string,
    public readonly table: string,
    public readonly schema?: string
  ) {
    super(table, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'table';
    this.id = `table:${connectionId}:${database}:${schema ?? ''}:${table}`;
    // iconPath / command 不变
  }
}
```

   注意 id 必须把 schema 编进去,否则两个 schema 下同名表会因 TreeItem id 冲突渲染异常。

3. **Provider 分支**(`src/tree/ConnectionsTreeProvider.ts`):
   - `DatabaseTreeItem` 分支:先 `const connection = await this.manager.getConnection(element.connectionId)`(已有);
     - **driver === 'postgresql'**:改为列 schema:

```ts
const schemas = await this.connectionService.getCachedSchema(
  `${element.connectionId}:${element.database}:schemas`,
  () =>
    this.connectionService.withSql(
      element.connectionId,
      (options) => createDbClient(connection.driver).listSchemas(options, element.database),
      { database: element.database }
    )
);
return schemas.map((s) => new SchemaTreeItem(element.connectionId, element.database, s));
```

     - **driver === 'mysql'**:保持现状(listTables → TableTreeItem,不传 schema)。
   - 新增 `SchemaTreeItem` 分支:

```ts
if (element instanceof SchemaTreeItem) {
  const connection = await this.manager.getConnection(element.connectionId);
  if (!connection) return [];
  const tables = await this.connectionService.getCachedSchema(
    `${element.connectionId}:${element.database}:${element.schema}:tables`,
    () =>
      this.connectionService.withSql(element.connectionId, (options) => {
        const client = createDbClient(connection.driver);
        return client.listTables(
          { ...options, config: { ...options.config, database: element.database } },
          element.database,
          element.schema
        );
      })
  );
  return tables.map(
    (t) => new TableTreeItem(element.connectionId, element.database, t, element.schema)
  );
}
```

   - 缓存 key 变化:PG 表列表 key 从 `${connId}:${db}:tables` 变为 `${connId}:${db}:${schema}:tables`。`SchemaCache.invalidateConnection` 按 `${connectionId}:` 前缀清理(`src/db/schemaCache.ts:20-27`),不需要改。
4. **命令链路**(`src/extension.ts`):`dbManager.openTable`、`dbManager.showTableStructure`、`dbManager.exportCsv`、`dbManager.exportSqlDump`、`dbManager.importCsv` 五个 handler 把 `item.schema` 继续向下传。**本任务只负责把参数递到 Panel/Service 门口**;Panel/Service 的签名扩展在 TASK-PG-03 完成。若想拆得更细:本任务先只改树与 TreeItem,命令链路留到 PG-03 一并改,二选一,但 Acceptance 按合并后的效果验收。
5. **菜单**:`package.json` 无需为 schema 层挂菜单(schema 节点暂无命令);`viewItem == table` 的既有菜单自动适用于 schema 下的表。
6. 记得从 `./TreeItems` 导出并在 Provider `import` `SchemaTreeItem`。

### Files

- `src/tree/TreeItems.ts`
- `src/tree/ConnectionsTreeProvider.ts`
- `src/extension.ts`(传参)
- `test/tree/TreeItems.test.ts`、新增 `test/tree/ConnectionsTreeProvider.test.ts`(若无)

### Tests

`ConnectionsTreeProvider` 测试用 mock `ConnectionManager` / `ConnectionService`(参考 `test/db/ConnectionService.test.ts` 与 `test/tree/TreeItems.test.ts` 的 vscode mock 方式;`vscode` 模块在 `test/` 下已有现成 mock 配置,沿用):

1. PG 连接:`getChildren(DatabaseTreeItem)` 返回 `SchemaTreeItem[]`,且 `listSchemas` 被调用、缓存 key 为 `conn:db:schemas`(通过 spy `getCachedSchema` 第一个参数断言)。
2. PG:`getChildren(SchemaTreeItem('sales'))` 返回 `TableTreeItem`,其 `schema === 'sales'`、id 含 `:sales:`,`listTables` 第三参为 `'sales'`。
3. MySQL 连接:`getChildren(DatabaseTreeItem)` 直接返回 `TableTreeItem[]`(无 SchemaTreeItem),`listSchemas` 未被调用。
4. `TableTreeItem` 单测:同 database 下 `a.users`(schema=a)与 `b.users`(schema=b)id 不同。

### Acceptance

- PG 树按 Connection → Database → Schema → Table 展开,`public` schema 排在最前。
- MySQL 树层级与 main 完全一致(现有 `TreeItems.test.ts` 不改即过)。
- 右键 schema 下任意表 → Open Table / Structure / Export / Import 菜单全部出现(contextValue 仍是 `table`)。

### Out of scope

- 表数据/结构面板真正按 schema 查询(TASK-PG-03);视图节点(TASK-PG-08);schema 节点右键命令(如 New Query on schema)。

### Skip-if

- 树已有 schema 层 → 跳过,核对缓存 key 与 TableTreeItem.id 含 schema。

### Depends-on

- TASK-PG-01(`listSchemas`、`listTables(…, schema)`)。

---

## TASK-PG-03:限定名 quoting(`schema.table`)与面板/导出/导入链路传 schema

### Goal

新增 `quoteQualifiedName(driver, table, schema?)`;`TableDataPanel`、`TableStructurePanel`、`DataExportService`、`DataImportService` 接受并使用 schema,生成的 SQL 一律使用 `"schema"."table"` 限定名(PG),MySQL 不变。

### Current

- `src/db/sqlIdentifiers.ts`:只有 `quoteIdentifier` 与 `buildSelectAllFromTable(driver, table)`(无 schema)。
- `src/db/driverTableContext.ts`:`resolveTableSchema(driver, database)` PG 恒返回 `'public'` —— 这是 webview 端展示/信息用的 schema 名,不是 SQL 限定名。
- `src/webview/TableDataPanel.ts:53-54`:`baseSql = buildSelectAllFromTable(driver, table)`(无 schema → PG 非 public 表根本查不到);`schema = resolveTableSchema(...)` 仅塞进 `data-schema` 属性。119/122/124/294 行的 `listColumns/getTableStructure/isView` 不传 schema。
- `src/webview/TableStructurePanel.ts:18-25,78`:`open()` 无 schema 参数,查询不传 schema,`data-target` JSON 无 schema 字段。
- `src/db/export/DataExportService.ts:46-49,82-85`:`quoteIdentifier(driver, table)` 直接拼 `SELECT * FROM`;`exportTableToSqlDump` 的 `getTableStructure` 调用同样无 schema。
- `src/db/import/DataImportService.ts:101`:同样只 quote 表名。
- `src/extension.ts` 五个命令 handler 调这些入口时没有 schema 可传(PG-02 之后 `item.schema` 已存在)。

### Implementation

1. **`src/db/sqlIdentifiers.ts`**:

```ts
export function quoteQualifiedName(
  driver: SupportedDriver,
  table: string,
  schema?: string
): string {
  const quotedTable = quoteIdentifier(driver, table);
  if (!schema || driver === 'mysql') {
    return quotedTable;
  }
  return `${quoteIdentifier(driver, schema)}.${quotedTable}`;
}

export function buildSelectAllFromTable(
  driver: SupportedDriver,
  table: string,
  schema?: string
): string {
  return `SELECT * FROM ${quoteQualifiedName(driver, table, schema)}`;
}
```

   注意:PG 上 `schema === 'public'` 时也照样输出 `"public"."t"`,统一行为、避免"public 特判"分叉;这对 SQL 语义无影响。MySQL 分支忽略 schema(树层 MySQL 本来不传)。
2. **`resolveTableSchema`**(`src/db/driverTableContext.ts`)加尾参:

```ts
export function resolveTableSchema(driver: SupportedDriver, database: string, schema?: string): string {
  return driver === 'postgresql' ? (schema ?? 'public') : database;
}
```

3. **`TableDataPanel.open`** 增加参数 `schema?: string`(放在 `table` 之后、`connectionService` 之前,或对象参数——保持与现有风格一致即可):
   - `baseSql = buildSelectAllFromTable(connection.driver, table, connection.driver === 'postgresql' ? (schema ?? 'public') : undefined)`;
   - `resolveTableSchema(connection.driver, database, schema)`;
   - 面板内所有 `client.listColumns/getTableStructure/isView(options, database, table)` 调用补第四参 `schema`;
   - `data-schema` 属性已存在,值现在来自真实 schema。
   - 面板标题建议 `schema && schema !== 'public' ? `${schema}.${table}@${database}` : `${table}@${database}``。
4. **`TableStructurePanel.open`** 增加 `schema?: string`:78 行查询补第四参;`data-target` JSON 增加 `schema` 字段;标题同上处理。webview 侧 `webview/views/TableStructure.vue` 的 props 增加可选 `schema`,头部 chip 里表名显示 `schema.table`(非 public 时);`webview/table-structure/main.ts` 解析 `data-target` 时透传。
5. **`DataExportService`**:`exportTableToCsv` / `exportTableToSqlDump` 增加尾参 `schema?: string`;两处 `quoteIdentifier(driver, table)` 换 `quoteQualifiedName(driver, table, schema)`;`getTableStructure(connectOptions, database, table)` 补第四参。dump 头注释 `-- Table structure for ${table}` 改为限定名字符串。
6. **`DataImportService.importCsv`** 增加尾参 `schema?: string`,`quotedTable` 用 `quoteQualifiedName`。
7. **`src/extension.ts`**:五个 handler 传 `item.schema`(`dbManager.openTable` → TableDataPanel;`showTableStructure` → TableStructurePanel;`exportCsv`/`exportSqlDump` → DataExportService;`importCsv` → DataImportService)。
8. **QueryPanel 的 `handleUpdateCell`**(`src/webview/QueryPanel.ts:339+`)维持现状(它作用于自由 SQL 的结果,表名来自 webview 消息,schema 归 TASK-PG-04 的补全生态,inline edit 对非 public 表的支持标注为已知限制,不在本任务修)。

### Files

- `src/db/sqlIdentifiers.ts`、`src/db/driverTableContext.ts`
- `src/webview/TableDataPanel.ts`、`src/webview/TableStructurePanel.ts`
- `src/db/export/DataExportService.ts`、`src/db/import/DataImportService.ts`
- `src/extension.ts`
- `webview/views/TableStructure.vue`、`webview/table-structure/main.ts`(展示 schema)
- `test/db/sqlIdentifiers.test.ts`、`test/db/driverTableContext.test.ts`、`test/db/DataExportService.test.ts`、`test/db/DataImportService.test.ts`

### Tests

1. `quoteQualifiedName('postgresql', 'users', 'sales')` → `"sales"."users"`;schema 含双引号(`my"s`)→ `"my""s"."users"`;`quoteQualifiedName('mysql', 'users', 'ignored')` → `` `users` ``;无 schema → `"users"`。
2. `buildSelectAllFromTable('postgresql', 'users', 'sales')` → `SELECT * FROM "sales"."users"`。
3. `resolveTableSchema('postgresql', 'app', 'sales')` → `'sales'`;不传 schema → `'public'`(既有用例不动)。
4. `DataExportService.exportTableToCsv`:mock `DbClient.executeQuery`,断言收到的 SQL 为 `SELECT * FROM "sales"."users" LIMIT 50000`。
5. `DataExportService.exportTableToSqlDump`:mock `getTableStructure` 返回带 `ddl` 的结构,断言 `getTableStructure` 第四参为 `'sales'`、INSERT 目标为限定名。
6. `DataImportService.importCsv`:断言 INSERT SQL 以 `INSERT INTO "sales"."users"` 开头。

### Acceptance

- PG 非 public schema 表:打开表数据、表结构、CSV/SQL 导出、CSV 导入全链路正常(SQL 均为限定名),public 表行为不回归。
- MySQL 各链路 SQL 与 main 逐字节一致(既有导出/导入测试不改即过)。

### Out of scope

- QueryPanel 自由 SQL 的 inline edit 按 schema 解析表名;TableDataPanel 的 grid 提交语句(`buildGridCommitStatements`)如果内部拼表名,超出本任务的按需检查——若发现其使用未限定表名,给 TODO 注释并在 PR 描述中列出,不强行修。

### Skip-if

- `quoteQualifiedName` 已存在且面板已传 schema → 跳过。

### Depends-on

- TASK-PG-01、TASK-PG-02。

---

## TASK-PG-04:QueryPanel 自动补全按 schema 提供表/列

### Goal

PG 连接的查询面板补全:遍历全部 schema,`public` 表按裸名补全,非 public 表按 `schema.table` 补全;列补全 key 与表补全一致。MySQL 行为不变。

### Current

- `src/webview/QueryPanel.ts:278-294` `loadSchemaContext`:只 `listTables(options, database)`(即 public),然后逐表 `listColumns`,产出 `{ tables: string[], columns: Record<table, cols[]> }`。
- webview 侧 `webview/stores/queryWorkspace.ts:27-30` `SchemaContext` 形状为 `{ tables: string[]; columns: Record<string, SchemaColumn[]> }`;`webview/views/QueryWorkspace.vue:52-71` `buildSchemaCompletions` 直接用 `context.tables` 的字符串做 label、`columns[table]` 取列 —— **key 用什么字符串,补全就显示什么**,因此 extension 侧把非 public 表的 key 换成 `schema.table` 即可,webview 不用改。

### Implementation

1. `loadSchemaContext` 改造(`src/webview/QueryPanel.ts`):

```ts
async function loadSchemaContext(
  client: DbClient,
  options: DbConnectOptions,
  driver: SupportedDriver,
  database?: string
): Promise<{ tables: string[]; columns: Record<string, Array<{ name: string; dataType: string }>> }> {
  if (!database) {
    return { tables: [], columns: {} };
  }

  const schemas =
    driver === 'postgresql' ? await client.listSchemas(options, database) : [undefined];

  const tables: string[] = [];
  const columns: Record<string, Array<{ name: string; dataType: string }>> = {};

  for (const schema of schemas) {
    const schemaTables = await client.listTables(options, database, schema);
    const entries = await Promise.all(
      schemaTables.map(async (table) => {
        const label = schema && schema !== 'public' ? `${schema}.${table}` : table;
        return [label, await client.listColumns(options, database, table, schema)] as const;
      })
    );
    for (const [label, cols] of entries) {
      tables.push(label);
      columns[label] = cols;
    }
  }
  return { tables, columns };
}
```

   调用处(112 行)补 `connection.driver` 实参。注意 `schemas` 数组对 MySQL 是 `[undefined]`,保持原单次 listTables 行为。
2. **补全去歧义**:同名表出现在 public 与其他 schema 时,`users` 与 `sales.users` 是两个独立 label,天然不冲突;不做别的处理。
3. **失败容忍**:某个 schema 的 `listTables/listColumns` 抛错(权限)不应让整个 schemaContext 失败——外层 `try/catch` 按 schema 粒度吞掉并继续(`catch { continue; }`),最后返回已收集的部分。main 目前没有这个保护,加上。
4. webview 端不改(`buildSchemaCompletions` 自动产出 `sales.users`、`sales.users.col` 两类 label)。`webview/views/QueryWorkspace.vue:63-67` 中裸列名补全的 `detail` 会显示 `sales.users.int4` 之类,可接受。

### Files

- `src/webview/QueryPanel.ts`
- 新增 `test/webview/queryPanelSchemaContext.test.ts`(若 `loadSchemaContext` 不便导出,把它提为模块级 `export` —— 它已是模块级函数,加 `export` 即可)

### Tests

mock `DbClient`:

1. driver=postgresql:`listSchemas` → `['public','sales']`;`listTables(_, db, 'public')` → `['users']`、`(_,'sales')` → `['orders']`;`listColumns` 按 (table, schema) 返回不同列。断言结果 `tables` = `['users', 'sales.orders']`,`columns['sales.orders']` 为 sales 列集,`listColumns` 收到第四参。
2. driver=mysql:`listSchemas` 不被调用,`listTables` 只调一次且无 schema 实参,key 为裸表名。
3. `listTables` 对 `'sales'` 抛错 → 结果仍含 public 的表,不抛异常。

### Acceptance

- PG 多 schema 库中,补全列表出现 `sales.orders` 及 `sales.orders.<col>`;public 表补全与 main 一致。
- MySQL 补全行为与 main 一致。

### Out of scope

- 补全数据量控制/懒加载/缓存(00 章);CodeMirror 端按 `FROM` 上下文过滤列。

### Skip-if

- 00 章已把 `loadSchemaContext` 改成批量单查询 → 在该批量 SQL 上加 schema 维度(PG 去掉 `table_schema = 'public'` 过滤、label 规则同上),而不是套用本任务的逐 schema 循环。

### Depends-on

- TASK-PG-01。

---

## TASK-PG-05:PG 列/表元数据增强(formattedType、注释、tableDetails)

### Goal

`PgClient.getTableStructure` 返回:每列的 `comment` 与新字段 `formattedType`(`format_type()` 的完整类型,如 `character varying(255)`);`tableDetails`(估算行数 reltuples、表/索引大小、表注释 obj_description)。这是 TASK-PG-06 DDL 合成器的数据输入。

### Current

- `src/db/PgClient.ts:161-205` columns 查询只取 `column_name, data_type, is_nullable, column_default`;`data_type` 是 `information_schema` 的规范名(`character varying` **不带长度**、`timestamp with time zone`、数组是 `ARRAY`、枚举是 `USER-DEFINED`)——直接拼 DDL 不可用。
- 返回值不含 `comment`、`tableDetails`、`ddl`(`src/db/types.ts:24-47` 的 `TableStructure` 里这三个字段只有 MySQL 在填,见 `MysqlClient.getTableStructure:231-259`)。
- webview `webview/views/TableStructure.vue` 已经会渲染 `tableDetails`(estimatedRows/dataSize/indexSize/comment,490-527 行)与列 comment(352-356 行),PG 只是没数据。

### Implementation

1. **类型**(`src/db/types.ts`):`TableStructure.columns` 元素增加可选 `formattedType?: string`。`TableDetails` 已有 `tableRows/dataLength/indexLength/comment` 等字段,够用,不改。
2. **columns 查询替换**(`getTableStructure` 内第一条 SQL),草案:

```sql
SELECT c.column_name,
       c.data_type,
       c.udt_name,
       c.character_maximum_length,
       c.numeric_precision,
       c.numeric_scale,
       c.is_nullable,
       c.column_default,
       format_type(a.atttypid, a.atttypmod) AS formatted_type,
       col_description(pgc.oid, c.ordinal_position) AS column_comment
FROM information_schema.columns c
JOIN pg_catalog.pg_namespace n ON n.nspname = c.table_schema
JOIN pg_catalog.pg_class pgc ON pgc.relname = c.table_name AND pgc.relnamespace = n.oid
JOIN pg_catalog.pg_attribute a ON a.attrelid = pgc.oid AND a.attname = c.column_name
WHERE c.table_schema = $2 AND c.table_name = $1
ORDER BY c.ordinal_position
```

   要点:
   - `format_type(atttypid, atttypmod)` 直接产出可执行类型文本:`character varying(255)`、`numeric(10,2)`、`timestamp(3) with time zone`、`integer`、`text[]`、`"myenum"`(跨 schema 枚举会自动限定)。这是 DDL 合成的**首选来源**。
   - **`dataType` 字段继续放 `data_type` 原值**,不要换成 formatted_type —— `SchemaDiffService.diffTableStructure` 用 `dataType` 做 lowercase 对比(218 行)、`tableMeta.isBinaryDataType` 也吃它;换值会改变 diff 语义,那是显式禁止的隐性回归。
   - `col_description` 为 NULL → `comment: undefined`(映射时 `row.column_comment ? String(...) : undefined`)。
3. **tableDetails 查询新增**(加入现有 `Promise.all` 数组,成为第 5 条查询),草案:

```sql
SELECT c.reltuples::bigint AS table_rows,
       pg_table_size(c.oid)::bigint AS data_length,
       pg_indexes_size(c.oid)::bigint AS index_length,
       obj_description(c.oid, 'pg_class') AS table_comment
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $2 AND c.relname = $1
```

   要点:
   - `reltuples` 在 PG14+ 对从未 ANALYZE 的表为 `-1`:映射时 `Number(row.table_rows) < 0 ? undefined : Number(...)`。
   - `pg_table_size` 只含堆+TOAST,`pg_indexes_size` 是索引部分,与 MySQL 的 data_length/index_length 语义对齐。
   - pg 驱动会把 bigint 作为 string 返回,统一 `Number(...)`。
   - 该查询失败(权限)不应让整个 getTableStructure 失败:单独 `.catch(() => ({ rows: [] }))`。
   - `engine/collation/createTime` PG 没有直接等价物,留 `undefined`(webview 显示 `—`)。
4. **组装**:返回对象增加

```ts
tableDetails: detailRow
  ? {
      tableRows: toNonNegativeNumber(detailRow.table_rows),
      dataLength: toNonNegativeNumber(detailRow.data_length),
      indexLength: toNonNegativeNumber(detailRow.index_length),
      comment: detailRow.table_comment ? String(detailRow.table_comment) : undefined
    }
  : undefined,
```

   columns 映射补 `formattedType: row.formatted_type ? String(row.formatted_type) : undefined` 与 `comment`。
5. **FK 查询补引用方 schema**(供 DDL 合成 REFERENCES 限定名):现有 FK 查询(185-203 行)`SELECT` 列表加 `ccu.table_schema AS referenced_schema`,`GROUP BY` 相应加列;`TableStructure.foreignKeys` 元素增加可选 `referencedSchema?: string`。MysqlClient 不填此字段。

### Files

- `src/db/types.ts`
- `src/db/PgClient.ts`
- `test/db/PgClient.test.ts`

### Tests

延续 TASK-PG-01 的 pg mock。`getTableStructure` 的 `Promise.all` 现在发 5 条查询,`clientMock.query` 用 `mockImplementation` 按 SQL 关键字分派(比按调用序更稳):

```ts
clientMock.query.mockImplementation((sql: string) => {
  if (sql.includes('information_schema.columns')) return Promise.resolve({ rows: columnRows });
  if (sql.includes('pg_index'))                    return Promise.resolve({ rows: indexRows });
  if (sql.includes('FOREIGN KEY'))                 return Promise.resolve({ rows: fkRows });
  if (sql.includes('PRIMARY KEY'))                 return Promise.resolve({ rows: pkRows });
  if (sql.includes('pg_table_size'))               return Promise.resolve({ rows: detailRows });
  return Promise.resolve({ rows: [] });
});
```

用例:

1. columnRows 含 `{ column_name:'note', data_type:'character varying', formatted_type:'character varying(255)', column_comment:'备注', is_nullable:'YES', column_default:null, ... }` → 断言 `columns[0]` 的 `dataType==='character varying'`、`formattedType==='character varying(255)'`、`comment==='备注'`。
2. detailRows `{ table_rows:'1234', data_length:'8192', index_length:'16384', table_comment:'订单' }` → `tableDetails` 数值化正确。
3. `table_rows: '-1'` → `tableRows === undefined`。
4. detail 查询 reject → `tableDetails === undefined` 且方法不抛。
5. fkRows 带 `referenced_schema: 'public'` → `foreignKeys[0].referencedSchema === 'public'`。

### Acceptance

- PG 表结构面板:列注释列有值;Overview tab 显示估算行数、数据/索引大小、表注释。
- `dataType` 值与 main 一致(SchemaDiff、isBinaryDataType 相关既有测试零修改通过)。

### Out of scope

- DDL 文本生成(TASK-PG-06);identity 列(`GENERATED ... AS IDENTITY`)的独立建模——`column_default` 对 identity 列为 NULL,本章按普通列输出,见 PG-06 的 Out of scope。

### Skip-if

- `formattedType` 已存在于类型且 PgClient 已填 → 跳过。

### Depends-on

- TASK-PG-01(schema 参数;若单独先做本任务,把 `$2` 写死 `'public'` 也可,但会与 PG-01 冲突,不建议)。

---

## TASK-PG-06:PG CREATE TABLE DDL 合成器(纯函数)

### Goal

新建纯函数模块 `src/db/pgDdl.ts`:输入 `TableStructure` + 表名/schema,输出可执行的 `CREATE TABLE` + `CREATE INDEX` + `ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY` + `COMMENT ON` 语句块。不发任何 SQL,100% 可单测。

### Current

- 不存在任何 PG DDL 合成代码。`structure.ddl` 对 PG 恒为 `undefined`,导致:结构面板 DDL tab 空(`TableStructure.vue:546-550` 显示 emptyDdl)、SQL dump 无建表语句(`DataExportService.ts:73-78`)、Schema Diff 新增表输出 `-- Create table xxx` 注释(`SchemaDiffService.ts:101`)。

### Implementation

1. **模块签名**:

```ts
// src/db/pgDdl.ts
import type { TableStructure } from './types';

export interface PgDdlOptions {
  schema?: string;          // 缺省 'public'
  table: string;
  structure: TableStructure;
}

/** 合成完整 DDL 块(CREATE TABLE + 索引 + FK + COMMENT),语句间以空行分隔,末尾无分号后缀空行 */
export function buildPgCreateTableDdl(options: PgDdlOptions): string;

/** 单列的类型文本(导出以便单测):优先 formattedType,否则按映射规则回退 */
export function resolvePgColumnType(column: TableStructure['columns'][number]): string;
```

2. **列类型解析 `resolvePgColumnType` —— 核心规则**(必须严格按此实现):
   1. `formattedType` 存在 → 直接用(TASK-PG-05 提供,已含长度/精度/数组/枚举限定)。
   2. 回退映射(仅当 formattedType 缺失,例如 mock 或旧数据),基于 `dataType` 原文:
      - `character varying` → `character varying`(**没有长度信息就不要编造长度**);`character` → `character`;
      - `timestamp with time zone` / `timestamp without time zone` / `time with time zone` 等 → **原样保留**,不要缩写成 `timestamptz`(合法但会造成 diff 抖动与阅读不一致);
      - `ARRAY` → 无法从 data_type 还原元素类型,输出 `text[]` 是错的——回退场景直接原样输出 `ARRAY` 并在行尾追加 ` /* TODO: array element type unknown */` 注释;有 formattedType 时不会走到这。
      - `USER-DEFINED` → 同上,原样 + TODO 注释;
      - 其余(`integer`、`bigint`、`text`、`boolean`、`numeric`、`uuid`、`jsonb`…)原样。
   3. **serial 检测(在类型解析之后、列行拼装时做)**:当且仅当满足全部条件——
      - 基础类型为 `integer` / `bigint` / `smallint`(看 formattedType 或 dataType);
      - `defaultValue` 匹配正则 `/^nextval\('(?:"?[A-Za-z0-9_$]+"?\.)?"?[A-Za-z0-9_$]+"?'::regclass\)$/`;

      → 类型改写为 `serial` / `bigserial` / `smallserial`,并**省略 DEFAULT 子句**(serial 隐含 sequence + default;NOT NULL 照常输出,serial 隐含之,重复无害)。
      不满足则**绝不**输出 serial:保留原类型 + `DEFAULT nextval(...)` 原文。这样做的动机:目标库执行 `DEFAULT nextval('missing_seq')` 会因 sequence 不存在而失败,serial 改写让新增表迁移自洽;但任何猜测(比如仅凭列名 `id`)都会破坏非自增列。
3. **列行**:`  ${quoteIdentifier('postgresql', name)} ${type}${notNull}${default}`:
   - `notNull`:`nullable === false` → ` NOT NULL`;
   - `default`:`defaultValue` 存在且未被 serial 吸收 → ` DEFAULT ${defaultValue}`(**原样拼接**,PG 的 `column_default`/`pg_get_expr` 已是合法表达式文本,如 `now()`、`'{}'::jsonb`、`0`;不要再加引号)。
4. **主键**:`structure.primaryKeyColumns` 非空 → 追加约束行

```
  CONSTRAINT "<pkName>" PRIMARY KEY ("col1", "col2")
```

   `pkName` 取 `structure.indexes` 中 `primary === true` 的索引名,取不到则 `${table}_pkey`。
5. **索引**:遍历 `structure.indexes`,**跳过 `primary === true`**(已被 PK 约束覆盖),其余每个输出独立语句:

```
CREATE [UNIQUE ]INDEX "idx_name" ON "schema"."table" ("colA", "colB");
```

   已知妥协(写进模块头注释):`TableStructure.indexes` 无表达式索引/部分索引/方法(GIN 等)信息,合成结果一律按 btree 列索引;唯一约束(UNIQUE CONSTRAINT)会退化为唯一索引,语义近似。
6. **外键**:遍历 `structure.foreignKeys`,每个输出:

```
ALTER TABLE "schema"."table"
  ADD CONSTRAINT "fk_name" FOREIGN KEY ("col1")
  REFERENCES "refschema"."reftable" ("rcol1");
```

   `refschema` 用 `fk.referencedSchema ?? schema`(TASK-PG-05 已补该字段;缺失时同 schema 假设)。ON DELETE/ON UPDATE 现结构里没有,不输出(头注释注明)。
7. **注释**:`tableDetails.comment` → `COMMENT ON TABLE "s"."t" IS '<escaped>';`;每个 `column.comment` → `COMMENT ON COLUMN "s"."t"."c" IS '<escaped>';`。转义:单引号翻倍(`value.replace(/'/g, "''")`)。
8. **输出样例**(作为测试的 golden 参照):

```sql
CREATE TABLE "sales"."orders" (
  "id" bigserial NOT NULL,
  "user_id" bigint NOT NULL,
  "amount" numeric(10,2) NOT NULL DEFAULT 0,
  "note" character varying(255),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_orders_user" ON "sales"."orders" ("user_id");

ALTER TABLE "sales"."orders"
  ADD CONSTRAINT "orders_user_id_fkey" FOREIGN KEY ("user_id")
  REFERENCES "sales"."users" ("id");

COMMENT ON TABLE "sales"."orders" IS '订单表';
COMMENT ON COLUMN "sales"."orders"."note" IS '备注';
```

   函数返回的整体字符串**不带末尾分号之后的额外分号**——消费方(`DataExportService.ts:76`、`SchemaDiffService.ts:101`)有 `${ddl};` 的拼法,注意:合成结果是多语句块,每条语句已自带 `;`,消费方不应再追加。见 TASK-PG-07 第 3 步的消费端调整。

### Files

- 新建 `src/db/pgDdl.ts`
- 新建 `test/db/pgDdl.test.ts`

### Tests

纯函数直测,无 mock:

1. **golden 用例**:按第 8 步样例构造 `TableStructure`(`id` 列 `formattedType:'bigint'` + `defaultValue:"nextval('orders_id_seq'::regclass)"`)→ 输出与样例逐字符相等(用模板字符串断言,允许尾部换行差异 trim 后比)。
2. serial 检测:
   - `integer` + `nextval('users_id_seq'::regclass)` → `serial`,无 DEFAULT;
   - `integer` + `nextval('public.users_id_seq'::regclass)`(带 schema 限定)→ `serial`;
   - `integer` + `defaultValue: '42'` → `integer ... DEFAULT 42`(**不是** serial);
   - `text` + nextval → 保留 `text` + DEFAULT(类型不符不改写);
   - `bigint`/`smallint` + nextval → `bigserial`/`smallserial`。
3. 回退类型:无 formattedType,`dataType:'character varying'` → 输出 `character varying`(无长度);`dataType:'ARRAY'` → 含 `/* TODO` 注释。
4. `timestamp with time zone` 原样保留(输出中不出现 `timestamptz`)。
5. 无 PK → 无 CONSTRAINT 行;primary 索引被跳过、unique 索引产出 `CREATE UNIQUE INDEX`。
6. comment 转义:表注释 `it's` → `IS 'it''s'`。
7. 标识符转义:表名 `we"ird` → `"we""ird"`。
8. FK 无 `referencedSchema` → REFERENCES 用主表 schema。

### Acceptance

- `test/db/pgDdl.test.ts` 全绿;模块无 vscode / pg 依赖(可被 SchemaDiffService、DataExportService 直接 import)。

### Out of scope

- CHECK 约束、EXCLUDE 约束、identity 列、分区表、表空间、存储参数、表达式/部分索引的还原(结构数据里没有,模块头注释声明);MySQL 的 DDL 合成(已有 `SHOW CREATE TABLE`)。

### Skip-if

- `src/db/pgDdl.ts`(或等价合成器)已存在 → 核对 serial 检测与类型回退规则是否与本节一致,不一致则按本节修正。

### Depends-on

- TASK-PG-05(formattedType / comment / referencedSchema 输入)。类型层面只依赖 `TableStructure`,可与 PG-05 并行开发、联调时对齐。

---

## TASK-PG-07:合成 DDL 接入 —— 结构面板 DDL tab / SQL dump / Schema Diff 新增表

### Goal

`PgClient.getTableStructure` 用合成器填充 `structure.ddl`,一次修复三处消费点:表结构面板 DDL tab 有内容、`exportTableToSqlDump({ includeDdl: true })` 含建表语句、Schema Diff 新增表的迁移 SQL 是真实 `CREATE TABLE` 而非 `-- Create table` 注释。

### Current

- `PgClient.getTableStructure` 返回对象无 `ddl` 字段(`src/db/PgClient.ts:207-246`)。
- `webview/views/TableStructure.vue:546-550`:`structure.ddl` 为空时 DDL tab 显示 emptyDdl 占位。
- `DataExportService.exportTableToSqlDump:73-78`:`if (structure.ddl) sqlChunks.push(`-- Table structure for ${table}\n${structure.ddl};\n`)` —— PG 恒跳过;且模板里 `${structure.ddl};` 假设 ddl 是单语句无分号(MySQL `SHOW CREATE TABLE` 正是如此)。
- `SchemaDiffService.compareSchemas:101`:`const createSql = srcStructure.ddl ? `${srcStructure.ddl};` : `-- Create table ${tableName}`;` —— 同样的"补分号"假设。

### Implementation

1. **PgClient 填 ddl**:`getTableStructure` 组装完 `columns/indexes/foreignKeys/primaryKeyColumns/tableDetails` 后:

```ts
const structure: TableStructure = { columns, indexes, foreignKeys, primaryKeyColumns, tableDetails };
structure.ddl = buildPgCreateTableDdl({ schema: targetSchema, table, structure });
return structure;
```

   合成失败不应炸整个方法:`try { ... } catch { /* ddl 留空 */ }`。
2. **统一"ddl 末尾分号"约定**:约定 `TableStructure.ddl` 是**自带分号的完整语句块**(MySQL 的 `SHOW CREATE TABLE` 输出不带尾分号——为兼容,做归一化助手):

```ts
// src/db/tableMeta.ts 或 pgDdl.ts 导出
export function ddlWithTrailingSemicolon(ddl: string): string {
  const trimmed = ddl.trimEnd();
  return trimmed.endsWith(';') ? trimmed : `${trimmed};`;
}
```

3. **消费端改造**:
   - `DataExportService.ts:76`:`sqlChunks.push(`-- Table structure for ${table}\n${ddlWithTrailingSemicolon(structure.ddl)}\n`)`;
   - `SchemaDiffService.ts:101`:`const createSql = srcStructure.ddl ? ddlWithTrailingSemicolon(srcStructure.ddl) : `-- Create table ${tableName}`;`(fallback 注释保留,防御结构异常)。
   - 结构面板/复制 DDL(`TableStructure.vue`)无需改,直接显示。
4. **Schema Diff added 表注意**:此处 `srcStructure.ddl` 由源库合成,含 `"schema"."table"` 限定名——在 diff 双方 schema 一致(TASK-PG-11 之前恒 public)时可直接在目标库执行。

### Files

- `src/db/PgClient.ts`
- `src/db/pgDdl.ts`(或 `tableMeta.ts`,放归一化助手)
- `src/db/export/DataExportService.ts`
- `src/db/diff/SchemaDiffService.ts`
- `test/db/PgClient.test.ts`、`test/db/DataExportService.test.ts`、`test/db/SchemaDiffService.test.ts`

### Tests

1. `PgClient.getTableStructure`(沿用 PG-05 的 mock 分派)→ 返回的 `ddl` 以 `CREATE TABLE "public"."users"` 开头、含 mock 列。
2. `ddlWithTrailingSemicolon('CREATE TABLE t (...)')` → 加分号;已带分号/带尾随空白 → 不重复加。
3. `DataExportService.exportTableToSqlDump`:mock `getTableStructure` 返回多语句 ddl(自带分号)→ 输出中该块只出现一次分号序列(无 `;;`)。
4. `SchemaDiffService`:mock 源结构 `ddl: 'CREATE TABLE "public"."src_only" (...);'` → added 表 `migrationSql[0]` 等于该文本(无追加分号);mock 无 ddl → 保留 `-- Create table` fallback(既有 mysql 用例回归)。

### Acceptance

- PG 表结构面板 DDL tab 显示完整合成 DDL,Copy DDL 可用。
- PG 表 SQL dump 文件含 `CREATE TABLE`。
- PG Schema Diff 中仅存在于源库的表,迁移 SQL 为可执行 `CREATE TABLE` 块;全量 `migrationSql` 拼接无 `;;`。

### Out of scope

- 视图的 DDL(`pg_get_viewdef`)——见 TASK-PG-08 Out of scope。

### Skip-if

- PgClient 已填 ddl → 核对消费端分号处理即可。

### Depends-on

- TASK-PG-05、TASK-PG-06。

---

## TASK-PG-08:视图进树(listTables 返回 type、ViewTreeItem、importCsv 禁用、只读)

### Goal

`listTables` 返回带类型的关系列表(表 + 视图);树中视图用独立节点/图标/contextValue 展示;视图不出现 CSV 导入菜单且 handler 双重防御;数据面板对视图保持只读(现有机制,验证即可)。

### Current

- `PgClient.listTables:74-76` 与 `MysqlClient.listTables:103-107` 均 `table_type = 'BASE TABLE'` —— 视图完全不进树。
- `isView` 两端已实现(信息完整,面板已用它做只读:`TableDataPanel.ts:124-125` + `tableMeta.resolveTableEditability` → `Views are read-only`)。
- `TreeItems.ts` 无 ViewTreeItem;`package.json` 的 `importCsv/exportCsv/exportSqlDump/openTable/showTableStructure` 菜单都挂在 `viewItem == table`。
- 调用点(返回类型变更波及):`ConnectionsTreeProvider.ts:190`、`QueryPanel.ts:287`、`SchemaDiffService.ts:75,82`、`BridgeServer.ts:208`。

### Implementation

1. **接口返回类型**(`src/db/DbClient.ts`):

```ts
export interface TableRelation {
  name: string;
  type: 'table' | 'view';
}

listTables(options: DbConnectOptions, database: string, schema?: string): Promise<TableRelation[]>;
```

2. **PgClient**:

```sql
SELECT table_name, table_type
FROM information_schema.tables
WHERE table_schema = $1
  AND table_type IN ('BASE TABLE', 'VIEW')
ORDER BY table_name
```

   映射:`type: String(row.table_type).toUpperCase() === 'VIEW' ? 'view' : 'table'`。
3. **MysqlClient**:

```sql
SELECT table_name, table_type
FROM information_schema.tables
WHERE table_schema = ?
  AND table_type IN ('BASE TABLE', 'VIEW')
ORDER BY table_name
```

   注意大小写兜底用现有 `rowField(row, 'table_type')`。
4. **调用点更新**:
   - `ConnectionsTreeProvider`:`tables.map(...)` 改为按 `type` 分派 `TableTreeItem` / `ViewTreeItem`(见下)。排序保持 SQL 端 `ORDER BY table_name`(表和视图混排,按名称;不强行分组)。
   - `QueryPanel.loadSchemaContext`:补全 label 用 `relation.name`(视图也参与补全,SELECT 合法);`listColumns` 对视图同样工作(information_schema.columns 覆盖视图)。
   - `SchemaDiffService.compareSchemas`:**只 diff 基本表**:`sourceTables.filter((r) => r.type === 'table').map((r) => r.name)` —— 视图 DDL/依赖顺序不在 diff 能力内,直接过滤,并在 75/82 行取名后逻辑不变。
   - `BridgeServer db_list_tables`:返回值形状变化对 MCP 是行为变更——返回 `TableRelation[]`(name+type),`toolCatalog.ts` 相应工具的描述更新一句"returns name and type"。
5. **ViewTreeItem**(`src/tree/TreeItems.ts`):

```ts
export class ViewTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string,
    public readonly table: string,   // 字段名保持 table,便于命令 handler 与 TableTreeItem 同构
    public readonly schema?: string
  ) {
    super(table, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'view';
    this.id = `view:${connectionId}:${database}:${schema ?? ''}:${table}`;
    this.iconPath = new vscode.ThemeIcon('eye');
    this.command = { command: 'dbManager.openTable', title: t('Open Table'), arguments: [this] };
  }
}
```

6. **菜单**(`package.json` `view/item/context`):
   - `openTable`、`showTableStructure`、`exportCsv`:`when` 扩为 `viewItem == table || viewItem == view`;
   - `exportSqlDump`、`importCsv`:保持 `viewItem == table`(视图无 dump DDL 意义、不可导入)。
7. **handler 防御**(`src/extension.ts`):
   - 五个 handler 的参数类型放宽为 `TableTreeItem | ViewTreeItem`(两者字段同构);
   - `dbManager.importCsv` 开头加:

```ts
if (item instanceof ViewTreeItem) {
  void vscode.window.showErrorMessage(t('Cannot import into a view.'));
  return;
}
```

   (菜单已挡,防命令面板直呼。)新文案进 i18n 字典。
8. **只读验证**:`TableDataPanel` 打开视图时走既有 `isView` → `editable:false, reason:'Views are read-only'` 路径,不需要代码改动;把它写进手测清单。

### Files

- `src/db/DbClient.ts`、`src/db/PgClient.ts`、`src/db/MysqlClient.ts`
- `src/tree/TreeItems.ts`、`src/tree/ConnectionsTreeProvider.ts`
- `src/webview/QueryPanel.ts`、`src/db/diff/SchemaDiffService.ts`、`src/mcp/BridgeServer.ts`、`src/mcp/toolCatalog.ts`
- `src/extension.ts`、`package.json`、i18n 文件
- `test/db/PgClient.test.ts`、`test/db/MysqlClient.test.ts`、`test/db/SchemaDiffService.test.ts`、`test/tree/*`

### Tests

1. `PgClient.listTables` mock rows `[{ table_name:'users', table_type:'BASE TABLE' }, { table_name:'v_users', table_type:'VIEW' }]` → `[{name:'users',type:'table'},{name:'v_users',type:'view'}]`;断言 SQL 含 `IN ('BASE TABLE', 'VIEW')`。
2. `MysqlClient.listTables` 大写键 `TABLE_NAME/TABLE_TYPE` 兜底用例(仿既有 84-96 行用例改造)。
3. Provider:schema/database 展开产出 `ViewTreeItem`(contextValue 'view'、id 前缀 `view:`)。
4. `SchemaDiffService`:mock `listTables` 返回含 view 的列表 → view 不出现在 `result.tables` 中(既有测试的 mock 返回值要同步改为 `TableRelation[]` 形状)。
5. QueryPanel schemaContext:视图名进入 `tables` 补全。

### Acceptance

- 树中视图带 eye 图标,单击打开数据面板且工具栏显示只读原因(Views are read-only)。
- 视图右键菜单无 Import CSV / Export SQL Dump;命令面板强呼 importCsv 被明确报错。
- Schema Diff 结果不含视图;MySQL/PG 均生效。
- 全仓库 `listTables` 的编译错误清零(返回类型变更是破坏性签名,必须一次改完)。

### Out of scope

- 视图 DDL(`pg_get_viewdef` / `SHOW CREATE VIEW`)进结构面板;物化视图(`pg_matviews`,information_schema 不含,需 UNION,另行立项);视图列的树内展开。

### Skip-if

- `listTables` 已返回对象数组 → 只做菜单/防御/树节点缺失部分。

### Depends-on

- TASK-PG-01(schema 参数)、TASK-PG-02(树位置)。建议在 PG-04/PG-11 之前完成,避免 `listTables` 返回类型二次返工。

---

## TASK-PG-09:Schema Diff 结果保存为 .sql(showSaveDialog)

### Goal

Schema Diff 面板的 SQL 视图增加"保存为 .sql"按钮:webview 发消息,extension 端用 `showSaveDialog` 落盘完整 `migrationSql`。

### Current

- `webview/views/SchemaDiffView.vue:216-231`:SQL 视图只有 Copy(`copyMigrationSql`,写剪贴板)。
- `src/webview/SchemaDiffPanel.ts:86-94`:message handler 只认 `runDiff`;`runDiff` 的结果只 post 给 webview,extension 端不留副本。
- 文件保存的现成范式:`src/extension.ts:345-352, 370-377`(showSaveDialog + `vscode.workspace.fs.writeFile` + info toast)。

### Implementation

1. **extension 端**(`src/webview/SchemaDiffPanel.ts`):
   - `runDiff` 里把结果留档:`let lastResult: SchemaDiffResult | null = null;`,成功后 `lastResult = result;`(在 `open()` 闭包内声明)。
   - message handler 增加分支:

```ts
if (message.type === 'saveMigrationSql') {
  const sqlText = lastResult?.migrationSql ?? '';
  if (!sqlText.trim()) {
    void vscode.window.showWarningMessage(t('No migration SQL to save.'));
    return;
  }
  const saveUri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(`${sourceDb}_to_${targetDb}_migration.sql`),
    filters: { 'SQL Files': ['sql'] }
  });
  if (saveUri) {
    await vscode.workspace.fs.writeFile(saveUri, Buffer.from(sqlText, 'utf8'));
    void vscode.window.showInformationMessage(t('Export completed: {path}', { path: saveUri.fsPath }));
  }
  return;
}
```

   用 extension 端留档的 `lastResult` 而不是让 webview 回传 SQL 文本(消息更小、单一可信来源)。`t('Export completed: {path}')` 已存在于字典(exportCsv 用过);`'No migration SQL to save.'` 为新 key,补进 `src/i18n/t.ts` 与 zh l10n。
2. **webview 端**(`webview/views/SchemaDiffView.vue`):SQL 视图 header(226 行 Copy 按钮旁)加:

```html
<button class="dbx-button" :disabled="!store.result?.migrationSql" @click="saveMigrationSql">
  {{ t('schemaDiff.saveSql') }}
</button>
```

```ts
function saveMigrationSql(): void {
  props.vscode.postMessage({ type: 'saveMigrationSql', panelId: props.panelId });
}
```

   i18n:`webview/i18n/en.json` 加 `"schemaDiff.saveSql": "Save .sql"`,`zh-cn.json` 加 `"schemaDiff.saveSql": "保存 .sql"`;`src/i18n/t.ts` master dictionary 同步(webview 字符串经 `getAllWebviewStrings` 注入)。

### Files

- `src/webview/SchemaDiffPanel.ts`
- `webview/views/SchemaDiffView.vue`
- `src/i18n/t.ts`、`webview/i18n/en.json`、`webview/i18n/zh-cn.json`、`l10n/bundle.l10n.zh*.json`
- 新增 `test/webview/SchemaDiffPanel.test.ts`(若 vscode mock 基建可复用 `ConnectionFormPanel.test.ts` 的方式)

### Tests

vscode API mock(`showSaveDialog`、`workspace.fs.writeFile` 用 `vi.fn()`):

1. 先触发 `runDiff` 成功(mock diffService 返回 `migrationSql: 'ALTER ...'`),再发 `saveMigrationSql` 消息 → `showSaveDialog` 被调用且 `defaultUri` 文件名为 `src_to_tgt_migration.sql`,`writeFile` 收到 UTF-8 的 SQL 内容。
2. 未 runDiff(lastResult null)或 migrationSql 为空串 → 不弹 save dialog,弹 warning。
3. 用户取消(showSaveDialog resolve undefined)→ 不写文件、不报错。

若面板级测试基建不便,可将保存逻辑抽成可注入纯函数 `saveMigrationSqlToFile(deps, sqlText, sourceDb, targetDb)` 单测之,面板只做接线。

### Acceptance

- SQL 视图出现"保存 .sql"按钮,保存的文件内容与 Copy 到剪贴板的内容一致;空 diff 时按钮禁用/警告。

### Out of scope

- 按表勾选导出子集;保存后自动在编辑器打开(可作 follow-up)。

### Skip-if

- 面板已有 saveMigrationSql 分支 → 跳过。

### Depends-on

- 无(与其他任务正交;若 TASK-PG-11 改了 `compareSchemas` 签名,注意留档变量类型同步)。

---

## TASK-PG-10:Schema Diff 索引 modified 分支(DROP + CREATE)

### Goal

`diffTableStructure` 对两端同名但定义不同(列集合或唯一性)的索引产出 `modified` diff 项与 `DROP INDEX` + `CREATE INDEX` 迁移语句(两种方言)。

### Current

- `src/db/diff/SchemaDiffService.ts:262-291`:索引循环只有 `srcIdx && !tgtIdx`(added)与 `!srcIdx && tgtIdx`(removed)两个分支;`srcIdx && tgtIdx` 时**什么都不做**——列变了/唯一性变了完全静默。
- `IndexDiff` 接口(19-26 行)已有 `sourceColumns/targetColumns/sourceUnique/targetUnique`,类型层面已备好 modified。
- PG 的 DROP:288 行 `DROP INDEX "name";`(无 schema 限定——TASK-PG-11 引入 schema 后需限定,本任务先与现状一致,PG-11 统一收口)。

### Implementation

在索引循环追加分支(跳过 primary,与现有分支对齐):

```ts
} else if (srcIdx && tgtIdx && !srcIdx.primary && !tgtIdx.primary) {
  const columnsChanged =
    srcIdx.columns.join('\u0000') !== tgtIdx.columns.join('\u0000'); // 顺序敏感
  const uniqueChanged = srcIdx.unique !== tgtIdx.unique;
  if (columnsChanged || uniqueChanged) {
    indexDiffs.push({
      name: srcIdx.name,
      type: 'modified',
      sourceColumns: srcIdx.columns,
      targetColumns: tgtIdx.columns,
      sourceUnique: srcIdx.unique,
      targetUnique: tgtIdx.unique
    });
    if (driver === 'mysql') {
      migrationSql.push(`DROP INDEX ${quoteIdentifier(driver, tgtIdx.name)} ON ${quotedTable};`);
    } else {
      migrationSql.push(`DROP INDEX ${quoteIdentifier(driver, tgtIdx.name)};`);
    }
    const unique = srcIdx.unique ? 'UNIQUE ' : '';
    const cols = srcIdx.columns.map((c) => quoteIdentifier(driver, c)).join(', ');
    migrationSql.push(
      `CREATE ${unique}INDEX ${quoteIdentifier(driver, srcIdx.name)} ON ${quotedTable} (${cols});`
    );
  }
}
```

要点:
- 比较用 `\u0000` join 防止 `['a','bc']` vs `['ab','c']` 误判相等;**顺序敏感**(索引列顺序有语义)。
- 迁移方向:目标库要变得像源库 → DROP 目标定义、CREATE 源定义(与现有 added/removed 分支的方向一致)。
- `hasChanges` 判定(293-296 行)已按 `type !== 'unchanged'` 聚合,无需改。

### Files

- `src/db/diff/SchemaDiffService.ts`
- `test/db/SchemaDiffService.test.ts`

### Tests

1. mysql:src `idx_email(email) unique`,tgt `idx_email(email, tenant_id) non-unique` → diff 项 `type:'modified'`;`migrationSql` 依次含 ``DROP INDEX `idx_email` ON `users`;`` 与 ``CREATE UNIQUE INDEX `idx_email` ON `users` (`email`);``。
2. postgresql:同型用例 → `DROP INDEX "idx_email";` + `CREATE UNIQUE INDEX ...`。
3. 列顺序不同(`(a,b)` vs `(b,a)`)→ modified;列集相同顺序相同 unique 相同 → 无 diff 项(回归)。
4. primary 索引两端不同 → 不产生 modified(被跳过)。
5. 既有 added/removed 用例回归不动。

### Acceptance

- Diff 面板中索引差异表格出现 modified 行(webview `SchemaDiffView.vue` 已渲染 `idx.type`,无需改);迁移 SQL 包含成对 DROP/CREATE 且顺序正确(先 DROP 后 CREATE)。

### Out of scope

- PG `ALTER INDEX ... RENAME`;并发建索引(`CREATE INDEX CONCURRENTLY`);表达式索引比较。

### Skip-if

- modified 分支已存在 → 核对顺序敏感比较与方言 DROP 语法。

### Depends-on

- 无(建议先于 TASK-PG-11,PG-11 会给 PG 的 DROP/CREATE 加 schema 限定)。

---

## TASK-PG-11:Schema Diff 支持 schema 参数 + 两端批量 information_schema 拉取

### Goal

`compareSchemas` 增加源/目标 schema 参数(PG 语义;MySQL 忽略);两端结构改为**每端固定次数的批量查询**(columns/indexes/FK/PK 各一条)构建 `Map<tableName, TableStructure>`,替换 main 上逐表 `getTableStructure` 的 N+1 循环。生成的迁移 SQL 中所有表/索引名带 schema 限定。

### Current

- `SchemaDiffService.compareSchemas:63-165`:签名无 schema;对 added 表 1 次、对两端共有表 2 次 `getTableStructure` —— N 张表 ≈ 2N+2 次往返、每次 4-5 条查询。**main 确实是逐表拉取,因此本任务按批量方案写。**
- `SchemaDiffPanel.open` / `extension.ts dbManager.compareSchema`:从 ConnectionTreeItem/DatabaseTreeItem 发起,无 schema 概念,PG 隐式 public。
- `quoteIdentifier(driver, tableName)`(129、178 行)产出的 DROP/ALTER 全部无 schema 限定。
- ⚠️ 再次强调:批量查询**必须**走 `PgClient`/`MysqlClient` 内部 session(如 `session.client.query`),不能走 `executeQuery`(`ensureSelectLimit` 会截断到 1000 行,大库列元数据轻松超过)。

### Implementation

1. **DbClient 新方法**:

```ts
/** 一次拉取某 schema(PG)/某库(MySQL)下全部基本表的结构。不含 ddl 与 tableDetails。 */
listTableStructures(
  options: DbConnectOptions,
  database: string,
  schema?: string
): Promise<Map<string, TableStructure>>;
```

2. **PgClient 实现**:单连接内顺序(或 `Promise.all`,注意单个 pg Client 上并发 query 会排队,顺序即可)执行 4 条批量 SQL,参数均为 `[targetSchema]`:

   columns:

```sql
SELECT c.table_name, c.column_name, c.data_type, c.is_nullable, c.column_default,
       format_type(a.atttypid, a.atttypmod) AS formatted_type
FROM information_schema.columns c
JOIN pg_catalog.pg_namespace n ON n.nspname = c.table_schema
JOIN pg_catalog.pg_class pgc ON pgc.relname = c.table_name AND pgc.relnamespace = n.oid
JOIN pg_catalog.pg_attribute a ON a.attrelid = pgc.oid AND a.attname = c.column_name
WHERE c.table_schema = $1
ORDER BY c.table_name, c.ordinal_position
```

   indexes(现有单表索引 SQL 去掉 `t.relname = $1`、SELECT 加 `t.relname AS table_name`、限定 `t.relkind = 'r'`):

```sql
SELECT t.relname AS table_name,
       i.relname AS index_name,
       ix.indisunique AS is_unique,
       ix.indisprimary AS is_primary,
       array_agg(a.attname ORDER BY ord.n) AS column_names
FROM pg_class t
JOIN pg_namespace ns ON ns.oid = t.relnamespace
JOIN pg_index ix ON t.oid = ix.indrelid
JOIN pg_class i ON i.oid = ix.indexrelid
JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS ord(attnum, n) ON true
JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ord.attnum
WHERE ns.nspname = $1 AND t.relkind = 'r'
GROUP BY t.relname, i.relname, ix.indisunique, ix.indisprimary
ORDER BY t.relname, i.relname
```

   foreign keys(现有单表 FK SQL 去掉 table 过滤、SELECT/GROUP BY 加 `tc.table_name`,并带 `ccu.table_schema AS referenced_schema`):

```sql
SELECT tc.table_name,
       tc.constraint_name AS name,
       array_agg(kcu.column_name ORDER BY kcu.ordinal_position) AS columns,
       ccu.table_name AS referenced_table,
       ccu.table_schema AS referenced_schema,
       array_agg(ccu.column_name ORDER BY kcu.ordinal_position) AS referenced_columns
FROM information_schema.table_constraints tc
JOIN information_schema.key_column_usage kcu
  ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
JOIN information_schema.constraint_column_usage ccu
  ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1
GROUP BY tc.table_name, tc.constraint_name, ccu.table_name, ccu.table_schema
ORDER BY tc.table_name, tc.constraint_name
```

   primary keys(`PG_PRIMARY_KEY_COLUMNS_SQL` 的批量变体,新常量 `PG_PRIMARY_KEY_COLUMNS_BULK_SQL` 放 `primaryKeyColumns.ts`):

```sql
SELECT tc.table_name, kcu.column_name
FROM information_schema.table_constraints tc
JOIN information_schema.key_column_usage kcu
  ON tc.constraint_name = kcu.constraint_name
 AND tc.table_schema = kcu.table_schema
 AND tc.table_name = kcu.table_name
WHERE tc.constraint_type = 'PRIMARY KEY'
  AND tc.table_schema = $1
ORDER BY tc.table_name, kcu.ordinal_position
```

   然后按 `table_name` 分组,复用/仿照单表版的行映射逻辑组装每张表的 `TableStructure`(`ddl`、`tableDetails` 留空——diff 对比用不到;added 表的 DDL 见第 5 步)。列出现在 columns 结果但没有索引/FK/PK 行的表,给空数组与空 `primaryKeyColumns`。
3. **MysqlClient 实现**:同构,三条批量(columns / statistics / key_column_usage)`WHERE table_schema = ?` 去掉 table 过滤,`ORDER BY table_name, ...`;分组后复用 `groupIndexes/groupForeignKeys/extractMysqlPrimaryKeyColumns`(这三个私有方法可提为接受行数组的模块级函数或保持私有由新方法内部调用)。MySQL 不做 `SHOW CREATE TABLE` 批量(added 表按第 5 步单表补)。
4. **compareSchemas 签名**:

```ts
async compareSchemas(
  sourceConnId: string,
  sourceDb: string,
  targetConnId: string,
  targetDb: string,
  driver: 'postgresql' | 'mysql',
  sourceSchema?: string,   // PG 默认 'public'
  targetSchema?: string    // PG 默认 'public'
): Promise<SchemaDiffResult>
```

   内部:
   - `listTables(opt, db, schema)` 两端各一次(过滤 `type === 'table'`,见 TASK-PG-08);
   - `listTableStructures(opt, db, schema)` 两端各一次,得到 `srcMap/tgtMap`;
   - 主循环全部改查 Map,不再有 per-table `withSql`;
   - **added 表**:用 `srcMap` 的结构 + `buildPgCreateTableDdl({ schema: sourceSchema→targetSchema, table, structure })` 现场合成 CREATE(PG);注意**限定名要用目标端 schema**(迁移在目标库执行):合成时 `schema: targetSchema ?? 'public'`。MySQL 保持单表 `getTableStructure` 拿 `SHOW CREATE TABLE` ddl(每张 added 表一次,数量通常少);
   - `SchemaDiffResult` 增加可选 `sourceSchema?/targetSchema?` 字段供 UI 展示。
5. **迁移 SQL 的 schema 限定**:`diffTableStructure` 增加可选参数 `schema?: string`,`quotedTable` 改用 `quoteQualifiedName(driver, tableName, schema)`(TASK-PG-03);removed 表的 `DROP TABLE`、索引分支的 `DROP INDEX`(PG:`DROP INDEX "schema"."idx";`,索引对象名在 PG 属于 schema)与 `CREATE INDEX ... ON "schema"."table"` 全部限定。MySQL 传 undefined,行为不变。
6. **入口透传**:`SchemaDiffPanel.open` 增加 `sourceSchema/targetSchema` 可选参数并传给 `compareSchemas`;`extension.ts dbManager.compareSchema` 现阶段不提供 schema 选择 UI(默认 public),但若命令从 `SchemaTreeItem` 发起(可选增强:菜单 `viewItem == schema` 挂 compareSchema),则源 schema 取 item.schema、目标 schema 用 QuickPick 输入,默认同名。此 UI 增强可拆为 follow-up,不阻塞验收。
7. **MCP**:`BridgeServer` 若有 schema diff 工具(`schemaDiffService` 已注入,搜索 `compareSchemas` 调用点确认)同步补默认参数。

### Files

- `src/db/DbClient.ts`、`src/db/PgClient.ts`、`src/db/MysqlClient.ts`、`src/db/primaryKeyColumns.ts`
- `src/db/diff/SchemaDiffService.ts`、`src/webview/SchemaDiffPanel.ts`、`src/extension.ts`
- `test/db/PgClient.test.ts`、`test/db/MysqlClient.test.ts`、`test/db/SchemaDiffService.test.ts`

### Tests

1. `PgClient.listTableStructures`:mock 4 条查询(按 SQL 关键字分派)返回两张表交错的行 → Map 含两个 key,各自 columns/indexes/foreignKeys/primaryKeyColumns 分组正确;只有列没有索引的表 → 空数组;断言 4 条 SQL 的参数都是 `['sales']` 且 **SQL 文本不含 `LIMIT`**。
2. `MysqlClient.listTableStructures`:三条批量分组正确;大写列名兜底。
3. `SchemaDiffService.compareSchemas`:mock client 的 `listTables`/`listTableStructures`/`getTableStructure`:
   - 断言 `listTableStructures` 每端恰好调用 1 次,`getTableStructure` 仅对 added 表调用(mysql)/完全不调用(pg,DDL 走合成器);
   - PG + `sourceSchema:'sales', targetSchema:'sales'` → modified 表的 `ALTER TABLE "sales"."users" ...`、removed 表 `DROP TABLE "sales"."old_t";`、索引 `DROP INDEX "sales"."idx";`;
   - 不传 schema → 限定名为 `"public"."..."`(或按第 5 步实现,PG 恒限定);
   - mysql 路径迁移 SQL 与既有用例逐字节一致(把既有用例的 mock 迁到新接口后跑过)。
4. added 表(PG):`migrationSql[0]` 以 `CREATE TABLE "sales"."src_only"` 开头(合成 DDL 走目标 schema)。

### Acceptance

- N 张表的 diff,每端 SQL 往返次数为常数(1 listTables + 1 listTableStructures,外加 MySQL added 表数次)——用测试的 mock 调用计数锁死。
- PG 迁移 SQL 全部 schema 限定,可整体粘贴到目标库执行;MySQL 输出与 main 一致。
- Diff 面板功能不回归(webview 无需改动,除非展示 schema 名——可选把 header 的 db-tag 显示为 `db.schema`)。

### Out of scope

- 跨 schema 对比 UI 的完整交互(QuickPick 选择 schema 的入口可作 follow-up);FK 差异对比(main 的 `fkDiffs` 本来就是空实现,维持);表数据 diff。

### Skip-if

- 若工作分支已存在批量结构拉取(如 00 章做过),仅补 schema 参数与限定名部分,批量 SQL 核对与本节一致。

### Depends-on

- TASK-PG-01、TASK-PG-03(quoteQualifiedName)、TASK-PG-06/07(added 表 DDL 合成)、TASK-PG-08(listTables 形状)、TASK-PG-10(索引分支先合入,本任务给其加限定名)。

---

## TASK-PG-12:TableStructurePanel 复用(去重)+ retainContextWhenHidden 校验

### Goal

同一(连接, database, schema, table)的表结构面板只存在一个:重复触发命令时 reveal 既有面板并刷新数据,而不是无限新开 tab。确认 `retainContextWhenHidden` 生效(切走再切回不重新加载)。

### Current

- `src/webview/TableStructurePanel.ts:33-43`:每次 `open()` 无条件 `createWebviewPanel` —— 对同一张表连点 N 次右键 → N 个重复 tab。
- `retainContextWhenHidden: true` **已经设置**(40 行),本任务只需保留并在手测中确认,不要移除。
- 面板注册只进了 `registerPanel(panel)`(panelTracker,主题广播用),没有按 key 的实例登记;对比:`QueryPanel`/`TableDataPanel` 用 `panelRegistry.registerQueryPanel` 限制总数,但那是数量上限不是去重,不适用于此处。

### Implementation

1. 模块级实例表(`src/webview/TableStructurePanel.ts`):

```ts
const openPanels = new Map<string, vscode.WebviewPanel>();

function panelKey(connectionId: string, database: string, schema: string | undefined, table: string): string {
  return `${connectionId}:${database}:${schema ?? ''}:${table}`;
}
```

2. `open()` 开头(在 redis 驱动检查之后):

```ts
const key = panelKey(connection.id, database, schema, table);
const existing = openPanels.get(key);
if (existing) {
  existing.reveal(vscode.ViewColumn.Active);
  return;
}
```

   创建成功后 `openPanels.set(key, panel);`,并:

```ts
panel.onDidDispose(() => {
  openPanels.delete(key);
});
```

   (main 上该面板没有任何 `onDidDispose`,新增之。)
3. **reveal 时是否强制刷新**:不强制。webview 内已有 Refresh 按钮(`TableStructure.vue` requestStructure),reveal 保留旧数据符合 retainContext 语义。若产品上想要 reveal 即刷新,可 `existing.webview.postMessage({ type:'structureResult', ... })` 之外再定义 `refresh` 消息——不做,写进 Out of scope。
4. `schema` 参数来自 TASK-PG-03 的签名扩展;若先于 PG-03 实施,key 中 schema 段暂为 `''`,不影响正确性(public 去重粒度)。
5. `retainContextWhenHidden` 校验(手测步骤,写进 PR 描述):打开结构面板 → 切到别的 tab → 切回 → 无 loading 闪烁、无新的 `getTableStructure` 请求(可在 extension host 打断点或加临时日志确认)。

### Files

- `src/webview/TableStructurePanel.ts`
- 新增 `test/webview/tableStructurePanelRegistry.test.ts`

### Tests

把 key 生成与 Map 操作抽为可测导出(或直接测 `open()`,vscode mock 提供 `createWebviewPanel` 返回带 `reveal`/`onDidDispose` 的 stub):

1. 两次 `open()` 同 (conn, db, schema, table) → `createWebviewPanel` 仅调用 1 次,第二次调用了 `reveal`。
2. 不同 schema 同名表 → 两个面板(key 不同)。
3. 触发第一个面板的 dispose 回调后再 `open()` → 重新创建(Map 已清理)。

### Acceptance

- 对同一张表反复执行 Show Table Structure 只有一个 tab;dispose 后可重开;不同 schema 的同名表互不挤占。
- `retainContextWhenHidden: true` 保持不变,切换 tab 不触发重新加载。

### Out of scope

- QueryPanel/TableDataPanel 的同类去重(行为语义不同:多开查询是合法需求);reveal 即自动刷新。

### Skip-if

- 面板已有按 key 去重 → 仅确认 key 含 schema 并补 dispose 清理。

### Depends-on

- 无硬依赖;key 含 schema 依赖 TASK-PG-03(可后补)。

---

## 附:手工验收清单(全部任务合入后)

准备一个含以下对象的 PG 库(写在 PR 描述里供人工验证,不进 CI):

```sql
CREATE SCHEMA sales;
CREATE TABLE public.users (id serial PRIMARY KEY, email varchar(255) NOT NULL);
CREATE TABLE sales.orders (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id),
  amount numeric(10,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_orders_user ON sales.orders (user_id);
CREATE VIEW sales.v_orders AS SELECT * FROM sales.orders;
COMMENT ON TABLE sales.orders IS '订单表';
COMMENT ON COLUMN sales.orders.amount IS '金额';
```

1. 树:Connection → db → `public` / `sales` → 表与视图(eye 图标);MySQL 连接无 schema 层。
2. 双击 `sales.orders`:数据面板可分页,标题含 `sales.`;`v_orders` 打开为只读。
3. `sales.orders` 结构面板:列注释"金额"、Overview 有行数/大小/表注释;DDL tab 为合成 CREATE TABLE(`id` 显示 `bigserial`、`amount numeric(10,2)`、`created_at timestamp with time zone`),重复打开不新增 tab。
4. Export SQL Dump:文件含 `CREATE TABLE "sales"."orders"` 与 INSERT;Import CSV 对 `v_orders` 无菜单。
5. Schema Diff(与一个缺 `sales.orders`、且 `idx_orders_user` 定义不同的库比):新增表输出完整 CREATE 块、索引输出 DROP+CREATE、可保存 .sql 且文件可在目标库整体执行。
6. 查询面板补全:输入 `sal` 出现 `sales.orders`;列补全 `sales.orders.amount`。
