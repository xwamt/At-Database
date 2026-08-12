export interface GridHitTestResult {
  kind: 'row' | 'cell' | null;
  row: number;
  col: number;
}

function locateColumn(
  contentX: number,
  colWidths: number[]
): number {
  if (contentX < 0) {
    return -1;
  }
  let offset = 0;
  for (let col = 0; col < colWidths.length; col++) {
    offset += colWidths[col] ?? 0;
    if (contentX < offset) {
      return col;
    }
  }
  return -1;
}

export function hitTestGrid(
  x: number,
  y: number,
  scrollTop: number,
  scrollLeft: number,
  rowCount: number,
  colWidths: number[],
  rowNumWidth: number,
  rowHeight: number
): GridHitTestResult {
  const row = Math.floor((y + scrollTop) / rowHeight);
  if (row < 0 || row >= rowCount) {
    return { kind: null, row: -1, col: -1 };
  }

  if (x < rowNumWidth) {
    return { kind: 'row', row, col: -1 };
  }

  const contentX = x + scrollLeft - rowNumWidth;
  const col = locateColumn(contentX, colWidths);
  if (col < 0) {
    return { kind: null, row: -1, col: -1 };
  }
  return { kind: 'cell', row, col };
}
