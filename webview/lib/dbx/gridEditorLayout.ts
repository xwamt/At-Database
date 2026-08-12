export function computeCellEditorRect(input: {
  col: number;
  visibleRow: number;
  columnOffsets: number[];
  columnWidths: number[];
  rowNumWidth: number;
  rowHeight: number;
}): { left: number; top: number; width: number; height: number } {
  const colOffset = input.columnOffsets[input.col] ?? 0;
  const colWidth = input.columnWidths[input.col] ?? 160;
  return {
    left: input.rowNumWidth + colOffset + 1,
    top: input.visibleRow * input.rowHeight + 1,
    width: Math.max(24, colWidth - 2),
    height: Math.max(20, input.rowHeight - 2)
  };
}
