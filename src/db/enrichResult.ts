import type { QueryResult } from './types';

export function enrichQueryResult(
  result: QueryResult,
  columnMeta: Array<{ name: string; dataType: string }>
): QueryResult {
  const typeByName = new Map(columnMeta.map((column) => [column.name, column.dataType]));
  return {
    ...result,
    columns: result.columns.map((column) => ({
      ...column,
      dataType: typeByName.get(column.name) ?? column.dataType
    }))
  };
}
