import { describe, expect, it, vi } from 'vitest';
import { SchemaDiffService } from '../../src/db/diff/SchemaDiffService';
import type { DbClient } from '../../src/db/DbClient';
import type { ConnectionService } from '../../src/db/ConnectionService';
import type { TableStructure } from '../../src/db/types';

describe('SchemaDiffService', () => {
  it('detects added, removed, and modified tables with column and index changes', async () => {
    const srcStructure: TableStructure = {
      columns: [
        { name: 'id', dataType: 'int', nullable: false },
        { name: 'email', dataType: 'varchar(255)', nullable: false, defaultValue: "''" },
        { name: 'new_col', dataType: 'text', nullable: true }
      ],
      indexes: [
        { name: 'idx_email', columns: ['email'], unique: true }
      ],
      foreignKeys: [],
      primaryKeyColumns: ['id'],
      ddl: 'CREATE TABLE `users` (`id` int, `email` varchar(255), `new_col` text)'
    };

    const tgtStructure: TableStructure = {
      columns: [
        { name: 'id', dataType: 'int', nullable: false },
        { name: 'email', dataType: 'varchar(100)', nullable: true },
        { name: 'old_col', dataType: 'int', nullable: true }
      ],
      indexes: [
        { name: 'idx_old', columns: ['old_col'], unique: false }
      ],
      foreignKeys: [],
      primaryKeyColumns: ['id'],
      ddl: 'CREATE TABLE `users` (`id` int, `email` varchar(100), `old_col` int)'
    };

    const mockClient: DbClient = {
      listTables: vi.fn().mockImplementation((_opt, db) => {
        if (db === 'src_db') return Promise.resolve(['users', 'src_only_table']);
        return Promise.resolve(['users', 'tgt_only_table']);
      }),
      getTableStructure: vi.fn().mockImplementation((_opt, db, tbl) => {
        if (tbl === 'src_only_table') {
          return Promise.resolve({
            columns: [{ name: 'id', dataType: 'int', nullable: false }],
            indexes: [],
            foreignKeys: [],
            primaryKeyColumns: ['id'],
            ddl: 'CREATE TABLE `src_only_table` (`id` int)'
          });
        }
        if (db === 'src_db') return Promise.resolve(srcStructure);
        return Promise.resolve(tgtStructure);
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
});
