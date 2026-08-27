import type { DbClient, SupportedDriver } from '../DbClient';
import type { ConnectionService } from '../ConnectionService';
import type { ColumnMeta } from '../types';
import { quoteIdentifier } from '../sqlIdentifiers';

export interface SqlDumpOptions {
  includeDdl?: boolean;
  includeData?: boolean;
  batchSize?: number;
}

/** Rows requested per round-trip; keeps memory and per-query latency bounded. */
const EXPORT_PAGE_SIZE = 5000;
/** Hard cap on the total number of exported rows. */
const EXPORT_MAX_ROWS = 50000;
/**
 * The driver-level query guard may cap any SELECT to 1000 rows regardless of
 * the requested page size, so only a page shorter than this floor proves the
 * table is exhausted.
 */
const GUARD_PAGE_FLOOR = 1000;

function columnName(column: string | ColumnMeta): string {
  return typeof column === 'string' ? column : column.name;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((r) => setImmediate(r));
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
    const colNames = columns.map(columnName);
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
   *
   * Rows are fetched in pages of {@link EXPORT_PAGE_SIZE} (up to
   * {@link EXPORT_MAX_ROWS} total) and the event loop is yielded between
   * pages so a large export cannot starve the extension host.
   */
  async exportTableToCsv(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string
  ): Promise<string> {
    const client = this.getClient(driver);
    const quotedTable = quoteIdentifier(driver, table);
    const lines: string[] = [];

    await this.connectionService.withSql(
      connectionId,
      async (connectOptions) => {
        let offset = 0;
        let colNames: string[] | undefined;

        while (offset < EXPORT_MAX_ROWS) {
          const pageSize = Math.min(EXPORT_PAGE_SIZE, EXPORT_MAX_ROWS - offset);
          const dataResult = await client.executeQuery(
            connectOptions,
            `SELECT * FROM ${quotedTable} LIMIT ${pageSize} OFFSET ${offset}`
          );

          if (!colNames) {
            colNames = (dataResult.columns as Array<string | ColumnMeta>).map(columnName);
            lines.push(colNames.map(this.escapeCsvCell).join(','));
          }

          for (const row of dataResult.rows) {
            lines.push(colNames.map((col) => this.escapeCsvCell(row[col])).join(','));
          }

          offset += dataResult.rows.length;
          if (dataResult.rows.length < Math.min(pageSize, GUARD_PAGE_FLOOR)) {
            break;
          }
          await yieldEventLoop();
        }
      },
      { database }
    );

    return lines.join('\n');
  }

  /**
   * Generates a SQL Dump (DDL + Batch INSERTs) for a specific table.
   *
   * Data rows are fetched in pages of {@link EXPORT_PAGE_SIZE} (up to
   * {@link EXPORT_MAX_ROWS} total) with an event-loop yield between pages.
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
          let offset = 0;
          let colNames: string[] | undefined;
          let colsHeader = '';

          while (offset < EXPORT_MAX_ROWS) {
            const pageSize = Math.min(EXPORT_PAGE_SIZE, EXPORT_MAX_ROWS - offset);
            const dataResult = await client.executeQuery(
              connectOptions,
              `SELECT * FROM ${quotedTable} LIMIT ${pageSize} OFFSET ${offset}`
            );

            if (dataResult.rows.length > 0) {
              if (!colNames) {
                colNames = (dataResult.columns as Array<string | ColumnMeta>).map(columnName);
                colsHeader = colNames.map((col) => quoteIdentifier(driver, col)).join(', ');
                sqlChunks.push(`-- Dumping data for ${table}\n`);
              }
              const names = colNames;

              for (let i = 0; i < dataResult.rows.length; i += batchSize) {
                const chunk = dataResult.rows.slice(i, i + batchSize);
                const valueRows = chunk.map((row) => {
                  const cells = names.map((col) => this.formatSqlLiteral(row[col], driver));
                  return `(${cells.join(', ')})`;
                });

                sqlChunks.push(
                  `INSERT INTO ${quotedTable} (${colsHeader}) VALUES\n  ${valueRows.join(',\n  ')};\n`
                );
              }
            }

            offset += dataResult.rows.length;
            if (dataResult.rows.length < Math.min(pageSize, GUARD_PAGE_FLOOR)) {
              break;
            }
            await yieldEventLoop();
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
    if (Buffer.isBuffer(value)) {
      return `[BLOB ${value.length} bytes]`;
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

  private formatSqlLiteral(value: unknown, driver: 'postgresql' | 'mysql'): string {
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
    if (Buffer.isBuffer(value)) {
      const hex = value.toString('hex');
      return driver === 'mysql' ? `X'${hex}'` : `'\\x${hex}'`;
    }
    if (typeof value === 'object') {
      const json = JSON.stringify(value).replace(/'/g, "''");
      return `'${json}'`;
    }

    const str = String(value).replace(/'/g, "''");
    return `'${str}'`;
  }
}
