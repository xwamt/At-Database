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

  it('handles dragging to left edge and right edge accurately', () => {
    const trackRect = { left: 100, width: 400 };
    // thumbWidth = 25% * 400 = 100px. maxThumbLeft = 300px.
    // Click at left edge with 0 offset:
    expect(scrollLeftFromThumbPosition(100, trackRect, 25, 0, 3600)).toBe(0);
    // Drag to middle (thumbLeft = 150px):
    expect(scrollLeftFromThumbPosition(250, trackRect, 25, 0, 3600)).toBe(1800);
    // Drag to right edge (thumbLeft = 300px):
    expect(scrollLeftFromThumbPosition(400, trackRect, 25, 0, 3600)).toBe(3600);
  });

  it('clamps out of bounds drag positions', () => {
    const trackRect = { left: 100, width: 400 };
    expect(scrollLeftFromThumbPosition(50, trackRect, 25, 0, 3600)).toBe(0);
    expect(scrollLeftFromThumbPosition(600, trackRect, 25, 0, 3600)).toBe(3600);
  });

  it('returns 0 when maxScrollLeft is 0', () => {
    const trackRect = { left: 100, width: 400 };
    expect(scrollLeftFromThumbPosition(250, trackRect, 25, 0, 0)).toBe(0);
  });
});

describe('applyHorizontalWheelScroll', () => {
  it('scrolls horizontally when deltaX is present', () => {
    const scroller = {
      scrollLeft: 0,
      scrollWidth: 2000,
      clientWidth: 800
    };

    const nextLeft = applyHorizontalWheelScroll(scroller, 60, 0, false);
    expect(nextLeft).toBe(60);
  });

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
