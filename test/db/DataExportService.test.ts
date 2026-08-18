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
    expect(mockClient.executeQuery).toHaveBeenCalledWith(expect.anything(), 'SELECT * FROM `country_info` LIMIT 50000');
    expect(csv).toBe('id,name\n1,Alice');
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
});
