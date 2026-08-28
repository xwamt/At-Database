import { describe, expect, it } from 'vitest';
import { escapeCsvCell, rowsToCsv, rowsToJson, rowToCsvLine } from '../../src/db/export/csv';

describe('escapeCsvCell', () => {
  it('quotes commas, quotes and newlines per RFC 4180', () => {
    expect(escapeCsvCell('plain')).toBe('plain');
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"');
  });

  it('renders null/undefined as empty and booleans/numbers as literals', () => {
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
    expect(escapeCsvCell(true)).toBe('true');
    expect(escapeCsvCell(3.5)).toBe('3.5');
  });

  it('serializes objects as quoted JSON and Buffers as BLOB placeholders', () => {
    expect(escapeCsvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(escapeCsvCell(Buffer.from([1, 2, 3]))).toBe('[BLOB 3 bytes]');
  });
});

describe('rowToCsvLine / rowsToCsv', () => {
  it('serializes rows in column order with a header line', () => {
    const csv = rowsToCsv(
      ['id', 'name'],
      [
        { id: 1, name: 'Alice' },
        { id: 2, name: 'B,ob' }
      ]
    );

    expect(csv.split('\n')).toEqual(['id,name', '1,Alice', '2,"B,ob"']);
  });

  it('accepts ColumnMeta objects as columns', () => {
    const csv = rowsToCsv(
      [{ name: 'id', dataType: 'int4' }],
      [{ id: 7 }]
    );

    expect(csv).toBe('id\n7');
  });

  it('builds a line without trailing newline', () => {
    expect(rowToCsvLine(['a', 'b'], { a: null, b: 'x' })).toBe(',x');
  });
});

describe('rowsToJson', () => {
  it('serializes bigint as string and Date as ISO string', () => {
    const json = rowsToJson([
      { id: 9007199254740993n, created: new Date('2026-01-02T03:04:05.000Z'), note: null }
    ]);
    const parsed = JSON.parse(json) as Array<Record<string, unknown>>;

    expect(parsed[0]).toEqual({
      id: '9007199254740993',
      created: '2026-01-02T03:04:05.000Z',
      note: null
    });
  });

  it('pretty-prints and stays parseable', () => {
    const json = rowsToJson([{ a: 1 }]);

    expect(json).toContain('\n');
    expect(JSON.parse(json)).toEqual([{ a: 1 }]);
  });
});
