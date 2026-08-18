// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  drawCanvasDataGrid,
  type CanvasDataGridRow,
  type DrawCanvasDataGridOptions
} from '../../webview/lib/dbx/canvasDataGridRenderer';

function createMockCanvas(): { canvas: HTMLCanvasElement; ctx: any; calls: { fillText: any[] } } {
  const calls = {
    fillText: [] as any[]
  };

  const ctx = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: '',
    textBaseline: '',
    globalAlpha: 1,
    imageSmoothingEnabled: false,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
    fillText: vi.fn((text: string, x: number, y: number) => {
      calls.fillText.push({ text, x, y });
    })
  };

  const canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getContext').mockReturnValue(ctx as any);

  return { canvas, ctx, calls };
}

describe('canvasDataGridRenderer', () => {
  it('renders correct 1-based row numbers on Page 1 (1..100)', () => {
    const { canvas, calls } = createMockCanvas();
    const scroller = { scrollTop: 0, scrollLeft: 0 } as unknown as HTMLElement;

    const rowCount = 100;
    const offset = 0; // Page 1 offset

    const rows: CanvasDataGridRow[] = Array.from({ length: rowCount }, (_, i) => ({
      id: i,
      displayIndex: offset + i + 1, // 1 .. 100
      data: [`val_${i}`],
      isNew: false,
      isDeleted: false,
      isDirtyCol: [false],
      status: 'clean'
    }));

    const options: DrawCanvasDataGridOptions = {
      canvas,
      scroller,
      width: 800,
      height: 600,
      pixelRatio: 1,
      isDark: true,
      rowCount: 100,
      rowAt: (idx) => rows[idx],
      renderedColumnWidths: [150],
      visibleColumnIndexes: [0],
      rowNumberWidth: 48,
      hoverCell: null,
      isScrolling: false,
      editingCell: null,
      searchMatchKeys: new Set(),
      currentSearchMatch: null,
      formatCell: (val) => String(val),
      isRowActive: () => false,
      rowCellsUseSelectionVisual: () => false,
      cellIsSelected: () => false,
      cellCanHover: () => false
    };

    drawCanvasDataGrid(options);

    // Filter fillText calls that render row numbers (rendered with textAlign = "center")
    // The first row should render '1', the second '2', etc.
    const rowNumberCalls = calls.fillText.filter((call) => {
      // Row numbers are drawn centered at x = Math.max(0, rowNumberWidth - 1) / 2 = 23.5 or ~24
      return call.x <= 24;
    });

    expect(rowNumberCalls.length).toBeGreaterThan(0);
    expect(rowNumberCalls[0].text).toBe('1');
    expect(rowNumberCalls[1].text).toBe('2');
  });

  it('renders correct 1-based row numbers on Page 2 (101..200)', () => {
    const { canvas, calls } = createMockCanvas();
    const scroller = { scrollTop: 0, scrollLeft: 0 } as unknown as HTMLElement;

    const rowCount = 100;
    const offset = 100; // Page 2 offset with pageSize 100

    const rows: CanvasDataGridRow[] = Array.from({ length: rowCount }, (_, i) => ({
      id: i,
      displayIndex: offset + i + 1, // 101 .. 200
      data: [`val_${i}`],
      isNew: false,
      isDeleted: false,
      isDirtyCol: [false],
      status: 'clean'
    }));

    const options: DrawCanvasDataGridOptions = {
      canvas,
      scroller,
      width: 800,
      height: 600,
      pixelRatio: 1,
      isDark: true,
      rowCount: 100,
      rowAt: (idx) => rows[idx],
      renderedColumnWidths: [150],
      visibleColumnIndexes: [0],
      rowNumberWidth: 48,
      hoverCell: null,
      isScrolling: false,
      editingCell: null,
      searchMatchKeys: new Set(),
      currentSearchMatch: null,
      formatCell: (val) => String(val),
      isRowActive: () => false,
      rowCellsUseSelectionVisual: () => false,
      cellIsSelected: () => false,
      cellCanHover: () => false
    };

    drawCanvasDataGrid(options);

    const rowNumberCalls = calls.fillText.filter((call) => call.x <= 24);

    expect(rowNumberCalls.length).toBeGreaterThan(0);
    expect(rowNumberCalls[0].text).toBe('101');
    expect(rowNumberCalls[1].text).toBe('102');
  });

  it('renders correct 1-based row numbers on Page 3 (201..300)', () => {
    const { canvas, calls } = createMockCanvas();
    const scroller = { scrollTop: 0, scrollLeft: 0 } as unknown as HTMLElement;

    const rowCount = 100;
    const offset = 200; // Page 3 offset with pageSize 100

    const rows: CanvasDataGridRow[] = Array.from({ length: rowCount }, (_, i) => ({
      id: i,
      displayIndex: offset + i + 1, // 201 .. 300
      data: [`val_${i}`],
      isNew: false,
      isDeleted: false,
      isDirtyCol: [false],
      status: 'clean'
    }));

    const options: DrawCanvasDataGridOptions = {
      canvas,
      scroller,
      width: 800,
      height: 600,
      pixelRatio: 1,
      isDark: true,
      rowCount: 100,
      rowAt: (idx) => rows[idx],
      renderedColumnWidths: [150],
      visibleColumnIndexes: [0],
      rowNumberWidth: 48,
      hoverCell: null,
      isScrolling: false,
      editingCell: null,
      searchMatchKeys: new Set(),
      currentSearchMatch: null,
      formatCell: (val) => String(val),
      isRowActive: () => false,
      rowCellsUseSelectionVisual: () => false,
      cellIsSelected: () => false,
      cellCanHover: () => false
    };

    drawCanvasDataGrid(options);

    const rowNumberCalls = calls.fillText.filter((call) => call.x <= 24);

    expect(rowNumberCalls.length).toBeGreaterThan(0);
    expect(rowNumberCalls[0].text).toBe('201');
    expect(rowNumberCalls[1].text).toBe('202');
  });
});
