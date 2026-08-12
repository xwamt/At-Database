export function resolveCanvasSurfaceWidth(totalWidth: number, viewportWidth: number): number {
  if (totalWidth <= 0) {
    return Math.max(0, viewportWidth);
  }
  if (viewportWidth <= 0) {
    return totalWidth;
  }
  return Math.min(viewportWidth, totalWidth);
}

export interface HorizontalScrollbarMetrics {
  hasOverflow: boolean;
  maxScrollLeft: number;
  thumbWidthPercent: number;
  thumbLeftPercent: number;
}

export function computeHorizontalScrollbarMetrics(
  contentWidth: number,
  viewportWidth: number,
  scrollLeft: number
): HorizontalScrollbarMetrics {
  const maxScrollLeft = Math.max(0, contentWidth - viewportWidth);
  const hasOverflow = maxScrollLeft > 1;
  const scrollWidth = Math.max(contentWidth, viewportWidth);
  const rawThumbWidth = scrollWidth > 0 ? (viewportWidth / scrollWidth) * 100 : 100;
  const thumbWidthPercent = Math.min(100, Math.max(6, rawThumbWidth));
  const thumbTravel = Math.max(0, 100 - thumbWidthPercent);
  const thumbLeftPercent = maxScrollLeft > 0 ? (scrollLeft / maxScrollLeft) * thumbTravel : 0;

  return {
    hasOverflow,
    maxScrollLeft,
    thumbWidthPercent,
    thumbLeftPercent
  };
}

export function scrollLeftFromThumbPosition(
  clientX: number,
  trackRect: { left: number; width: number },
  thumbWidthPercent: number,
  thumbOffsetPx: number,
  maxScrollLeft: number
): number {
  if (maxScrollLeft <= 0 || trackRect.width <= 0) {
    return 0;
  }

  const thumbWidthPx = trackRect.width * (thumbWidthPercent / 100);
  const maxThumbLeftPx = Math.max(1, trackRect.width - thumbWidthPx);
  const thumbLeftPx = Math.min(
    maxThumbLeftPx,
    Math.max(0, clientX - trackRect.left - thumbOffsetPx)
  );
  return (thumbLeftPx / maxThumbLeftPx) * maxScrollLeft;
}

export function applyHorizontalWheelScroll(
  scroller: Pick<HTMLElement, 'scrollLeft' | 'scrollWidth' | 'clientWidth'>,
  deltaX: number,
  deltaY: number,
  shiftKey: boolean
): number | null {
  const horizontalDelta = deltaX + (shiftKey ? deltaY : 0);
  if (horizontalDelta === 0) {
    return null;
  }
  if (!shiftKey && Math.abs(deltaX) <= Math.abs(deltaY)) {
    return null;
  }

  const maxScrollLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  const nextLeft = Math.max(0, Math.min(maxScrollLeft, scroller.scrollLeft + horizontalDelta));
  if (nextLeft === scroller.scrollLeft) {
    return null;
  }
  return nextLeft;
}
