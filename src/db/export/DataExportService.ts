import { createWriteStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import type { Writable } from 'node:stream';
import type { DbClient, DbConnectOptions, SupportedDriver } from '../DbClient';
import type { ConnectionService } from '../ConnectionService';
import type { ColumnMeta } from '../types';
import { ddlWithTrailingSemicolon } from '../pgDdl';
import { parseTotalCount } from '../sqlPagination';
import { quoteIdentifier, quoteQualifiedName } from '../sqlIdentifiers';
import { columnName, escapeCsvCell, rowsToCsv, rowToCsvLine } from './csv';

export interface SqlDumpOptions {
  includeDdl?: boolean;
  includeData?: boolean;
  batchSize?: number;
}

export interface ExportProgressHooks {
  onRows?(written: number): void;
  isCancelled?(): boolean;
}

export interface ExportFileOptions {
  maxRows?: number;
  pageSize?: number;
  schema?: string;
}

export interface ExportFileResult {
  rowCount: number;
  /** True when the export stopped at the maxRows cap before the table ended. */
  truncated: boolean;
  cancelled: boolean;
  /** Total row count reported by COUNT(*); undefined when COUNT failed. */
  totalRows?: number;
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

/** UTF-8 BOM so Excel opens exported CSV files with the right encoding. */
const CSV_BOM = '\uFEFF';

function yieldEventLoop(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

async function writeToStream(stream: Writable, chunk: string): Promise<void> {
  if (!stream.write(chunk)) {
    await once(stream, 'drain');
  }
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
    return rowsToCsv(columns, rows);
  }

  /**
   * Exports an entire table to a CSV string in memory.
   *
   * Small-data path kept for existing callers; the export commands use the
   * streaming {@link exportTableToCsvFile} instead. Rows are fetched in pages
   * of {@link EXPORT_PAGE_SIZE} (up to {@link EXPORT_MAX_ROWS} total) and the
   * event loop is yielded between pages so a large export cannot starve the
   * extension host.
   */
  async exportTableToCsv(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string,
    schema?: string
  ): Promise<string> {
    const client = this.getClient(driver);
    const quotedTable = quoteQualifiedName(driver, table, schema);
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
            lines.push(colNames.map(escapeCsvCell).join(','));
          }

          for (const row of dataResult.rows) {
            lines.push(rowToCsvLine(colNames, row));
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
   * Streams an entire table into a CSV file.
   *
   * The file is written page by page (write-stream with backpressure), so the
   * full table never lives in memory. Progress is reported through
   * `hooks.onRows` after each page; when `hooks.isCancelled` turns true the
   * stream is closed and the partial file deleted.
   *
   * Pagination runs without ORDER BY, so concurrent writers can cause
   * duplicated/missing rows on huge tables; a cursor-based export can improve
   * this later.
   */
  async exportTableToCsvFile(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string,
    filePath: string,
    options: ExportFileOptions = {},
    hooks: ExportProgressHooks = {}
  ): Promise<ExportFileResult> {
    return this.exportToFile(connectionId, driver, database, table, filePath, options, hooks, {
      writeHead: async (stream, columns) => {
        await writeToStream(
          stream,
          `${CSV_BOM}${columns.map(escapeCsvCell).join(',')}\n`
        );
      },
      writePage: async (stream, columns, rows) => {
        let chunk = '';
        for (const row of rows) {
          chunk += `${rowToCsvLine(columns, row)}\n`;
        }
        await writeToStream(stream, chunk);
      }
    });
  }

  /**
   * Streams a SQL dump (optional DDL header + batch INSERTs) into a file.
   * Same paging/progress/cancellation semantics as {@link exportTableToCsvFile}.
   */
  async exportTableToSqlDumpFile(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string,
    filePath: string,
    options: ExportFileOptions & SqlDumpOptions = {},
    hooks: ExportProgressHooks = {}
  ): Promise<ExportFileResult> {
    const { includeDdl = true, batchSize = 100, schema } = options;
    const client = this.getClient(driver);
    const quotedTable = quoteQualifiedName(driver, table, schema);
    const displayName = schema ? `${schema}.${table}` : table;
    let wroteDataHeader = false;

    return this.exportToFile(connectionId, driver, database, table, filePath, options, hooks, {
      writeHead: async (stream, _columns, connectOptions) => {
        if (!includeDdl) {
          return;
        }
        const structure = await client.getTableStructure(connectOptions, database, table, schema);
        if (structure.ddl) {
          await writeToStream(
            stream,
            `-- Table structure for ${displayName}\n${ddlWithTrailingSemicolon(structure.ddl)}\n\n`
          );
        }
      },
      writePage: async (stream, columns, rows) => {
        if (rows.length === 0) {
          return;
        }
        if (!wroteDataHeader) {
          wroteDataHeader = true;
          await writeToStream(stream, `-- Dumping data for ${displayName}\n\n`);
        }
        const colsHeader = columns.map((col) => quoteIdentifier(driver, col)).join(', ');
        for (let i = 0; i < rows.length; i += batchSize) {
          const chunk = rows.slice(i, i + batchSize);
          const valueRows = chunk.map((row) => {
            const cells = columns.map((col) => this.formatSqlLiteral(row[col], driver));
            return `(${cells.join(', ')})`;
          });
          await writeToStream(
            stream,
            `INSERT INTO ${quotedTable} (${colsHeader}) VALUES\n  ${valueRows.join(',\n  ')};\n\n`
          );
        }
      }
    });
  }

  /**
   * Shared streaming loop: COUNT(*) for the progress denominator and the
   * truncation verdict, then LIMIT/OFFSET pages piped through the sink.
   */
  private async exportToFile(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string,
    filePath: string,
    options: ExportFileOptions,
    hooks: ExportProgressHooks,
    sink: {
      writeHead(stream: Writable, columns: string[], connectOptions: DbConnectOptions): Promise<void>;
      writePage(stream: Writable, columns: string[], rows: Array<Record<string, unknown>>): Promise<void>;
    }
  ): Promise<ExportFileResult> {
    const client = this.getClient(driver);
    const quotedTable = quoteQualifiedName(driver, table, options.schema);
    const maxRows = options.maxRows ?? EXPORT_MAX_ROWS;
    const pageSizeOption = options.pageSize ?? EXPORT_PAGE_SIZE;

    const stream = createWriteStream(filePath, { encoding: 'utf8' });
    let cancelled = false;
    let rowCount = 0;
    let totalRows: number | undefined;
    let sawFullFinalPage = false;

    try {
      await this.connectionService.withSql(
        connectionId,
        async (connectOptions) => {
          totalRows = await this.tryCountRows(client, connectOptions, quotedTable);

          let wroteHead = false;
          while (rowCount < maxRows) {
            if (hooks.isCancelled?.()) {
              cancelled = true;
              return;
            }
            const pageSize = Math.min(pageSizeOption, maxRows - rowCount);
            const dataResult = await client.executeQuery(
              connectOptions,
              `SELECT * FROM ${quotedTable} LIMIT ${pageSize} OFFSET ${rowCount}`
            );
            const columns = (dataResult.columns as Array<string | ColumnMeta>).map(columnName);

            if (!wroteHead) {
              wroteHead = true;
              await sink.writeHead(stream, columns, connectOptions);
            }

            await sink.writePage(stream, columns, dataResult.rows);
            rowCount += dataResult.rows.length;
            hooks.onRows?.(rowCount);

            if (dataResult.rows.length < Math.min(pageSize, GUARD_PAGE_FLOOR)) {
              return;
            }
            sawFullFinalPage = rowCount >= maxRows;
            await yieldEventLoop();
          }
        },
        { database }
      );
    } catch (error) {
      stream.destroy();
      // Wait for the fd to actually close (the stream may not even have opened
      // the file yet); otherwise unlink can race the file creation and leave an
      // empty file behind.
      await new Promise<void>((resolve) => {
        if (stream.closed) {
          resolve();
          return;
        }
        stream.once('close', () => resolve());
      });
      await unlink(filePath).catch(() => undefined);
      throw error;
    }

    stream.end();
    await finished(stream);

    if (cancelled) {
      await unlink(filePath).catch(() => undefined);
      return { rowCount, truncated: false, cancelled: true, totalRows };
    }

    const truncated =
      totalRows !== undefined ? totalRows > maxRows : rowCount >= maxRows && sawFullFinalPage;
    return { rowCount, truncated, cancelled: false, totalRows };
  }

  private async tryCountRows(
    client: DbClient,
    connectOptions: DbConnectOptions,
    quotedTable: string
  ): Promise<number | undefined> {
    try {
      const countResult = await client.executeQuery(
        connectOptions,
        `SELECT COUNT(*) AS total_count FROM ${quotedTable}`
      );
      const row = countResult.rows?.[0];
      if (!row) {
        return undefined;
      }
      return parseTotalCount(
        row.total_count ?? row.TOTAL_COUNT ?? Object.values(row)[0]
      );
    } catch {
      return undefined;
    }
  }

  /**
   * Generates a SQL Dump (DDL + Batch INSERTs) for a specific table as one
   * in-memory string. Small-data path kept for existing callers; the export
   * command streams via {@link exportTableToSqlDumpFile}.
   */
  async exportTableToSqlDump(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string,
    options: SqlDumpOptions = {},
    schema?: string
  ): Promise<string> {
    const { includeDdl = true, includeData = true, batchSize = 100 } = options;
    const client = this.getClient(driver);
    const sqlChunks: string[] = [];
    const displayName = schema ? `${schema}.${table}` : table;

    await this.connectionService.withSql(
      connectionId,
      async (connectOptions) => {
        // 1. Include DDL if requested
        if (includeDdl) {
          const structure = await client.getTableStructure(connectOptions, database, table, schema);
          if (structure.ddl) {
            // The DDL may already be a multi-statement block with its own
            // semicolons; normalize instead of blindly appending one.
            sqlChunks.push(
              `-- Table structure for ${displayName}\n${ddlWithTrailingSemicolon(structure.ddl)}\n`
            );
          }
        }

        // 2. Include Data if requested
        if (includeData) {
          const quotedTable = quoteQualifiedName(driver, table, schema);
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
