// Pure layout algorithms shared by the canvas (epic swimlanes) and the
// bottom assignment panel (overlapping-bar stacking). No React, no Firestore.
import type { Epic, Feature, GraphConfig } from "@/types";
import { boxHeight } from "./graphEffort";

export const EPIC_MIN_H = 90;

export interface EpicBand extends Epic {
  minX?: number;
  maxX?: number;
  count: number;
}

type BandFeature = Pick<Feature, "id" | "x" | "y" | "duration" | "epicId" | "work" | "effort" | "children" | "collapsed">;

/** Narrowest a task box is ever drawn (px), however short its duration. */
export const MIN_TASK_PX = 34;
/** Horizontal margin between a populated epic band and its outermost tasks (px). */
export const EPIC_PAD_X = 16;
/** Narrowest a populated epic band is drawn (px), so its header fits. */
export const EPIC_MIN_W = 160;
/** Bottom margin under the lowest task in an epic band (px). */
export const EPIC_PAD_BOTTOM = 16;

/**
 * For each epic, fit its extent to the features it contains. A populated epic
 * is sized purely by its features, on every side, live: it grows AND shrinks as
 * tasks move, resize, are added or removed. The stored manualY0/Y1/MinX/MaxX
 * and ep.y0 are ignored for it. Horizontally, minX/maxX are the feature extent
 * in days; the drawn width is computed in pixels by epicBandRect so the
 * MIN_TASK_PX floor on task boxes is honoured at any zoom.
 *
 * Only a featureless epic keeps the manual overrides: ep.y0 is its top, its
 * manual span (if any) its horizontal extent, and manualY0/Y1 extend its box.
 */
export function epicBandsFor(
  epics: Epic[],
  features: BandFeature[],
  graph: GraphConfig,
  opts: { shrunk?: boolean } = {},
): EpicBand[] {
  const shrunk = !!opts.shrunk;
  const bh = (f: BandFeature) => (shrunk ? 26 : boxHeight(f, graph));
  return epics.map((ep) => {
    const feats = features.filter((f) => f.epicId === ep.id);
    let minX: number | undefined;
    let maxX: number | undefined;
    let y0 = ep.y0;
    let y1 = ep.y0 + (shrunk ? 54 : EPIC_MIN_H);
    if (feats.length) {
      minX = Math.min(...feats.map((f) => f.x));
      maxX = Math.max(...feats.map((f) => f.x + f.duration));
      y0 = Math.min(...feats.map((f) => f.y - 30));
      y1 = Math.max(y0 + (shrunk ? 54 : EPIC_MIN_H), ...feats.map((f) => f.y + bh(f) + EPIC_PAD_BOTTOM));
    } else {
      if (!shrunk) {
        if (ep.manualY0 != null) y0 = Math.min(y0, ep.manualY0);
        if (ep.manualY1 != null) y1 = Math.max(y1, ep.manualY1);
      }
      minX = ep.manualMinX ?? undefined;
      maxX = ep.manualMaxX ?? undefined;
    }
    return { ...ep, minX, maxX, y0, y1, count: feats.length };
  });
}

/**
 * Screen rectangle (x only) of an epic band. Populated: hugs the tasks in
 * pixels (each at least minTaskPx wide) plus padX each side, never narrower
 * than minWidth (left stays anchored, the right edge extends). Featureless:
 * the manual day span if given (-8/+16), else a fixed 8px / 220px box.
 */
export function epicBandRect(
  band: { minX?: number; maxX?: number },
  feats: { x: number; duration: number }[],
  o: { dayWidth: number; offsetX: number; minTaskPx?: number; padX?: number; minWidth?: number },
): { left: number; width: number } {
  const { dayWidth, offsetX } = o;
  const minTaskPx = o.minTaskPx ?? MIN_TASK_PX;
  const padX = o.padX ?? EPIC_PAD_X;
  const minWidth = o.minWidth ?? EPIC_MIN_W;
  if (feats.length) {
    let left = Infinity;
    let right = -Infinity;
    for (const f of feats) {
      const fl = offsetX + f.x * dayWidth;
      left = Math.min(left, fl);
      right = Math.max(right, fl + Math.max(f.duration * dayWidth, minTaskPx));
    }
    return { left: left - padX, width: Math.max(right - left + padX * 2, minWidth) };
  }
  if (band.minX != null && band.maxX != null) {
    return { left: offsetX + band.minX * dayWidth - 8, width: (band.maxX - band.minX) * dayWidth + 16 };
  }
  return { left: 8, width: 220 };
}

/**
 * Which epic a box dropped at (centerX in days, centerY in px) lands in —
 * i.e. which epic's on-screen rectangle actually contains the box's centre.
 * Returns null when it's inside none of them ("no epic").
 *
 * Two things this deliberately gets right, both of which were real bugs:
 *
 *  - It tests BOTH axes. An epic band is a rectangle: it spans a day-range
 *    (minX..maxX) as well as a y-range. Testing only y made a box dragged
 *    clear of an epic horizontally still count as inside it, so a feature
 *    could be reassigned to (or stuck in) an epic it visually sat well to
 *    the right of.
 *
 *  - Among containing bands the *most specific* (shortest) one wins, rather
 *    than the one with the greatest overlap area. Auto-fit extents grow into
 *    and past each other — an epic whose features are scattered vertically
 *    ends up tall enough to enclose its neighbours whole — and under a
 *    max-overlap rule that bloated band then wins essentially everywhere, so
 *    a box dropped squarely inside a small epic was still captured by the
 *    big one enclosing it, and could never be moved out.
 *
 * A featureless epic has no day-range at all (its band is drawn at a fixed
 * screen offset rather than anchored to the timeline), so it imposes no
 * horizontal constraint — only its y-range is tested.
 */
export function epicAtBox(bands: EpicBand[], centerX: number, centerY: number): string | null {
  let best: EpicBand | undefined;
  for (const ep of bands) {
    if (centerY < ep.y0 || centerY > ep.y1) continue;
    if (ep.minX != null && ep.maxX != null && (centerX < ep.minX || centerX > ep.maxX)) continue;
    if (!best || ep.y1 - ep.y0 < best.y1 - best.y0) best = ep;
  }
  return best ? best.id : null;
}

export interface TimeRow {
  start: number;
  duration: number;
}

/** Assign overlapping time-ranged rows to stacked vertical lanes (used for
 * both epic vertical packing and the assignment panel's per-resource bars):
 * two rows share a lane only if their time spans don't overlap. */
export function stackRows<T extends TimeRow>(rows: T[]): (T & { lane: number })[] {
  const sorted = [...rows].sort((a, b) => a.start - b.start);
  const laneEnds: number[] = [];
  return sorted.map((row) => {
    let lane = laneEnds.findIndex((end) => row.start >= end);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = row.start + row.duration;
    return { ...row, lane };
  });
}

interface PackedLanes {
  laneOf: Record<string, number>;
  laneTop: number[];
  totalH: number;
}

const LANE_GAP = 12;

function packLanes<F extends { id: string; x: number; duration: number }>(
  feats: F[],
  heightOf: (f: F) => number,
): PackedLanes {
  const sorted = [...feats].sort((a, b) => a.x - b.x || b.duration - a.duration);
  const laneEnds: number[] = [];
  const laneOf: Record<string, number> = {};
  sorted.forEach((f) => {
    let lane = laneEnds.findIndex((end) => f.x >= end);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = f.x + f.duration;
    laneOf[f.id] = lane;
  });
  const laneH = laneEnds.map((_, i) =>
    Math.max(...sorted.filter((f) => laneOf[f.id] === i).map(heightOf), 30),
  );
  const laneTop: number[] = [];
  let acc = 0;
  laneH.forEach((h, i) => {
    laneTop[i] = acc;
    acc += h + LANE_GAP;
  });
  return { laneOf, laneTop, totalH: acc > 0 ? acc - LANE_GAP : 0 };
}

export interface CompactResult {
  epics: Epic[];
  featureYById: Record<string, number>;
}

/**
 * Repack every epic's features into the minimum vertical space (features
 * that don't overlap in time share a row), stack epic bands one after
 * another, then place any loose (no-epic) features below. Horizontal
 * positions (dates) are untouched — only y changes.
 */
export function compactLayout(
  epics: Epic[],
  features: BandFeature[],
  graph: GraphConfig,
  opts: { shrunk?: boolean } = {},
): CompactResult {
  const shrunk = !!opts.shrunk;
  const heightOf = (f: BandFeature) => (shrunk ? 26 : boxHeight(f, graph));
  const LABEL_H = 30;
  const EPIC_GAP = 24;
  const TOP = 16;
  const minH = shrunk ? 54 : EPIC_MIN_H;
  let cursor = TOP;
  const featureYById: Record<string, number> = {};

  const ordered = [...epics].sort((a, b) => a.y0 - b.y0);
  const newEpics = ordered.map((ep) => {
    const feats = features.filter((f) => f.epicId === ep.id);
    const y0 = cursor;
    const inner = y0 + LABEL_H;
    let totalH = 0;
    if (feats.length) {
      const packed = packLanes(feats, heightOf);
      feats.forEach((f) => {
        featureYById[f.id] = inner + packed.laneTop[packed.laneOf[f.id]];
      });
      totalH = packed.totalH;
    }
    const y1 = Math.max(y0 + minH, inner + totalH + 10);
    cursor = y1 + EPIC_GAP;
    return { ...ep, y0, y1, manualY0: null, manualY1: null };
  });

  const loose = features.filter((f) => !f.epicId);
  if (loose.length) {
    const packed = packLanes(loose, heightOf);
    loose.forEach((f) => {
      featureYById[f.id] = cursor + packed.laneTop[packed.laneOf[f.id]];
    });
  }

  return { epics: newEpics, featureYById };
}

/** How far left of the marker line a newly added epic starts, in screen pixels
 * at the current day width. Enough that the line sits inside the band rather
 * than on its edge, so the epic reads as covering the dates on screen. */
export const NEW_EPIC_LEFT_INSET_PX = 64;
/** Default width of a new epic, in days. Wide enough to hold its name and the
 * controls in its header, so it never opens as a sliver that has to be resized
 * before it can be used. */
export const NEW_EPIC_SPAN_DAYS = 30;

/**
 * Where a newly added epic sits on the timeline.
 *
 * An epic with no features has no horizontal extent of its own, and the canvas
 * used to fall back to a fixed 8px from the left edge of the viewport — an
 * arbitrary spot unrelated to the dates on screen, or to where a task added
 * next would land (the marker line). So a new epic is given real bounds,
 * anchored to that same line and starting a little before it.
 *
 * Expressed in days, because that is what the model stores, but the inset is
 * specified in PIXELS and converted: at a month-per-column zoom a fixed number
 * of days would be an invisible sliver, and at day zoom it would run off the
 * screen. Constant on screen is what "a little to the left" means to a reader.
 */
export function newEpicSpan(referenceDay: number, dayWidth: number): { minX: number; maxX: number } {
  // A pathological dayWidth would otherwise produce a NaN or a span so wide it
  // breaks the band's own geometry.
  const safeWidth = Number.isFinite(dayWidth) && dayWidth > 0 ? dayWidth : 1;
  const inset = Math.round(NEW_EPIC_LEFT_INSET_PX / safeWidth);
  const minX = referenceDay - inset;
  return { minX, maxX: minX + NEW_EPIC_SPAN_DAYS };
}

/**
 * Is this epic still brand new — created, and not yet engaged with?
 *
 * A new epic is drawn solid and sits in front of the task boxes, because an
 * empty band is a faint dashed outline whose header other epics' boxes can
 * cover — hiding the very field you need in order to name it.
 *
 * **Any ONE sign of engagement ends that.** Naming it, recolouring it, or
 * putting a task in it all mean the same thing: someone has taken charge of
 * this epic, and it can take its place in the ordinary visual hierarchy. An
 * earlier version required a name AND a task, which left a named, deliberately
 * empty epic — a perfectly normal way to plan ahead — permanently shouting.
 *
 * The default name counts as no name: it is a placeholder the product wrote,
 * not one anyone chose. The colour is compared against `initialColor`, written
 * once at creation, because an auto-assigned colour and a chosen one are
 * otherwise indistinguishable. Epics created before that field existed have no
 * baseline and so read as never recoloured, which leaves them exactly where
 * they were.
 *
 * Deliberately a property of the epic, not of "was added recently": a
 * session-scoped flag clears on reload, and would drop a still-untouched epic
 * back behind everything — which is where it cannot be fixed.
 */
export function isNewEpic(
  epic: { name?: string | null; color?: string | null; initialColor?: string | null; count: number },
  defaultName: string,
): boolean {
  const name = (epic.name ?? "").trim();
  const named = name !== "" && name !== defaultName;
  const recoloured = epic.initialColor != null && epic.color != null && epic.color !== epic.initialColor;
  return !named && !recoloured && epic.count === 0;
}

/**
 * The order epics are listed in the Epics tab.
 *
 * **By `y0`**, which is the order the canvas draws them in — `compactLayout`
 * sorts by the same field before packing, so the list reads top-to-bottom the
 * way the swimlanes do. Neither was true before: `subscribeEpics` issues no
 * `orderBy`, so Firestore returned documents in ID order, and the IDs are
 * random auto-IDs. The list order was therefore arbitrary and unrelated to
 * anything on screen.
 *
 * **Untouched epics first.** A new epic is created at the vertical middle of
 * wherever the reader was looking, so by `y0` alone it lands somewhere random
 * in the list — the one epic that certainly needs attention, filed among the
 * ones that do not. They keep their relative `y0` order among themselves, so
 * adding two in a row lists them in the order they were made.
 *
 * That group empties itself: an epic leaves it the moment it is named,
 * recoloured or given a task, which is the same rule that ends its emphasis on
 * the canvas (see `isNewEpic`). So this is a staging area, not a permanent
 * reordering.
 */
export function sortEpicsForList<T extends { name?: string | null; color?: string | null; initialColor?: string | null; count: number; y0: number }>(
  bands: readonly T[],
  defaultName: string,
): T[] {
  return [...bands].sort((a, b) => {
    const an = isNewEpic(a, defaultName);
    const bn = isNewEpic(b, defaultName);
    if (an !== bn) return an ? -1 : 1;
    return a.y0 - b.y0;
  });
}

/** Breathing room left between a revealed task and the edge it was scrolled
 * past, so it does not sit flush against the border and read as clipped. */
export const REVEAL_MARGIN_PX = 24;

/**
 * How far to scroll to bring a task fully into view — 0 when it already is.
 *
 * Split out from the DOM work because this is the half with a right answer and
 * the half a sign error hides in: scrolling the wrong way puts the task further
 * off screen, which looks exactly like the bug it is fixing.
 *
 * Both edges are in the same coordinate space (viewport pixels, from
 * `getBoundingClientRect`), so the caller adds the result to `scrollTop`.
 * Bottom is checked first: a box taller than the viewport cannot satisfy both,
 * and aligning its TOP is the useful choice — that is where its title is.
 */
export function revealScrollDelta(
  box: { top: number; bottom: number },
  view: { top: number; bottom: number },
  margin = REVEAL_MARGIN_PX,
): number {
  const tooTall = box.bottom - box.top > view.bottom - view.top;
  if (box.top < view.top || tooTall) return box.top - view.top - margin;
  if (box.bottom > view.bottom) return box.bottom - view.bottom + margin;
  return 0;
}
