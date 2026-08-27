import { describe, expect, it } from 'vitest';
import {
  findGridMatches,
  findNavigableMatches,
  type GridSearchRow
} from '../../webview/lib/dbx/gridSearch';

const rows: GridSearchRow[] = [
  { columns: ['id', 'name'], cells: ['1', 'Alice'] },
  { columns: ['id', 'name'], cells: ['2', 'Bob'] }
];

describe('findGridMatches', () => {
  it('returns empty array for empty query', () => {
    expect(findGridMatches(rows, '')).toEqual([]);
  });

  it('matches cells case-insensitively', () => {
    expect(findGridMatches(rows, 'ali')).toEqual([{ kind: 'cell', row: 0, col: 1 }]);
  });

  it('matches cells case-insensitively with uppercase queries', () => {
    expect(findGridMatches(rows, 'ALI')).toEqual([{ kind: 'cell', row: 0, col: 1 }]);
    expect(findGridMatches(rows, 'BOB')).toEqual([{ kind: 'cell', row: 1, col: 1 }]);
  });

  it('matches column headers when query matches column name', () => {
    expect(findGridMatches(rows, 'name')).toEqual([{ kind: 'column', row: -1, col: 1 }]);
  });
});

describe('findNavigableMatches', () => {
  it('does not double-count column headers for cell-only matches', () => {
    expect(findNavigableMatches(rows, 'ali')).toEqual([{ kind: 'cell', row: 0, col: 1 }]);
    expect(findNavigableMatches(rows, 'bob')).toEqual([{ kind: 'cell', row: 1, col: 1 }]);
  });

  it('includes column header matches when column name matches', () => {
    expect(findNavigableMatches(rows, 'name')).toEqual([{ kind: 'column', row: -1, col: 1 }]);
  });
});
