import type { DbClient, SupportedDriver } from '../DbClient';
import type { ConnectionService } from '../ConnectionService';
import { quoteIdentifier } from '../sqlIdentifiers';

export interface ImportResult {
  totalRows: number;
  importedRows: number;
  errors: Array<{ row: number; error: string }>;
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
   * Imports CSV content into a target SQL table.
   *
   * Each batch is inserted with `executeUpdate` (no result-set/COUNT
   * round-trip); failing batches are recorded in `errors` while later batches
   * continue. The insert loop yields the event loop roughly every 5000 rows.
   */
  async importCsv(
    connectionId: string,
    driver: 'postgresql' | 'mysql',
    database: string,
    table: string,
    csvContent: string,
    batchSize = 500
  ): Promise<ImportResult> {
    const { headers, rows } = this.parseCsv(csvContent);
    if (headers.length === 0 || rows.length === 0) {
      return { totalRows: 0, importedRows: 0, errors: [] };
    }

    const client = this.getClient(driver);
    const quotedTable = quoteIdentifier(driver, table);
    const quotedCols = headers.map((col) => quoteIdentifier(driver, col)).join(', ');

    const result: ImportResult = {
      totalRows: rows.length,
      importedRows: 0,
      errors: []
    };

    await this.connectionService.withSql(connectionId, async (connectOptions) => {
      let rowsSinceYield = 0;
      for (let i = 0; i < rows.length; i += batchSize) {
        const chunk = rows.slice(i, i + batchSize);
        const valueClauses = chunk.map((row) => {
          const cells = headers.map((_, colIdx) => {
            const rawVal = row[colIdx];
            if (rawVal === undefined || rawVal === '') {
              return 'NULL';
            }
            const escaped = rawVal.replace(/'/g, "''");
            return `'${escaped}'`;
          });
          return `(${cells.join(', ')})`;
        });

        const sql = `INSERT INTO ${quotedTable} (${quotedCols}) VALUES\n  ${valueClauses.join(',\n  ')};`;

        try {
          await client.executeUpdate(connectOptions, sql, []);
          result.importedRows += chunk.length;
        } catch (err) {
          result.errors.push({
            row: i + 1,
            error: err instanceof Error ? err.message : String(err)
          });
        }

        rowsSinceYield += chunk.length;
        if (rowsSinceYield >= 5000) {
          rowsSinceYield = 0;
          await new Promise((r) => setImmediate(r));
        }
      }
    },
    { database }
  );

  return result;
}
}
