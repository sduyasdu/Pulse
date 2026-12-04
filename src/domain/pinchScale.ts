/** Smallest finger separation (px) trusted as a pinch baseline. */
export const MIN_PINCH_DIST = 20;

/**
 * Separation of two touch points used for a timeline pinch. Horizontal
 * distance is what a width zoom means, but two fingers stacked vertically have
 * ~0 horizontal distance, so fall back to euclidean below MIN_PINCH_DIST.
 */
export function pinchDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = Math.abs(a.x - b.x);
  if (dx >= MIN_PINCH_DIST) return dx;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Ratio current/start; 1 (no change) when either distance is too small to trust. */
export function pinchRatio(startDist: number, currentDist: number): number {
  if (!(startDist >= MIN_PINCH_DIST) || !Number.isFinite(currentDist) || currentDist <= 0) return 1;
  return currentDist / startDist;
}
