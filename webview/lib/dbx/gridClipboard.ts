export interface GridCopyInput {
  mode: 'row' | 'cell';
  rows: Array<{ cells: string[] }>;
  rowIndexes: number[];
  colIndexes: number[];
}

export function formatGridCopyText(input: GridCopyInput): string {
  const { mode, rows, rowIndexes, colIndexes } = input;
  const sortedRowIndexes = [...rowIndexes].sort((left, right) => left - right);

  if (mode === 'cell') {
    const row = rows[sortedRowIndexes[0]];
    return row?.cells[colIndexes[0]] ?? '';
  }

  return sortedRowIndexes
    .map((rowIndex) => {
      const row = rows[rowIndex];
      if (!row) {
        return '';
      }
      return colIndexes.map((colIndex) => row.cells[colIndex] ?? '').join('\t');
    })
    .join('\n');
}
