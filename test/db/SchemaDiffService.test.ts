import { describe, expect, it, vi } from 'vitest';
import { SchemaDiffService } from '../../src/db/diff/SchemaDiffService';
import type { DbClient } from '../../src/db/DbClient';
import type { ConnectionService } from '../../src/db/ConnectionService';
import type { TableStructure } from '../../src/db/types';

describe('SchemaDiffService', () => {
  it('detects added, removed, and modified tables with column and index changes', async () => {
    // Bulk information_schema-shaped metadata (MySQL: one row per column /
    // per index column), keyed by the database passed as the query parameter.
    const columnsByDb: Record<string, Array<Record<string, unknown>>> = {
      src_db: [
        { table_name: 'users', column_name: 'id', data_type: 'int', is_nullable: 'NO', column_default: null },
        { table_name: 'users', column_name: 'email', data_type: 'varchar(255)', is_nullable: 'NO', column_default: "''" },
        { table_name: 'users', column_name: 'new_col', data_type: 'text', is_nullable: 'YES', column_default: null },
        { table_name: 'src_only_table', column_name: 'id', data_type: 'int', is_nullable: 'NO', column_default: null }
      ],
      tgt_db: [
        { table_name: 'users', column_name: 'id', data_type: 'int', is_nullable: 'NO', column_default: null },
        { table_name: 'users', column_name: 'email', data_type: 'varchar(100)', is_nullable: 'YES', column_default: null },
        { table_name: 'users', column_name: 'old_col', data_type: 'int', is_nullable: 'YES', column_default: null },
        { table_name: 'tgt_only_table', column_name: 'id', data_type: 'int', is_nullable: 'NO', column_default: null }
      ]
    };

    const indexesByDb: Record<string, Array<Record<string, unknown>>> = {
      src_db: [
        { table_name: 'users', index_name: 'PRIMARY', non_unique: 0, column_name: 'id' },
        { table_name: 'users', index_name: 'idx_email', non_unique: 0, column_name: 'email' }
      ],
      tgt_db: [
        { table_name: 'users', index_name: 'PRIMARY', non_unique: 0, column_name: 'id' },
        { table_name: 'users', index_name: 'idx_old', non_unique: 1, column_name: 'old_col' }
      ]
    };

    const mockClient: DbClient = {
      listTables: vi.fn().mockImplementation((_opt, db) => {
        if (db === 'src_db') return Promise.resolve(['users', 'src_only_table']);
        return Promise.resolve(['users', 'tgt_only_table']);
      }),
      executeQuery: vi.fn().mockImplementation((_opt, sql: string, params?: unknown[]) => {
        const db = String(params?.[0] ?? '');
        let rows: Array<Record<string, unknown>> = [];
        if (sql.includes('information_schema.columns')) {
          rows = columnsByDb[db] ?? [];
        } else if (sql.includes('information_schema.statistics')) {
          rows = indexesByDb[db] ?? [];
        }
        return Promise.resolve({ columns: [], rows, rowCount: rows.length, truncated: false });
      }),
      getTableStructure: vi.fn().mockImplementation((_opt, _db, tbl) => {
        if (tbl === 'src_only_table') {
          return Promise.resolve({
            columns: [{ name: 'id', dataType: 'int', nullable: false }],
            indexes: [],
            foreignKeys: [],
            primaryKeyColumns: ['id'],
            ddl: 'CREATE TABLE `src_only_table` (`id` int)'
          });
        }
        throw new Error(`Unexpected per-table structure fetch for ${tbl}`);
      })
    } as any;

    const mockConnectionService = {
      withSql: vi.fn(async (_id, fn) => fn({} as any))
    } as unknown as ConnectionService;

    const service = new SchemaDiffService(mockConnectionService, () => mockClient);
    const result = await service.compareSchemas('c1', 'src_db', 'c2', 'tgt_db', 'mysql');

    expect(result.tables).toHaveLength(3); // src_only_table, tgt_only_table, users

    const srcOnly = result.tables.find((t) => t.tableName === 'src_only_table');
    expect(srcOnly?.type).toBe('added');
    expect(srcOnly?.migrationSql[0]).toContain('CREATE TABLE `src_only_table`');

    const tgtOnly = result.tables.find((t) => t.tableName === 'tgt_only_table');
    expect(tgtOnly?.type).toBe('removed');
    expect(tgtOnly?.migrationSql[0]).toContain('DROP TABLE `tgt_only_table`');

    const usersDiff = result.tables.find((t) => t.tableName === 'users');
    expect(usersDiff?.type).toBe('modified');

    const addedCol = usersDiff?.columns.find((c) => c.name === 'new_col');
    expect(addedCol?.type).toBe('added');

    const removedCol = usersDiff?.columns.find((c) => c.name === 'old_col');
    expect(removedCol?.type).toBe('removed');

    const modifiedCol = usersDiff?.columns.find((c) => c.name === 'email');
    expect(modifiedCol?.type).toBe('modified');

    expect(result.migrationSql).toContain('ALTER TABLE `users` ADD COLUMN `new_col`');
    expect(result.migrationSql).toContain('ALTER TABLE `users` DROP COLUMN `old_col`');
    expect(result.migrationSql).toContain('ALTER TABLE `users` MODIFY COLUMN `email`');

    // The batch path must NOT call getTableStructure per table -- only once
    // for the added table (DDL fetch).
    expect(mockClient.getTableStructure).toHaveBeenCalledTimes(1);
    expect(mockClient.getTableStructure).toHaveBeenCalledWith(expect.anything(), 'src_db', 'src_only_table');

    // 3 bulk metadata queries per side.
    expect(mockClient.executeQuery).toHaveBeenCalledTimes(6);
  });

  it('assembles postgresql bulk metadata (aggregated index/fk rows) without per-table fetches', async () => {
    const columnsByConn: Record<string, Array<Record<string, unknown>>> = {
      'c-src': [
        { table_name: 'articles', column_name: 'id', data_type: 'integer', is_nullable: 'NO', column_default: null },
        { table_name: 'articles', column_name: 'title', data_type: 'varchar(200)', is_nullable: 'NO', column_default: null }
      ],
      'c-tgt': [
        { table_name: 'articles', column_name: 'id', data_type: 'integer', is_nullable: 'NO', column_default: null },
        { table_name: 'articles', column_name: 'title', data_type: 'text', is_nullable: 'YES', column_default: null }
      ]
    };

    const indexesByConn: Record<string, Array<Record<string, unknown>>> = {
      'c-src': [
        { table_name: 'articles', index_name: 'articles_pkey', is_unique: true, is_primary: true, column_names: ['id'] },
        { table_name: 'articles', index_name: 'idx_title', is_unique: false, is_primary: false, column_names: ['title'] }
      ],
      'c-tgt': [
        { table_name: 'articles', index_name: 'articles_pkey', is_unique: true, is_primary: true, column_names: ['id'] }
      ]
    };

    const fksByConn: Record<string, Array<Record<string, unknown>>> = {
      'c-src': [
        {
          table_name: 'articles',
          constraint_name: 'fk_author',
          columns: ['author_id'],
          referenced_table: 'authors',
          referenced_columns: ['id']
        }
      ],
      'c-tgt': []
    };

    const mockClient: DbClient = {
      listTables: vi.fn().mockResolvedValue(['articles']),
      executeQuery: vi.fn().mockImplementation((opt: { connId?: string }, sql: string) => {
        const connId = String(opt.connId ?? '');
        let rows: Array<Record<string, unknown>> = [];
        if (sql.includes('information_schema.columns')) {
          rows = columnsByConn[connId] ?? [];
        } else if (sql.includes('pg_index')) {
          rows = indexesByConn[connId] ?? [];
        } else if (sql.includes('constraint_column_usage')) {
          rows = fksByConn[connId] ?? [];
        }
        return Promise.resolve({ columns: [], rows, rowCount: rows.length, truncated: false });
      }),
      getTableStructure: vi.fn()
    } as any;

    const mockConnectionService = {
      withSql: vi.fn(async (id: string, fn: (opt: unknown) => unknown) => fn({ connId: id }))
    } as unknown as ConnectionService;

    const service = new SchemaDiffService(mockConnectionService, () => mockClient);
    const result = await service.compareSchemas('c-src', 'db1', 'c-tgt', 'db2', 'postgresql');

    expect(mockClient.getTableStructure).not.toHaveBeenCalled();

    const articles = result.tables.find((t) => t.tableName === 'articles');
    expect(articles?.type).toBe('modified');

    const titleCol = articles?.columns.find((c) => c.name === 'title');
    expect(titleCol?.type).toBe('modified');
    expect(result.migrationSql).toContain('ALTER TABLE "articles" ALTER COLUMN "title" TYPE varchar(200);');
    expect(result.migrationSql).toContain('ALTER TABLE "articles" ALTER COLUMN "title" SET NOT NULL;');

    const addedIdx = articles?.indexes.find((i) => i.name === 'idx_title');
    expect(addedIdx?.type).toBe('added');
    expect(result.migrationSql).toContain('CREATE INDEX "idx_title" ON "articles" ("title");');

    const addedFk = articles?.foreignKeys.find((f) => f.name === 'fk_author');
    expect(addedFk?.type).toBe('added');
    expect(result.migrationSql).toContain(
      'ALTER TABLE "articles" ADD CONSTRAINT "fk_author" FOREIGN KEY ("author_id") REFERENCES "authors" ("id");'
    );
  });

  it('generates postgresql dialect migration DDL', async () => {
    const srcStructure: TableStructure = {
      columns: [
        { name: 'id', dataType: 'integer', nullable: false },
        { name: 'title', dataType: 'varchar(200)', nullable: false }
      ],
      indexes: [],
      foreignKeys: [],
      primaryKeyColumns: ['id']
    };

    const tgtStructure: TableStructure = {
      columns: [
        { name: 'id', dataType: 'integer', nullable: false },
        { name: 'title', dataType: 'text', nullable: true }
      ],
      indexes: [],
      foreignKeys: [],
      primaryKeyColumns: ['id']
    };

    const service = new SchemaDiffService({} as any, () => ({} as any));
    const diff = service.diffTableStructure('postgresql', 'articles', srcStructure, tgtStructure);

    expect(diff.type).toBe('modified');
    expect(diff.migrationSql).toContain('ALTER TABLE "articles" ALTER COLUMN "title" TYPE varchar(200);');
    expect(diff.migrationSql).toContain('ALTER TABLE "articles" ALTER COLUMN "title" SET NOT NULL;');
  });

  it('fills foreignKeys diffs (added/removed) into the table diff', () => {
    const srcStructure: TableStructure = {
      columns: [{ name: 'id', dataType: 'int', nullable: false }],
      indexes: [],
      foreignKeys: [
        { name: 'fk_new', columns: ['group_id'], referencedTable: 'groups', referencedColumns: ['id'] }
      ],
      primaryKeyColumns: ['id']
    };

    const tgtStructure: TableStructure = {
      columns: [{ name: 'id', dataType: 'int', nullable: false }],
      indexes: [],
      foreignKeys: [
        { name: 'fk_old', columns: ['team_id'], referencedTable: 'teams', referencedColumns: ['id'] }
      ],
      primaryKeyColumns: ['id']
    };

    const service = new SchemaDiffService({} as any, () => ({} as any));
    const diff = service.diffTableStructure('mysql', 'members', srcStructure, tgtStructure);

    expect(diff.type).toBe('modified');
    expect(diff.foreignKeys).toHaveLength(2);

    const added = diff.foreignKeys.find((f) => f.name === 'fk_new');
    expect(added?.type).toBe('added');
    expect(added?.sourceRefTable).toBe('groups');

    const removed = diff.foreignKeys.find((f) => f.name === 'fk_old');
    expect(removed?.type).toBe('removed');
    expect(removed?.targetRefTable).toBe('teams');

    expect(diff.migrationSql).toContain(
      'ALTER TABLE `members` ADD CONSTRAINT `fk_new` FOREIGN KEY (`group_id`) REFERENCES `groups` (`id`);'
    );
    expect(diff.migrationSql).toContain('ALTER TABLE `members` DROP FOREIGN KEY `fk_old`;');
  });
});
