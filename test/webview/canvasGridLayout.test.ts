import { describe, expect, it } from 'vitest';
import {
  applyHorizontalWheelScroll,
  computeHorizontalScrollbarMetrics,
  resolveCanvasSurfaceWidth,
  scrollLeftFromThumbPosition
} from '../../webview/utils/canvasGridLayout';

describe('resolveCanvasSurfaceWidth', () => {
  it('clamps sticky canvas width to content width when columns are narrow', () => {
    expect(resolveCanvasSurfaceWidth(600, 1200)).toBe(600);
  });

  it('uses viewport width when content is wider than the viewport', () => {
    expect(resolveCanvasSurfaceWidth(4800, 1200)).toBe(1200);
  });
});

describe('computeHorizontalScrollbarMetrics', () => {
  it('reports overflow when content is wider than the viewport', () => {
    const metrics = computeHorizontalScrollbarMetrics(4800, 1200, 0);
    expect(metrics.hasOverflow).toBe(true);
    expect(metrics.maxScrollLeft).toBe(3600);
    expect(metrics.thumbWidthPercent).toBeGreaterThan(6);
    expect(metrics.thumbLeftPercent).toBe(0);
  });

  it('moves the thumb as scrollLeft increases', () => {
    const metrics = computeHorizontalScrollbarMetrics(4800, 1200, 1800);
    expect(metrics.thumbLeftPercent).toBeGreaterThan(0);
    expect(metrics.thumbLeftPercent).toBeLessThan(100);
  });
});

describe('scrollLeftFromThumbPosition', () => {
  it('maps thumb drag position to scrollLeft', () => {
    const scrollLeft = scrollLeftFromThumbPosition(
      220,
      { left: 100, width: 400 },
      25,
      10,
      3600
    );
    expect(scrollLeft).toBeGreaterThan(0);
    expect(scrollLeft).toBeLessThanOrEqual(3600);
  });
});

describe('applyHorizontalWheelScroll', () => {
  it('scrolls horizontally when shift+wheel is used', () => {
    const scroller = {
      scrollLeft: 0,
      scrollWidth: 2000,
      clientWidth: 800
    };

    const nextLeft = applyHorizontalWheelScroll(scroller, 0, 120, true);
    expect(nextLeft).toBe(120);
  });

  it('does not steal vertical wheel scrolling', () => {
    const scroller = {
      scrollLeft: 0,
      scrollWidth: 2000,
      clientWidth: 800
    };

    expect(applyHorizontalWheelScroll(scroller, 0, 120, false)).toBeNull();
  });

  it('clamps horizontal scroll to the available range', () => {
    const scroller = {
      scrollLeft: 1100,
      scrollWidth: 2000,
      clientWidth: 800
    };

    expect(applyHorizontalWheelScroll(scroller, 0, 500, true)).toBe(1200);
  });
});
