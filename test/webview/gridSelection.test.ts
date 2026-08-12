import { describe, expect, it } from 'vitest';
import {
  clearSelection,
  reduceGridSelection,
  type GridSelectionState
} from '../../webview/lib/dbx/gridSelection';

const bounds = { rowCount: 10, colCount: 5 };

describe('clearSelection', () => {
  it('returns mode none', () => {
    expect(clearSelection()).toEqual({ mode: 'none' });
  });
});

describe('reduceGridSelection — click-row', () => {
  it('selects a single row and sets anchor without modifiers', () => {
    const next = reduceGridSelection(
      { mode: 'none' },
      { type: 'click-row', row: 3, shift: false, ctrl: false },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [3], anchor: 3 });
  });

  it('replaces prior row selection on plain click', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [1, 2], anchor: 1 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 7, shift: false, ctrl: false },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [7], anchor: 7 });
  });

  it('replaces cell selection with row selection on plain click', () => {
    const prior: GridSelectionState = { mode: 'cell', row: 2, col: 1 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 4, shift: false, ctrl: false },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [4], anchor: 4 });
  });
});

describe('reduceGridSelection — click-row with ctrl', () => {
  it('adds a row when starting from none', () => {
    const next = reduceGridSelection(
      { mode: 'none' },
      { type: 'click-row', row: 2, shift: false, ctrl: true },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [2], anchor: 2 });
  });

  it('appends another row while preserving anchor', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [2], anchor: 2 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 5, shift: false, ctrl: true },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [2, 5], anchor: 2 });
  });

  it('removes a row when toggled off', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [2, 5], anchor: 2 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 5, shift: false, ctrl: true },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [2], anchor: 2 });
  });

  it('returns none when the last row is toggled off', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [4], anchor: 4 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 4, shift: false, ctrl: true },
      bounds
    );
    expect(next).toEqual({ mode: 'none' });
  });

  it('starts a new row selection from cell mode', () => {
    const prior: GridSelectionState = { mode: 'cell', row: 1, col: 2 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 6, shift: false, ctrl: true },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [6], anchor: 6 });
  });

  it('keeps rows sorted after toggling', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [1, 4], anchor: 1 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 2, shift: false, ctrl: true },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [1, 2, 4], anchor: 1 });
  });
});

describe('reduceGridSelection — click-row with shift', () => {
  it('selects an inclusive range from anchor when already in row mode', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [2], anchor: 2 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 5, shift: true, ctrl: false },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [2, 3, 4, 5], anchor: 2 });
  });

  it('selects backward from anchor to clicked row', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [7], anchor: 7 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 4, shift: true, ctrl: false },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [4, 5, 6, 7], anchor: 7 });
  });

  it('uses row 0 as anchor when starting from none', () => {
    const next = reduceGridSelection(
      { mode: 'none' },
      { type: 'click-row', row: 3, shift: true, ctrl: false },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [0, 1, 2, 3], anchor: 0 });
  });

  it('uses the current cell row as anchor from cell mode', () => {
    const prior: GridSelectionState = { mode: 'cell', row: 2, col: 1 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 5, shift: true, ctrl: false },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [2, 3, 4, 5], anchor: 2 });
  });

  it('selects a single row when shift-clicking the anchor row', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [1, 2, 3], anchor: 2 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 2, shift: true, ctrl: false },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [2], anchor: 2 });
  });

  it('prefers shift range over ctrl toggle when both are set', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [1], anchor: 1 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-row', row: 4, shift: true, ctrl: true },
      bounds
    );
    expect(next).toEqual({ mode: 'row', rows: [1, 2, 3, 4], anchor: 1 });
  });
});

describe('reduceGridSelection — click-cell', () => {
  it('selects a cell and clears row selection', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [1, 2, 3], anchor: 1 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-cell', row: 4, col: 2 },
      bounds
    );
    expect(next).toEqual({ mode: 'cell', row: 4, col: 2 });
  });

  it('selects a cell from none', () => {
    const next = reduceGridSelection(
      { mode: 'none' },
      { type: 'click-cell', row: 0, col: 0 },
      bounds
    );
    expect(next).toEqual({ mode: 'cell', row: 0, col: 0 });
  });

  it('replaces an existing cell selection', () => {
    const prior: GridSelectionState = { mode: 'cell', row: 1, col: 1 };
    const next = reduceGridSelection(
      prior,
      { type: 'click-cell', row: 8, col: 4 },
      bounds
    );
    expect(next).toEqual({ mode: 'cell', row: 8, col: 4 });
  });

  it('clamps cell coordinates to grid bounds', () => {
    const next = reduceGridSelection(
      { mode: 'none' },
      { type: 'click-cell', row: 99, col: -3 },
      bounds
    );
    expect(next).toEqual({ mode: 'cell', row: 9, col: 0 });
  });
});

describe('reduceGridSelection — arrow', () => {
  it('starts at 0,0 from none regardless of event coordinates', () => {
    const next = reduceGridSelection(
      { mode: 'none' },
      { type: 'arrow', row: 5, col: 3 },
      bounds
    );
    expect(next).toEqual({ mode: 'cell', row: 0, col: 0 });
  });

  it('moves cell selection and clamps to upper bounds', () => {
    const prior: GridSelectionState = { mode: 'cell', row: 8, col: 3 };
    const next = reduceGridSelection(
      prior,
      { type: 'arrow', row: 20, col: 10 },
      bounds
    );
    expect(next).toEqual({ mode: 'cell', row: 9, col: 4 });
  });

  it('clamps negative coordinates to zero', () => {
    const prior: GridSelectionState = { mode: 'cell', row: 1, col: 1 };
    const next = reduceGridSelection(
      prior,
      { type: 'arrow', row: -2, col: -1 },
      bounds
    );
    expect(next).toEqual({ mode: 'cell', row: 0, col: 0 });
  });

  it('switches from row mode to clamped cell selection', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [3], anchor: 3 };
    const next = reduceGridSelection(
      prior,
      { type: 'arrow', row: 3, col: 2 },
      bounds
    );
    expect(next).toEqual({ mode: 'cell', row: 3, col: 2 });
  });
});

describe('reduceGridSelection — clear', () => {
  it('clears row selection', () => {
    const prior: GridSelectionState = { mode: 'row', rows: [2, 4], anchor: 2 };
    const next = reduceGridSelection(prior, { type: 'clear' }, bounds);
    expect(next).toEqual({ mode: 'none' });
  });

  it('clears cell selection', () => {
    const prior: GridSelectionState = { mode: 'cell', row: 1, col: 2 };
    const next = reduceGridSelection(prior, { type: 'clear' }, bounds);
    expect(next).toEqual({ mode: 'none' });
  });

  it('is idempotent from none', () => {
    const next = reduceGridSelection({ mode: 'none' }, { type: 'clear' }, bounds);
    expect(next).toEqual({ mode: 'none' });
  });
});

describe('reduceGridSelection — empty grid bounds', () => {
  const emptyBounds = { rowCount: 0, colCount: 0 };

  it('clamps cell selection to 0,0 on an empty grid', () => {
    const next = reduceGridSelection(
      { mode: 'none' },
      { type: 'click-cell', row: 5, col: 2 },
      emptyBounds
    );
    expect(next).toEqual({ mode: 'cell', row: 0, col: 0 });
  });

  it('starts arrow navigation at 0,0 on an empty grid', () => {
    const next = reduceGridSelection(
      { mode: 'none' },
      { type: 'arrow', row: 1, col: 1 },
      emptyBounds
    );
    expect(next).toEqual({ mode: 'cell', row: 0, col: 0 });
  });
});
