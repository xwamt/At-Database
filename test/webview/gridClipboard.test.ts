import { describe, expect, it } from 'vitest';
import { formatGridCopyText } from '../../webview/lib/dbx/gridClipboard';

describe('formatGridCopyText', () => {
  it('formats row and multi-row TSV', () => {
    expect(
      formatGridCopyText({
        mode: 'cell',
        rows: [{ cells: ['a', 'b'] }],
        rowIndexes: [0],
        colIndexes: [1]
      })
    ).toBe('b');
    expect(
      formatGridCopyText({
        mode: 'row',
        rows: [{ cells: ['a', 'b'] }, { cells: ['c', 'd'] }],
        rowIndexes: [0, 1],
        colIndexes: [0, 1]
      })
    ).toBe('a\tb\nc\td');
  });
});
