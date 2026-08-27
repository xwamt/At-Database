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

function locateColumnByOffsets(
  contentX: number,
  colOffsets: number[],
  colWidths: number[]
): number {
  if (contentX < 0 || colOffsets.length === 0) {
    return -1;
  }
  // Binary search for the last column whose start offset is <= contentX.
  let low = 0;
  let high = colOffsets.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((colOffsets[mid] ?? 0) <= contentX) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return contentX < (colOffsets[low] ?? 0) + (colWidths[low] ?? 0) ? low : -1;
}

export function hitTestGrid(
  x: number,
  y: number,
  scrollTop: number,
  scrollLeft: number,
  rowCount: number,
  colWidths: number[],
  rowNumWidth: number,
  rowHeight: number,
  colOffsets?: number[]
): GridHitTestResult {
  const row = Math.floor((y + scrollTop) / rowHeight);
  if (row < 0 || row >= rowCount) {
    return { kind: null, row: -1, col: -1 };
  }

  if (x < rowNumWidth) {
    return { kind: 'row', row, col: -1 };
  }

  const contentX = x + scrollLeft - rowNumWidth;
  const col =
    colOffsets && colOffsets.length === colWidths.length
      ? locateColumnByOffsets(contentX, colOffsets, colWidths)
      : locateColumn(contentX, colWidths);
  if (col < 0) {
    return { kind: null, row: -1, col: -1 };
  }
  return { kind: 'cell', row, col };
}
