/**
 * Pure sizing helpers for the data grid (TASK-SQL-08 column resize and
 * TASK-SQL-09 page jump).
 */

export const MIN_COL_WIDTH = 60;
export const MAX_COL_WIDTH = 800;

export function clampColumnWidth(width: number): number {
  if (!Number.isFinite(width)) {
    return MIN_COL_WIDTH;
  }
  return Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(width)));
}

export interface ResolveColumnWidthsInput {
  columnNames: string[];
  /** Widths produced by dragging, keyed by column name. */
  overrides: Record<string, number>;
  /** Canvas viewport width minus the row-number gutter. */
  viewportWidth: number;
  defaultWidth: number;
}

/**
 * Resolves per-column widths. Without any override the legacy behaviour is
 * kept: all columns get `defaultWidth`, and when the viewport is wider than
 * the total, the surplus is distributed evenly (remainder to the last
 * column). As soon as one column has been dragged, exact widths are used --
 * overridden columns take their clamped override, the rest keep
 * `defaultWidth` -- and any overflow goes to the horizontal scrollbar.
 */
export function resolveColumnWidths(input: ResolveColumnWidthsInput): number[] {
  const { columnNames, overrides, viewportWidth, defaultWidth } = input;
  const count = columnNames.length;
  if (count === 0) {
    return [];
  }

  const hasOverride = columnNames.some((name) => overrides[name] !== undefined);
  if (!hasOverride) {
    const baseWidth = count * defaultWidth;
    if (viewportWidth > baseWidth) {
      const extraTotal = viewportWidth - baseWidth;
      const extraPerCol = Math.floor(extraTotal / count);
      const remainder = extraTotal % count;
      return columnNames.map(
        (_, idx) => defaultWidth + extraPerCol + (idx === count - 1 ? remainder : 0)
      );
    }
    return columnNames.map(() => defaultWidth);
  }

  return columnNames.map((name) => {
    const override = overrides[name];
    return override === undefined ? defaultWidth : clampColumnWidth(override);
  });
}

/**
 * Clamps arbitrary page input to `1..totalPages` (TASK-SQL-09). NaN, empty
 * and non-numeric input map to page 1; fractions are truncated.
 */
export function clampPage(raw: unknown, totalPages: number): number {
  const parsed = Math.trunc(Number(raw));
  const maxPage = Math.max(1, Math.trunc(totalPages) || 1);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return 1;
  }
  return Math.min(maxPage, parsed);
}
