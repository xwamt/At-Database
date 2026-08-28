/**
 * Sequential multi-statement execution for the query panel (TASK-SQL-03).
 * Pure orchestration: the actual executor is injected so this stays testable
 * without vscode or a database driver.
 */

export interface StatementRunEntry<R> {
  statement: string;
  result?: R;
  error?: string;
}

/**
 * Runs statements one by one in order. The first failure is recorded and
 * aborts the remaining statements; results collected so far are kept. The
 * returned entries preserve statement order (failed entry last).
 */
export async function runStatementsSequentially<R>(
  statements: string[],
  exec: (statement: string, index: number) => Promise<R>
): Promise<Array<StatementRunEntry<R>>> {
  const entries: Array<StatementRunEntry<R>> = [];
  for (let index = 0; index < statements.length; index += 1) {
    const statement = statements[index]!;
    try {
      entries.push({ statement, result: await exec(statement, index) });
    } catch (error) {
      entries.push({
        statement,
        error: error instanceof Error ? error.message : String(error)
      });
      break;
    }
  }
  return entries;
}
