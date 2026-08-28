import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataExportService } from '../../src/db/export/DataExportService';
import type { DbClient } from '../../src/db/DbClient';
import type { ConnectionService } from '../../src/db/ConnectionService';

/**
 * Builds a mock client that answers COUNT(*) with `rows.length` and serves
 * LIMIT/OFFSET pages from the in-memory `rows` array.
 */
function makePagedClient(rows: Array<Record<string, unknown>>, columns: string[]) {
  const executeQuery = vi.fn().mockImplementation((_opt, sql: string) => {
    if (/COUNT\(\*\)/i.test(sql)) {
      return Promise.resolve({ columns: ['total_count'], rows: [{ total_count: rows.length }] });
    }
    const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? '0');
    const offset = Number(/OFFSET (\d+)/.exec(sql)?.[1] ?? '0');
    return Promise.resolve({ columns, rows: rows.slice(offset, offset + limit) });
  });
  return { executeQuery } as unknown as DbClient & { executeQuery: ReturnType<typeof vi.fn> };
}

function makeConnectionService(): ConnectionService {
  return {
    withSql: vi.fn(async (_id: string, fn: (o: unknown) => unknown) => fn({}))
  } as unknown as ConnectionService;
}

describe('DataExportService', () => {
  it('formats rows into RFC 4180 compliant CSV', () => {
    const service = new DataExportService({} as any, () => ({} as any));

    const columns = ['id', 'name', 'bio', 'active', 'tags', 'empty'];
    const rows = [
      {
        id: 1,
        name: 'Alice',
        bio: 'Hello, world!',
        active: true,
        tags: ['admin', 'user'],
        empty: null
      },
      {
        id: 2,
        name: 'Bob "The Builder"',
        bio: 'Line 1\nLine 2',
        active: false,
        tags: { role: 'guest' },
        empty: undefined
      }
    ];

    const csv = service.exportToCsv(columns, rows);
    const lines = csv.split('\n');

    expect(lines[0]).toBe('id,name,bio,active,tags,empty');
    expect(lines[1]).toBe('1,Alice,"Hello, world!",true,"[""admin"",""user""]",');
    expect(lines[2]).toBe('2,"Bob ""The Builder""","Line 1');
  });

  it('renders Buffer cells as a BLOB placeholder instead of JSON', () => {
    const service = new DataExportService({} as any, () => ({} as any));

    const csv = service.exportToCsv(['id', 'payload'], [{ id: 1, payload: Buffer.from([0xde, 0xad, 0xbe, 0xef]) }]);
    const lines = csv.split('\n');

    expect(lines[1]).toBe('1,[BLOB 4 bytes]');
  });

  it('exports table directly to CSV while passing database override to withSql', async () => {
    const mockClient: DbClient = {
      executeQuery: vi.fn().mockResolvedValue({
        columns: ['id', 'name'],
        rows: [{ id: 1, name: 'Alice' }],
        totalRows: 1
      })
    } as any;

    const withSqlMock = vi.fn(async (_id, fn, _overrides) => fn({} as any));
    const mockConnectionService = {
      withSql: withSqlMock
    } as unknown as ConnectionService;

    const service = new DataExportService(mockConnectionService, () => mockClient);
    const csv = await service.exportTableToCsv('conn-1', 'mysql', 'target_db', 'country_info');

    expect(withSqlMock).toHaveBeenCalledWith('conn-1', expect.any(Function), { database: 'target_db' });
    expect(mockClient.executeQuery).toHaveBeenCalledWith(
      expect.anything(),
      'SELECT * FROM `country_info` LIMIT 5000 OFFSET 0'
    );
    // The single page is shorter than the page size, so no further fetches.
    expect(mockClient.executeQuery).toHaveBeenCalledTimes(1);
    expect(csv).toBe('id,name\n1,Alice');
  });

  it('paginates CSV export in 5000-row batches until a short page arrives', async () => {
    const fullPage = Array.from({ length: 5000 }, (_, i) => ({ id: i, name: `row-${i}` }));
    const lastPage = Array.from({ length: 10 }, (_, i) => ({ id: 5000 + i, name: `row-${5000 + i}` }));

    const executeQueryMock = vi.fn().mockImplementation((_opt, sql: string) => {
      const offset = Number(/OFFSET (\d+)/.exec(sql)?.[1] ?? '0');
      return Promise.resolve({
        columns: ['id', 'name'],
        rows: offset === 0 ? fullPage : lastPage
      });
    });
    const mockClient: DbClient = { executeQuery: executeQueryMock } as any;

    const mockConnectionService = {
      withSql: vi.fn(async (_id, fn) => fn({} as any))
    } as unknown as ConnectionService;

    const service = new DataExportService(mockConnectionService, () => mockClient);
    const csv = await service.exportTableToCsv('conn-1', 'postgresql', 'db', 'big_table');

    expect(executeQueryMock).toHaveBeenCalledTimes(2);
    expect(executeQueryMock).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      'SELECT * FROM "big_table" LIMIT 5000 OFFSET 0'
    );
    expect(executeQueryMock).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      'SELECT * FROM "big_table" LIMIT 5000 OFFSET 5000'
    );

    const lines = csv.split('\n');
    expect(lines).toHaveLength(1 + 5010); // header + all rows
    expect(lines[1]).toBe('0,row-0');
    expect(lines[5010]).toBe('5009,row-5009');
  });

  it('generates SQL Dump with DDL and batch INSERTs while passing database override', async () => {
    const mockClient: DbClient = {
      getTableStructure: vi.fn().mockResolvedValue({
        columns: [],
        indexes: [],
        foreignKeys: [],
        ddl: 'CREATE TABLE "users" ("id" INT, "name" VARCHAR(50))'
      }),
      executeQuery: vi.fn().mockResolvedValue({
        columns: ['id', 'name'],
        rows: [
          { id: 1, name: "O'Reilly" },
          { id: 2, name: 'Standard Name' }
        ],
        totalRows: 2
      })
    } as any;

    const withSqlMock = vi.fn(async (_id, fn, _overrides) => fn({} as any));
    const mockConnectionService = {
      withSql: withSqlMock
    } as unknown as ConnectionService;

    const service = new DataExportService(mockConnectionService, () => mockClient);
    const dump = await service.exportTableToSqlDump('c1', 'postgresql', 'public', 'users', {
      includeDdl: true,
      includeData: true,
      batchSize: 50
    });

    expect(withSqlMock).toHaveBeenCalledWith('c1', expect.any(Function), { database: 'public' });
    expect(dump).toContain('CREATE TABLE "users"');
    expect(dump).toContain('INSERT INTO "users" ("id", "name") VALUES');
    expect(dump).toContain("(1, 'O''Reilly')");
    expect(dump).toContain("(2, 'Standard Name')");
  });

  it('dumps Buffer cells as hex literals instead of JSON', async () => {
    const mockClient: DbClient = {
      executeQuery: vi.fn().mockResolvedValue({
        columns: ['id', 'payload'],
        rows: [{ id: 1, payload: Buffer.from([0xde, 0xad]) }]
      })
    } as any;

    const mockConnectionService = {
      withSql: vi.fn(async (_id, fn) => fn({} as any))
    } as unknown as ConnectionService;

    const service = new DataExportService(mockConnectionService, () => mockClient);
    const dump = await service.exportTableToSqlDump('c1', 'mysql', 'db', 'blobs', {
      includeDdl: false,
      includeData: true
    });

    expect(dump).toContain("(1, X'dead')");
  });

  describe('streaming file exports', () => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'atdb-export-'));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('streams the whole table to a CSV file with BOM and reports progress', async () => {
      const rows = Array.from({ length: 5 }, (_, i) => ({ id: i, name: `row-${i}` }));
      const client = makePagedClient(rows, ['id', 'name']);
      const service = new DataExportService(makeConnectionService(), () => client);
      const filePath = join(dir, 'out.csv');
      const onRows = vi.fn();

      const result = await service.exportTableToCsvFile(
        'c1',
        'postgresql',
        'db',
        'users',
        filePath,
        { pageSize: 2 },
        { onRows }
      );

      expect(result).toEqual({ rowCount: 5, truncated: false, cancelled: false, totalRows: 5 });
      // Cumulative counts after each 2-row page (2, 4) and the final short page.
      expect(onRows.mock.calls).toEqual([[2], [4], [5]]);

      const content = await readFile(filePath, 'utf8');
      expect(content.startsWith('\uFEFF')).toBe(true);
      const lines = content.slice(1).trimEnd().split('\n');
      expect(lines[0]).toBe('id,name');
      expect(lines).toHaveLength(6);
      expect(lines[5]).toBe('4,row-4');
    });

    it('passes the schema through to page and COUNT queries', async () => {
      const client = makePagedClient([{ id: 1 }], ['id']);
      const service = new DataExportService(makeConnectionService(), () => client);
      const filePath = join(dir, 'out.csv');

      await service.exportTableToCsvFile('c1', 'postgresql', 'db', 'users', filePath, {
        schema: 'sales'
      });

      const sqls = client.executeQuery.mock.calls.map((c) => c[1] as string);
      expect(sqls.some((s) => s.includes('FROM "sales"."users"'))).toBe(true);
      expect(sqls.every((s) => s.includes('"sales"."users"'))).toBe(true);
    });

    it('reports truncation when the table exceeds maxRows', async () => {
      const rows = Array.from({ length: 20 }, (_, i) => ({ id: i }));
      const client = makePagedClient(rows, ['id']);
      const service = new DataExportService(makeConnectionService(), () => client);
      const filePath = join(dir, 'out.csv');

      const result = await service.exportTableToCsvFile('c1', 'mysql', 'db', 't', filePath, {
        maxRows: 10,
        pageSize: 5
      });

      expect(result.rowCount).toBe(10);
      expect(result.truncated).toBe(true);
      expect(result.totalRows).toBe(20);

      const content = await readFile(filePath, 'utf8');
      // header + 10 data rows
      expect(content.slice(1).trimEnd().split('\n')).toHaveLength(11);
    });

    it('detects truncation without COUNT when maxRows pages all come back full', async () => {
      const rows = Array.from({ length: 20 }, (_, i) => ({ id: i }));
      const client = makePagedClient(rows, ['id']);
      // Make COUNT(*) fail so totalRows stays undefined.
      client.executeQuery.mockImplementation((_opt: unknown, sql: string) => {
        if (/COUNT\(\*\)/i.test(sql)) {
          return Promise.reject(new Error('permission denied'));
        }
        const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? '0');
        const offset = Number(/OFFSET (\d+)/.exec(sql)?.[1] ?? '0');
        return Promise.resolve({ columns: ['id'], rows: rows.slice(offset, offset + limit) });
      });
      const service = new DataExportService(makeConnectionService(), () => client);
      const filePath = join(dir, 'out.csv');

      const result = await service.exportTableToCsvFile('c1', 'mysql', 'db', 't', filePath, {
        maxRows: 10,
        pageSize: 5
      });

      expect(result.totalRows).toBeUndefined();
      expect(result.rowCount).toBe(10);
      expect(result.truncated).toBe(true);
    });

    it('stops on cancellation and deletes the partial file', async () => {
      const rows = Array.from({ length: 10 }, (_, i) => ({ id: i }));
      const client = makePagedClient(rows, ['id']);
      const service = new DataExportService(makeConnectionService(), () => client);
      const filePath = join(dir, 'out.csv');
      let cancelled = false;

      const result = await service.exportTableToCsvFile(
        'c1',
        'mysql',
        'db',
        't',
        filePath,
        { pageSize: 2 },
        {
          onRows: () => {
            cancelled = true;
          },
          isCancelled: () => cancelled
        }
      );

      expect(result.cancelled).toBe(true);
      expect(result.rowCount).toBe(2);
      await expect(stat(filePath)).rejects.toThrow();
    });

    it('deletes the partial file when a page query fails', async () => {
      const client = makePagedClient([{ id: 1 }], ['id']);
      client.executeQuery.mockImplementation((_opt: unknown, sql: string) => {
        if (/COUNT\(\*\)/i.test(sql)) {
          return Promise.resolve({ columns: ['total_count'], rows: [{ total_count: 1 }] });
        }
        return Promise.reject(new Error('connection lost'));
      });
      const service = new DataExportService(makeConnectionService(), () => client);
      const filePath = join(dir, 'out.csv');

      await expect(
        service.exportTableToCsvFile('c1', 'mysql', 'db', 't', filePath)
      ).rejects.toThrow('connection lost');
      await expect(stat(filePath)).rejects.toThrow();
    });

    it('streams a SQL dump file with DDL header and batched INSERTs', async () => {
      const rows = [
        { id: 1, name: "O'Reilly" },
        { id: 2, name: 'Plain' },
        { id: 3, name: null }
      ];
      const client = makePagedClient(rows, ['id', 'name']);
      (client as any).getTableStructure = vi.fn().mockResolvedValue({
        columns: [],
        indexes: [],
        foreignKeys: [],
        ddl: 'CREATE TABLE "users" ("id" INT, "name" TEXT)'
      });
      const service = new DataExportService(makeConnectionService(), () => client);
      const filePath = join(dir, 'dump.sql');

      const result = await service.exportTableToSqlDumpFile(
        'c1',
        'postgresql',
        'db',
        'users',
        filePath,
        { batchSize: 2 }
      );

      expect(result).toEqual({ rowCount: 3, truncated: false, cancelled: false, totalRows: 3 });

      const content = await readFile(filePath, 'utf8');
      expect(content).toContain('-- Table structure for users');
      expect(content).toContain('CREATE TABLE "users" ("id" INT, "name" TEXT);');
      expect(content).toContain('INSERT INTO "users" ("id", "name") VALUES');
      expect(content).toContain("(1, 'O''Reilly')");
      expect(content).toContain('(3, NULL)');
    });

    it('omits DDL from the dump when includeDdl is false', async () => {
      const client = makePagedClient([{ id: 1 }], ['id']);
      (client as any).getTableStructure = vi.fn();
      const service = new DataExportService(makeConnectionService(), () => client);
      const filePath = join(dir, 'dump.sql');

      await service.exportTableToSqlDumpFile('c1', 'mysql', 'db', 't', filePath, {
        includeDdl: false
      });

      expect((client as any).getTableStructure).not.toHaveBeenCalled();
      const content = await readFile(filePath, 'utf8');
      expect(content).not.toContain('CREATE TABLE');
      expect(content).toContain('INSERT INTO `t`');
    });
  });
});
