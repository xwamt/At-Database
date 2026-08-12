export type GridSelectionState =
  | { mode: 'none' }
  | { mode: 'row'; rows: number[]; anchor: number }
  | { mode: 'cell'; row: number; col: number };

export type GridSelectionEvent =
  | { type: 'click-row'; row: number; shift: boolean; ctrl: boolean }
  | { type: 'click-cell'; row: number; col: number }
  | { type: 'arrow'; row: number; col: number }
  | { type: 'clear' };

export function clearSelection(): GridSelectionState {
  return { mode: 'none' };
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.max(min, Math.min(value, max));
}

function rowRange(anchor: number, row: number): number[] {
  const start = Math.min(anchor, row);
  const end = Math.max(anchor, row);
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

function resolveRowAnchor(state: GridSelectionState): number {
  if (state.mode === 'row') {
    return state.anchor;
  }
  if (state.mode === 'cell') {
    return state.row;
  }
  return 0;
}

function toggleRow(rows: number[], row: number): number[] {
  if (rows.includes(row)) {
    return rows.filter((value) => value !== row);
  }
  return [...rows, row].sort((a, b) => a - b);
}

function selectSingleRow(row: number): GridSelectionState {
  return { mode: 'row', rows: [row], anchor: row };
}

function selectRowRange(anchor: number, row: number): GridSelectionState {
  return { mode: 'row', rows: rowRange(anchor, row), anchor };
}

function selectCell(
  row: number,
  col: number,
  bounds: { rowCount: number; colCount: number }
): GridSelectionState {
  const maxRow = Math.max(0, bounds.rowCount - 1);
  const maxCol = Math.max(0, bounds.colCount - 1);
  return {
    mode: 'cell',
    row: clamp(row, 0, maxRow),
    col: clamp(col, 0, maxCol)
  };
}

function handleClickRow(
  state: GridSelectionState,
  row: number,
  shift: boolean,
  ctrl: boolean
): GridSelectionState {
  if (shift) {
    const anchor = resolveRowAnchor(state);
    return selectRowRange(anchor, row);
  }

  if (ctrl) {
    if (state.mode === 'row') {
      const nextRows = toggleRow(state.rows, row);
      if (nextRows.length === 0) {
        return clearSelection();
      }
      return { mode: 'row', rows: nextRows, anchor: state.anchor };
    }
    return selectSingleRow(row);
  }

  return selectSingleRow(row);
}

export function reduceGridSelection(
  state: GridSelectionState,
  event: GridSelectionEvent,
  bounds: { rowCount: number; colCount: number }
): GridSelectionState {
  switch (event.type) {
    case 'clear':
      return clearSelection();
    case 'click-cell':
      return selectCell(event.row, event.col, bounds);
    case 'click-row':
      return handleClickRow(state, event.row, event.shift, event.ctrl);
    case 'arrow': {
      if (state.mode === 'none') {
        return selectCell(0, 0, bounds);
      }
      return selectCell(event.row, event.col, bounds);
    }
  }
}
