import { TIME_SCALE_MAX, TIME_SCALE_MIN, TIME_SCALE_STEP } from "@/domain/constants";

/** Clamp to the allowed range, rounded to 2 decimals; anything non-finite is 100%. */
export function clampTimeScale(v: number): number {
  if (!Number.isFinite(v)) return 1;
  const c = Math.min(TIME_SCALE_MAX, Math.max(TIME_SCALE_MIN, v));
  return Math.round(c * 100) / 100;
}

/** One zoom step. Snaps to exactly 1 near 100% so repeated steps return to it. */
export function stepTimeScale(cur: number, dir: 1 | -1): number {
  const next = dir === 1 ? cur * TIME_SCALE_STEP : cur / TIME_SCALE_STEP;
  const c = clampTimeScale(next);
  return Math.abs(c - 1) < 0.03 ? 1 : c;
}

/**
 * New canvas offsetX such that the day under `anchorCanvasX` stays under it
 * after dayWidth changes. `anchorCanvasX` is in canvas units (screen x plus
 * scroll, already divided by viewZoom).
 */
export function anchoredOffsetX(p: {
  offsetX: number;
  oldDayWidth: number;
  newDayWidth: number;
  anchorCanvasX: number;
}): number {
  if (!(p.oldDayWidth > 0)) return p.offsetX;
  const day = (p.anchorCanvasX - p.offsetX) / p.oldDayWidth;
  return p.anchorCanvasX - day * p.newDayWidth;
}
