import type { DbClient, SupportedDriver } from '../DbClient';
import type { ConnectionService } from '../ConnectionService';
import { placeholder, quoteIdentifier, quoteQualifiedName } from '../sqlIdentifiers';

export interface ImportResult {
  totalRows: number;
  importedRows: number;
  /** True when the caller's isCancelled hook stopped the import early. */
  cancelled: boolean;
  /** `row` is the 1-based line number in the CSV file (line 1 is the header). */
  errors: Array<{ row: number; error: string }>;
}

export interface ImportProgressHooks {
  onBatch?(done: number, total: number): void;
  isCancelled?(): boolean;
}

export interface ImportCsvOptions {
  /**
   * CSV cannot distinguish `''` from NULL; by default empty cells import as
   * NULL. Set to false to import them as empty strings instead.
   */
  emptyStringAsNull?: boolean;
  /** Target schema for schema-qualified inserts (PostgreSQL only). */
  schema?: string;
}

export class DataImportService {
  constructor(
    private connectionService: ConnectionService,
    private getClient: (driver: SupportedDriver) => DbClient
  ) {}

  /**
   * Parses CSV string into headers and rows.
   */
  parseCsv(content: string): { headers: string[]; rows: string[][] } {
    const lines: string[][] = [];
    let currentRow: string[] = [];
    let currentField = '';
    let insideQuotes = false;

    let i = 0;
    while (i < content.length) {
      const char = content[i];
      const nextChar = content[i + 1];

      if (char === '"') {
        if (insideQuotes && nextChar === '"') {
          currentField += '"';
          i += 2;
          continue;
        }
        insideQuotes = !insideQuotes;
        i++;
        continue;
      }

      if (char === ',' && !insideQuotes) {
        currentRow.push(currentField);
        currentField = '';
        i++;
        continue;
      }

      if ((char === '\r' || char === '\n') && !insideQuotes) {
        currentRow.push(currentField);
        currentField = '';
        if (currentRow.length > 0 && currentRow.some((field) => field.trim() !== '')) {
          lines.push(currentRow);
        }
        currentRow = [];
        if (char === '\r' && nextChar === '\n') {
          i += 2;
        } else {
          i++;
        }
        continue;
      }

      currentField += char;
      i++;
    }

    if (currentField !== '' || currentRow.length > 0) {
      currentRow.push(currentField);
      if (currentRow.some((field) => field.trim() !== '')) {
        lines.push(currentRow);
      }
    }

    if (lines.length === 0) {
      return { headers: [], rows: [] };
    }

    const headers = lines[0]!.map((h) => h.trim());
    const rows = lines.slice(1);
    return { headers, rows };
  }

  /**
   * Imports CSV content into a target SQL table with parameterized batch
   * INSERTs -- the driver binds every cell value, so quotes, backslashes and
   * NUL bytes survive untouched on both PostgreSQL and MySQL.
   *
   * Each batch is inserted with `executeUpdate` (no result-set/COUNT
   * round-trip); failing batches are recorded in `errors` while later batches
   * continue. `hooks.isCancelled` is checked before every batch and
   * `hooks.onBatch(done, total)` fires after every batch. The insert loop
   * yields the event loop roughly every 5000 rows.
   */
  async importCsv(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string,
    csvContent: string,
    batchSize = 500,
    hooks: ImportProgressHooks = {},
    options: ImportCsvOptions = {}
  ): Promise<ImportResult> {
    const { emptyStringAsNull = true } = options;
    const { headers, rows } = this.parseCsv(csvContent);
    if (headers.length === 0 || rows.length === 0) {
      return { totalRows: 0, importedRows: 0, cancelled: false, errors: [] };
    }

    const client = this.getClient(driver);
    const quotedTable = quoteQualifiedName(driver, table, options.schema);
    const quotedCols = headers.map((col) => quoteIdentifier(driver, col)).join(', ');

    const result: ImportResult = {
      totalRows: rows.length,
      importedRows: 0,
      cancelled: false,
      errors: []
    };

    await this.connectionService.withSql(connectionId, async (connectOptions) => {
      let rowsSinceYield = 0;
      for (let i = 0; i < rows.length; i += batchSize) {
        if (hooks.isCancelled?.()) {
          result.cancelled = true;
          break;
        }

        const chunk = rows.slice(i, i + batchSize);
        const params: unknown[] = [];
        const valueClauses = chunk.map((row) => {
          const marks = headers.map((_, colIdx) => {
            const rawVal = row[colIdx];
            const isEmpty = rawVal === undefined || rawVal === '';
            params.push(isEmpty && emptyStringAsNull ? null : rawVal ?? '');
            return placeholder(driver, params.length);
          });
          return `(${marks.join(', ')})`;
        });

        const sql = `INSERT INTO ${quotedTable} (${quotedCols}) VALUES\n  ${valueClauses.join(',\n  ')}`;

        try {
          await client.executeUpdate(connectOptions, sql, params);
          result.importedRows += chunk.length;
        } catch (err) {
          result.errors.push({
            // +2: convert the 0-based data-row index into the 1-based file
            // line number, accounting for the header line.
            row: i + 2,
            error: err instanceof Error ? err.message : String(err)
          });
        }

        hooks.onBatch?.(result.importedRows, result.totalRows);

        rowsSinceYield += chunk.length;
        if (rowsSinceYield >= 5000) {
          rowsSinceYield = 0;
          await new Promise((r) => setImmediate(r));
        }
      }
    }, { database });

    return result;
  }
}
