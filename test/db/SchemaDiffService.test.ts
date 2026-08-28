import { describe, expect, it, vi } from 'vitest';
import { SchemaDiffService } from '../../src/db/diff/SchemaDiffService';
import type { DbClient, TableRelation } from '../../src/db/DbClient';
import type { ConnectionService } from '../../src/db/ConnectionService';
import type { TableStructure } from '../../src/db/types';

function structure(overrides: Partial<TableStructure>): TableStructure {
  return { columns: [], indexes: [], foreignKeys: [], primaryKeyColumns: [], ...overrides };
}

function passThroughConnectionService(): ConnectionService {
  return {
    withSql: vi.fn(async (_id: string, fn: (opt: unknown) => unknown) => fn({ connId: _id }))
  } as unknown as ConnectionService;
}

describe('SchemaDiffService', () => {
  it('detects added, removed, and modified tables from one bulk fetch per side (mysql)', async () => {
    const relationsByDb: Record<string, TableRelation[]> = {
      src_db: [
        { name: 'users', type: 'table' },
        { name: 'src_only_table', type: 'table' },
        { name: 'v_users', type: 'view' }
      ],
      tgt_db: [
        { name: 'users', type: 'table' },
        { name: 'tgt_only_table', type: 'table' }
      ]
    };

    const structuresByDb: Record<string, Map<string, TableStructure>> = {
      src_db: new Map([
        [
          'users',
          structure({
            columns: [
              { name: 'id', dataType: 'int', nullable: false },
              { name: 'email', dataType: 'varchar(255)', nullable: false, defaultValue: "''" },
              { name: 'new_col', dataType: 'text', nullable: true }
            ],
            indexes: [
              { name: 'PRIMARY', columns: ['id'], unique: true, primary: true },
              { name: 'idx_email', columns: ['email'], unique: true }
            ],
            primaryKeyColumns: ['id']
          })
        ],
        [
          'src_only_table',
          structure({
            columns: [{ name: 'id', dataType: 'int', nullable: false }],
            primaryKeyColumns: ['id']
          })
        ]
      ]),
      tgt_db: new Map([
        [
          'users',
          structure({
            columns: [
              { name: 'id', dataType: 'int', nullable: false },
              { name: 'email', dataType: 'varchar(100)', nullable: true },
              { name: 'old_col', dataType: 'int', nullable: true }
            ],
            indexes: [
              { name: 'PRIMARY', columns: ['id'], unique: true, primary: true },
              { name: 'idx_old', columns: ['old_col'], unique: false }
            ],
            primaryKeyColumns: ['id']
          })
        ]
      ])
    };

    const mockClient: DbClient = {
      listTables: vi.fn().mockImplementation((_opt, db: string) =>
        Promise.resolve(relationsByDb[db] ?? [])
      ),
      listTableStructures: vi.fn().mockImplementation((_opt, db: string) =>
        Promise.resolve(structuresByDb[db] ?? new Map())
      ),
      getTableStructure: vi.fn().mockImplementation((_opt, _db, tbl) => {
        if (tbl === 'src_only_table') {
          return Promise.resolve(
            structure({
              columns: [{ name: 'id', dataType: 'int', nullable: false }],
              primaryKeyColumns: ['id'],
              ddl: 'CREATE TABLE `src_only_table` (`id` int)'
            })
          );
        }
        throw new Error(`Unexpected per-table structure fetch for ${tbl}`);
      })
    } as any;

    const service = new SchemaDiffService(passThroughConnectionService(), () => mockClient);
    const result = await service.compareSchemas('c1', 'src_db', 'c2', 'tgt_db', 'mysql');

    // Views are excluded from the diff entirely.
    expect(result.tables.map((t) => t.tableName).sort()).toEqual([
      'src_only_table',
      'tgt_only_table',
      'users'
    ]);

    const srcOnly = result.tables.find((t) => t.tableName === 'src_only_table');
    expect(srcOnly?.type).toBe('added');
    // ddlWithTrailingSemicolon adds exactly one semicolon.
    expect(srcOnly?.migrationSql[0]).toBe('CREATE TABLE `src_only_table` (`id` int);');

    const tgtOnly = result.tables.find((t) => t.tableName === 'tgt_only_table');
    expect(tgtOnly?.type).toBe('removed');
    expect(tgtOnly?.migrationSql[0]).toBe('DROP TABLE `tgt_only_table`;');

    const usersDiff = result.tables.find((t) => t.tableName === 'users');
    expect(usersDiff?.type).toBe('modified');
    expect(usersDiff?.columns.find((c) => c.name === 'new_col')?.type).toBe('added');
    expect(usersDiff?.columns.find((c) => c.name === 'old_col')?.type).toBe('removed');
    expect(usersDiff?.columns.find((c) => c.name === 'email')?.type).toBe('modified');

    expect(result.migrationSql).toContain('ALTER TABLE `users` ADD COLUMN `new_col`');
    expect(result.migrationSql).toContain('ALTER TABLE `users` DROP COLUMN `old_col`');
    expect(result.migrationSql).toContain('ALTER TABLE `users` MODIFY COLUMN `email`');
    expect(result.migrationSql).not.toContain(';;');

    // Constant round-trips: one bulk structure fetch per side; per-table
    // getTableStructure only for the added table's SHOW CREATE TABLE DDL.
    expect(mockClient.listTableStructures).toHaveBeenCalledTimes(2);
    expect(mockClient.getTableStructure).toHaveBeenCalledTimes(1);
    expect(mockClient.getTableStructure).toHaveBeenCalledWith(
      expect.anything(),
      'src_db',
      'src_only_table',
      undefined
    );
  });

  it('keeps the MySQL fallback comment when the added table has no DDL', async () => {
    const mockClient: DbClient = {
      listTables: vi.fn().mockImplementation((_opt, db: string) =>
        Promise.resolve(db === 'src' ? [{ name: 'lonely', type: 'table' }] : [])
      ),
      listTableStructures: vi.fn().mockImplementation((_opt, db: string) =>
        Promise.resolve(
          db === 'src' ? new Map([['lonely', structure({})]]) : new Map<string, TableStructure>()
        )
      ),
      getTableStructure: vi.fn().mockResolvedValue(structure({}))
    } as any;

    const service = new SchemaDiffService(passThroughConnectionService(), () => mockClient);
    const result = await service.compareSchemas('c1', 'src', 'c2', 'tgt', 'mysql');

    expect(result.tables[0]?.migrationSql[0]).toBe('-- Create table lonely');
  });

  it('qualifies every postgresql statement with the schema and synthesizes added-table DDL locally', async () => {
    const structuresByConn: Record<string, Map<string, TableStructure>> = {
      'c-src': new Map([
        [
          'src_only',
          structure({
            columns: [
              { name: 'id', dataType: 'bigint', formattedType: 'bigint', nullable: false }
            ],
            indexes: [{ name: 'src_only_pkey', columns: ['id'], unique: true, primary: true }],
            primaryKeyColumns: ['id']
          })
        ],
        [
          'users',
          structure({
            columns: [{ name: 'id', dataType: 'integer', nullable: false }],
            indexes: [{ name: 'idx_email', columns: ['email'], unique: true }]
          })
        ]
      ]),
      'c-tgt': new Map([
        [
          'users',
          structure({
            columns: [{ name: 'id', dataType: 'integer', nullable: false }],
            indexes: [{ name: 'idx_email', columns: ['email', 'tenant_id'], unique: false }]
          })
        ],
        ['old_t', structure({ columns: [{ name: 'id', dataType: 'integer', nullable: false }] })]
      ])
    };

    const mockClient: DbClient = {
      listTables: vi.fn().mockImplementation((opt: { connId?: string }, _db, schema) => {
        expect(schema).toBe('sales');
        const names = Array.from(structuresByConn[String(opt.connId)]?.keys() ?? []);
        return Promise.resolve(names.map((name) => ({ name, type: 'table' as const })));
      }),
      listTableStructures: vi.fn().mockImplementation((opt: { connId?: string }, _db, schema) => {
        expect(schema).toBe('sales');
        return Promise.resolve(structuresByConn[String(opt.connId)] ?? new Map());
      }),
      getTableStructure: vi.fn()
    } as any;

    const service = new SchemaDiffService(passThroughConnectionService(), () => mockClient);
    const result = await service.compareSchemas(
      'c-src',
      'db1',
      'c-tgt',
      'db2',
      'postgresql',
      'sales',
      'sales'
    );

    // PG never falls back to per-table fetches: added-table DDL is synthesized.
    expect(mockClient.getTableStructure).not.toHaveBeenCalled();
    expect(mockClient.listTableStructures).toHaveBeenCalledTimes(2);

    expect(result.sourceSchema).toBe('sales');
    expect(result.targetSchema).toBe('sales');

    const added = result.tables.find((t) => t.tableName === 'src_only');
    expect(added?.type).toBe('added');
    expect(added?.migrationSql[0]).toContain('CREATE TABLE "sales"."src_only"');
    expect(added?.migrationSql[0]).toContain('"id" bigint NOT NULL');

    const removed = result.tables.find((t) => t.tableName === 'old_t');
    expect(removed?.migrationSql[0]).toBe('DROP TABLE "sales"."old_t";');

    // Index definitions differ -> modified: DROP the target definition (schema
    // qualified, PG index names live in the schema), CREATE the source one.
    const users = result.tables.find((t) => t.tableName === 'users');
    const idxDiff = users?.indexes.find((i) => i.name === 'idx_email');
    expect(idxDiff?.type).toBe('modified');
    expect(users?.migrationSql).toContain('DROP INDEX "sales"."idx_email";');
    expect(users?.migrationSql).toContain(
      'CREATE UNIQUE INDEX "idx_email" ON "sales"."users" ("email");'
    );
    expect(result.migrationSql).not.toContain(';;');
  });

  it('defaults postgresql to the public schema when no schema is passed', async () => {
    const mockClient: DbClient = {
      listTables: vi.fn().mockImplementation((opt: { connId?: string }, _db, schema) => {
        expect(schema).toBe('public');
        return Promise.resolve(
          opt.connId === 'c-tgt' ? [{ name: 'zombie', type: 'table' as const }] : []
        );
      }),
      listTableStructures: vi.fn().mockResolvedValue(new Map()),
      getTableStructure: vi.fn()
    } as any;

    const service = new SchemaDiffService(passThroughConnectionService(), () => mockClient);
    const result = await service.compareSchemas('c-src', 'db1', 'c-tgt', 'db2', 'postgresql');

    expect(result.tables[0]?.migrationSql[0]).toBe('DROP TABLE "public"."zombie";');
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

  it('emits DROP + CREATE for indexes whose columns or uniqueness differ (mysql)', () => {
    const src = structure({
      indexes: [{ name: 'idx_email', columns: ['email'], unique: true }]
    });
    const tgt = structure({
      indexes: [{ name: 'idx_email', columns: ['email', 'tenant_id'], unique: false }]
    });

    const service = new SchemaDiffService({} as any, () => ({} as any));
    const diff = service.diffTableStructure('mysql', 'users', src, tgt);

    const idx = diff.indexes.find((i) => i.name === 'idx_email');
    expect(idx?.type).toBe('modified');
    expect(idx?.sourceColumns).toEqual(['email']);
    expect(idx?.targetColumns).toEqual(['email', 'tenant_id']);

    const dropAt = diff.migrationSql.indexOf('DROP INDEX `idx_email` ON `users`;');
    const createAt = diff.migrationSql.indexOf('CREATE UNIQUE INDEX `idx_email` ON `users` (`email`);');
    expect(dropAt).toBeGreaterThanOrEqual(0);
    expect(createAt).toBeGreaterThan(dropAt);
  });

  it('emits DROP + CREATE for modified indexes in the postgresql dialect', () => {
    const src = structure({
      indexes: [{ name: 'idx_email', columns: ['email'], unique: true }]
    });
    const tgt = structure({
      indexes: [{ name: 'idx_email', columns: ['email', 'tenant_id'], unique: false }]
    });

    const service = new SchemaDiffService({} as any, () => ({} as any));
    const diff = service.diffTableStructure('postgresql', 'users', src, tgt);

    expect(diff.migrationSql).toContain('DROP INDEX "idx_email";');
    expect(diff.migrationSql).toContain('CREATE UNIQUE INDEX "idx_email" ON "users" ("email");');
  });

  it('treats column order as significant and identical definitions as unchanged', () => {
    const service = new SchemaDiffService({} as any, () => ({} as any));

    const reordered = service.diffTableStructure(
      'mysql',
      't',
      structure({ indexes: [{ name: 'idx', columns: ['a', 'b'], unique: false }] }),
      structure({ indexes: [{ name: 'idx', columns: ['b', 'a'], unique: false }] })
    );
    expect(reordered.indexes.find((i) => i.name === 'idx')?.type).toBe('modified');

    const identical = service.diffTableStructure(
      'mysql',
      't',
      structure({ indexes: [{ name: 'idx', columns: ['a', 'b'], unique: false }] }),
      structure({ indexes: [{ name: 'idx', columns: ['a', 'b'], unique: false }] })
    );
    expect(identical.indexes).toHaveLength(0);
    expect(identical.type).toBe('unchanged');
  });

  it('never emits a modified diff for primary indexes', () => {
    const service = new SchemaDiffService({} as any, () => ({} as any));
    const diff = service.diffTableStructure(
      'postgresql',
      't',
      structure({ indexes: [{ name: 't_pkey', columns: ['id'], unique: true, primary: true }] }),
      structure({ indexes: [{ name: 't_pkey', columns: ['id', 'b'], unique: true, primary: true }] })
    );
    expect(diff.indexes).toHaveLength(0);
    expect(diff.migrationSql).toHaveLength(0);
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
