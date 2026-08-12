import { describe, expect, it, vi } from 'vitest';
import { runSqlTransaction } from '../../src/db/sqlTransaction';

describe('runSqlTransaction', () => {
  it('resolves without queries when statements are empty', async () => {
    const runQuery = vi.fn().mockResolvedValue(undefined);

    await runSqlTransaction(runQuery, []);

    expect(runQuery).not.toHaveBeenCalled();
  });

  it('runs BEGIN, each statement, then COMMIT on success', async () => {
    const runQuery = vi.fn().mockResolvedValue(undefined);
    const statements = [
      { sql: 'UPDATE users SET name = $1 WHERE id = $2', params: ['Alice', 1] },
      { sql: 'UPDATE users SET name = $1 WHERE id = $2', params: ['Bob', 2] }
    ];

    await runSqlTransaction(runQuery, statements);

    expect(runQuery.mock.calls).toEqual([
      ['BEGIN'],
      ['UPDATE users SET name = $1 WHERE id = $2', ['Alice', 1]],
      ['UPDATE users SET name = $1 WHERE id = $2', ['Bob', 2]],
      ['COMMIT']
    ]);
  });

  it('rolls back and rethrows when a statement fails', async () => {
    const error = new Error('constraint violation');
    const runQuery = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined);
    const statements = [
      { sql: 'UPDATE users SET name = $1 WHERE id = $2', params: ['Alice', 1] },
      { sql: 'UPDATE users SET name = $1 WHERE id = $2', params: ['Bob', 2] }
    ];

    await expect(runSqlTransaction(runQuery, statements)).rejects.toThrow('constraint violation');

    expect(runQuery.mock.calls).toEqual([
      ['BEGIN'],
      ['UPDATE users SET name = $1 WHERE id = $2', ['Alice', 1]],
      ['UPDATE users SET name = $1 WHERE id = $2', ['Bob', 2]],
      ['ROLLBACK']
    ]);
  });
});
