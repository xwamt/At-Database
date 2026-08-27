import { describe, expect, it, vi } from 'vitest';
import { DataExportService } from '../../src/db/export/DataExportService';
import type { DbClient } from '../../src/db/DbClient';
import type { ConnectionService } from '../../src/db/ConnectionService';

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
});
