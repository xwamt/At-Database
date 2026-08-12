import type { TableStructure } from './types';

export function extractPrimaryKeyColumns(structure: TableStructure): string[] {
  if (structure.primaryKeyColumns.length > 0) {
    return structure.primaryKeyColumns;
  }
  const primary =
    structure.indexes.find((index) => index.primary) ??
    structure.indexes.find((index) => index.name === 'PRIMARY');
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
