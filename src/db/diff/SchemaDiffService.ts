import type { ConnectionService } from '../ConnectionService';
import type { DbClient, SupportedDriver } from '../DbClient';
import type { TableStructure } from '../types';
import { quoteIdentifier } from '../sqlIdentifiers';

export type DiffChangeType = 'added' | 'removed' | 'modified' | 'unchanged';

export interface ColumnDiff {
  name: string;
  type: DiffChangeType;
  sourceType?: string;
  targetType?: string;
  sourceNullable?: boolean;
  targetNullable?: boolean;
  sourceDefault?: string;
  targetDefault?: string;
}

export interface IndexDiff {
  name: string;
  type: DiffChangeType;
  sourceColumns?: string[];
  targetColumns?: string[];
  sourceUnique?: boolean;
  targetUnique?: boolean;
}

export interface ForeignKeyDiff {
  name: string;
  type: DiffChangeType;
  sourceColumns?: string[];
  targetColumns?: string[];
  sourceRefTable?: string;
  targetRefTable?: string;
}

export interface TableDiff {
  tableName: string;
  type: DiffChangeType;
  columns: ColumnDiff[];
  indexes: IndexDiff[];
  foreignKeys: ForeignKeyDiff[];
  migrationSql: string[];
}

export interface SchemaDiffResult {
  sourceDatabase: string;
  targetDatabase: string;
  driver: 'postgresql' | 'mysql';
  tables: TableDiff[];
  migrationSql: string;
}

export class SchemaDiffService {
  constructor(
    private connectionService: ConnectionService,
    private getClient: (driver: SupportedDriver) => DbClient
  ) {}

  /**
   * Compares two databases/schemas and generates migration DDL.
   */
  async compareSchemas(
    sourceConnId: string,
    sourceDb: string,
    targetConnId: string,
    targetDb: string,
    driver: 'postgresql' | 'mysql'
  ): Promise<SchemaDiffResult> {
    const client = this.getClient(driver);

    // 1. Fetch tables from source
    const sourceTables = await this.connectionService.withSql(
      sourceConnId,
      (opt) => client.listTables(opt, sourceDb),
      { database: sourceDb }
    );

    // 2. Fetch tables from target
    const targetTables = await this.connectionService.withSql(
      targetConnId,
      (opt) => client.listTables(opt, targetDb),
      { database: targetDb }
    );

    const allTableNames = Array.from(new Set([...sourceTables, ...targetTables])).sort();
    const tableDiffs: TableDiff[] = [];
    const allMigrationSql: string[] = [];

    for (const tableName of allTableNames) {
      const inSource = sourceTables.includes(tableName);
      const inTarget = targetTables.includes(tableName);

      if (inSource && !inTarget) {
        // Table exists in source but not in target -> Generate CREATE TABLE on target
        const srcStructure = await this.connectionService.withSql(
          sourceConnId,
          (opt) => client.getTableStructure(opt, sourceDb, tableName),
          { database: sourceDb }
        );
        const createSql = srcStructure.ddl ? `${srcStructure.ddl};` : `-- Create table ${tableName}`;
        tableDiffs.push({
          tableName,
          type: 'added',
          columns: srcStructure.columns.map((c) => ({
            name: c.name,
            type: 'added',
            sourceType: c.dataType,
            sourceNullable: c.nullable,
            sourceDefault: c.defaultValue
          })),
          indexes: srcStructure.indexes.map((idx) => ({
            name: idx.name,
            type: 'added',
            sourceColumns: idx.columns,
            sourceUnique: idx.unique
          })),
          foreignKeys: srcStructure.foreignKeys.map((fk) => ({
            name: fk.name,
            type: 'added',
            sourceColumns: fk.columns,
            sourceRefTable: fk.referencedTable
          })),
          migrationSql: [createSql]
        });
        allMigrationSql.push(createSql);
      } else if (!inSource && inTarget) {
        // Table exists in target but not in source -> DROP TABLE
        const dropSql = `DROP TABLE ${quoteIdentifier(driver, tableName)};`;
        tableDiffs.push({
          tableName,
          type: 'removed',
          columns: [],
          indexes: [],
          foreignKeys: [],
          migrationSql: [dropSql]
        });
        allMigrationSql.push(dropSql);
      } else {
        // Table exists in both -> compare structure
        const srcStructure = await this.connectionService.withSql(
          sourceConnId,
          (opt) => client.getTableStructure(opt, sourceDb, tableName),
          { database: sourceDb }
        );
        const tgtStructure = await this.connectionService.withSql(
          targetConnId,
          (opt) => client.getTableStructure(opt, targetDb, tableName),
          { database: targetDb }
        );

        const diff = this.diffTableStructure(driver, tableName, srcStructure, tgtStructure);
        tableDiffs.push(diff);
        allMigrationSql.push(...diff.migrationSql);
      }
    }

    return {
      sourceDatabase: sourceDb,
      targetDatabase: targetDb,
      driver,
      tables: tableDiffs,
      migrationSql: allMigrationSql.join('\n\n')
    };
  }

  diffTableStructure(
    driver: 'postgresql' | 'mysql',
    tableName: string,
    source: TableStructure,
    target: TableStructure
  ): TableDiff {
    const columnDiffs: ColumnDiff[] = [];
    const indexDiffs: IndexDiff[] = [];
    const fkDiffs: ForeignKeyDiff[] = [];
    const migrationSql: string[] = [];

    const quotedTable = quoteIdentifier(driver, tableName);

    // 1. Column differences
    const srcCols = new Map(source.columns.map((c) => [c.name.toLowerCase(), c]));
    const tgtCols = new Map(target.columns.map((c) => [c.name.toLowerCase(), c]));

    const allColNames = Array.from(new Set([...srcCols.keys(), ...tgtCols.keys()]));

    for (const colName of allColNames) {
      const srcCol = srcCols.get(colName);
      const tgtCol = tgtCols.get(colName);

      if (srcCol && !tgtCol) {
        // Added column
        columnDiffs.push({
          name: srcCol.name,
          type: 'added',
          sourceType: srcCol.dataType,
          sourceNullable: srcCol.nullable,
          sourceDefault: srcCol.defaultValue
        });

        const nullClause = srcCol.nullable ? '' : ' NOT NULL';
        const defaultClause = srcCol.defaultValue ? ` DEFAULT ${srcCol.defaultValue}` : '';
        const sql = `ALTER TABLE ${quotedTable} ADD COLUMN ${quoteIdentifier(driver, srcCol.name)} ${srcCol.dataType}${nullClause}${defaultClause};`;
        migrationSql.push(sql);
      } else if (!srcCol && tgtCol) {
        // Dropped column
        columnDiffs.push({
          name: tgtCol.name,
          type: 'removed',
          targetType: tgtCol.dataType,
          targetNullable: tgtCol.nullable,
          targetDefault: tgtCol.defaultValue
        });

        const sql = `ALTER TABLE ${quotedTable} DROP COLUMN ${quoteIdentifier(driver, tgtCol.name)};`;
        migrationSql.push(sql);
      } else if (srcCol && tgtCol) {
        // Compare types & nullability
        const typeChanged = srcCol.dataType.toLowerCase() !== tgtCol.dataType.toLowerCase();
        const nullChanged = srcCol.nullable !== tgtCol.nullable;
        const defaultChanged = srcCol.defaultValue !== tgtCol.defaultValue;

        if (typeChanged || nullChanged || defaultChanged) {
          columnDiffs.push({
            name: srcCol.name,
            type: 'modified',
            sourceType: srcCol.dataType,
            targetType: tgtCol.dataType,
            sourceNullable: srcCol.nullable,
            targetNullable: tgtCol.nullable,
            sourceDefault: srcCol.defaultValue,
            targetDefault: tgtCol.defaultValue
          });

          if (driver === 'mysql') {
            const nullClause = srcCol.nullable ? ' NULL' : ' NOT NULL';
            const defaultClause = srcCol.defaultValue ? ` DEFAULT ${srcCol.defaultValue}` : '';
            migrationSql.push(
              `ALTER TABLE ${quotedTable} MODIFY COLUMN ${quoteIdentifier(driver, srcCol.name)} ${srcCol.dataType}${nullClause}${defaultClause};`
            );
          } else {
            if (typeChanged) {
              migrationSql.push(
                `ALTER TABLE ${quotedTable} ALTER COLUMN ${quoteIdentifier(driver, srcCol.name)} TYPE ${srcCol.dataType};`
              );
            }
            if (nullChanged) {
              const clause = srcCol.nullable ? 'DROP NOT NULL' : 'SET NOT NULL';
              migrationSql.push(
                `ALTER TABLE ${quotedTable} ALTER COLUMN ${quoteIdentifier(driver, srcCol.name)} ${clause};`
              );
            }
          }
        }
      }
    }

    // 2. Index differences
    const srcIndexes = new Map(source.indexes.map((idx) => [idx.name.toLowerCase(), idx]));
    const tgtIndexes = new Map(target.indexes.map((idx) => [idx.name.toLowerCase(), idx]));
    const allIndexNames = Array.from(new Set([...srcIndexes.keys(), ...tgtIndexes.keys()]));

    for (const idxName of allIndexNames) {
      const srcIdx = srcIndexes.get(idxName);
      const tgtIdx = tgtIndexes.get(idxName);

      if (srcIdx && !tgtIdx && !srcIdx.primary) {
        indexDiffs.push({
          name: srcIdx.name,
          type: 'added',
          sourceColumns: srcIdx.columns,
          sourceUnique: srcIdx.unique
        });
        const unique = srcIdx.unique ? 'UNIQUE ' : '';
        const cols = srcIdx.columns.map((c) => quoteIdentifier(driver, c)).join(', ');
        migrationSql.push(
          `CREATE ${unique}INDEX ${quoteIdentifier(driver, srcIdx.name)} ON ${quotedTable} (${cols});`
        );
      } else if (!srcIdx && tgtIdx && !tgtIdx.primary) {
        indexDiffs.push({
          name: tgtIdx.name,
          type: 'removed',
          targetColumns: tgtIdx.columns,
          targetUnique: tgtIdx.unique
        });
        if (driver === 'mysql') {
          migrationSql.push(`DROP INDEX ${quoteIdentifier(driver, tgtIdx.name)} ON ${quotedTable};`);
        } else {
          migrationSql.push(`DROP INDEX ${quoteIdentifier(driver, tgtIdx.name)};`);
        }
      }
    }

    const hasChanges =
      columnDiffs.some((c) => c.type !== 'unchanged') ||
      indexDiffs.some((i) => i.type !== 'unchanged') ||
      fkDiffs.some((f) => f.type !== 'unchanged');

    return {
      tableName,
      type: hasChanges ? 'modified' : 'unchanged',
      columns: columnDiffs,
      indexes: indexDiffs,
      foreignKeys: fkDiffs,
      migrationSql
    };
  }
}
