import type { SqlStatement, SupportedDriver } from './DbClient';
import { buildDeleteRowStatement } from './sqlDelete';
import { buildInsertRowStatement } from './sqlInsert';
import { buildUpdateCellStatement } from './sqlUpdate';

export interface PendingGridChange {
  type: 'update' | 'insert' | 'delete';
  rowIndex: number;
  pk?: Record<string, unknown>;
  values?: Record<string, unknown>;
}

export interface BuildGridCommitStatementsInput {
  driver: SupportedDriver;
  table: string;
  allowedColumns: string[];
  changes: PendingGridChange[];
  schema?: string;
}

export function buildGridCommitStatements(input: BuildGridCommitStatementsInput): SqlStatement[] {
  const statements: SqlStatement[] = [];
  for (const change of input.changes) {
    if (change.type === 'update') {
      const pk = ensureRecord(change.pk, 'Update row is missing primary key values');
      const values = ensureRecord(change.values, 'Update row is missing changed values');
      for (const [column, value] of Object.entries(values)) {
        statements.push(
          buildUpdateCellStatement({
            driver: input.driver,
            table: input.table,
            column,
            value,
            pk,
            allowedColumns: input.allowedColumns,
            schema: input.schema
          })
        );
      }
      continue;
    }

    if (change.type === 'insert') {
      const values = ensureRecord(change.values, 'Insert row is missing values');
      statements.push(
          buildInsertRowStatement({
            driver: input.driver,
            table: input.table,
            values,
            allowedColumns: input.allowedColumns,
            schema: input.schema
          })
      );
      continue;
    }

    if (change.type === 'delete') {
      const pk = ensureRecord(change.pk, 'Delete row is missing primary key values');
      statements.push(
          buildDeleteRowStatement({
            driver: input.driver,
            table: input.table,
            pk,
            allowedColumns: input.allowedColumns,
            schema: input.schema
          })
      );
    }
  }
  return statements;
}

function ensureRecord(
  value: Record<string, unknown> | undefined,
  message: string
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(message);
  }
  return value;
}
