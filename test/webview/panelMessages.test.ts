import { describe, expect, it } from 'vitest';
import {
  escapeAttr,
  parseExportResults,
  parseFilter,
  parseGridChanges,
  parsePaginationOptions,
  parsePkPayload,
  parseRequestId,
  parseSort
} from '../../src/webview/panelMessages';

describe('parseRequestId', () => {
  it('accepts non-empty strings and rejects everything else', () => {
    expect(parseRequestId('abc')).toBe('abc');
    expect(parseRequestId('')).toBeUndefined();
    expect(parseRequestId(42)).toBeUndefined();
    expect(parseRequestId(undefined)).toBeUndefined();
  });
});

describe('escapeAttr', () => {
  it('escapes the four HTML attribute metacharacters', () => {
    expect(escapeAttr('a & "b" <c>')).toBe('a &amp; &quot;b&quot; &lt;c&gt;');
  });
});

describe('parseSort', () => {
  it('rejects invalid sort directions', () => {
    expect(parseSort({ column: 'id', dir: 'sideways' })).toBeUndefined();
    expect(parseSort({ column: 'id', dir: 'ASC' })).toBeUndefined();
  });

  it('rejects non-string columns and non-objects', () => {
    expect(parseSort({ column: 5, dir: 'asc' })).toBeUndefined();
    expect(parseSort('id asc')).toBeUndefined();
    expect(parseSort(null)).toBeUndefined();
  });

  it('accepts a well-formed payload', () => {
    expect(parseSort({ column: 'id', dir: 'desc' })).toEqual({ column: 'id', dir: 'desc' });
  });
});

describe('parseFilter', () => {
  it('rejects non-string values', () => {
    expect(parseFilter({ column: 'name', value: 7 })).toBeUndefined();
    expect(parseFilter({ column: 7, value: 'x' })).toBeUndefined();
    expect(parseFilter(undefined)).toBeUndefined();
  });

  it('accepts a well-formed payload', () => {
    expect(parseFilter({ column: 'name', value: 'ali' })).toEqual({ column: 'name', value: 'ali' });
  });
});

describe('parsePaginationOptions', () => {
  it('applies defaults and passes customWhere/customOrderBy through', () => {
    const options = parsePaginationOptions({
      customWhere: 'id > 5',
      customOrderBy: 'id DESC'
    });

    expect(options.offset).toBe(0);
    expect(options.limit).toBe(50);
    expect(options.customWhere).toBe('id > 5');
    expect(options.customOrderBy).toBe('id DESC');
  });

  it('drops non-string customWhere/customOrderBy', () => {
    const options = parsePaginationOptions({ customWhere: 42, customOrderBy: {} });

    expect(options.customWhere).toBeUndefined();
    expect(options.customOrderBy).toBeUndefined();
  });
});

describe('parsePkPayload', () => {
  it('throws for arrays, empty objects and blank keys', () => {
    expect(() => parsePkPayload([])).toThrow('Primary key values are required');
    expect(() => parsePkPayload({})).toThrow('Primary key values are required');
    expect(() => parsePkPayload({ '  ': 1 })).toThrow('Primary key values are required');
  });

  it('keeps valid entries', () => {
    expect(parsePkPayload({ id: 3, '  ': 'dropped' })).toEqual({ id: 3 });
  });
});

describe('parseGridChanges', () => {
  it('filters malformed entries', () => {
    const changes = parseGridChanges([
      null,
      'nope',
      { type: 'upsert', rowIndex: 0 },
      { type: 'update', rowIndex: -1 },
      { type: 'update', rowIndex: 1, pk: { id: 1 }, values: { name: 'x' } }
    ]);

    expect(changes).toEqual([
      { type: 'update', rowIndex: 1, pk: { id: 1 }, values: { name: 'x' } }
    ]);
  });

  it('returns an empty array for non-array payloads', () => {
    expect(parseGridChanges({})).toEqual([]);
    expect(parseGridChanges(undefined)).toEqual([]);
  });
});

describe('parseExportResults', () => {
  it('returns null when there are no rows', () => {
    expect(parseExportResults({ format: 'csv', columns: ['id'], rows: [] })).toBeNull();
  });

  it('returns null for CSV without columns', () => {
    expect(parseExportResults({ format: 'csv', columns: [], rows: [{ id: 1 }] })).toBeNull();
  });

  it('defaults to csv and filters invalid columns/rows', () => {
    const parsed = parseExportResults({
      columns: ['id', 42, 'name'],
      rows: [{ id: 1 }, 'bad', null]
    });

    expect(parsed).toEqual({
      format: 'csv',
      columns: ['id', 'name'],
      rows: [{ id: 1 }]
    });
  });

  it('allows JSON exports without columns', () => {
    const parsed = parseExportResults({ format: 'json', rows: [{ id: 1 }] });

    expect(parsed).toEqual({ format: 'json', columns: [], rows: [{ id: 1 }] });
  });
});
