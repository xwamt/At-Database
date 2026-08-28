import { describe, expect, it, vi } from 'vitest';
import { DataImportService } from '../../src/db/import/DataImportService';
import type { DbClient } from '../../src/db/DbClient';
import type { ConnectionService } from '../../src/db/ConnectionService';

function makeService(executeUpdateMock: ReturnType<typeof vi.fn>) {
  const mockClient: DbClient = {
    executeUpdate: executeUpdateMock
  } as any;
  const withSqlMock = vi.fn(async (_id: string, fn: (o: unknown) => unknown) => fn({}));
  const mockConnectionService = {
    withSql: withSqlMock
  } as unknown as ConnectionService;
  const service = new DataImportService(mockConnectionService, () => mockClient);
  return { service, withSqlMock };
}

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

  it('imports CSV rows in parameterized batches via executeUpdate with database override', async () => {
    const executeUpdateMock = vi.fn().mockResolvedValue(1);
    const { service, withSqlMock } = makeService(executeUpdateMock);
    const csv = `id,name\n1,Alice\n2,Bob\n3,Charlie`;

    const result = await service.importCsv('c1', 'mysql', 'app', 'users', csv, 2);

    expect(withSqlMock).toHaveBeenCalledWith('c1', expect.any(Function), { database: 'app' });
    expect(result.totalRows).toBe(3);
    expect(result.importedRows).toBe(3);
    expect(result.cancelled).toBe(false);
    expect(result.errors).toEqual([]);
    expect(executeUpdateMock).toHaveBeenCalledTimes(2); // 2 batches (2 + 1)

    const [, firstSql, firstParams] = executeUpdateMock.mock.calls[0]!;
    expect(firstSql).toContain('INSERT INTO `users` (`id`, `name`) VALUES');
    expect(firstSql).toContain('(?, ?)');
    expect(firstParams).toEqual(['1', 'Alice', '2', 'Bob']);

    const [, , secondParams] = executeUpdateMock.mock.calls[1]!;
    expect(secondParams).toEqual(['3', 'Charlie']);
  });

  it('uses numbered placeholders and schema-qualified names for PostgreSQL', async () => {
    const executeUpdateMock = vi.fn().mockResolvedValue(1);
    const { service } = makeService(executeUpdateMock);
    const csv = `id,name\n1,Alice\n2,Bob`;

    await service.importCsv('c1', 'postgresql', 'app', 'users', csv, 10, {}, { schema: 'sales' });

    const [, sql, params] = executeUpdateMock.mock.calls[0]!;
    expect(sql).toContain('INSERT INTO "sales"."users" ("id", "name") VALUES');
    expect(sql).toContain('($1, $2)');
    expect(sql).toContain('($3, $4)');
    expect(params).toEqual(['1', 'Alice', '2', 'Bob']);
  });

  it('binds values with quotes/backslashes as parameters instead of inlining them', async () => {
    const executeUpdateMock = vi.fn().mockResolvedValue(1);
    const { service } = makeService(executeUpdateMock);
    const csv = `id,name\n1,"O'Brien \\ ""quoted"""`;

    await service.importCsv('c1', 'postgresql', 'app', 'users', csv);

    const [, sql, params] = executeUpdateMock.mock.calls[0]!;
    expect(sql).not.toContain("O'Brien");
    expect(params).toEqual(['1', 'O\'Brien \\ "quoted"']);
  });

  it('imports empty cells as NULL by default and as empty strings when disabled', async () => {
    const executeUpdateMock = vi.fn().mockResolvedValue(1);
    const { service } = makeService(executeUpdateMock);
    const csv = `id,name\n1,`;

    await service.importCsv('c1', 'mysql', 'app', 'users', csv);
    expect(executeUpdateMock.mock.calls[0]![2]).toEqual(['1', null]);

    executeUpdateMock.mockClear();
    await service.importCsv('c1', 'mysql', 'app', 'users', csv, 500, {}, { emptyStringAsNull: false });
    expect(executeUpdateMock.mock.calls[0]![2]).toEqual(['1', '']);
  });

  it('defaults to a batch size of 500', async () => {
    const executeUpdateMock = vi.fn().mockResolvedValue(1);
    const { service } = makeService(executeUpdateMock);
    const rows = Array.from({ length: 501 }, (_, i) => `${i},name-${i}`).join('\n');
    const csv = `id,name\n${rows}`;

    const result = await service.importCsv('c1', 'mysql', 'app', 'users', csv);

    expect(result.totalRows).toBe(501);
    expect(result.importedRows).toBe(501);
    expect(executeUpdateMock).toHaveBeenCalledTimes(2); // 500 + 1
  });

  it('records 1-based file line numbers for failing batches and continues with the rest', async () => {
    const executeUpdateMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('duplicate key'))
      .mockResolvedValue(1);
    const { service } = makeService(executeUpdateMock);
    const csv = `id,name\n1,Alice\n2,Bob\n3,Charlie`;

    const result = await service.importCsv('c1', 'mysql', 'app', 'users', csv, 2);

    expect(result.totalRows).toBe(3);
    expect(result.importedRows).toBe(1); // second batch only
    expect(result.errors).toHaveLength(1);
    // First data row lives on file line 2 (line 1 is the header).
    expect(result.errors[0]).toEqual({ row: 2, error: 'duplicate key' });
  });

  it('reports progress after every batch', async () => {
    const executeUpdateMock = vi.fn().mockResolvedValue(1);
    const { service } = makeService(executeUpdateMock);
    const csv = `id,name\n1,Alice\n2,Bob\n3,Charlie`;
    const onBatch = vi.fn();

    await service.importCsv('c1', 'mysql', 'app', 'users', csv, 2, { onBatch });

    expect(onBatch.mock.calls).toEqual([
      [2, 3],
      [3, 3]
    ]);
  });

  it('stops before the next batch when cancelled', async () => {
    const executeUpdateMock = vi.fn().mockResolvedValue(1);
    const { service } = makeService(executeUpdateMock);
    const csv = `id,name\n1,Alice\n2,Bob\n3,Charlie`;
    let cancelled = false;

    const result = await service.importCsv('c1', 'mysql', 'app', 'users', csv, 2, {
      onBatch: () => {
        cancelled = true;
      },
      isCancelled: () => cancelled
    });

    expect(executeUpdateMock).toHaveBeenCalledTimes(1);
    expect(result.cancelled).toBe(true);
    expect(result.importedRows).toBe(2);
    expect(result.totalRows).toBe(3);
  });
});
