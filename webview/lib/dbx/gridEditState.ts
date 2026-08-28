import type { CellValue } from './cellValue';

export type RowStatus = 'clean' | 'new' | 'edited' | 'deleted';

export interface EditableGridRow {
  id: number;
  data: CellValue[];
  originalData: CellValue[];
  isNew: boolean;
  isDeleted: boolean;
  isDirtyCol: boolean[];
  status: RowStatus;
}

export interface PendingGridChange {
  type: 'update' | 'insert' | 'delete';
  rowIndex: number;
  pk?: Record<string, unknown>;
  values?: Record<string, unknown>;
}

function valuesEqual(a: CellValue, b: CellValue): boolean {
  return a === b;
}

function computeStatus(row: EditableGridRow): RowStatus {
  if (row.isDeleted) {
    return 'deleted';
  }
  if (row.isNew) {
    return 'new';
  }
  if (row.isDirtyCol.some(Boolean)) {
    return 'edited';
  }
  return 'clean';
}

function cloneRow(row: EditableGridRow): EditableGridRow {
  return {
    ...row,
    data: [...row.data],
    originalData: [...row.originalData],
    isDirtyCol: [...row.isDirtyCol]
  };
}

function rowValueAt(row: Record<string, unknown>, columnName: string): CellValue {
  const value = row[columnName];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return String(value);
}

export function createRowsFromResult(
  rows: Record<string, unknown>[],
  columnNames: string[]
): EditableGridRow[] {
  return rows.map((row, index) => {
    const data = columnNames.map((col) => rowValueAt(row, col));
    return {
      id: index,
      data,
      originalData: [...data],
      isNew: false,
      isDeleted: false,
      isDirtyCol: columnNames.map(() => false),
      status: 'clean' as RowStatus
    };
  });
}

/**
 * Applies one cell edit. `rawValue` is taken literally: `''` stays an empty
 * string and `null` explicitly means SQL NULL (set via the grid's "Set NULL"
 * action) -- the two are distinct values (TASK-SQL-07).
 */
export function applyCellEdit(
  rows: EditableGridRow[],
  rowIndex: number,
  colIndex: number,
  rawValue: string | null
): EditableGridRow[] {
  const value: CellValue = rawValue;
  return rows.map((row, i) => {
    if (i !== rowIndex) {
      return row;
    }
    const next = cloneRow(row);
    next.data[colIndex] = value;
    next.isDirtyCol[colIndex] = !valuesEqual(value, next.originalData[colIndex]);
    next.status = computeStatus(next);
    return next;
  });
}

export function addBlankRow(rows: EditableGridRow[], colCount: number): EditableGridRow[] {
  const nulls = Array.from({ length: colCount }, () => null as CellValue);
  const newRow: EditableGridRow = {
    id: rows.length,
    data: [...nulls],
    originalData: [...nulls],
    isNew: true,
    isDeleted: false,
    isDirtyCol: Array.from({ length: colCount }, () => false),
    status: 'new'
  };
  return [...rows, newRow];
}

export function markRowDeleted(
  rows: EditableGridRow[],
  rowIndex: number
): EditableGridRow[] {
  return rows.map((row, i) => {
    if (i !== rowIndex) {
      return row;
    }
    const next = cloneRow(row);
    next.isDeleted = true;
    next.status = 'deleted';
    return next;
  });
}

export function rollbackEdits(rows: EditableGridRow[]): EditableGridRow[] {
  return rows
    .filter((row) => !row.isNew)
    .map((row) => ({
      id: row.id,
      data: [...row.originalData],
      originalData: [...row.originalData],
      isNew: false,
      isDeleted: false,
      isDirtyCol: row.originalData.map(() => false),
      status: 'clean' as RowStatus
    }));
}

export function filterChangedRows(rows: EditableGridRow[]): EditableGridRow[] {
  return rows.filter((row) => row.status !== 'clean');
}

function pkRecord(
  row: EditableGridRow,
  columnNames: string[],
  primaryKeyColumns: string[]
): Record<string, unknown> {
  const pk: Record<string, unknown> = {};
  for (const col of primaryKeyColumns) {
    const index = columnNames.indexOf(col);
    if (index >= 0) {
      pk[col] = row.originalData[index];
    }
  }
  return pk;
}

export function collectPendingChanges(
  rows: EditableGridRow[],
  columnNames: string[],
  primaryKeyColumns: string[]
): PendingGridChange[] {
  const changes: PendingGridChange[] = [];
  const pkSet = new Set(primaryKeyColumns);

  rows.forEach((row, rowIndex) => {
    if (row.isDeleted) {
      if (!row.isNew) {
        changes.push({
          type: 'delete',
          rowIndex,
          pk: pkRecord(row, columnNames, primaryKeyColumns)
        });
      }
      return;
    }

    if (row.isNew) {
      const values: Record<string, unknown> = {};
      columnNames.forEach((col, colIndex) => {
        const value = row.data[colIndex];
        if (value !== null) {
          values[col] = value;
        }
      });
      if (Object.keys(values).length > 0) {
        changes.push({ type: 'insert', rowIndex, values });
      }
      return;
    }

    const values: Record<string, unknown> = {};
    columnNames.forEach((col, colIndex) => {
      if (pkSet.has(col) || !row.isDirtyCol[colIndex]) {
        return;
      }
      values[col] = row.data[colIndex];
    });
    if (Object.keys(values).length > 0) {
      changes.push({
        type: 'update',
        rowIndex,
        pk: pkRecord(row, columnNames, primaryKeyColumns),
        values
      });
    }
  });

  return changes;
}
