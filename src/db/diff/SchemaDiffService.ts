import type { ConnectionService } from '../ConnectionService';
import type { DbClient, SupportedDriver } from '../DbClient';
import type { TableStructure } from '../types';
import { buildPgCreateTableDdl, ddlWithTrailingSemicolon } from '../pgDdl';
import { quoteIdentifier, quoteQualifiedName } from '../sqlIdentifiers';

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
  /** PostgreSQL schema compared on the source side (defaults to public). */
  sourceSchema?: string;
  /** PostgreSQL schema compared on the target side (defaults to public). */
  targetSchema?: string;
  tables: TableDiff[];
  migrationSql: string;
}

function emptyStructure(): TableStructure {
  return { columns: [], indexes: [], foreignKeys: [], primaryKeyColumns: [] };
}

export class SchemaDiffService {
  constructor(
    private connectionService: ConnectionService,
    private getClient: (driver: SupportedDriver) => DbClient
  ) {}

  /**
   * Compares two databases/schemas and generates migration DDL.
   *
   * Each side is fetched with a fixed number of round-trips: one listTables
   * plus one bulk listTableStructures (which runs on the driver session
   * directly, so the executeQuery row guard never truncates metadata).
   * Per-table getTableStructure is only used on MySQL to obtain the
   * SHOW CREATE TABLE DDL of source-only tables; PostgreSQL synthesizes the
   * CREATE TABLE block locally.
   */
  async compareSchemas(
    sourceConnId: string,
    sourceDb: string,
    targetConnId: string,
    targetDb: string,
    driver: 'postgresql' | 'mysql',
    sourceSchema?: string,
    targetSchema?: string
  ): Promise<SchemaDiffResult> {
    const client = this.getClient(driver);
    const isPg = driver === 'postgresql';
    const resolvedSourceSchema = isPg ? (sourceSchema ?? 'public') : undefined;
    const resolvedTargetSchema = isPg ? (targetSchema ?? 'public') : undefined;
    // Migration SQL executes on the target database, so every qualified name
    // uses the target-side schema.
    const migrationSchema = resolvedTargetSchema;

    const fetchSide = async (
      connectionId: string,
      database: string,
      schema: string | undefined
    ): Promise<{ tables: string[]; structures: Map<string, TableStructure> }> => {
      const [relations, structures] = await Promise.all([
        this.connectionService.withSql(
          connectionId,
          (opt) => client.listTables(opt, database, schema),
          { database }
        ),
        this.connectionService.withSql(
          connectionId,
          (opt) => client.listTableStructures(opt, database, schema),
          { database }
        )
      ]);
      // Views are excluded: their DDL/dependency ordering is out of diff scope.
      return {
        tables: relations.filter((relation) => relation.type === 'table').map((r) => r.name),
        structures
      };
    };

    const [source, target] = await Promise.all([
      fetchSide(sourceConnId, sourceDb, resolvedSourceSchema),
      fetchSide(targetConnId, targetDb, resolvedTargetSchema)
    ]);

    const sourceTableSet = new Set(source.tables);
    const targetTableSet = new Set(target.tables);

    const allTableNames = Array.from(new Set([...source.tables, ...target.tables])).sort();
    const tableDiffs: TableDiff[] = [];
    const allMigrationSql: string[] = [];

    for (const tableName of allTableNames) {
      const inSource = sourceTableSet.has(tableName);
      const inTarget = targetTableSet.has(tableName);

      if (inSource && !inTarget) {
        // Table exists in source but not in target -> CREATE TABLE on target.
        const srcStructure = source.structures.get(tableName) ?? emptyStructure();
        const createSql = await this.buildCreateSql(
          client,
          driver,
          sourceConnId,
          sourceDb,
          resolvedSourceSchema,
          migrationSchema,
          tableName,
          srcStructure
        );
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
        const dropSql = `DROP TABLE ${quoteQualifiedName(driver, tableName, migrationSchema)};`;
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
        // Table exists in both -> compare structures assembled from bulk metadata
        const srcStructure = source.structures.get(tableName) ?? emptyStructure();
        const tgtStructure = target.structures.get(tableName) ?? emptyStructure();

        const diff = this.diffTableStructure(
          driver,
          tableName,
          srcStructure,
          tgtStructure,
          migrationSchema
        );
        tableDiffs.push(diff);
        allMigrationSql.push(...diff.migrationSql);
      }
    }

    return {
      sourceDatabase: sourceDb,
      targetDatabase: targetDb,
      driver,
      sourceSchema: resolvedSourceSchema,
      targetSchema: resolvedTargetSchema,
      tables: tableDiffs,
      migrationSql: allMigrationSql.join('\n\n')
    };
  }

  /**
   * CREATE statement for a source-only table. PostgreSQL synthesizes the DDL
   * from the bulk structure (qualified with the target schema, where the
   * migration runs); MySQL fetches SHOW CREATE TABLE per added table.
   */
  private async buildCreateSql(
    client: DbClient,
    driver: 'postgresql' | 'mysql',
    sourceConnId: string,
    sourceDb: string,
    sourceSchema: string | undefined,
    migrationSchema: string | undefined,
    tableName: string,
    srcStructure: TableStructure
  ): Promise<string> {
    if (driver === 'postgresql') {
      try {
        return ddlWithTrailingSemicolon(
          buildPgCreateTableDdl({
            schema: migrationSchema ?? 'public',
            table: tableName,
            structure: srcStructure
          })
        );
      } catch {
        return `-- Create table ${tableName}`;
      }
    }
    const fetched = await this.connectionService.withSql(
      sourceConnId,
      (opt) => client.getTableStructure(opt, sourceDb, tableName, sourceSchema),
      { database: sourceDb }
    );
    return fetched.ddl ? ddlWithTrailingSemicolon(fetched.ddl) : `-- Create table ${tableName}`;
  }

  diffTableStructure(
    driver: 'postgresql' | 'mysql',
    tableName: string,
    source: TableStructure,
    target: TableStructure,
    schema?: string
  ): TableDiff {
    const columnDiffs: ColumnDiff[] = [];
    const indexDiffs: IndexDiff[] = [];
    const fkDiffs: ForeignKeyDiff[] = [];
    const migrationSql: string[] = [];

    const quotedTable = quoteQualifiedName(driver, tableName, schema);
    // Index names are schema-scoped objects in PostgreSQL, so DROP INDEX must
    // qualify them; MySQL drops indexes relative to the table instead.
    const quoteIndexName = (name: string): string =>
      driver === 'mysql' ? quoteIdentifier(driver, name) : quoteQualifiedName(driver, name, schema);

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
          migrationSql.push(`DROP INDEX ${quoteIndexName(tgtIdx.name)};`);
        }
      } else if (srcIdx && tgtIdx && !srcIdx.primary && !tgtIdx.primary) {
        // NUL-joined comparison keeps ['a','bc'] and ['ab','c'] distinct;
        // column order matters for index semantics.
        const columnsChanged = srcIdx.columns.join('\u0000') !== tgtIdx.columns.join('\u0000');
        const uniqueChanged = srcIdx.unique !== tgtIdx.unique;
        if (columnsChanged || uniqueChanged) {
          indexDiffs.push({
            name: srcIdx.name,
            type: 'modified',
            sourceColumns: srcIdx.columns,
            targetColumns: tgtIdx.columns,
            sourceUnique: srcIdx.unique,
            targetUnique: tgtIdx.unique
          });
          // Make the target look like the source: drop the target definition,
          // recreate with the source definition.
          if (driver === 'mysql') {
            migrationSql.push(
              `DROP INDEX ${quoteIdentifier(driver, tgtIdx.name)} ON ${quotedTable};`
            );
          } else {
            migrationSql.push(`DROP INDEX ${quoteIndexName(tgtIdx.name)};`);
          }
          const unique = srcIdx.unique ? 'UNIQUE ' : '';
          const cols = srcIdx.columns.map((c) => quoteIdentifier(driver, c)).join(', ');
          migrationSql.push(
            `CREATE ${unique}INDEX ${quoteIdentifier(driver, srcIdx.name)} ON ${quotedTable} (${cols});`
          );
        }
      }
    }

    // 3. Foreign key differences
    const srcFks = new Map(source.foreignKeys.map((fk) => [fk.name.toLowerCase(), fk]));
    const tgtFks = new Map(target.foreignKeys.map((fk) => [fk.name.toLowerCase(), fk]));
    const allFkNames = Array.from(new Set([...srcFks.keys(), ...tgtFks.keys()]));

    const addFkSql = (fk: TableStructure['foreignKeys'][number]): string => {
      const cols = fk.columns.map((c) => quoteIdentifier(driver, c)).join(', ');
      const refCols = fk.referencedColumns.map((c) => quoteIdentifier(driver, c)).join(', ');
      return `ALTER TABLE ${quotedTable} ADD CONSTRAINT ${quoteIdentifier(driver, fk.name)} FOREIGN KEY (${cols}) REFERENCES ${quoteIdentifier(driver, fk.referencedTable)} (${refCols});`;
    };
    const dropFkSql = (fk: TableStructure['foreignKeys'][number]): string =>
      driver === 'mysql'
        ? `ALTER TABLE ${quotedTable} DROP FOREIGN KEY ${quoteIdentifier(driver, fk.name)};`
        : `ALTER TABLE ${quotedTable} DROP CONSTRAINT ${quoteIdentifier(driver, fk.name)};`;

    for (const fkName of allFkNames) {
      const srcFk = srcFks.get(fkName);
      const tgtFk = tgtFks.get(fkName);

      if (srcFk && !tgtFk) {
        fkDiffs.push({
          name: srcFk.name,
          type: 'added',
          sourceColumns: srcFk.columns,
          sourceRefTable: srcFk.referencedTable
        });
        migrationSql.push(addFkSql(srcFk));
      } else if (!srcFk && tgtFk) {
        fkDiffs.push({
          name: tgtFk.name,
          type: 'removed',
          targetColumns: tgtFk.columns,
          targetRefTable: tgtFk.referencedTable
        });
        migrationSql.push(dropFkSql(tgtFk));
      } else if (srcFk && tgtFk) {
        const changed =
          srcFk.referencedTable !== tgtFk.referencedTable ||
          srcFk.columns.join(',') !== tgtFk.columns.join(',') ||
          srcFk.referencedColumns.join(',') !== tgtFk.referencedColumns.join(',');
        if (changed) {
          fkDiffs.push({
            name: srcFk.name,
            type: 'modified',
            sourceColumns: srcFk.columns,
            targetColumns: tgtFk.columns,
            sourceRefTable: srcFk.referencedTable,
            targetRefTable: tgtFk.referencedTable
          });
          migrationSql.push(dropFkSql(tgtFk));
          migrationSql.push(addFkSql(srcFk));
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
