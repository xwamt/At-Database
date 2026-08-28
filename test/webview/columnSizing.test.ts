import { describe, expect, it } from 'vitest';
import {
  clampColumnWidth,
  clampPage,
  MAX_COL_WIDTH,
  MIN_COL_WIDTH,
  resolveColumnWidths
} from '../../webview/lib/dbx/columnSizing';

describe('clampColumnWidth', () => {
  it('clamps below the minimum and above the maximum', () => {
    expect(clampColumnWidth(10)).toBe(MIN_COL_WIDTH);
    expect(clampColumnWidth(2000)).toBe(MAX_COL_WIDTH);
    expect(clampColumnWidth(240)).toBe(240);
  });

  it('rounds fractions and defends against NaN', () => {
    expect(clampColumnWidth(120.6)).toBe(121);
    expect(clampColumnWidth(Number.NaN)).toBe(MIN_COL_WIDTH);
  });
});

describe('resolveColumnWidths', () => {
  const names = ['a', 'b', 'c'];

  it('stretches evenly with the remainder on the last column when no override exists', () => {
    const widths = resolveColumnWidths({
      columnNames: names,
      overrides: {},
      viewportWidth: 3 * 160 + 10,
      defaultWidth: 160
    });

    // extraTotal = 10 -> 3 per column, remainder 1 to the last.
    expect(widths).toEqual([163, 163, 164]);
  });

  it('uses the default width when the viewport is narrower than the base', () => {
    const widths = resolveColumnWidths({
      columnNames: names,
      overrides: {},
      viewportWidth: 100,
      defaultWidth: 160
    });

    expect(widths).toEqual([160, 160, 160]);
  });

  it('switches to exact widths once any column is overridden', () => {
    const widths = resolveColumnWidths({
      columnNames: names,
      overrides: { b: 300 },
      viewportWidth: 5000,
      defaultWidth: 160
    });

    expect(widths).toEqual([160, 300, 160]);
  });

  it('clamps override values', () => {
    const widths = resolveColumnWidths({
      columnNames: names,
      overrides: { a: 5, c: 5000 },
      viewportWidth: 0,
      defaultWidth: 160
    });

    expect(widths).toEqual([MIN_COL_WIDTH, 160, MAX_COL_WIDTH]);
  });

  it('returns an empty array for no columns', () => {
    expect(
      resolveColumnWidths({ columnNames: [], overrides: {}, viewportWidth: 500, defaultWidth: 160 })
    ).toEqual([]);
  });
});

describe('clampPage', () => {
  it('maps NaN, empty and non-numeric input to page 1', () => {
    expect(clampPage(Number.NaN, 10)).toBe(1);
    expect(clampPage('', 10)).toBe(1);
    expect(clampPage('abc', 10)).toBe(1);
    expect(clampPage(undefined, 10)).toBe(1);
  });

  it('clamps zero and negatives to 1', () => {
    expect(clampPage(0, 10)).toBe(1);
    expect(clampPage(-5, 10)).toBe(1);
  });

  it('clamps values above totalPages', () => {
    expect(clampPage(200, 10)).toBe(10);
  });

  it('truncates fractional pages', () => {
    expect(clampPage(3.9, 10)).toBe(3);
  });

  it('treats a non-positive totalPages as a single page', () => {
    expect(clampPage(5, 0)).toBe(1);
  });
});
