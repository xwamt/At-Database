import { describe, expect, it } from 'vitest';
import { isColumnEditable } from '../../webview/lib/dbx/gridColumnEditable';
import {
  addBlankRow,
  applyCellEdit,
  collectPendingChanges,
  createRowsFromResult,
  filterChangedRows,
  markRowDeleted,
  rollbackEdits,
  type EditableGridRow
} from '../../webview/lib/dbx/gridEditState';

const columnNames = ['id', 'name', 'bio'];
const pkColumns = ['id'];
const readOnlyColumns = ['bio'];

describe('isColumnEditable', () => {
  const options = { primaryKeyColumns: pkColumns, readOnlyColumns };

  it('returns false for primary key columns', () => {
    expect(isColumnEditable('id', options)).toBe(false);
  });

  it('returns false for read-only columns', () => {
    expect(isColumnEditable('bio', options)).toBe(false);
  });

  it('returns true for other columns', () => {
    expect(isColumnEditable('name', options)).toBe(true);
  });
});

describe('createRowsFromResult', () => {
  it('maps query rows to clean editable grid rows', () => {
    const rows = createRowsFromResult(
      [
        { id: 1, name: 'Alice', bio: 'blob' },
        { id: 2, name: 'Bob', bio: null }
      ],
      columnNames
    );

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      id: 0,
      data: [1, 'Alice', 'blob'],
      originalData: [1, 'Alice', 'blob'],
      isNew: false,
      isDeleted: false,
      isDirtyCol: [false, false, false],
      status: 'clean'
    });
    expect(rows[1].id).toBe(1);
    expect(rows[1].status).toBe('clean');
  });

  it('uses null for missing column values', () => {
    const rows = createRowsFromResult([{ id: 3 }], columnNames);
    expect(rows[0].data).toEqual([3, null, null]);
    expect(rows[0].originalData).toEqual([3, null, null]);
  });
});

describe('applyCellEdit', () => {
  it('marks isDirtyCol when a cell value changes', () => {
    const rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    const next = applyCellEdit(rows, 0, 1, 'Alicia');

    expect(next[0].data[1]).toBe('Alicia');
    expect(next[0].isDirtyCol[1]).toBe(true);
    expect(next[0].status).toBe('edited');
  });

  it('keeps an empty string as empty string (distinct from NULL)', () => {
    const rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    const next = applyCellEdit(rows, 0, 1, '');

    expect(next[0].data[1]).toBe('');
    expect(next[0].isDirtyCol[1]).toBe(true);
    expect(next[0].status).toBe('edited');
  });

  it('sets NULL explicitly and marks the cell dirty against a non-null original', () => {
    const rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    const next = applyCellEdit(rows, 0, 1, null);

    expect(next[0].data[1]).toBeNull();
    expect(next[0].isDirtyCol[1]).toBe(true);
    expect(next[0].status).toBe('edited');
  });

  it('setting NULL on an already-null cell stays clean', () => {
    const rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    const next = applyCellEdit(rows, 0, 2, null);

    expect(next[0].data[2]).toBeNull();
    expect(next[0].isDirtyCol[2]).toBe(false);
    expect(next[0].status).toBe('clean');
  });

  it('includes explicit NULL values in collected update changes', () => {
    let rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    rows = applyCellEdit(rows, 0, 1, null);

    const changes = collectPendingChanges(rows, columnNames, pkColumns);
    expect(changes).toEqual([
      { type: 'update', rowIndex: 0, pk: { id: 1 }, values: { name: null } }
    ]);
  });

  it('clears isDirtyCol when value matches original', () => {
    const rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    const edited = applyCellEdit(rows, 0, 1, 'Bob');
    const reverted = applyCellEdit(edited, 0, 1, 'Alice');

    expect(reverted[0].isDirtyCol[1]).toBe(false);
    expect(reverted[0].status).toBe('clean');
  });

  it('keeps new row status as new after edit', () => {
    const rows = addBlankRow(createRowsFromResult([], columnNames), columnNames.length);
    const next = applyCellEdit(rows, 0, 1, 'Charlie');

    expect(next[0].status).toBe('new');
    expect(next[0].isNew).toBe(true);
    expect(next[0].data[1]).toBe('Charlie');
  });

  it('does not mutate the input rows array', () => {
    const rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    const snapshot = JSON.stringify(rows);
    applyCellEdit(rows, 0, 1, 'Bob');
    expect(JSON.stringify(rows)).toBe(snapshot);
  });
});

describe('addBlankRow', () => {
  it('appends a new row with null cells and status new', () => {
    const rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    const next = addBlankRow(rows, columnNames.length);

    expect(next).toHaveLength(2);
    expect(next[1]).toEqual({
      id: 1,
      data: [null, null, null],
      originalData: [null, null, null],
      isNew: true,
      isDeleted: false,
      isDirtyCol: [false, false, false],
      status: 'new'
    });
  });
});

describe('markRowDeleted', () => {
  it('marks an existing row as deleted', () => {
    const rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    const next = markRowDeleted(rows, 0);

    expect(next[0].isDeleted).toBe(true);
    expect(next[0].status).toBe('deleted');
  });

  it('marks a new row as deleted without changing isNew', () => {
    const rows = addBlankRow(createRowsFromResult([], columnNames), columnNames.length);
    const next = markRowDeleted(rows, 0);

    expect(next[0].isNew).toBe(true);
    expect(next[0].isDeleted).toBe(true);
    expect(next[0].status).toBe('deleted');
  });
});

describe('rollbackEdits', () => {
  it('restores edited values and removes new rows', () => {
    let rows = createRowsFromResult(
      [
        { id: 1, name: 'Alice', bio: null },
        { id: 2, name: 'Bob', bio: null }
      ],
      columnNames
    );
    rows = applyCellEdit(rows, 0, 1, 'Alicia');
    rows = addBlankRow(rows, columnNames.length);
    rows = markRowDeleted(rows, 1);

    const rolled = rollbackEdits(rows);

    expect(rolled).toHaveLength(2);
    expect(rolled[0].data).toEqual([1, 'Alice', null]);
    expect(rolled[0].status).toBe('clean');
    expect(rolled[0].isDirtyCol).toEqual([false, false, false]);
    expect(rolled[1].data).toEqual([2, 'Bob', null]);
    expect(rolled[1].isDeleted).toBe(false);
    expect(rolled[1].status).toBe('clean');
  });
});

describe('filterChangedRows', () => {
  it('returns only rows that are new, edited, or deleted', () => {
    let rows = createRowsFromResult(
      [
        { id: 1, name: 'Alice', bio: null },
        { id: 2, name: 'Bob', bio: null }
      ],
      columnNames
    );
    rows = applyCellEdit(rows, 0, 1, 'Alicia');
    rows = markRowDeleted(rows, 1);

    const changed = filterChangedRows(rows);
    expect(changed).toHaveLength(2);
    expect(changed.map((r) => r.status)).toEqual(['edited', 'deleted']);
  });

  it('returns empty array when all rows are clean', () => {
    const rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: null }], columnNames);
    expect(filterChangedRows(rows)).toEqual([]);
  });
});

describe('collectPendingChanges', () => {
  function buildEditedRows(): EditableGridRow[] {
    let rows = createRowsFromResult(
      [
        { id: 1, name: 'Alice', bio: 'x' },
        { id: 2, name: 'Bob', bio: null },
        { id: 3, name: 'Carol', bio: null }
      ],
      columnNames
    );
    rows = applyCellEdit(rows, 0, 1, 'Alicia');
    rows = markRowDeleted(rows, 1);
    rows = addBlankRow(rows, columnNames.length);
    rows = applyCellEdit(rows, 3, 0, '99');
    rows = applyCellEdit(rows, 3, 1, 'Dave');
    return rows;
  }

  it('collects updates for dirty non-PK columns on existing rows', () => {
    const changes = collectPendingChanges(buildEditedRows(), columnNames, pkColumns);
    const updates = changes.filter((c) => c.type === 'update');

    expect(updates).toEqual([
      {
        type: 'update',
        rowIndex: 0,
        pk: { id: 1 },
        values: { name: 'Alicia' }
      }
    ]);
  });

  it('collects inserts for new rows with any non-null values', () => {
    const changes = collectPendingChanges(buildEditedRows(), columnNames, pkColumns);
    const inserts = changes.filter((c) => c.type === 'insert');

    expect(inserts).toEqual([
      {
        type: 'insert',
        rowIndex: 3,
        values: { id: '99', name: 'Dave' }
      }
    ]);
  });

  it('collects deletes for deleted rows that were not new', () => {
    const changes = collectPendingChanges(buildEditedRows(), columnNames, pkColumns);
    const deletes = changes.filter((c) => c.type === 'delete');

    expect(deletes).toEqual([
      {
        type: 'delete',
        rowIndex: 1,
        pk: { id: 2 }
      }
    ]);
  });

  it('ignores new rows that are deleted', () => {
    let rows = addBlankRow(createRowsFromResult([], columnNames), columnNames.length);
    rows = applyCellEdit(rows, 0, 0, '10');
    rows = markRowDeleted(rows, 0);

    const changes = collectPendingChanges(rows, columnNames, pkColumns);
    expect(changes).toEqual([]);
  });

  it('ignores new rows with only null values', () => {
    const rows = addBlankRow(createRowsFromResult([], columnNames), columnNames.length);
    const changes = collectPendingChanges(rows, columnNames, pkColumns);
    expect(changes).toEqual([]);
  });

  it('does not include PK columns in update values', () => {
    let rows = createRowsFromResult([{ id: 1, name: 'Alice', bio: 'blob' }], columnNames);
    rows = applyCellEdit(rows, 0, 0, '999');

    const changes = collectPendingChanges(rows, columnNames, pkColumns);
    expect(changes).toEqual([]);
  });
});
