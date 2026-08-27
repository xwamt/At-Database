import type { ConnectionService } from '../ConnectionService';
import type { DbClient, SupportedDriver } from '../DbClient';
import type { QueryResult, TableStructure } from '../types';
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

interface SchemaMetadata {
  tables: string[];
  structures: Map<string, TableStructure>;
}

/**
 * Metadata rows per round-trip. The driver-level query guard may cap any
 * SELECT to 1000 rows, so pages are requested at exactly that size and a page
 * shorter than it proves the result set is exhausted.
 */
const METADATA_PAGE_SIZE = 1000;
/** Safety valve so a misbehaving driver can never loop the pager forever. */
const METADATA_ROW_LIMIT = 500000;

const MYSQL_COLUMNS_SQL = `SELECT table_name, column_name, data_type, is_nullable, column_default
 FROM information_schema.columns
 WHERE table_schema = ?
 ORDER BY table_name, ordinal_position`;

const MYSQL_INDEXES_SQL = `SELECT table_name, index_name, non_unique, column_name
 FROM information_schema.statistics
 WHERE table_schema = ?
 ORDER BY table_name, index_name, seq_in_index`;

const MYSQL_FOREIGN_KEYS_SQL = `SELECT table_name, constraint_name, column_name, referenced_table_name, referenced_column_name
 FROM information_schema.key_column_usage
 WHERE table_schema = ?
   AND referenced_table_name IS NOT NULL
 ORDER BY table_name, constraint_name, ordinal_position`;

const PG_COLUMNS_SQL = `SELECT table_name, column_name, data_type, is_nullable, column_default
 FROM information_schema.columns
 WHERE table_schema = 'public'
 ORDER BY table_name, ordinal_position`;

const PG_INDEXES_SQL = `SELECT t.relname AS table_name,
        i.relname AS index_name,
        ix.indisunique AS is_unique,
        ix.indisprimary AS is_primary,
        array_agg(a.attname ORDER BY ord.n) AS column_names
 FROM pg_class t
 JOIN pg_namespace ns ON ns.oid = t.relnamespace
 JOIN pg_index ix ON t.oid = ix.indrelid
 JOIN pg_class i ON i.oid = ix.indexrelid
 JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS ord(attnum, n) ON true
 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ord.attnum
 WHERE ns.nspname = 'public'
 GROUP BY t.relname, i.relname, ix.indisunique, ix.indisprimary
 ORDER BY t.relname, i.relname`;

const PG_FOREIGN_KEYS_SQL = `SELECT tc.table_name AS table_name,
        tc.constraint_name AS constraint_name,
        array_agg(kcu.column_name ORDER BY kcu.ordinal_position) AS columns,
        ccu.table_name AS referenced_table,
        array_agg(ccu.column_name ORDER BY kcu.ordinal_position) AS referenced_columns
 FROM information_schema.table_constraints tc
 JOIN information_schema.key_column_usage kcu
   ON tc.constraint_name = kcu.constraint_name
  AND tc.table_schema = kcu.table_schema
 JOIN information_schema.constraint_column_usage ccu
   ON ccu.constraint_name = tc.constraint_name
  AND ccu.table_schema = tc.table_schema
 WHERE tc.constraint_type = 'FOREIGN KEY'
   AND tc.table_schema = 'public'
 GROUP BY tc.table_name, tc.constraint_name, ccu.table_name
 ORDER BY tc.table_name, tc.constraint_name`;

/** Tolerant field reader: information_schema column labels vary in casing across drivers/versions. */
function readRowField(row: Record<string, unknown>, field: string): unknown {
  if (field in row) {
    return row[field];
  }
  const upper = field.toUpperCase();
  if (upper in row) {
    return row[upper];
  }
  const lower = field.toLowerCase();
  if (lower in row) {
    return row[lower];
  }
  return undefined;
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((entry) => String(entry)) : [];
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
   * Metadata is fetched in bulk (listTables + 3 information_schema queries per
   * side, both sides in parallel) instead of per-table getTableStructure
   * round-trips. Per-table getTableStructure is only used to obtain the DDL of
   * tables that exist solely in the source (CREATE TABLE statements).
   */
  async compareSchemas(
    sourceConnId: string,
    sourceDb: string,
    targetConnId: string,
    targetDb: string,
    driver: 'postgresql' | 'mysql'
  ): Promise<SchemaDiffResult> {
    const client = this.getClient(driver);

    const [source, target] = await Promise.all([
      this.fetchSchemaMetadata(sourceConnId, sourceDb, driver, client),
      this.fetchSchemaMetadata(targetConnId, targetDb, driver, client)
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
        // Table exists in source but not in target -> Generate CREATE TABLE on target.
        // DDL is only available via the per-table structure query, so fetch it on demand.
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
        // Table exists in both -> compare structures assembled from bulk metadata
        const srcStructure = source.structures.get(tableName) ?? emptyStructure();
        const tgtStructure = target.structures.get(tableName) ?? emptyStructure();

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

  /**
   * Pulls the full schema metadata for one side with a fixed number of
   * queries (listTables + columns + indexes + foreign keys) and groups the
   * rows into per-table structures in memory.
   */
  private async fetchSchemaMetadata(
    connectionId: string,
    database: string,
    driver: 'postgresql' | 'mysql',
    client: DbClient
  ): Promise<SchemaMetadata> {
    const runQuery = (sql: string, params?: unknown[]): Promise<Array<Record<string, unknown>>> =>
      this.fetchAllMetadataRows(connectionId, database, client, sql, params);

    const [tables, columnRows, indexRows, foreignKeyRows] = await Promise.all([
      this.connectionService.withSql(
        connectionId,
        (opt) => client.listTables(opt, database),
        { database }
      ),
      runQuery(driver === 'mysql' ? MYSQL_COLUMNS_SQL : PG_COLUMNS_SQL, driver === 'mysql' ? [database] : undefined),
      runQuery(driver === 'mysql' ? MYSQL_INDEXES_SQL : PG_INDEXES_SQL, driver === 'mysql' ? [database] : undefined),
      runQuery(
        driver === 'mysql' ? MYSQL_FOREIGN_KEYS_SQL : PG_FOREIGN_KEYS_SQL,
        driver === 'mysql' ? [database] : undefined
      )
    ]);

    const structures = new Map<string, TableStructure>();
    const ensure = (tableName: string): TableStructure => {
      let structure = structures.get(tableName);
      if (!structure) {
        structure = emptyStructure();
        structures.set(tableName, structure);
      }
      return structure;
    };

    for (const row of columnRows) {
      const tableName = String(readRowField(row, 'table_name') ?? '');
      if (!tableName) {
        continue;
      }
      const defaultValue = readRowField(row, 'column_default');
      ensure(tableName).columns.push({
        name: String(readRowField(row, 'column_name') ?? ''),
        dataType: String(readRowField(row, 'data_type') ?? ''),
        nullable: String(readRowField(row, 'is_nullable') ?? '').toUpperCase() === 'YES',
        defaultValue: defaultValue === null || defaultValue === undefined ? undefined : String(defaultValue)
      });
    }

    if (driver === 'mysql') {
      this.assembleMysqlIndexes(indexRows, ensure);
      this.assembleMysqlForeignKeys(foreignKeyRows, ensure);
    } else {
      this.assemblePgIndexes(indexRows, ensure);
      this.assemblePgForeignKeys(foreignKeyRows, ensure);
    }

    // Derive primary key columns from the PRIMARY/primary-flagged index rows.
    for (const structure of structures.values()) {
      const primaryIndex = structure.indexes.find((idx) => idx.primary);
      if (primaryIndex) {
        structure.primaryKeyColumns = [...primaryIndex.columns];
      }
    }

    return { tables, structures };
  }

  /**
   * Runs one metadata query in LIMIT/OFFSET pages. The page size matches the
   * driver-level guard cap (1000), so a full page means "possibly more rows"
   * and a shorter page proves exhaustion under both guard behaviors.
   */
  private async fetchAllMetadataRows(
    connectionId: string,
    database: string,
    client: DbClient,
    sql: string,
    params?: unknown[]
  ): Promise<Array<Record<string, unknown>>> {
    const rows: Array<Record<string, unknown>> = [];
    let offset = 0;
    while (offset < METADATA_ROW_LIMIT) {
      const pagedSql = `${sql}\n LIMIT ${METADATA_PAGE_SIZE} OFFSET ${offset}`;
      const page: QueryResult = await this.connectionService.withSql(
        connectionId,
        (opt) => client.executeQuery(opt, pagedSql, params),
        { database }
      );
      rows.push(...page.rows);
      if (page.rows.length < METADATA_PAGE_SIZE) {
        break;
      }
      offset += page.rows.length;
    }
    return rows;
  }

  /** MySQL statistics rows are one row per (index, column); group them. */
  private assembleMysqlIndexes(
    rows: Array<Record<string, unknown>>,
    ensure: (tableName: string) => TableStructure
  ): void {
    const grouped = new Map<string, { table: string; name: string; columns: string[]; unique: boolean }>();
    for (const row of rows) {
      const tableName = String(readRowField(row, 'table_name') ?? '');
      const indexName = String(readRowField(row, 'index_name') ?? '');
      if (!tableName || !indexName) {
        continue;
      }
      const key = `${tableName}\u0000${indexName}`;
      const current = grouped.get(key) ?? {
        table: tableName,
        name: indexName,
        columns: [],
        unique: Number(readRowField(row, 'non_unique')) === 0
      };
      current.columns.push(String(readRowField(row, 'column_name') ?? ''));
      grouped.set(key, current);
    }
    for (const entry of grouped.values()) {
      ensure(entry.table).indexes.push({
        name: entry.name,
        columns: entry.columns,
        unique: entry.unique,
        primary: entry.name === 'PRIMARY'
      });
    }
  }

  /** MySQL key_column_usage rows are one row per (constraint, column); group them. */
  private assembleMysqlForeignKeys(
    rows: Array<Record<string, unknown>>,
    ensure: (tableName: string) => TableStructure
  ): void {
    const grouped = new Map<
      string,
      { table: string; name: string; columns: string[]; referencedTable: string; referencedColumns: string[] }
    >();
    for (const row of rows) {
      const tableName = String(readRowField(row, 'table_name') ?? '');
      const constraintName = String(readRowField(row, 'constraint_name') ?? '');
      if (!tableName || !constraintName) {
        continue;
      }
      const key = `${tableName}\u0000${constraintName}`;
      const current = grouped.get(key) ?? {
        table: tableName,
        name: constraintName,
        columns: [],
        referencedTable: String(readRowField(row, 'referenced_table_name') ?? ''),
        referencedColumns: []
      };
      current.columns.push(String(readRowField(row, 'column_name') ?? ''));
      current.referencedColumns.push(String(readRowField(row, 'referenced_column_name') ?? ''));
      grouped.set(key, current);
    }
    for (const entry of grouped.values()) {
      ensure(entry.table).foreignKeys.push({
        name: entry.name,
        columns: entry.columns,
        referencedTable: entry.referencedTable,
        referencedColumns: entry.referencedColumns
      });
    }
  }

  /** PostgreSQL index rows come pre-aggregated (one row per index with a column array). */
  private assemblePgIndexes(
    rows: Array<Record<string, unknown>>,
    ensure: (tableName: string) => TableStructure
  ): void {
    for (const row of rows) {
      const tableName = String(readRowField(row, 'table_name') ?? '');
      const indexName = String(readRowField(row, 'index_name') ?? '');
      if (!tableName || !indexName) {
        continue;
      }
      ensure(tableName).indexes.push({
        name: indexName,
        columns: toStringArray(readRowField(row, 'column_names')),
        unique: Boolean(readRowField(row, 'is_unique')),
        primary: Boolean(readRowField(row, 'is_primary'))
      });
    }
  }

  /** PostgreSQL FK rows come pre-aggregated (one row per constraint with column arrays). */
  private assemblePgForeignKeys(
    rows: Array<Record<string, unknown>>,
    ensure: (tableName: string) => TableStructure
  ): void {
    for (const row of rows) {
      const tableName = String(readRowField(row, 'table_name') ?? '');
      const constraintName = String(readRowField(row, 'constraint_name') ?? '');
      if (!tableName || !constraintName) {
        continue;
      }
      ensure(tableName).foreignKeys.push({
        name: constraintName,
        columns: toStringArray(readRowField(row, 'columns')),
        referencedTable: String(readRowField(row, 'referenced_table') ?? ''),
        referencedColumns: toStringArray(readRowField(row, 'referenced_columns'))
      });
    }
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
