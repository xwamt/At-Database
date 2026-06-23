import type { DbClient, DbConnectOptions } from './DbClient';
import mysql, { type Connection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import { ensureSelectLimit } from './queryGuard';
import type { QueryResult, TableStructure } from './types';

export class MysqlClient implements DbClient {
  async testConnection(options: DbConnectOptions): Promise<void> {
    const connection = await this.connect(options);
    try {
      await connection.query('SELECT 1');
    } finally {
      await connection.end();
    }
  }

  async executeQuery(options: DbConnectOptions, sql: string): Promise<QueryResult> {
    const normalizedSql = stripTrailingSemicolon(sql);
    const safeSql = ensureSelectLimit(sql);
    const connection = await this.connect(options);
    try {
      const totalCount = await this.tryGetTotalCount(connection, normalizedSql);
      const [rows, fields] = await connection.query(safeSql);
      const normalizedRows = Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
      const normalizedFields = Array.isArray(fields)
        ? fields.map((field) => ({
            name: String(field.name),
            dataType: String((field as { columnType?: unknown; type?: unknown }).columnType ?? field.type)
          }))
        : [];
      return {
        columns: normalizedFields,
        rows: normalizedRows,
        rowCount: normalizedRows.length,
        truncated: normalizedRows.length >= 1000,
        totalCount
      };
    } finally {
      await connection.end();
    }
  }

  async executeUpdate(
    options: DbConnectOptions,
    sql: string,
    params: unknown[]
  ): Promise<number> {
    const connection = await this.connect(options);
    try {
      const [result] = await connection.execute<ResultSetHeader>(sql, params as any[]);
      return result.affectedRows ?? 0;
    } finally {
      await connection.end();
    }
  }

  async listDatabases(options: DbConnectOptions): Promise<string[]> {
    const connection = await this.connect(options);
    try {
      const [rows] = await connection.query<RowDataPacket[]>('SHOW DATABASES');
      return rows.map((row) => String(row.Database));
    } finally {
      await connection.end();
    }
  }

  async listTables(options: DbConnectOptions, database: string): Promise<string[]> {
    const connection = await this.connect({
      ...options,
      config: { ...options.config, database }
    });
    try {
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = ?
           AND table_type = 'BASE TABLE'
         ORDER BY table_name`,
        [database]
      );
      return rows.map((row) => String(row.table_name));
    } finally {
      await connection.end();
    }
  }

  async listColumns(
    options: DbConnectOptions,
    database: string,
    table: string
  ): Promise<Array<{ name: string; dataType: string }>> {
    const connection = await this.connect({
      ...options,
      config: { ...options.config, database }
    });
    try {
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = ?
           AND table_name = ?
         ORDER BY ordinal_position`,
        [database, table]
      );
      return rows.map((row) => ({
        name: String(row.column_name),
        dataType: String(row.data_type)
      }));
    } finally {
      await connection.end();
    }
  }

  async getTableStructure(
    options: DbConnectOptions,
    database: string,
    table: string
  ): Promise<TableStructure> {
    const connection = await this.connect({
      ...options,
      config: { ...options.config, database }
    });
    try {
      const [columnRows, indexRows, foreignKeyRows] = await Promise.all([
        connection.query<RowDataPacket[]>(
          `SELECT column_name, data_type, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = ?
             AND table_name = ?
           ORDER BY ordinal_position`,
          [database, table]
        ),
        connection.query<RowDataPacket[]>(
          `SELECT index_name, non_unique, column_name
           FROM information_schema.statistics
           WHERE table_schema = ?
             AND table_name = ?
           ORDER BY index_name, seq_in_index`,
          [database, table]
        ),
        connection.query<RowDataPacket[]>(
          `SELECT constraint_name, column_name, referenced_table_name, referenced_column_name
           FROM information_schema.key_column_usage
           WHERE table_schema = ?
             AND table_name = ?
             AND referenced_table_name IS NOT NULL
           ORDER BY constraint_name, ordinal_position`,
          [database, table]
        )
      ]);

      return {
        columns: columnRows[0].map((row) => ({
          name: String(row.column_name),
          dataType: String(row.data_type),
          nullable: String(row.is_nullable).toUpperCase() === 'YES',
          defaultValue:
            row.column_default === null || row.column_default === undefined
              ? undefined
              : String(row.column_default)
        })),
        indexes: this.groupIndexes(indexRows[0]),
        foreignKeys: this.groupForeignKeys(foreignKeyRows[0])
      };
    } finally {
      await connection.end();
    }
  }

  private groupIndexes(rows: RowDataPacket[]): TableStructure['indexes'] {
    const grouped = new Map<string, { columns: string[]; unique: boolean }>();
    for (const row of rows) {
      const name = String(row.index_name);
      const current = grouped.get(name) ?? {
        columns: [],
        unique: Number(row.non_unique) === 0
      };
      current.columns.push(String(row.column_name));
      grouped.set(name, current);
    }
    return Array.from(grouped.entries()).map(([name, value]) => ({
      name,
      columns: value.columns,
      unique: value.unique
    }));
  }

  private groupForeignKeys(rows: RowDataPacket[]): TableStructure['foreignKeys'] {
    const grouped = new Map<
      string,
      { columns: string[]; referencedTable: string; referencedColumns: string[] }
    >();
    for (const row of rows) {
      const name = String(row.constraint_name);
      const current = grouped.get(name) ?? {
        columns: [],
        referencedTable: String(row.referenced_table_name),
        referencedColumns: []
      };
      current.columns.push(String(row.column_name));
      current.referencedColumns.push(String(row.referenced_column_name));
      grouped.set(name, current);
    }
    return Array.from(grouped.entries()).map(([name, value]) => ({
      name,
      columns: value.columns,
      referencedTable: value.referencedTable,
      referencedColumns: value.referencedColumns
    }));
  }

  private async connect(options: DbConnectOptions): Promise<Connection> {
    const { config, password, timeoutMs = 30_000 } = options;
    return mysql.createConnection({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.username,
      password: password ?? '',
      ssl: config.ssl ? {} : undefined,
      connectTimeout: timeoutMs
    });
  }

  private async tryGetTotalCount(
    connection: Connection,
    sql: string
  ): Promise<number | undefined> {
    if (!sql) {
      return undefined;
    }

    try {
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total_count FROM (${sql}) AS atdb_count`
      );
      return parseTotalCount(rows?.[0]?.total_count);
    } catch {
      return undefined;
    }
  }
}

function stripTrailingSemicolon(sql: string): string {
  return sql.trim().replace(/;+\s*$/g, '');
}

function parseTotalCount(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return Number(value);
  }
  return undefined;
}
