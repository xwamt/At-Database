import { describe, expect, it } from 'vitest';
import { computeCellEditorRect } from '../../webview/lib/dbx/gridEditorLayout';

describe('computeCellEditorRect', () => {
  it('uses scroll-surface coordinates without subtracting scroll offset', () => {
    const rect = computeCellEditorRect({
      col: 2,
      visibleRow: 3,
      columnOffsets: [0, 160, 320],
      columnWidths: [160, 160, 160],
      rowNumWidth: 48,
      rowHeight: 26
    });
    expect(rect).toEqual({
      left: 48 + 320 + 1,
      top: 3 * 26 + 1,
      width: 158,
      height: 24
    });
  });
});
