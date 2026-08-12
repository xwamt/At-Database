# DbxDataGrid 基础能力实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 `DbxDataGrid` 交付选中复制、Ctrl+F 搜索、表数据增删改（提交/回滚事务）三项基础能力，覆盖表数据 / 查询结果 / Redis 网格。

**Architecture:** 纯函数模块（selection / search / clipboard / edit-state / table-meta / SQL builders）先行并用 vitest 覆盖；`DbxDataGrid.vue` 接通 Canvas 渲染器已有钩子；`TableDataPanel` 负责元数据下发与事务提交；Redis / QueryWorkspace 通过 `editMode` prop 区分编辑模型。

**Tech Stack:** TypeScript、Vue 3、Canvas 2D、vitest、pg、mysql2

**需求基线:** 对话 2026-06-24 评审锁定（grill-me）

---

## 文件结构

| 路径 | 职责 |
| --- | --- |
| `src/db/tableMeta.ts` | 从 `TableStructure` 提取主键列；判断 BLOB 列；判断是否可编辑表 |
| `src/db/sqlInsert.ts` | 构建参数化 `INSERT` |
| `src/db/sqlDelete.ts` | 构建参数化 `DELETE` |
| `src/db/sqlTransaction.ts` | 在池化连接上执行 `BEGIN` / 多语句 / `COMMIT` / `ROLLBACK` |
| `webview/lib/dbx/gridSelection.ts` | 行号/单元格/Shift·Ctrl 多选状态机 |
| `webview/lib/dbx/gridSearch.ts` | 当前页列名+单元格搜索匹配 |
| `webview/lib/dbx/gridClipboard.ts` | TSV 剪贴板格式化 |
| `webview/lib/dbx/gridEditState.ts` | new/edited/deleted/dirty 行状态 |
| `webview/lib/dbx/gridColumnEditable.ts` | 主键只读、BLOB 只读判定 |
| `webview/components/dbx/GridFindBar.vue` | VS Code 风格搜索条 |
| `webview/components/dbx/DbxDataGrid.vue` | 交互层：选中、复制、搜索、编辑 overlay |
| `src/webview/TableDataPanel.ts` | 元数据 + `commit` / `rollback` 消息 |
| `webview/views/TableDataView.vue` | 接线 `commit` / `rollback` / 元数据 props |
| `test/db/tableMeta.test.ts` | 元数据纯函数测试 |
| `test/db/sqlInsert.test.ts` | INSERT 构建测试 |
| `test/db/sqlDelete.test.ts` | DELETE 构建测试 |
| `test/db/sqlTransaction.test.ts` | 事务 SQL 序列测试（mock client） |
| `test/webview/gridSelection.test.ts` | 选中状态机测试 |
| `test/webview/gridSearch.test.ts` | 搜索匹配测试 |
| `test/webview/gridClipboard.test.ts` | TSV 复制测试 |
| `test/webview/gridEditState.test.ts` | 编辑状态测试 |

---

## Task 1: 表元数据纯函数

**Files:**
- Create: `src/db/tableMeta.ts`
- Test: `test/db/tableMeta.test.ts`

- [ ] **Step 1: 写失败测试**

```typescript
import { describe, expect, it } from 'vitest';
import { extractPrimaryKeyColumns, isBinaryDataType, resolveTableEditability } from '../../src/db/tableMeta';
import type { TableStructure } from '../../src/db/types';

const structure: TableStructure = {
  columns: [
    { name: 'id', dataType: 'int', nullable: false },
    { name: 'org_id', dataType: 'int', nullable: false },
    { name: 'name', dataType: 'varchar', nullable: true },
    { name: 'avatar', dataType: 'bytea', nullable: true }
  ],
  indexes: [
    { name: 'PRIMARY', columns: ['id', 'org_id'], unique: true },
    { name: 'idx_name', columns: ['name'], unique: false }
  ],
  foreignKeys: []
};

describe('extractPrimaryKeyColumns', () => {
  it('returns PRIMARY index columns in order', () => {
    expect(extractPrimaryKeyColumns(structure)).toEqual(['id', 'org_id']);
  });
});

describe('isBinaryDataType', () => {
  it('detects binary types', () => {
    expect(isBinaryDataType('bytea')).toBe(true);
    expect(isBinaryDataType('blob')).toBe(true);
    expect(isBinaryDataType('varchar')).toBe(false);
  });
});

describe('resolveTableEditability', () => {
  it('requires primary key and non-view', () => {
    expect(resolveTableEditability({ structure, isView: false })).toEqual({
      editable: true,
      primaryKeyColumns: ['id', 'org_id'],
      reason: undefined
    });
    expect(resolveTableEditability({ structure, isView: true }).editable).toBe(false);
    expect(
      resolveTableEditability({
        structure: { ...structure, indexes: [] },
        isView: false
      }).editable
    ).toBe(false);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test -- test/db/tableMeta.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: 实现**

```typescript
import type { TableStructure } from './types';

export function extractPrimaryKeyColumns(structure: TableStructure): string[] {
  const primary =
    structure.indexes.find((index) => index.name === 'PRIMARY') ??
    structure.indexes.find((index) => index.unique && index.columns.length > 0);
  return primary?.columns ?? [];
}

export function isBinaryDataType(dataType: string): boolean {
  const base = dataType.replace(/\(.*\)$/, '').toLowerCase();
  return ['bytea', 'blob', 'binary', 'varbinary', 'mediumblob', 'longblob'].some((t) =>
    base.includes(t)
  );
}

export interface TableEditability {
  editable: boolean;
  primaryKeyColumns: string[];
  reason?: string;
}

export function resolveTableEditability(input: {
  structure: TableStructure;
  isView: boolean;
}): TableEditability {
  if (input.isView) {
    return { editable: false, primaryKeyColumns: [], reason: 'Views are read-only' };
  }
  const primaryKeyColumns = extractPrimaryKeyColumns(input.structure);
  if (primaryKeyColumns.length === 0) {
    return {
      editable: false,
      primaryKeyColumns: [],
      reason: 'Table has no primary key'
    };
  }
  return { editable: true, primaryKeyColumns };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test -- test/db/tableMeta.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/db/tableMeta.ts test/db/tableMeta.test.ts
git commit -m "feat(db): add table metadata helpers for grid editing"
```

---

## Task 2: INSERT / DELETE SQL 构建器

**Files:**
- Create: `src/db/sqlInsert.ts`, `src/db/sqlDelete.ts`
- Test: `test/db/sqlInsert.test.ts`, `test/db/sqlDelete.test.ts`

- [ ] **Step 1: 写 INSERT 失败测试**

```typescript
import { describe, expect, it } from 'vitest';
import { buildInsertRowStatement } from '../../src/db/sqlInsert';

describe('buildInsertRowStatement', () => {
  it('builds PostgreSQL insert with only provided columns', () => {
    const statement = buildInsertRowStatement({
      driver: 'postgresql',
      table: 'users',
      values: { name: 'Alice', email: null },
      allowedColumns: ['id', 'name', 'email']
    });
    expect(statement.sql).toBe('INSERT INTO "users" ("name", "email") VALUES ($1, $2)');
    expect(statement.params).toEqual(['Alice', null]);
  });
});
```

- [ ] **Step 2: 写 DELETE 失败测试**

```typescript
import { describe, expect, it } from 'vitest';
import { buildDeleteRowStatement } from '../../src/db/sqlDelete';

describe('buildDeleteRowStatement', () => {
  it('builds composite primary key delete', () => {
    const statement = buildDeleteRowStatement({
      driver: 'mysql',
      table: 'members',
      pk: { org_id: 1, user_id: 9 },
      allowedColumns: ['org_id', 'user_id', 'role']
    });
    expect(statement.sql).toBe('DELETE FROM `members` WHERE `org_id` = ? AND `user_id` = ?');
    expect(statement.params).toEqual([1, 9]);
  });
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `npm test -- test/db/sqlInsert.test.ts test/db/sqlDelete.test.ts`
Expected: FAIL

- [ ] **Step 4: 实现（复用 `sqlUpdate.ts` 的 identifier 校验模式）**

`buildInsertRowStatement`：跳过空对象；列名白名单校验；`null` 原样入 params。
`buildDeleteRowStatement`：与 `buildUpdateCellStatement` 相同 WHERE pk 逻辑。

- [ ] **Step 5: 运行测试确认通过**

Run: `npm test -- test/db/sqlInsert.test.ts test/db/sqlDelete.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/db/sqlInsert.ts src/db/sqlDelete.ts test/db/sqlInsert.test.ts test/db/sqlDelete.test.ts
git commit -m "feat(db): add insert and delete statement builders"
```

---

## Task 3: 事务执行器

**Files:**
- Create: `src/db/sqlTransaction.ts`
- Modify: `src/db/DbClient.ts`, `src/db/PgClient.ts`, `src/db/MysqlClient.ts`
- Test: `test/db/sqlTransaction.test.ts`

- [ ] **Step 1: 扩展 `DbClient` 接口**

```typescript
export interface SqlStatement {
  sql: string;
  params: unknown[];
}

export interface DbClient {
  // ...existing...
  executeTransaction(
    options: DbConnectOptions,
    statements: SqlStatement[]
  ): Promise<void>;
}
```

- [ ] **Step 2: 写失败测试（mock PgClient session）**

测试空 statements 直接 resolve；单条失败时抛错且应 ROLLBACK（用 spy 验证 SQL 序列含 `BEGIN` / `ROLLBACK`）。

- [ ] **Step 3: 实现 `executeTransaction`**

PostgreSQL:

```typescript
await session.client.query('BEGIN');
try {
  for (const statement of statements) {
    await session.client.query(statement.sql, statement.params);
  }
  await session.client.query('COMMIT');
} catch (error) {
  await session.client.query('ROLLBACK');
  throw error;
}
```

MySQL 同等逻辑。`connect()` 必须复用 `options.pgClient` / `options.mysqlConnection` 池化连接。

- [ ] **Step 4: 运行测试 + typecheck**

Run: `npm test -- test/db/sqlTransaction.test.ts && npm run typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/db/sqlTransaction.ts src/db/DbClient.ts src/db/PgClient.ts src/db/MysqlClient.ts test/db/sqlTransaction.test.ts
git commit -m "feat(db): add pooled SQL transaction execution"
```

---

## Task 4: 网格选中状态机

**Files:**
- Create: `webview/lib/dbx/gridSelection.ts`
- Test: `test/webview/gridSelection.test.ts`

- [ ] **Step 1: 写失败测试**

覆盖：
- 点击行号 → `mode: 'row'`, `rows: [n]`
- Ctrl+点击行号 → 追加/取消
- Shift+点击行号 → 范围选中
- 点击单元格 → `mode: 'cell'`, 清空行选
- 方向键 → 移动 cell 坐标，不越界
- `clearSelection()` 重置

- [ ] **Step 2: 实现 `GridSelectionState` + reducer 风格纯函数**

```typescript
export type GridSelectionState =
  | { mode: 'none' }
  | { mode: 'row'; rows: number[]; anchor: number }
  | { mode: 'cell'; row: number; col: number };

export function reduceGridSelection(
  state: GridSelectionState,
  event: GridSelectionEvent,
  bounds: { rowCount: number; colCount: number }
): GridSelectionState;
```

- [ ] **Step 3: 运行测试**

Run: `npm test -- test/webview/gridSearch.test.ts`（先写 selection 测试文件）
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add webview/lib/dbx/gridSelection.ts test/webview/gridSelection.test.ts
git commit -m "feat(webview): add grid selection state machine"
```

---

## Task 5: 搜索与剪贴板纯函数

**Files:**
- Create: `webview/lib/dbx/gridSearch.ts`, `webview/lib/dbx/gridClipboard.ts`
- Test: `test/webview/gridSearch.test.ts`, `test/webview/gridClipboard.test.ts`

- [ ] **Step 1: 搜索测试**

```typescript
import { findGridMatches, type GridSearchRow } from '../../webview/lib/dbx/gridSearch';

const rows: GridSearchRow[] = [
  { columns: ['id', 'name'], cells: ['1', 'Alice'] },
  { columns: ['id', 'name'], cells: ['2', 'Bob'] }
];

it('matches cells and headers case-insensitively', () => {
  const matches = findGridMatches(rows, 'ali');
  expect(matches).toEqual([
    { kind: 'cell', row: 0, col: 1 },
    { kind: 'column', row: -1, col: 1 }
  ]);
});
```

- [ ] **Step 2: 剪贴板测试**

```typescript
import { formatGridCopyText } from '../../webview/lib/dbx/gridClipboard';

it('formats row and multi-row TSV', () => {
  expect(formatGridCopyText({
    mode: 'cell',
    rows: [{ cells: ['a', 'b'] }],
    rowIndexes: [0],
    colIndexes: [1]
  })).toBe('b');
  expect(formatGridCopyText({
    mode: 'row',
    rows: [{ cells: ['a', 'b'] }, { cells: ['c', 'd'] }],
    rowIndexes: [0, 1],
    colIndexes: [0, 1]
  })).toBe('a\tb\nc\td');
});
```

- [ ] **Step 3: 实现并跑测试**

Run: `npm test -- test/webview/gridSearch.test.ts test/webview/gridClipboard.test.ts`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add webview/lib/dbx/gridSearch.ts webview/lib/dbx/gridClipboard.ts test/webview/gridSearch.test.ts test/webview/gridClipboard.test.ts
git commit -m "feat(webview): add grid search and clipboard helpers"
```

---

## Task 6: 编辑状态纯函数

**Files:**
- Create: `webview/lib/dbx/gridEditState.ts`, `webview/lib/dbx/gridColumnEditable.ts`
- Test: `test/webview/gridEditState.test.ts`

- [ ] **Step 1: 写失败测试**

覆盖：
- `applyCellEdit` 标记 `isDirtyCol`
- 空字符串 → `null`
- `addBlankRow` 追加 `status: 'new'`
- `markRowDeleted` → `isDeleted: true, status: 'deleted'`
- `rollbackEdits` 恢复原始快照
- `collectPendingStatements` 输出 `{ updates, inserts, deletes }`
- `isColumnEditable`：主键列 false、BLOB false、其余 true

- [ ] **Step 2: 实现**

`GridRowState` 扩展 `CanvasDataGridRow` 所需字段；保留 `originalData` 快照用于回滚。

- [ ] **Step 3: 运行测试**

Run: `npm test -- test/webview/gridEditState.test.ts`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add webview/lib/dbx/gridEditState.ts webview/lib/dbx/gridColumnEditable.ts test/webview/gridEditState.test.ts
git commit -m "feat(webview): add grid edit state tracking"
```

---

## Task 7: GridFindBar 组件

**Files:**
- Create: `webview/components/dbx/GridFindBar.vue`

- [ ] **Step 1: 实现搜索条**

- 输入框 + 上一个/下一个按钮 + `3/12` 匹配计数
- `v-model:query`；`emit('next')` / `emit('prev')` / `emit('close')`
- `Esc` 关闭；`Enter` 下一个；`Shift+Enter` 上一个
- 样式对齐 VS Code find widget（`position: absolute; top: 8px; right: 8px`）

- [ ] **Step 2: 手动验证**

构建：`npm run build`
在 dev webview 中按 Ctrl+F 应显示/隐藏（接线在 Task 8）

- [ ] **Step 3: Commit**

```bash
git add webview/components/dbx/GridFindBar.vue
git commit -m "feat(webview): add grid find bar component"
```

---

## Task 8: DbxDataGrid 交互层（选中 / 搜索 / 复制）

**Files:**
- Modify: `webview/components/dbx/DbxDataGrid.vue`

- [ ] **Step 1: 引入纯函数模块与 FindBar**

新增 state：
- `selection`（Task 4）
- `findOpen`, `findQuery`, `findMatches`, `findIndex`（Task 5）
- `paintCanvas` 传入真实 `cellIsSelected` / `rowCellsUseSelectionVisual` / `searchMatchKeys` / `currentSearchMatch`

- [ ] **Step 2: 鼠标命中测试**

根据 click 坐标（复用 `canvasGridLayout` 列宽常量）映射到 row/col：
- `x < ROW_NUM_WIDTH` → 行号点击
- 否则 → 单元格点击

- [ ] **Step 3: 键盘**

在 grid 容器 `@keydown`（`tabindex=0`）：
- 方向键 → `reduceGridSelection`
- `Ctrl/Cmd+C` → `navigator.clipboard.writeText(formatGridCopyText(...))`
- `Ctrl/Cmd+F` → `findOpen = true`（**无论焦点在哪**，`window` 级 listener，`preventDefault`）
- 翻页 / `requestPage` / `applyWhereOrder` / 排序前 → `clearSelection()` + 关闭 find + 丢弃本地编辑（`editMode === 'staged'` 时）

- [ ] **Step 4: 右键菜单**

`@contextmenu.prevent` on canvas：
- 有选中时显示「复制」
- 调用剪贴板 API

- [ ] **Step 5: 验证**

Run: `npm test && npm run build`
手动：查询结果面板可选中、复制、搜索；Redis hash 网格同样可用

- [ ] **Step 6: Commit**

```bash
git add webview/components/dbx/DbxDataGrid.vue
git commit -m "feat(webview): wire grid selection, search, and copy"
```

---

## Task 9: DbxDataGrid 编辑层（表数据专用）

**Files:**
- Modify: `webview/components/dbx/DbxDataGrid.vue`

- [ ] **Step 1: 新增 props**

```typescript
editMode?: 'none' | 'staged' | 'immediate'; // default 'none'
primaryKeyColumns?: string[];
readOnlyColumns?: string[];
```

- `TableDataView` → `editMode="staged"`
- `QueryWorkspace` → `editMode="none"`（`editable=false`）
- `RedisBrowser` → `editMode="immediate"`（保持现有 `@update-cell`）

- [ ] **Step 2: 双击编辑 overlay**

- 浮动 `<input>` 定位到 `editingCell` 像素矩形
- `Enter` 提交到本地 edit state；`Esc` 取消
- `paintCanvas` 传 `editingCell`
- `rowAt()` 返回真实 `isDirtyCol` / `status` / `isNew` / `isDeleted`

- [ ] **Step 3: 工具栏按钮**

- 「新增行」→ `addBlankRow()`
- 「提交」→ `emit('commit', { changes })`
- 「回滚」→ `rollbackEdits()` + 重绘
- 「已修改行」筛选 → 过滤 `visibleRows`

- [ ] **Step 4: Delete 键删行**

选中行 + `editMode==='staged'` 时 `markRowDeleted`

- [ ] **Step 5: Commit**

```bash
git add webview/components/dbx/DbxDataGrid.vue
git commit -m "feat(webview): add staged grid editing with overlay input"
```

---

## Task 10: TableDataPanel 元数据与事务提交

**Files:**
- Modify: `src/webview/TableDataPanel.ts`
- Modify: `webview/views/TableDataView.vue`

- [ ] **Step 1: 面板打开时加载元数据**

在 `ready` / `reload` 分支：

```typescript
const structure = await client.getTableStructure(options, database, table);
const isView = await client.isView(options, database, table); // 新轻量方法
const editability = resolveTableEditability({ structure, isView });
```

`queryResult` 消息扩展：

```typescript
{
  type: 'queryResult',
  panelId,
  result,
  tableMeta: {
    editable: editability.editable,
    primaryKeyColumns: editability.primaryKeyColumns,
    readOnlyColumns: structure.columns
      .filter((c) => isBinaryDataType(c.dataType))
      .map((c) => c.name),
    reason: editability.reason
  }
}
```

实现 `isView`：MySQL 查 `information_schema.tables.table_type = 'VIEW'`；PG 查 `information_schema.tables` 或 `pg_class.relkind = 'v'`。

- [ ] **Step 2: 处理 `commit` 消息**

```typescript
if (message.type === 'commit') {
  const changes = parseGridChanges(message.changes);
  const statements = buildStatementsFromChanges({
    driver: connection.driver,
    table,
    changes,
    allowedColumns: columnMeta.map((c) => c.name)
  });
  await connectionService.withSql(connection.id, async (options) => {
    await client.executeTransaction(options, statements);
  });
  // 成功后重新 fetch 当前页并 post queryResult
}
```

`rollback` 消息：仅回传 `rollbackAck`，前端本地回滚。

- [ ] **Step 3: TableDataView 接线**

- 保存 `tableMeta` ref
- 传 `:edit-mode="tableMeta.editable ? 'staged' : 'none'"`
- 传 `:primary-key-columns` / `:read-only-columns`
- `@commit` → `postMessage({ type: 'commit', changes })`
- 不可编辑时展示 `tableMeta.reason` 提示（toast 或顶栏 muted 文案）

- [ ] **Step 4: 测试**

Run: `npm test && npm run typecheck`
手动：编辑单元格 → 提交 → 数据库验证；失败时整批回滚

- [ ] **Step 5: Commit**

```bash
git add src/webview/TableDataPanel.ts src/db/PgClient.ts src/db/MysqlClient.ts src/db/DbClient.ts webview/views/TableDataView.vue
git commit -m "feat(webview): add table data commit with SQL transaction"
```

---

## Task 11: QueryWorkspace / Redis 清理

**Files:**
- Modify: `webview/views/QueryWorkspace.vue`
- Modify: `webview/views/RedisBrowser.vue`

- [ ] **Step 1: QueryWorkspace**

确认 `:editable="false"` 且 `edit-mode="none"`；保留 `handleUpdateCell` 代码但不接线或加早期 return。

- [ ] **Step 2: RedisBrowser**

`:edit-mode="'immediate'"`；仅 hash value 列触发 `@update-cell`；不显示提交/回滚按钮（`context` 可用新 prop `showEditActions: false` 或 `editMode` 控制）。

- [ ] **Step 3: Commit**

```bash
git add webview/views/QueryWorkspace.vue webview/views/RedisBrowser.vue
git commit -m "chore(webview): align query and redis grids with edit modes"
```

---

## Task 12: 端到端验收

- [ ] **跑全量测试**

Run: `npm test && npm run typecheck && npm run build`
Expected: 全部 PASS

- [ ] **手动验收清单**

| 场景 | 预期 |
| --- | --- |
| 表数据：行号/Ctrl/Shift 多选 | 高亮正确 |
| 表数据：Ctrl+C / 右键复制 | TSV 粘贴 Excel 分列 |
| 表数据：Ctrl+F | 搜列名+单元格，上/下一个跳转 |
| 表数据：双击编辑、提交、回滚 | DB 一致 |
| 表数据：新增行 + Delete 删行 + 提交 | INSERT/DELETE 同事务 |
| 无主键表 / VIEW | 只读提示 |
| 查询结果 | 可选中复制搜索，不可编辑 |
| Redis Hash | 即时编辑 + 自有 Save，无提交/回滚 |
| 翻页 | 选中/搜索清空，未提交编辑丢弃 |

- [ ] **Commit（如有遗漏修复）**

```bash
git commit -m "fix(webview): grid foundation acceptance fixes"
```

---

## 规格覆盖自检

| 需求 | Task |
| --- | --- |
| 行号/Shift/Ctrl 多选 + 单元格选中 | 4, 8 |
| Tab 分隔复制 + 右键 + Ctrl+C | 5, 8 |
| Ctrl+F 当前页搜索（列名+单元格） | 5, 7, 8 |
| 双击 overlay 编辑 | 9 |
| 清空 = NULL | 6, 9 |
| 提交/回滚事务 | 3, 6, 9, 10 |
| 新增行 / Delete 删行 | 6, 9 |
| 主键只读 / BLOB 只读 / 复合主键 | 1, 2, 6, 10 |
| VIEW / 无主键只读 | 1, 10 |
| 仅表数据可编辑 | 9, 10, 11 |
| Redis 独立 Save | 11 |
| 翻页清空选中/搜索/未提交编辑 | 8 |
| 字段筛选不做 | — |
| 方向键移动选中 | 4, 8 |

---

## Execution Handoff

**Plan complete and saved to `docs/superpowers/plans/2026-06-24-dbx-grid-foundation-plan.md`.**

**Two execution options:**

1. **Subagent-Driven (recommended)** — 每个 Task 派发独立 subagent，任务间做两阶段 review
2. **Inline Execution** — 本会话用 executing-plans 按批次执行，检查点暂停 review

**Which approach?**
