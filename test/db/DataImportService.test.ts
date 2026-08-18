import { describe, expect, it, vi } from 'vitest';
import { DataImportService } from '../../src/db/import/DataImportService';
import type { DbClient } from '../../src/db/DbClient';
import type { ConnectionService } from '../../src/db/ConnectionService';

describe('DataImportService', () => {
  it('correctly parses CSV with quoted commas, escaped quotes, and newlines', () => {
    const service = new DataImportService({} as any, () => ({} as any));

    const csv = `id,name,description\n1,"Alice, Jr.","Senior Developer"\n2,"Bob ""The Pro""","Line 1\nLine 2"`;
    const { headers, rows } = service.parseCsv(csv);

    expect(headers).toEqual(['id', 'name', 'description']);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(['1', 'Alice, Jr.', 'Senior Developer']);
    expect(rows[1]).toEqual(['2', 'Bob "The Pro"', 'Line 1\nLine 2']);
  });

  it('imports CSV rows in batches into database table with database override', async () => {
    const executeQueryMock = vi.fn().mockResolvedValue({ columns: [], rows: [] });
    const mockClient: DbClient = {
      executeQuery: executeQueryMock
    } as any;

    const withSqlMock = vi.fn(async (_id, fn, _overrides) => fn({} as any));
    const mockConnectionService = {
      withSql: withSqlMock
    } as unknown as ConnectionService;

    const service = new DataImportService(mockConnectionService, () => mockClient);
    const csv = `id,name\n1,Alice\n2,Bob\n3,Charlie`;

    const result = await service.importCsv('c1', 'mysql', 'app', 'users', csv, 2);

    expect(withSqlMock).toHaveBeenCalledWith('c1', expect.any(Function), { database: 'app' });
    expect(result.totalRows).toBe(3);
    expect(result.importedRows).toBe(3);
    expect(result.errors).toEqual([]);
    expect(executeQueryMock).toHaveBeenCalledTimes(2); // 2 batches (2 + 1)
  });
});
