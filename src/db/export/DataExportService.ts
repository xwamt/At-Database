import type { DbClient, SupportedDriver } from '../DbClient';
import type { ConnectionService } from '../ConnectionService';
import type { ColumnMeta } from '../types';
import { quoteIdentifier } from '../sqlIdentifiers';

export interface SqlDumpOptions {
  includeDdl?: boolean;
  includeData?: boolean;
  batchSize?: number;
}

export class DataExportService {
  constructor(
    private connectionService: ConnectionService,
    private getClient: (driver: SupportedDriver) => DbClient
  ) {}

  /**
   * Converts an array of rows with column headers to CSV format compliant with RFC 4180.
   */
  exportToCsv(columns: Array<string | ColumnMeta>, rows: Array<Record<string, unknown>>): string {
    const colNames = columns.map((c) => (typeof c === 'string' ? c : c.name));
    const lines: string[] = [];
    // Header
    lines.push(colNames.map(this.escapeCsvCell).join(','));

    // Rows
    for (const row of rows) {
      const line = colNames.map((col) => this.escapeCsvCell(row[col])).join(',');
      lines.push(line);
    }

    return lines.join('\n');
  }

  /**
   * Exports an entire table to CSV string directly.
   */
  async exportTableToCsv(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string
  ): Promise<string> {
    const client = this.getClient(driver);
    const quotedTable = quoteIdentifier(driver, table);
    const dataResult = await this.connectionService.withSql(
      connectionId,
      (connectOptions) => client.executeQuery(connectOptions, `SELECT * FROM ${quotedTable} LIMIT 50000`),
      { database }
    );
    return this.exportToCsv(dataResult.columns, dataResult.rows);
  }

  /**
   * Generates a SQL Dump (DDL + Batch INSERTs) for a specific table.
   */
  async exportTableToSqlDump(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string,
    options: SqlDumpOptions = {}
  ): Promise<string> {
    const { includeDdl = true, includeData = true, batchSize = 100 } = options;
    const client = this.getClient(driver);
    const sqlChunks: string[] = [];

    await this.connectionService.withSql(
      connectionId,
      async (connectOptions) => {
        // 1. Include DDL if requested
        if (includeDdl) {
          const structure = await client.getTableStructure(connectOptions, database, table);
          if (structure.ddl) {
            sqlChunks.push(`-- Table structure for ${table}\n${structure.ddl};\n`);
          }
        }

        // 2. Include Data if requested
        if (includeData) {
          const quotedTable = quoteIdentifier(driver, table);
          const dataResult = await client.executeQuery(
            connectOptions,
            `SELECT * FROM ${quotedTable} LIMIT 50000`
          );

        if (dataResult.rows.length > 0) {
          sqlChunks.push(`-- Dumping data for ${table}\n`);
          const colNames = dataResult.columns.map((c: any) => (typeof c === 'string' ? c : c.name));
          const quotedColumns = colNames.map((col: string) => quoteIdentifier(driver, col));
          const colsHeader = quotedColumns.join(', ');

          for (let i = 0; i < dataResult.rows.length; i += batchSize) {
            const chunk = dataResult.rows.slice(i, i + batchSize);
            const valueRows = chunk.map((row) => {
              const cells = colNames.map((col) => this.formatSqlLiteral(row[col]));
              return `(${cells.join(', ')})`;
            });

            sqlChunks.push(`INSERT INTO ${quotedTable} (${colsHeader}) VALUES\n  ${valueRows.join(',\n  ')};\n`);
          }
        }
      }
    },
    { database }
  );

    return sqlChunks.join('\n');
  }

  private escapeCsvCell(value: unknown): string {
    if (value === null || value === undefined) {
      return '';
    }
    if (typeof value === 'boolean') {
      return value ? 'true' : 'false';
    }
    if (typeof value === 'number') {
      return String(value);
    }
    if (typeof value === 'object') {
      const json = JSON.stringify(value);
      return `"${json.replace(/"/g, '""')}"`;
    }

    const str = String(value);
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  private formatSqlLiteral(value: unknown): string {
    if (value === null || value === undefined) {
      return 'NULL';
    }
    if (typeof value === 'number') {
      return Number.isFinite(value) ? String(value) : 'NULL';
    }
    if (typeof value === 'boolean') {
      return value ? 'TRUE' : 'FALSE';
    }
    if (value instanceof Date) {
      return `'${value.toISOString()}'`;
    }
    if (typeof value === 'object') {
      const json = JSON.stringify(value).replace(/'/g, "''");
      return `'${json}'`;
    }

    const str = String(value).replace(/'/g, "''");
    return `'${str}'`;
  }
}
