import { describe, expect, it, vi } from 'vitest';
import { SlowQueryService } from '../../src/db/diagnostics/SlowQueryService';
import type { DbClient } from '../../src/db/DbClient';
import type { ConnectionService } from '../../src/db/ConnectionService';

describe('SlowQueryService', () => {
  it('retrieves MySQL processlist and slow query digest', async () => {
    const executeQueryMock = vi.fn().mockImplementation(async (_options, sql: string) => {
      if (sql.includes('PROCESSLIST')) {
        return {
          columns: ['Id', 'User', 'Host', 'db', 'Command', 'Time', 'State', 'Info'],
          rows: [
            {
              Id: 101,
              User: 'root',
              Host: 'localhost',
              db: 'testdb',
              Command: 'Query',
              Time: 12,
              State: 'Sending data',
              Info: 'SELECT * FROM big_table'
            }
          ],
          totalRows: 1
        };
      }
      if (sql.includes('events_statements_summary_by_digest')) {
        return {
          columns: ['digest', 'query', 'execCount', 'totalTimeMs', 'avgTimeMs', 'lockTimeMs', 'rowsExamined', 'rowsSent'],
          rows: [
            {
              digest: 'd123',
              query: 'SELECT * FROM big_table WHERE id = ?',
              execCount: 50,
              totalTimeMs: 1500.5,
              avgTimeMs: 30.01,
              lockTimeMs: 2.1,
              rowsExamined: 50000,
              rowsSent: 50
            }
          ],
          totalRows: 1
        };
      }
      return { columns: [], rows: [] };
    });

    const mockClient: DbClient = {
      executeQuery: executeQueryMock
    } as any;

    const mockConnectionService = {
      withSql: vi.fn(async (_id, fn) => fn({} as any))
    } as unknown as ConnectionService;

    const service = new SlowQueryService(mockConnectionService, () => mockClient);
    const diag = await service.getDiagnostics('c1', 'mysql');

    expect(diag.processes).toHaveLength(1);
    expect(diag.processes[0].id).toBe('101');
    expect(diag.processes[0].time).toBe(12);
    expect(diag.slowQueries).toHaveLength(1);
    expect(diag.slowQueries[0].digest).toBe('d123');
    expect(diag.hasDigestSupport).toBe(true);
  });

  it('handles MySQL when performance_schema is not available', async () => {
    const executeQueryMock = vi.fn().mockImplementation(async (_options, sql: string) => {
      if (sql.includes('PROCESSLIST')) {
        return {
          columns: ['Id', 'User', 'Host', 'db', 'Command', 'Time', 'State', 'Info'],
          rows: [],
          totalRows: 0
        };
      }
      if (sql.includes('events_statements_summary_by_digest')) {
        throw new Error('Table performance_schema.events_statements_summary_by_digest does not exist');
      }
      return { columns: [], rows: [] };
    });

    const mockClient: DbClient = {
      executeQuery: executeQueryMock
    } as any;

    const mockConnectionService = {
      withSql: vi.fn(async (_id, fn) => fn({} as any))
    } as unknown as ConnectionService;

    const service = new SlowQueryService(mockConnectionService, () => mockClient);
    const diag = await service.getDiagnostics('c1', 'mysql');

    expect(diag.processes).toHaveLength(0);
    expect(diag.slowQueries).toHaveLength(0);
    expect(diag.hasDigestSupport).toBe(false);
    expect(diag.digestNoticeCode).toBe('mysql_performance_schema_disabled');
    expect(diag.digestNotice).toContain('performance_schema');
  });

  it('retrieves PostgreSQL pg_stat_activity and handles pg_stat_statements fallback', async () => {
    const executeQueryMock = vi.fn().mockImplementation(async (_options, sql: string) => {
      if (sql.includes('pg_stat_activity')) {
        return {
          columns: ['pid', 'user', 'host', 'db', 'state', 'time', 'info', 'command'],
          rows: [
            {
              pid: 202,
              user: 'postgres',
              host: '127.0.0.1',
              db: 'app_db',
              state: 'active',
              time: 3,
              info: 'SELECT COUNT(*) FROM orders',
              command: 'client backend'
            }
          ],
          totalRows: 1
        };
      }
      if (sql.includes('pg_stat_statements')) {
        throw new Error('relation "pg_stat_statements" does not exist');
      }
      return { columns: [], rows: [] };
    });

    const mockClient: DbClient = {
      executeQuery: executeQueryMock
    } as any;

    const mockConnectionService = {
      withSql: vi.fn(async (_id, fn) => fn({} as any))
    } as unknown as ConnectionService;

    const service = new SlowQueryService(mockConnectionService, () => mockClient);
    const diag = await service.getDiagnostics('c2', 'postgresql');

    expect(diag.processes).toHaveLength(1);
    expect(diag.processes[0].id).toBe('202');
    expect(diag.hasDigestSupport).toBe(false);
    expect(diag.digestNoticeCode).toBe('pg_stat_statements_missing');
    expect(diag.digestNotice).toContain('pg_stat_statements');
  });

  it('executes process termination for mysql and postgres', async () => {
    const executeQueryMock = vi.fn().mockResolvedValue({ columns: [], rows: [] });
    const mockClient: DbClient = {
      executeQuery: executeQueryMock
    } as any;

    const mockConnectionService = {
      withSql: vi.fn(async (_id, fn) => fn({} as any))
    } as unknown as ConnectionService;

    const service = new SlowQueryService(mockConnectionService, () => mockClient);

    await service.killProcess('c1', 'mysql', 101, 'query');
    expect(executeQueryMock).toHaveBeenCalledWith(expect.anything(), 'KILL QUERY 101');

    await service.killProcess('c1', 'mysql', 101, 'connection');
    expect(executeQueryMock).toHaveBeenCalledWith(expect.anything(), 'KILL 101');

    await service.killProcess('c2', 'postgresql', 202, 'query');
    expect(executeQueryMock).toHaveBeenCalledWith(expect.anything(), 'SELECT pg_cancel_backend(202) AS result');

    await service.killProcess('c2', 'postgresql', 202, 'connection');
    expect(executeQueryMock).toHaveBeenCalledWith(expect.anything(), 'SELECT pg_terminate_backend(202) AS result');
  });

  it('reports whether the postgres cancel signal was actually delivered', async () => {
    const executeQueryMock = vi.fn();
    const mockClient: DbClient = { executeQuery: executeQueryMock } as any;
    const mockConnectionService = {
      withSql: vi.fn(async (_id, fn) => fn({} as any))
    } as unknown as ConnectionService;
    const service = new SlowQueryService(mockConnectionService, () => mockClient);

    executeQueryMock.mockResolvedValueOnce({ columns: [], rows: [{ result: false }] });
    await expect(service.killProcess('c2', 'postgresql', 999, 'query')).resolves.toBe(false);

    executeQueryMock.mockResolvedValueOnce({ columns: [], rows: [{ result: true }] });
    await expect(service.killProcess('c2', 'postgresql', 202, 'query')).resolves.toBe(true);

    // Raw string mode from the pg driver.
    executeQueryMock.mockResolvedValueOnce({ columns: [], rows: [{ result: 't' }] });
    await expect(service.killProcess('c2', 'postgresql', 202, 'query')).resolves.toBe(true);

    executeQueryMock.mockResolvedValueOnce({ columns: [], rows: [] });
    await expect(service.killProcess('c2', 'postgresql', 202, 'connection')).resolves.toBe(false);
  });

  it('treats a completed mysql KILL as delivered', async () => {
    const executeQueryMock = vi.fn().mockResolvedValue({ columns: [], rows: [] });
    const mockClient: DbClient = { executeQuery: executeQueryMock } as any;
    const mockConnectionService = {
      withSql: vi.fn(async (_id, fn) => fn({} as any))
    } as unknown as ConnectionService;
    const service = new SlowQueryService(mockConnectionService, () => mockClient);

    await expect(service.killProcess('c1', 'mysql', 101, 'query')).resolves.toBe(true);
  });
});
