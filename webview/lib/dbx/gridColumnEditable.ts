export interface ColumnEditableOptions {
  primaryKeyColumns: string[];
  readOnlyColumns: string[];
}

export function isColumnEditable(
  columnName: string,
  { primaryKeyColumns, readOnlyColumns }: ColumnEditableOptions
): boolean {
  if (primaryKeyColumns.includes(columnName)) {
    return false;
  }
  if (readOnlyColumns.includes(columnName)) {
    return false;
  }
  return true;
}
