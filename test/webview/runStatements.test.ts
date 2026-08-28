import { describe, expect, it, vi } from 'vitest';
import { runStatementsSequentially } from '../../src/webview/runStatements';

describe('runStatementsSequentially', () => {
  it('runs every statement in order and returns one entry per statement', async () => {
    const order: string[] = [];
    const exec = vi.fn(async (statement: string) => {
      order.push(statement);
      return `result:${statement}`;
    });

    const entries = await runStatementsSequentially(['SELECT 1', 'SELECT 2', 'SELECT 3'], exec);

    expect(order).toEqual(['SELECT 1', 'SELECT 2', 'SELECT 3']);
    expect(entries).toEqual([
      { statement: 'SELECT 1', result: 'result:SELECT 1' },
      { statement: 'SELECT 2', result: 'result:SELECT 2' },
      { statement: 'SELECT 3', result: 'result:SELECT 3' }
    ]);
  });

  it('stops at the first failure and keeps earlier results', async () => {
    const exec = vi.fn(async (statement: string) => {
      if (statement === 'BROKEN') {
        throw new Error('syntax error');
      }
      return statement;
    });

    const entries = await runStatementsSequentially(['SELECT 1', 'BROKEN', 'SELECT 3'], exec);

    expect(exec).toHaveBeenCalledTimes(2);
    expect(entries).toEqual([
      { statement: 'SELECT 1', result: 'SELECT 1' },
      { statement: 'BROKEN', error: 'syntax error' }
    ]);
  });

  it('stringifies non-Error throwables', async () => {
    const entries = await runStatementsSequentially(['X'], async () => {
      throw 'boom';
    });

    expect(entries).toEqual([{ statement: 'X', error: 'boom' }]);
  });

  it('returns an empty array for no statements', async () => {
    const exec = vi.fn();
    expect(await runStatementsSequentially([], exec)).toEqual([]);
    expect(exec).not.toHaveBeenCalled();
  });
});
