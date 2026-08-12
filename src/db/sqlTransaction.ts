import type { SqlStatement } from './DbClient';

export async function runSqlTransaction(
  runQuery: (sql: string, params?: unknown[]) => Promise<unknown>,
  statements: SqlStatement[]
): Promise<void> {
  if (statements.length === 0) {
    return;
  }

  await runQuery('BEGIN');
  try {
    for (const statement of statements) {
      await runQuery(statement.sql, statement.params);
    }
    await runQuery('COMMIT');
  } catch (error) {
    await runQuery('ROLLBACK');
    throw error;
  }
}
