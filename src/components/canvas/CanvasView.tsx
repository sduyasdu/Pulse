import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { pinchDistance, pinchRatio } from "../../domain/pinchScale";
import { resolveDropEpic } from "../../domain/dropEpic";
import { Icon } from "@/components/shared/Icon";
import type { Epic, Feature, GraphConfig } from "@/types";
import { usePulseStore, DEFAULT_EPIC_NAME } from "@/stores/pulseStore";
import { useSubtaskDragStore } from "@/stores/subtaskDragStore";
import { showToast } from "@/stores/undoStore";
import { beginSubtaskDrag } from "@/components/shared/subtaskDrag";
import { DROP_ATTR, DROP_COUNT_ATTR, ROW_ATTR, ROW_TASK_ATTR } from "@/domain/subtaskDrop";
import { useFullTextTip } from "@/components/shared/useFullTextTip";
import { useTaskCascade } from "@/hooks/useTaskCascade";
import { useT } from "@/i18n";
import { orderForPainting } from "@/domain/taskCascade";
import { boxHeight, staffingColor, workOf, estimateEffort, assignedEffort, allocOf, clamp as clampEffort } from "@/domain/graphEffort";
import { epicAtBox, epicBandsFor, epicBandRect, MIN_TASK_PX, compactLayout, newEpicSpan, isNewEpic, revealScrollDelta } from "@/domain/layout";
import { resizeHandleSizes } from "@/domain/resizeHandles";
import { resolveOverlaps } from "@/domain/overlap";
import { FILTER_LEFT_MARGIN_PX, alignForCompaction, focusForSpan, spanOfFilter } from "@/domain/filterFocus";
import { businessInSpan, dateForDay, isWeekend as isWeekendDay, todayIndex } from "@/domain/dateUtils";
import { buildTimeline } from "@/domain/timeline";
import { matchesCycleFilter } from "@/domain/cycleBoard";
import { stickyLabelShift, stickyLabelWidth } from "@/domain/stickyLabel";
import { labelOf } from "@/domain/seedLabels";
import { DONE_STATUS_ID, statusesForTask } from "@/domain/constants";
import { anchoredOffsetX, clampTimeScale, stepTimeScale } from "@/domain/timeScale";
import { BASE_DAY_WIDTH, CONTENT_MIN_HEIGHT, DENSITY_DAY_PX, colorForName, hexA, statusMetaInCycle, type Density } from "@/domain/constants";
import { useDebouncedText } from "@/hooks/useDebouncedText";
import { ResourceBadge } from "@/components/shared/ResourceBadge";
import { useCoarsePointer } from "@/hooks/useIsMobile";
import { recordMany, patchOp } from "@/stores/undoStore";
import { confirmAt } from "@/stores/confirmStore";
import { useI18nStore } from "@/stores/i18nStore";

function EpicNameInput({ name, color, disabled, onCommit }: { name: string; color: string; disabled: boolean; onCommit: (name: string) => void }) {
  const [local, onChange] = useDebouncedText(name, onCommit);
  return (
    <input
      value={local}
      onChange={(e) => onChange(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      disabled={disabled}
      className="mono bg-transparent"
      style={{ fontSize: 11, fontWeight: 700, color, letterSpacing: "0.02em", border: "none", outline: "none", width: Math.max(80, local.length * 7) }}
    />
  );
}

const clamp = clampEffort;

/**
 * How the reveal below finds a task box in the DOM. One constant for the
 * attribute and the selector that looks for it, because those two are exactly
 * the pair that drifts: rename the attribute and the reveal silently stops
 * finding anything, with nothing to fail.
 */
const FEATURE_ATTR = "data-feature-id";
/** Give up looking after this many frames (~half a second). The box has to
 * survive a store update, a render, `markAdded`, and another render before it
 * exists at all. */
/** Enough to outlast `--canvas-settle-ms` (360ms ≈ 22 frames) plus the frames
 * the box takes to exist at all. Bounded so a box that never stops moving
 * cannot poll forever. */
const REVEAL_MAX_FRAMES = 45;

/** Two frames' tops within this are the same position. Sub-pixel jitter from
 * `scale(viewZoom)` means an exact comparison never settles. */
const SETTLE_EPSILON_PX = 0.5;

/** Read per call rather than cached: the setting can change mid-session, and a
 * reader who turns it on is asking for the next movement to stop, not the one
 * after a reload. */
function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** How long the box flashes after `centerOnFeature`. */
const FLASH_MS = 1200;

/** How long the filter-driven view jump waits before moving. Long enough that
 * typing a search term doesn't yank the view on every keystroke, and that
 * backspacing a box empty settles into one move rather than a series. */
const FILTER_JUMP_MS = 400;


// The team leader's badge is squared off with an amber border (spec §3's
// "★ … rendered with a square badge"). Overrides ResourceBadge's circle for
// both of its branches — the linked-account photo and the initials fallback.
const LEAD_BADGE_STYLE: React.CSSProperties = {
  borderRadius: 4,
  border: "2px solid #F5A524",
  boxSizing: "border-box",
};

// Screen-space (post-viewZoom) distance from the left edge where "today"
// lands when opening a Pulse or jumping back to today — near the left
// rather than dead-center, so there's room to see what's coming up.
/** Fallback only — where today goes before the canvas has measured itself.
 * The real placement is a third of the visible canvas (see `todayMargin`). */
export const TODAY_LEFT_MARGIN_PX = 80;

/** Share of the visible canvas that sits to the LEFT of today. A quarter, so
 * three quarters of the width is left for what comes next — which is the
 * direction a roadmap is read in — while still showing what led up to now. */
export const TODAY_LEFT_FRACTION = 1 / 4;

/** How far from the canvas's left edge today should sit.
 *
 * A fixed 80px put today almost against the left panel, wasting the screen to
 * its right. `clientWidth` is measured on the scroller, which already excludes
 * the 320px left panel — so this tracks the panel being collapsed, and every
 * window size, without being told about either. */
/**
 * Room a travelling label needs before it stops (see `stickyLabelShift`).
 *
 * Covers the staffing dot, the gap and enough of the name to be worth reading.
 * Deliberately generous: stopping slightly early leaves the name legible on the
 * way out, where stopping late crushes it against the box's right edge.
 */
const STICKY_LABEL_RESERVE_PX = 120;

/** Room kept clear at the box's right edge for the pin / attachment / AI / done
 * icons, so a travelling name never runs under them. */
const STICKY_LABEL_ICON_ROOM_PX = 56;

export function todayMarginFor(containerWidth: number): number {
  return containerWidth > 0 ? Math.round(containerWidth * TODAY_LEFT_FRACTION) : TODAY_LEFT_MARGIN_PX;
}

export interface ViewRect { left: number; top: number; width: number; height: number }

/** Pixels of slack so a box clipped by rounding noise still counts as inside. */
export const IN_VIEW_TOLERANCE_PX = 2;
/** A box larger than the view can never be fully inside; it counts as visible
 *  when it overlaps at least this many px, or half the view, whichever is smaller. */
export const IN_VIEW_MIN_OVERLAP_PX = 100;

function axisInView(boxStart: number, boxSize: number, viewStart: number, viewSize: number, tol: number): boolean {
  const boxEnd = boxStart + boxSize;
  const viewEnd = viewStart + viewSize;
  if (boxStart >= viewStart - tol && boxEnd <= viewEnd + tol) return true; // fully inside
  if (boxSize <= viewSize) return false; // fits but is clipped: move it
  const overlap = Math.min(boxEnd, viewEnd) - Math.max(boxStart, viewStart);
  return overlap >= Math.min(IN_VIEW_MIN_OVERLAP_PX, viewSize / 2);
}

/** Is a box (screen rect, same space as `view`) visible enough to leave the
 *  canvas where it is? Fully inside on both axes, within `tolerance`; an axis
 *  where the box is bigger than the view passes on a meaningful overlap. */
export function isBoxInView(box: ViewRect, view: ViewRect, tolerance: number = IN_VIEW_TOLERANCE_PX): boolean {
  return (
    axisInView(box.left, box.width, view.left, view.width, tolerance) &&
    axisInView(box.top, box.height, view.top, view.height, tolerance)
  );
}

export interface CanvasViewHandle {
  fitRoadmap: () => void;
  zoomStep: (delta: number) => void;
  /** Step the horizontal time scale ×/÷ TIME_SCALE_STEP, anchored at `anchorClientX` (default: container centre). */
  timeScaleStep: (dir: 1 | -1, anchorClientX?: number) => void;
  /** Set an absolute time scale (clamped), anchored at `anchorClientX` (default: container centre). */
  setTimeScaleAnchored: (next: number, anchorClientX?: number) => void;
  /** Back to 100%, centred. */
  resetTimeScale: () => void;
  resetView: () => void;
  centerOnToday: () => void;
  centerOnDay: (day: number) => void;
  /** Scroll so the task's box is centred in the viewport and flash it for
   * `FLASH_MS`. A task that is not drawn (unknown id, hidden by the resource
   * filter) is ignored. Safe to call right after mount: if the layout is not
   * ready yet the request is held and resolved on the render that readies it. */
  centerOnFeature: (id: string) => void;
  /** With `epicId`, the task is created inside that epic, placed at `baseY`
   * (its band) instead of the viewport centre — how a Scoped Editor adds work
   * to an epic they own (Ownership-Spec §5). */
  addTaskAtCenter: (opts?: { epicId?: string; baseY?: number }) => Promise<string>;
  addEpicAtCenter: () => Promise<string>;
  /** Vertical scroll, for remembering where the reader was. Horizontal position
   * is `offsetX`, which the page already owns. */
  getScrollTop: () => number;
  restoreScrollTop: (value: number) => void;
}

/** Does this box, or any of its subtasks, carry the filtered resource? */
function matchesResourceFilter(box: { resources?: string[]; children?: { resources?: string[] }[] }, filterResource: string | null): boolean {
  if (!filterResource) return true;
  return (box.resources || []).includes(filterResource)
    || (box.children || []).some((c) => (c.resources || []).includes(filterResource));
}

interface CanvasViewProps {
  /** May this task be re-homed into that epic (Ownership-Spec OW6)? Absent = always. */
  canMoveToEpic?: (f: Feature, epicId: string | null) => boolean;
  graph: GraphConfig;
  density: Density;
  scale: number;
  setScale: React.Dispatch<React.SetStateAction<number>>;
  viewZoom: number;
  setViewZoom: React.Dispatch<React.SetStateAction<number>>;
  offsetX: number;
  setOffsetX: React.Dispatch<React.SetStateAction<number>>;
  epicsShrunk: boolean;
  showDelays: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  filterResource: string | null;
  featureQuery: string;
  featureStatusFilter: Set<string>;
  epicFilter: Set<string>;
  /** Cycles-Spec CY13. Empty = no filter, like every other filter here. */
  cycleFilter: Set<string>;
  /** What a task with no `cycleId` counts as (CY11) — every task created before
   * cycles shipped has none, so without this the filter hides most of an
   * existing Beat the first time it is used. */
  defaultCycleId: string;
  /** When true and a filter is active, non-matching tasks are hidden and the
   * matching ones are compacted (view-only); when false, non-matching tasks are
   * just dimmed in place. */
  compactFilter: boolean;
  /** "My Pulse": when set, only tasks involving one of these resource ids (the
   * viewer's linked account) count as matching. Null = off. */
  myResourceIds: string[] | null;
  /** Tasks that count as matching whatever the filters say — everything added
   * since the filter last changed. A new task matches almost no filter by
   * construction, so without this it is added, selected and invisible. Owned by
   * PulsePage, which decides when the exemption ends. */
  alwaysShowIds?: ReadonlySet<string>;
  /** Epics exempt from the filters, for the same reason and on the same terms:
   * a newly added epic has no tasks, so under "hide + compact" it is dropped
   * from the layout entirely and adding one appears to do nothing. */
  alwaysShowEpicIds?: ReadonlySet<string>;
  /** Day-index the vertical marker line sits on (a selectable reference date;
   * defaults to today). */
  referenceDay: number;
  /** The current day-index, for the "today" label. Optional: absent = read the
   * clock at render, which is the old behaviour. */
  today?: number;
  canEdit: boolean;
  /** Per-feature edit gate (a Scoped Editor edits what they lead, own or co-own
   * — Ownership-Spec §3); `canEdit` stays the Pulse-wide gate for adding/epics. */
  canEditFeature: (f: Feature) => boolean;
  /** Per-epic edit gate (Ownership-Spec §3): rename and resize a band. Absent =
   * `canEdit` for every epic. Deleting an epic stays `canEdit` (OW7). */
  canEditEpic?: (epicId: string) => boolean;
  onTimelineBoundsChange?: (bounds: { startDay: number; endDay: number; dayWidth: number }) => void;
}

type DragKind = "move" | "resize-left" | "resize-right" | "resize-effort";

export const CanvasView = forwardRef<CanvasViewHandle, CanvasViewProps>(function CanvasView(
  { graph, density, scale, setScale, viewZoom, setViewZoom, offsetX, setOffsetX, epicsShrunk, showDelays, selectedId, onSelect, filterResource, featureQuery, featureStatusFilter, epicFilter, cycleFilter, defaultCycleId, compactFilter, myResourceIds, alwaysShowIds, alwaysShowEpicIds, referenceDay, today, canEdit, canEditFeature, canEditEpic, canMoveToEpic, onTimelineBoundsChange },
  ref,
) {
  const coarse = useCoarsePointer();
  // Live subtask drag (Subtask-Move-Spec §4): which row is lifted, and where it
  // would land. Read here, not owned here — the drag may have started in the
  // Details panel.
  const subtaskDrag = useSubtaskDragStore((s) => s.drag);
  const subtaskTarget = useSubtaskDragStore((s) => (s.drag ? s.target : null));
  const epics = usePulseStore((s) => s.epics);
  const t = useT();
  const features = usePulseStore((s) => s.features);
  // Where the next new task goes, and when the cascade gives ground.
  const { nextPlacement, claim, claimedSlots } = useTaskCascade(features, graph);
  const resources = usePulseStore((s) => s.resources);
  const pulse = usePulseStore((s) => s.pulse);
  const patchFeature = usePulseStore((s) => s.patchFeature);
  const patchEpic = usePulseStore((s) => s.patchEpic);
  const addFeature = usePulseStore((s) => s.addFeature);
  const addEpic = usePulseStore((s) => s.addEpic);
  const removeEpic = usePulseStore((s) => s.removeEpic);
  // Resource docs use an opaque id as the canonical key (see types/index.ts
  // — unlike the prototype, where the 2-3 letter initials WERE the id);
  // anywhere we show a resource inline on the canvas, look up its initials
  // rather than rendering the raw id.
  const resourceById = useMemo(() => Object.fromEntries(resources.map((r) => [r.id, r])), [resources]);

  // Tracked live via actual key events (not a single pointerdown event's
  // ctrlKey/metaKey, which can be unreliable — e.g. macOS may reinterpret
  // Ctrl+click as a simulated right-click before a drag-start handler
  // sees it). Holding Ctrl/Cmd during a move-drag is what makes it a
  // deliberate epic-reassignment gesture — see handleDragMove.
  const ctrlHeldRef = useRef(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Meta") ctrlHeldRef.current = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Meta") ctrlHeldRef.current = false;
    };
    const onBlur = () => {
      ctrlHeldRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusRef = useRef<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashSeqRef = useRef(0);
  const [flash, setFlash] = useState<{ id: string; seq: number } | null>(null);
  const [containerWidth, setContainerWidth] = useState(1000);
  // Non-null while a two-finger pinch (Safari gesture) is in progress; also
  // makes single-finger drag/pan bail so the pinch isn't misread as a drag.
  const gestureRef = useRef<{ startZoom: number } | null>(null);
  const [dimHint, setDimHint] = useState<{ x: number; y: number; text: string } | null>(null);
  // Full-detail popover shown on hover for boxes too small to display
  // everything (thin/short tasks) — see the collapsed feature-box body.
  const [hoverCard, setHoverCard] = useState<{ x: number; y: number; box: Feature } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  // True mid-drag when, in compact/Layout mode, the user tries to move a box
  // vertically (blocked — the layout auto-packs Y). Drives a not-allowed cursor.
  const [vertBlocked, setVertBlocked] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [panArmed, setPanArmed] = useState(false);
  const [dragOverBoxId, setDragOverBoxId] = useState<string | null>(null);

  // "Drag overlay" — optimistic local render state during an active
  // box/epic drag, committed to Firestore on pointerup (+ a periodic
  // safety-net write for long drags) instead of on every pointermove.
  /**
   * The in-flight drag, applied over the stored features so the canvas follows
   * the pointer before anything is written.
   *
   * `lockY` pins the dragged box's ROW while the gesture lasts. In compact mode
   * the vertical layout is packed from the dates, so resizing a task changes
   * which lane it fits in — and the box would jump to another row mid-drag,
   * out from under the very handle being held. The pointer then sat on empty
   * canvas while the box resized somewhere else. Held still until release, when
   * it settles into its real row where the movement can actually be seen.
   */
  const [dragOverlay, setDragOverlay] = useState<{ id: string; patch: Partial<Feature>; lockY?: number } | null>(null);
  const [epicOverlay, setEpicOverlay] = useState<{ id: string; patch: Partial<Epic> } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) setContainerWidth(e.contentRect.width);
    });
    ro.observe(el);
    setContainerWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const dayWidth = BASE_DAY_WIDTH * scale * DENSITY_DAY_PX[density];
  const xForDay = useCallback((day: number) => offsetX + day * dayWidth, [offsetX, dayWidth]);

  const startDay = Math.floor(-offsetX / dayWidth) - 2;
  const endDay = Math.ceil((containerWidth / viewZoom - offsetX) / dayWidth) + 2;

  useEffect(() => {
    onTimelineBoundsChange?.({ startDay, endDay, dayWidth });
  }, [startDay, endDay, dayWidth, onTimelineBoundsChange]);

  // Kept fresh on every render but deliberately NOT depended on by the
  // useCallbacks/effects that read it below (handleDragMove, the
  // filter-jump effect) — reading via a ref means those don't need to be
  // recreated (and window listeners re-attached) every time features/
  // epics/pan-zoom change, while still never seeing stale values, even
  // mid-drag after a periodic Firestore sync updates `features`.
  const latestViewRef = useRef({ startDay, endDay, dayWidth, viewZoom, features, filterResource, epics, graph, epicsShrunk, containerWidth: 0 });
  latestViewRef.current = { startDay, endDay, dayWidth, viewZoom, features, filterResource, epics, graph, epicsShrunk, containerWidth: containerRef.current?.clientWidth ?? 0 };

  /** Was the toolbar filter active on the previous run? Distinguishes "the
   * filter was just cleared" from "there has never been one", which matters on
   * mount — see below. */
  const filterWasActive = useRef(false);

  // When the toolbar filter narrows the results, move to the part of the
  // filtered span worth looking at, if it isn't already on screen — a
  // dimmed-but-hidden-off-canvas match is as good as invisible. Debounced so
  // typing a search term doesn't yank the view on every keystroke.
  //
  // `filterFocus.ts` holds the rule and why: today when today falls inside the
  // span, the span's start against the left edge when it doesn't. It used to be
  // "the earliest match", full stop, which sent a long-running epic to work
  // finished months ago rather than to the part of it in flight.
  useEffect(() => {
    const q = featureQuery.trim().toLowerCase();
    const active = !!q || featureStatusFilter.size > 0 || epicFilter.size > 0 || cycleFilter.size > 0;
    const wasActive = filterWasActive.current;
    filterWasActive.current = active;

    // Clearing the filter comes back to today — the counterpart of the jump
    // that applying it caused, so turning a filter off returns you where you
    // were rather than leaving you wherever the epic happened to reach.
    //
    // Conditioned on the *transition*, not merely on "no filter is active":
    // this effect also runs on mount, and jumping there would overwrite the
    // per-Pulse saved view PulsePage has just restored (`pulseView.ts`) — you
    // would return to a Pulse and be pulled off the fortnight you left it on.
    if (!active) {
      if (!wasActive) return;
      const handle = setTimeout(() => {
        const { dayWidth: dw, viewZoom: vz, containerWidth: cw } = latestViewRef.current;
        setOffsetX(todayMarginFor(cw) / vz - dw * todayIndex());
      }, FILTER_JUMP_MS);
      return () => clearTimeout(handle);
    }

    const handle = setTimeout(() => {
      const { startDay: sd, endDay: ed, dayWidth: dw, viewZoom: vz, features: fs, filterResource: fr, containerWidth: cw } = latestViewRef.current;
      const matching = fs.filter((box) => {
        const matchesRes = matchesResourceFilter(box, fr);
        const matchesQuery = !q || (box.title || "").toLowerCase().includes(q) || (box.children || []).some((c) => (c.title || "").toLowerCase().includes(q));
        const matchesStatus = featureStatusFilter.size === 0 || featureStatusFilter.has(box.status);
        const matchesEpic = epicFilter.size === 0 || (box.epicId != null && epicFilter.has(box.epicId));
        const matchesCycle = matchesCycleFilter(box, cycleFilter, defaultCycleId);
        return matchesRes && matchesQuery && matchesStatus && matchesEpic && matchesCycle;
      });
      // Read through the ref rather than `latestViewRef`, which is assigned
      // during render ABOVE where the bands are computed and so cannot carry
      // them.
      const bands = epicFilter.size > 0 ? epicBandsRef.current.filter((b) => epicFilter.has(b.id)) : [];
      const focus = focusForSpan(spanOfFilter(matching, bands), todayIndex());
      if (!focus) return; // nothing matched — moving would only lose your place
      // Still only a rescue: if the day we would move to is already in view
      // there is nothing to fix, and yanking a view that is already showing the
      // right thing is its own bug.
      if (focus.day >= sd && focus.day <= ed) return;
      const margin = focus.align === "today" ? todayMarginFor(cw) : FILTER_LEFT_MARGIN_PX;
      setOffsetX(margin / vz - dw * focus.day);
    }, FILTER_JUMP_MS);
    return () => clearTimeout(handle);
  }, [featureQuery, featureStatusFilter, epicFilter, cycleFilter, defaultCycleId, setOffsetX]);

  const weekends = useMemo(() => {
    if (density !== "day") return [];
    const out: number[] = [];
    for (let d = startDay; d <= endDay; d++) if (isWeekendDay(d)) out.push(d);
    return out;
  }, [density, startDay, endDay]);

  const timeline = useMemo(() => buildTimeline(density, startDay, endDay), [density, startDay, endDay]);

  // Does a task match the active filters? (Same rule the render uses to dim.)
  const qLower = featureQuery.trim().toLowerCase();
  /** A box matches if it, or any of its subtasks, is assigned the resource.
   * Extracted because this predicate now decides visibility in three places —
   * the boxes, their plan ghosts, and the autoscroll bounds — and three copies
   * of it is how they end up disagreeing. */
  const filterActive = !!qLower || featureStatusFilter.size > 0 || epicFilter.size > 0 || cycleFilter.size > 0 || !!filterResource || !!myResourceIds;
  const matchOf = useCallback(
    (box: Feature) => {
      if (alwaysShowIds?.has(box.id)) return true;
      const mRes = !filterResource || (box.resources || []).includes(filterResource) || (box.children || []).some((c) => (c.resources || []).includes(filterResource));
      const mQuery = !qLower || (box.title || "").toLowerCase().includes(qLower) || (box.children || []).some((c) => (c.title || "").toLowerCase().includes(qLower));
      const mStatus = featureStatusFilter.size === 0 || featureStatusFilter.has(box.status);
      const mEpic = epicFilter.size === 0 || (box.epicId != null && epicFilter.has(box.epicId));
      const mCycle = matchesCycleFilter(box, cycleFilter, defaultCycleId);
      const mMine = !myResourceIds || (box.resources || []).some((r) => myResourceIds.includes(r)) || (box.children || []).some((c) => (c.resources || []).some((r) => myResourceIds.includes(r)));
      return mRes && mQuery && mStatus && mEpic && mCycle && mMine;
    },
    [filterResource, qLower, featureStatusFilter, epicFilter, cycleFilter, defaultCycleId, myResourceIds, alwaysShowIds],
  );

  // "Hide + compact" filter mode: keep only matching tasks and repack them
  // vertically (view-only — dates and the stored layout are untouched, so
  // clearing the filter restores the full view). Off unless the toolbar toggle
  // is on AND a filter is actually active.
  const compactFilterActive = compactFilter && filterActive;
  const compacted = useMemo(() => {
    if (!compactFilterActive) return null;
    const base = dragOverlay ? features.map((f) => (f.id === dragOverlay.id ? { ...f, ...dragOverlay.patch } : f)) : features;
    const visible = base.filter(matchOf);
    // Exempt epics survive with no visible features. Otherwise adding an epic
    // under a filter drops it here and the button appears to do nothing — the
    // epic exists, is selected, and is nowhere on screen.
    const epicsWithFeats = epics.filter((e) => alwaysShowEpicIds?.has(e.id) || visible.some((f) => f.epicId === e.id));
    const { epics: cEpics, featureYById } = compactLayout(epicsWithFeats, visible, graph, { shrunk: epicsShrunk });
    return {
      feats: visible.map((f) => ({
        // The dragged box keeps the row it was grabbed in — see `lockY`.
        ...f,
        y: f.id === dragOverlay?.id && dragOverlay.lockY != null ? dragOverlay.lockY : (featureYById[f.id] ?? f.y),
      })),
      eps: cEpics,
    };
  }, [compactFilterActive, features, dragOverlay, matchOf, epics, graph, epicsShrunk, alwaysShowEpicIds]);

  /**
   * Compaction repacks from the top of the canvas but leaves the scroller
   * alone, so the reader's old vertical position survives into a layout that no
   * longer has anything at it — cutting the first row in half, or hiding it.
   * Pin the viewport to the top of what was just packed, and put them back when
   * the filter lifts. `alignForCompaction` holds the rule and why.
   *
   * Keyed on the filter's VALUE, not on `compacted`, which is a fresh object on
   * every Firestore sync and every drag frame — depending on it would re-pin the
   * scroller mid-drag and while someone was reading. Changing the filter while
   * compacted does re-pin, deliberately: it is a new result set, and staying
   * scrolled down into the old one's empty space is the same bug.
   */
  const filterSignature = useMemo(
    () =>
      [
        qLower,
        [...featureStatusFilter].sort().join("|"),
        [...epicFilter].sort().join("|"),
        filterResource ?? "",
        (myResourceIds ?? []).join("|"),
      ].join("~"),
    [qLower, featureStatusFilter, epicFilter, filterResource, myResourceIds],
  );
  const scrollBeforeCompaction = useRef<number | null>(null);
  useEffect(() => {
    const cont = containerRef.current;
    if (!cont) return;
    const { scrollTop, remembered } = alignForCompaction(compactFilterActive, scrollBeforeCompaction.current, cont.scrollTop);
    scrollBeforeCompaction.current = remembered;
    if (scrollTop !== null) cont.scrollTop = scrollTop;
  }, [compactFilterActive, filterSignature]);

  /**
   * What `handleDragUp` needs to know at the moment a drag ends, read through a
   * ref for the reason `latestViewRef` above spells out: anything in that
   * callback's dependency array re-creates it, and `startDrag` registered the
   * PREVIOUS instance as the pointerup listener — so a mid-drag change would
   * leave `removeEventListener` unable to find its own handler, and the drag
   * would never let go.
   *
   * `graph` is the live one: it comes from a Firestore snapshot, so its object
   * identity changes whenever the pulse doc re-emits, which can happen while a
   * drag is in flight. Not `latestViewRef`, which is assigned above where
   * `compactFilterActive` is defined and cannot carry it.
   */
  const epicEditable = (id: string) => (canEditEpic ? canEditEpic(id) : canEdit);
  const dragCtxRef = useRef({ compactFilterActive, canEdit, graph });
  dragCtxRef.current = { compactFilterActive, canEdit, graph };
  const canMoveToEpicRef = useRef(canMoveToEpic);
  canMoveToEpicRef.current = canMoveToEpic;

  const displayFeatures = useMemo(
    () => {
      const base = compacted ? compacted.feats : dragOverlay ? features.map((f) => (f.id === dragOverlay.id ? { ...f, ...dragOverlay.patch } : f)) : features;
      // Cascade tasks paint last, so a new one is never buried under a task
      // that predates it — see orderForPainting.
      return orderForPainting(base, claimedSlots);
    },
    [compacted, features, dragOverlay, claimedSlots],
  );
  const displayEpics = useMemo(
    () => (compacted ? compacted.eps : epicOverlay ? epics.map((e) => (e.id === epicOverlay.id ? { ...e, ...epicOverlay.patch } : e)) : epics),
    [compacted, epics, epicOverlay],
  );

  const contentHeight = useMemo(
    () =>
      Math.max(
        CONTENT_MIN_HEIGHT,
        Math.max(0, ...displayFeatures.map((f) => f.y + boxHeight(f, graph))) + 260,
        Math.max(0, ...displayEpics.map((e) => e.y1)) + 120,
      ),
    [displayFeatures, displayEpics, graph],
  );

  // Auto-fit over ALL features, including the one being dragged: a plain
  // drag is meant to EXTEND the box's current epic to keep containing it,
  // never to reassign it. Epic reassignment happens only on an explicit
  // Ctrl/Cmd-drag, which computes its own one-off band set (excluding the
  // dragged box) in handleDragMove below.
  const epicBands = useMemo(
    () => epicBandsFor(displayEpics, displayFeatures, graph, { shrunk: epicsShrunk }),
    [displayEpics, displayFeatures, graph, epicsShrunk],
  );
  const epicBandsRef = useRef(epicBands);
  useEffect(() => {
    epicBandsRef.current = epicBands;
  }, [epicBands]);

  // ---- panning ----
  const panRef = useRef<{ startX: number; startY: number; origOffset: number; active: boolean; scroller: HTMLDivElement | null; origScroll: number; viewZoom: number } | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handlePanMove = useCallback((e: PointerEvent) => {
    const p = panRef.current;
    if (!p) return;
    if (gestureRef.current) return; // pinch in progress — don't pan
    if (!p.active) {
      if (Math.abs(e.clientX - p.startX) + Math.abs(e.clientY - p.startY) < 4) return;
      p.active = true;
      setIsPanning(true);
      if (longPressTimer.current) {
        clearTimeout(longPressTimer.current);
        longPressTimer.current = null;
      }
    }
    setOffsetX(p.origOffset + (e.clientX - p.startX) / (p.viewZoom || 1));
    if (p.scroller) p.scroller.scrollTop = p.origScroll - (e.clientY - p.startY);
  }, [setOffsetX]);

  const endPan = useCallback(() => {
    panRef.current = null;
    setIsPanning(false);
    setPanArmed(false);
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    window.removeEventListener("pointermove", handlePanMove);
    window.removeEventListener("pointerup", endPan);
  }, [handlePanMove]);

  const handlePanPointerDown = (e: React.PointerEvent) => {
    onSelect(null);
    setHoverCard(null); // tapping empty canvas dismisses any open info card
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    panRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origOffset: offsetX,
      active: false,
      scroller: containerRef.current,
      origScroll: containerRef.current ? containerRef.current.scrollTop : 0,
      viewZoom,
    };
    longPressTimer.current = setTimeout(() => setPanArmed(true), 250);
    window.addEventListener("pointermove", handlePanMove);
    window.addEventListener("pointerup", endPan);
  };

  const offsetXRef = useRef(offsetX);
  useEffect(() => {
    offsetXRef.current = offsetX;
  }, [offsetX]);

  const handleWheel = useCallback(
    (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      const cont = containerRef.current;
      if (!cont) return;
      const rect = cont.getBoundingClientRect();
      const mouseX = e.clientX - rect.left + cont.scrollLeft;
      setViewZoom((zPrev) => {
        const worldX = mouseX / zPrev - offsetXRef.current;
        const factor = Math.exp(-e.deltaY * 0.01);
        const next = clamp(Math.round(zPrev * factor * 100) / 100, 0.3, 2);
        setOffsetX(mouseX / next - worldX);
        return next;
      });
    },
    [setViewZoom, setOffsetX],
  );

  // Time-scale zoom, anchored. Reads everything through refs so it is safe to
  // call from gesture callbacks that close over stale render state.
  // anchorClientX is a viewport x; omitted = the container's horizontal centre.
  // Same mouseX math as handleWheel: canvas-x = (clientX - left + scrollLeft) / viewZoom.
  const timeScaleRef = useRef(scale);
  timeScaleRef.current = scale;
  const densityRef = useRef(density);
  densityRef.current = density;
  const applyTimeScale = useCallback(
    (nextRaw: number, anchorClientX?: number) => {
      const cont = containerRef.current;
      const next = clampTimeScale(nextRaw);
      const prev = timeScaleRef.current;
      if (next === prev) return;
      const rect = cont?.getBoundingClientRect();
      const left = rect?.left ?? 0;
      const clientX = anchorClientX ?? left + (cont?.clientWidth ?? 0) / 2;
      const vz = latestViewRef.current.viewZoom || 1;
      const anchorCanvasX = (clientX - left + (cont?.scrollLeft ?? 0)) / vz;
      const unit = BASE_DAY_WIDTH * DENSITY_DAY_PX[densityRef.current];
      const nextOffsetX = anchoredOffsetX({ offsetX: offsetXRef.current, oldDayWidth: unit * prev, newDayWidth: unit * next, anchorCanvasX });
      // Keep the refs current so a second call in the same tick (pinch frames)
      // composes instead of reading the previous render's values.
      timeScaleRef.current = next;
      offsetXRef.current = nextOffsetX;
      setOffsetX(nextOffsetX);
      setScale(next);
    },
    [setOffsetX, setScale],
  );

  // Safari (iPad) pinch-zoom: gesturechange carries a cumulative `scale`
  // relative to gesturestart. Zoom viewZoom around the pinch centre, matching
  // the wheel zoom's keep-the-point-under-the-cursor math.
  const handleGestureStart = useCallback((e: Event) => {
    e.preventDefault();
    gestureRef.current = { startZoom: latestViewRef.current.viewZoom };
  }, []);
  const handleGestureChange = useCallback(
    (e: Event) => {
      e.preventDefault();
      const g = gestureRef.current;
      const cont = containerRef.current;
      if (!g || !cont) return;
      const ge = e as unknown as { scale: number; clientX: number };
      const rect = cont.getBoundingClientRect();
      const mouseX = ge.clientX - rect.left + cont.scrollLeft;
      const next = clamp(Math.round(g.startZoom * ge.scale * 100) / 100, 0.3, 2);
      setViewZoom((zPrev) => {
        const worldX = mouseX / zPrev - offsetXRef.current;
        setOffsetX(mouseX / next - worldX);
        return next;
      });
    },
    [setViewZoom, setOffsetX],
  );
  const handleGestureEnd = useCallback((e: Event) => {
    e.preventDefault();
    gestureRef.current = null;
  }, []);

  useEffect(() => {
    const cont = containerRef.current;
    if (!cont) return;
    const wheelOpt: AddEventListenerOptions = { passive: false };
    cont.addEventListener("wheel", handleWheel, wheelOpt);
    cont.addEventListener("gesturestart", handleGestureStart, wheelOpt);
    cont.addEventListener("gesturechange", handleGestureChange, wheelOpt);
    cont.addEventListener("gestureend", handleGestureEnd, wheelOpt);
    return () => {
      cont.removeEventListener("wheel", handleWheel, wheelOpt);
      cont.removeEventListener("gesturestart", handleGestureStart, wheelOpt);
      cont.removeEventListener("gesturechange", handleGestureChange, wheelOpt);
      cont.removeEventListener("gestureend", handleGestureEnd, wheelOpt);
    };
  }, [handleWheel, handleGestureStart, handleGestureChange, handleGestureEnd]);

  // ---- Ruler: two-finger zoom changes the timeline WIDTH (timeScale), not viewZoom ----
  // The ruler is a sibling above the canvas container, so the container's
  // wheel/gesture listeners never see events here; there are no window-level
  // wheel/gesture listeners either. Plain wheel over the ruler has no handler
  // (unchanged). Three input paths, one rule against double-handling:
  //  - wheel+ctrl/meta (desktop pinch, ctrl+wheel)
  //  - Safari `gesture*` events (macOS/iOS). Where GestureEvent exists, the
  //    pointer-pinch path below is DISABLED: iOS fires both, and gesture events
  //    carry a ready-made cumulative scale, so they are the single source there.
  //  - Pointer Events with 2 touches (Chrome/Android and other non-gesture browsers)
  const rulerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = rulerRef.current;
    if (!el) return;
    const opt: AddEventListenerOptions = { passive: false };

    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      applyTimeScale(timeScaleRef.current * Math.exp(-e.deltaY * 0.01), e.clientX);
    };

    let gesture: { startScale: number; anchorX: number } | null = null;
    const rulerCentreX = () => {
      const r = el.getBoundingClientRect();
      return r.left + r.width / 2;
    };
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const cx = (e as unknown as { clientX?: number }).clientX;
      gesture = { startScale: timeScaleRef.current, anchorX: typeof cx === "number" && Number.isFinite(cx) ? cx : rulerCentreX() };
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (!gesture) return;
      applyTimeScale(gesture.startScale * (e as unknown as { scale: number }).scale, gesture.anchorX);
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      gesture = null;
    };

    const hasGestureEvents = typeof window !== "undefined" && "GestureEvent" in window;
    const touches = new Map<number, { x: number; y: number }>();
    let pinch: { startScale: number; startDist: number } | null = null;
    let raf = 0;
    let pending: { next: number; anchor: number } | null = null;
    const flush = () => {
      raf = 0;
      if (!pending) return;
      const { next, anchor } = pending;
      pending = null;
      applyTimeScale(next, anchor);
    };
    const endPinch = () => {
      pinch = null;
      pending = null;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    };
    const twoPoints = () => {
      const [a, b] = Array.from(touches.values());
      return a && b ? [a, b] as const : null;
    };
    const onPointerDown = (e: PointerEvent) => {
      if (hasGestureEvents || e.pointerType !== "touch") return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      if (touches.size === 2) {
        const pts = twoPoints();
        if (pts) pinch = { startScale: timeScaleRef.current, startDist: pinchDistance(pts[0], pts[1]) };
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!pinch || touches.size !== 2) return;
      const pts = twoPoints();
      if (!pts) return;
      pending = {
        next: pinch.startScale * pinchRatio(pinch.startDist, pinchDistance(pts[0], pts[1])),
        anchor: (pts[0].x + pts[1].x) / 2,
      };
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const onPointerEnd = (e: PointerEvent) => {
      if (!touches.delete(e.pointerId)) return;
      try { el.releasePointerCapture(e.pointerId); } catch { /* already released */ }
      if (touches.size < 2) endPinch();
    };

    el.addEventListener("wheel", onWheel, opt);
    el.addEventListener("gesturestart", onGestureStart, opt);
    el.addEventListener("gesturechange", onGestureChange, opt);
    el.addEventListener("gestureend", onGestureEnd, opt);
    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerEnd);
    el.addEventListener("pointercancel", onPointerEnd);
    return () => {
      endPinch();
      el.removeEventListener("wheel", onWheel, opt);
      el.removeEventListener("gesturestart", onGestureStart, opt);
      el.removeEventListener("gesturechange", onGestureChange, opt);
      el.removeEventListener("gestureend", onGestureEnd, opt);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", onPointerEnd);
      el.removeEventListener("pointercancel", onPointerEnd);
    };
  }, [applyTimeScale]);

  // ---- box drag/resize ----
  const dragRef = useRef<{ kind: DragKind; id: string; startX: number; startY: number; orig: Feature; dayWidth: number; viewZoom: number; lastWrite: number; xOnly?: boolean } | null>(null);
  const latestPatchRef = useRef<Partial<Feature> | null>(null);

  // The reader's language, not en-US. This was hardcoded while it only fed a
  // plan-ghost tooltip; the hover card now shows a task's dates prominently, and
  // an English date in a Spanish product is the kind of thing nobody reports and
  // everybody notices.
  const lang = useI18nStore((st) => st.lang);
  const fmtDate = useCallback(
    (day: number) => dateForDay(day).toLocaleDateString(lang, { month: "short", day: "numeric", timeZone: "UTC" }),
    [lang],
  );

  const handleDragMove = useCallback(
    (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (gestureRef.current) return; // pinch in progress — don't move the box
      const vz = d.viewZoom || 1;
      const dx = (e.clientX - d.startX) / vz;
      const dy = (e.clientY - d.startY) / vz;
      const deltaDays = Math.round(dx / d.dayWidth);
      let patch: Partial<Feature> = {};

      if (d.kind === "move" && d.xOnly) {
        // Compact/Layout mode: dates only. Vertical drag is ignored (the layout
        // auto-packs Y); surface that with a not-allowed cursor + hint when the
        // user tries to move up/down.
        const nx = d.orig.x + deltaDays;
        const span = `${fmtDate(nx)} → ${fmtDate(nx + d.orig.duration)}`;
        const tryingVertical = Math.abs(dy) > graph.stepPx;
        setVertBlocked(tryingVertical);
        patch = { x: nx };
        setDimHint({ x: e.clientX, y: e.clientY, text: tryingVertical ? `${span} · ↕ turn off Layout to move rows` : `${span} · ⟷ dates only` });
      } else if (d.kind === "move") {
        const nx = d.orig.x + deltaDays;
        const ny = Math.max(6, d.orig.y + dy);
        const span = `${fmtDate(nx)} → ${fmtDate(nx + d.orig.duration)}`;
        // Re-home the box into whichever epic it's dropped inside when the
        // user asks for it with Ctrl/Cmd — or when the box has no epic at
        // all, since then there's no current epic for a plain drag to
        // "extend" and dropping it into one can only mean joining it.
        const reassign = ctrlHeldRef.current || d.orig.epicId == null;
        if (reassign) {
          // Excluding the box from the band computation matters: otherwise
          // its own epic's band just stretches along with it and it can
          // never test as being anywhere else.
          const { epics: latestEpics, features: latestFeatures, graph: latestGraph, epicsShrunk: latestShrunk } = latestViewRef.current;
          const bandsExcludingThis = epicBandsFor(latestEpics, latestFeatures.filter((f) => f.id !== d.id), latestGraph, { shrunk: latestShrunk });
          const hitEpicId = epicAtBox(bandsExcludingThis, nx + d.orig.duration / 2, ny + boxHeight(d.orig, latestGraph) / 2);
          // A Scoped Editor may not drop a task somewhere that takes it out of
          // their reach (OW6): keep the current epic, move x/y only.
          const check = canMoveToEpicRef.current;
          const { epicId, blocked } = resolveDropEpic(
            d.orig.epicId,
            hitEpicId,
            !check || check(d.orig, hitEpicId),
          );
          if (blocked) {
            patch = { x: nx, y: ny };
            const curName = epicBandsRef.current.find((ep) => ep.id === d.orig.epicId)?.name ?? "";
            setDimHint({ x: e.clientX, y: e.clientY, text: `${span} · ${curName} · can't move here` });
          } else {
            patch = { x: nx, y: ny, epicId };
            const epName = epicId ? (bandsExcludingThis.find((ep) => ep.id === epicId)?.name ?? "") : "no epic";
            setDimHint({ x: e.clientX, y: e.clientY, text: `${span} · → ${epName}` });
          }
        } else {
          // Plain drag of a box that already has an epic: leave epicId
          // untouched and let that epic's band auto-fit-extend to keep
          // containing it.
          patch = { x: nx, y: ny };
          const epName = epicBandsRef.current.find((ep) => ep.id === d.orig.epicId)?.name ?? "";
          setDimHint({ x: e.clientX, y: e.clientY, text: `${span} · ${epName} · ⌃ to re-assign` });
        }
      } else if (d.kind === "resize-right") {
        const nd = Math.max(1, d.orig.duration + deltaDays);
        const wdNew = d.orig.useWeekends ? nd : businessInSpan(d.orig.x, nd);
        patch = { duration: nd };
        setDimHint({ x: e.clientX, y: e.clientY, text: `⟷ elapsed ${wdNew}wd` });
      } else if (d.kind === "resize-left") {
        let nx = d.orig.x + deltaDays;
        let nd = d.orig.duration - deltaDays;
        if (nd < 1) {
          nd = 1;
          nx = d.orig.x + d.orig.duration - 1;
        }
        const wdNew = d.orig.useWeekends ? nd : businessInSpan(nx, nd);
        patch = { x: nx, duration: nd };
        setDimHint({ x: e.clientX, y: e.clientY, text: `⟷ elapsed ${wdNew}wd` });
      } else if (d.kind === "resize-effort") {
        const workOld = d.orig.work != null ? d.orig.work : 1;
        const stepsDelta = Math.round(dy / graph.stepPx);
        const nw = Math.max(graph.workPerStep, workOld + stepsDelta * graph.workPerStep);
        patch = { work: nw };
        setDimHint({ x: e.clientX, y: e.clientY, text: `↕ work ${nw}` });
      }

      latestPatchRef.current = patch;
      // `d.orig` is the box as it was RENDERED when grabbed, so in compact mode
      // its `y` is the packed row, which is what has to be held. Only pinned
      // there: outside compact mode `y` is stored, a move drag sets it from the
      // pointer, and pinning would stop the box following the cursor.
      setDragOverlay({ id: d.id, patch, lockY: d.xOnly || d.kind !== "move" ? d.orig.y : undefined });

      const now = performance.now();
      if (now - d.lastWrite > 500) {
        d.lastWrite = now;
        // Intermediate frames don't record — the whole gesture becomes one
        // undo entry, captured on pointer-up from the pre-drag `orig`.
        void patchFeature(d.id, patch, { record: false });
      }
    },
    [fmtDate, graph, patchFeature],
  );

  /**
   * Scroll a task into view once it has actually been RENDERED.
   *
   * The old reveal did the arithmetic itself — `y * viewZoom` against the
   * scroller — and that is only where the box is when nothing has moved it.
   * Under "hide + compact" the vertical layout is repacked, and a new task
   * belongs to no epic, so `compactLayout` puts it after every epic band, at
   * the very bottom. The reveal therefore scrolled to an empty patch of canvas
   * near where the reader already was, while the task sat far below the fold —
   * which is exactly "I added a task and cannot see it".
   *
   * Measuring the real node instead of re-deriving the layout is also the
   * difference between one source of truth and two: the packing rules live in
   * `compactLayout`, and a second copy here would drift from them.
   *
   * It has to wait, for two reasons.
   *
   * **The box may not exist yet.** After a create, the store update has to land
   * and then `markAdded` has to grant the filter exemption that lets it render
   * at all.
   *
   * **And it may still be moving.** `.canvas-settle` glides the box to its new
   * row over `--canvas-settle-ms`. Measure on the first frame and the box is
   * still where it started — which is usually on screen, so the delta comes out
   * zero and nothing scrolls at all. So this waits for two consecutive frames
   * to agree on the box's top before measuring.
   *
   * This wait was written, then deleted as unprovable — `revealOnDrag.check.mjs`
   * gave identical results with and without it — and then restored when the
   * reason came out: an inline `transition: opacity` on the box was cancelling
   * `.canvas-settle` entirely, so the box was jumping, and there was nothing to
   * wait for. With the settle actually running, removing this wait fails that
   * check. Both facts are worth keeping: the wait is required, and a mutation
   * that proves nothing may be telling you the thing it tests is switched off.
   *
   * Waiting for it to *stop* rather than sleeping for the duration keeps that
   * number in the stylesheet alone. It also falls out correctly under
   * `prefers-reduced-motion`, where there is no glide and the first pair of
   * frames already agree.
   *
   * Polls a bounded number of frames and gives up quietly: failing to scroll is
   * a much smaller problem than scrolling somewhere wrong.
   */
  const revealFeature = useCallback((id: string) => {
    let frames = 0;
    let lastTop: number | null = null;
    const tick = () => {
      const cont = containerRef.current;
      const node = cont?.querySelector<HTMLElement>(`[${FEATURE_ATTR}="${CSS.escape(id)}"]`);
      if (!node) {
        if (frames++ < REVEAL_MAX_FRAMES) requestAnimationFrame(tick);
        return;
      }
      const rect = node.getBoundingClientRect();
      const settled = lastTop !== null && Math.abs(rect.top - lastTop) < SETTLE_EPSILON_PX;
      if (!settled && frames++ < REVEAL_MAX_FRAMES) {
        lastTop = rect.top;
        requestAnimationFrame(tick);
        return;
      }
      // Only a rescue: `revealScrollDelta` returns 0 for a box already fully on
      // screen, so this leaves an unmoved reader alone.
      const delta = revealScrollDelta(rect, cont!.getBoundingClientRect());
      if (delta === 0) return;
      // Smooth, so the canvas is seen to follow the task rather than cutting to
      // it — the reader has to keep track of where their work went. Instant
      // under reduced motion, where a scroll they did not ask for is exactly
      // the kind of movement that setting exists to stop.
      cont!.scrollTo({
        top: cont!.scrollTop + delta,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    };
    requestAnimationFrame(tick);
  }, []);

  const handleDragUp = useCallback(() => {
    const d = dragRef.current;
    const finalPatch = latestPatchRef.current;
    if (d && finalPatch) {
      void patchFeature(d.id, finalPatch, { record: false });

      /**
       * Make room for where the task ended up.
       *
       * Until now nothing did: stretch a task over its neighbour, or drop it on
       * one, and the two simply sat on top of each other. The rearrangement
       * people had seen was `compactLayout`, which only runs in "hide +
       * compact" filter mode — so the canvas reacted to a drag under a filter
       * and ignored the identical drag without one.
       *
       * On release rather than during the drag, deliberately. Mid-gesture the
       * target keeps changing, so neighbours would shuffle on every frame and
       * commit a stream of writes for positions nobody chose. Settling once, on
       * the position actually picked, is both calmer to watch and one write per
       * displaced task. The `.canvas-settle` transition animates the result.
       *
       * Skipped in compact mode, which already owns the vertical layout and
       * would fight this; and skipped for anyone without full edit rights,
       * whose writes to a neighbour the rules would refuse anyway (a Task Lead
       * may edit the tasks they lead, not rearrange rows around them).
       */
      const store = usePulseStore.getState();
      const pid = store.pulseId;
      const ctx = dragCtxRef.current;
      const displaced =
        ctx.compactFilterActive || !ctx.canEdit
          ? []
          : resolveOverlaps(
              store.features.map((f) => (f.id === d.id ? { ...f, ...finalPatch } : f)),
              d.id,
              (f) => boxHeight(f, ctx.graph),
            );
      for (const m of displaced) void patchFeature(m.id, { y: m.y }, { record: false });

      // One undo entry for the whole gesture: the drag AND everything it
      // pushed aside (Undo-Spec §5). Recorded separately, an undo would put the
      // task back and leave the neighbours displaced — a state the user never
      // saw and could not have produced.
      const label = d.kind === "move" ? "Move task" : d.kind === "resize-effort" ? "Change work" : "Resize task";
      if (pid) {
        const before = new Map(store.features.map((f) => [f.id, f]));
        recordMany(label, pid, [
          patchOp("feature", d.id, d.orig as unknown as Record<string, unknown>, finalPatch),
          ...displaced.map((m) =>
            patchOp("feature", m.id, (before.get(m.id) ?? {}) as unknown as Record<string, unknown>, { y: m.y }),
          ),
        ]);
      }

      /**
       * Follow the task to wherever the repack put it.
       *
       * A drag can move a box a long way vertically without the reader asking
       * for it. Under "hide + compact" the layout is repacked on every change,
       * and `packLanes` assigns lanes by what overlaps in time — so dragging a
       * task's dates sideways can drop it into a different lane, in a different
       * epic band, hundreds of pixels from where the gesture ended. Outside
       * compact mode the same thing happens to a *resized* box whose new height
       * no longer fits its row.
       *
       * The box does glide there — `.canvas-settle` animates it — but a smooth
       * exit off the bottom of the viewport is still an exit. Up to now nothing
       * scrolled after it, so the answer to "where did my task go?" was to go
       * and look for it.
       *
       * `revealFeature` waits for the settle to finish before measuring, and
       * does nothing at all when the box is already fully visible — which is
       * the common case, so an ordinary nudge of a task still leaves the canvas
       * exactly where the reader put it.
       */
      revealFeature(d.id);
    }
    dragRef.current = null;
    latestPatchRef.current = null;
    setDragId(null);
    setVertBlocked(false);
    setDimHint(null);
    setDragOverlay(null);
    window.removeEventListener("pointermove", handleDragMove);
    window.removeEventListener("pointerup", handleDragUp);
  }, [handleDragMove, patchFeature, revealFeature]);

  const startDrag = (kind: DragKind, box: Feature, e: React.PointerEvent, xOnly = false) => {
    // Selection must happen for everyone (viewers included) and must stop the
    // event before it bubbles to the canvas's deselect handler — do both first,
    // then gate the actual drag. A viewer or a locked/done task can be selected
    // (to inspect / reopen) but not moved or resized.
    e.stopPropagation();
    onSelect(box.id);
    if (!canEditFeature(box) || box.status === "done") return;
    setDragId(box.id);
    // `xOnly` = compact/Layout mode: the vertical layout is auto-packed, so a
    // move may only change dates (x); vertical reposition / epic-reassign are
    // blocked (see handleDragMove).
    dragRef.current = { kind, id: box.id, startX: e.clientX, startY: e.clientY, orig: box, dayWidth, viewZoom, lastWrite: performance.now(), xOnly };
    window.addEventListener("pointermove", handleDragMove);
    window.addEventListener("pointerup", handleDragUp);
  };

  // Touch gesture on a task box: a quick tap shows the info card, a long-press
  // selects it (opens the details panel), and a drag past a small threshold
  // moves it. On mouse, fall back to the normal press-to-select/drag.
  const startBoxInteraction = (box: Feature, e: React.PointerEvent) => {
    // In compact/Layout mode the vertical layout is auto-packed, so a move may
    // only change dates (x) — vertical reposition/epic-reassign fight the reflow
    // and are blocked with feedback (handleDragMove). Resize handles work as
    // normal (they call startDrag directly). Horizontal-only when compact.
    const xOnly = compactFilterActive;
    if (!coarse) {
      startDrag("move", box, e, xOnly);
      return;
    }
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    let resolved = false;
    let timer = 0;
    const remove = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      clearTimeout(timer);
    };
    function onMove(ev: PointerEvent) {
      if (resolved) return;
      if (gestureRef.current) { resolved = true; remove(); return; } // pinch — cancel tap/drag
      if (Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) <= 8) return;
      resolved = true;
      remove();
      setHoverCard(null);
      // Drag = move the task (locked/done tasks and non-editors can't move).
      if (canEditFeature(box) && box.status !== "done") {
        onSelect(box.id);
        setDragId(box.id);
        dragRef.current = { kind: "move", id: box.id, startX, startY, orig: box, dayWidth, viewZoom, lastWrite: performance.now(), xOnly: compactFilterActive };
        window.addEventListener("pointermove", handleDragMove);
        window.addEventListener("pointerup", handleDragUp);
      }
    }
    function onUp() {
      if (!resolved) {
        resolved = true;
        // tap -> toggle the info card (tapping the same task again dismisses it)
        setHoverCard((h) => (h && h.box.id === box.id ? null : { x: startX, y: startY, box }));
      }
      remove();
    }
    timer = window.setTimeout(() => {
      if (resolved) return;
      resolved = true;
      remove();
      setHoverCard(null);
      onSelect(selectedId === box.id ? null : box.id); // long-press -> toggle select
    }, 500);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const toggleCollapsed = (feature: Feature, e: React.MouseEvent) => {
    e.stopPropagation();
    void patchFeature(feature.id, { collapsed: !feature.collapsed });
  };

  // ---- epic resize ----
  const epicResizeRef = useRef<{ edge: string; id: string; startX: number; startY: number; band: { y0: number; y1: number; minX?: number; maxX?: number }; dayWidth: number; viewZoom: number } | null>(null);
  const epicLatestPatchRef = useRef<Partial<Epic> | null>(null);

  const onEpicResizeMove = useCallback(
    (e: PointerEvent) => {
      const r = epicResizeRef.current;
      if (!r) return;
      const vz = r.viewZoom || 1;
      const dy = (e.clientY - r.startY) / vz;
      const dDays = Math.round(((e.clientX - r.startX) / vz) / r.dayWidth);
      const patch: Partial<Epic> = {};
      if (r.edge.includes("top")) patch.manualY0 = Math.round(r.band.y0 + dy);
      if (r.edge.includes("bottom")) patch.manualY1 = Math.round(r.band.y1 + dy);
      if (r.edge.includes("left")) patch.manualMinX = (r.band.minX ?? 0) + dDays;
      if (r.edge.includes("right")) patch.manualMaxX = (r.band.maxX ?? 0) + dDays;
      epicLatestPatchRef.current = patch;
      setEpicOverlay({ id: r.id, patch });
    },
    [],
  );

  const onEpicResizeUp = useCallback(() => {
    const r = epicResizeRef.current;
    if (r && epicLatestPatchRef.current) void patchEpic(r.id, epicLatestPatchRef.current);
    epicResizeRef.current = null;
    epicLatestPatchRef.current = null;
    setEpicOverlay(null);
    window.removeEventListener("pointermove", onEpicResizeMove);
    window.removeEventListener("pointerup", onEpicResizeUp);
  }, [onEpicResizeMove, patchEpic]);

  const startEpicResize = (edge: string, band: { id: string; y0: number; y1: number; minX?: number; maxX?: number }, e: React.PointerEvent) => {
    // The compacted bands are view-only positions; resizing would persist the
    // wrong geometry, so it's disabled while compact-filtering.
    if (!epicEditable(band.id) || compactFilterActive) return;
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    epicResizeRef.current = { edge, id: band.id, startX: e.clientX, startY: e.clientY, band, dayWidth, viewZoom };
    window.addEventListener("pointermove", onEpicResizeMove);
    window.addEventListener("pointerup", onEpicResizeUp);
  };


  // ---- centre on a task + flash it (`centerOnFeature`) ----
  // The request is parked in a ref and resolved by `tryFocusPending`, which runs
  // both straight from the handle and after every render. A parent that calls
  // this from its mount effect can beat the layout (tasks not loaded yet, the
  // container not measured), and waiting for the next render beats guessing a
  // timeout. It is dropped as soon as the layout is ready and the task is not
  // drawn, so a stale request cannot fire later when the task reappears.
  const tryFocusPending = () => {
    const id = pendingFocusRef.current;
    if (!id) return;
    const cont = containerRef.current;
    if (!cont || cont.clientWidth <= 0 || displayFeatures.length === 0) return; // not ready: keep it
    pendingFocusRef.current = null;
    const box = displayFeatures.find((f) => f.id === id);
    if (!box) return;
    if (!(alwaysShowIds?.has(id) || matchesResourceFilter(box, filterResource))) return; // not drawn
    const widthPx = Math.max(box.duration * dayWidth, MIN_TASK_PX);
    const heightPx = epicsShrunk ? 26 : boxHeight(box, graph);
    // The content is scaled by viewZoom from its top-left, so a world coordinate
    // lands on screen at viewZoom * (offsetX + world). Horizontal position is
    // `offsetX` (the scroller is overflow-x hidden), vertical is real scrollTop.
    // The ruler is a sibling above the scroller, so nothing overlays the
    // scroller's own client area: the visible area is (0,0,clientW,clientH).
    // Read offsetX from the ref (kept current by the wheel/pinch paths too).
    const curOffsetX = offsetXRef.current;
    const onScreen: ViewRect = {
      left: viewZoom * (curOffsetX + box.x * dayWidth),
      top: viewZoom * box.y - cont.scrollTop,
      width: viewZoom * widthPx,
      height: viewZoom * heightPx,
    };
    // Already visible: leave pan and zoom alone, just flash.
    if (!isBoxInView(onScreen, { left: 0, top: 0, width: cont.clientWidth, height: cont.clientHeight })) {
      setOffsetX(cont.clientWidth / (2 * viewZoom) - (box.x * dayWidth + widthPx / 2));
      const targetTop = (box.y + heightPx / 2) * viewZoom - cont.clientHeight / 2;
      cont.scrollTop = clamp(targetTop, 0, Math.max(0, cont.scrollHeight - cont.clientHeight));
    }
    if (flashTimerRef.current != null) clearTimeout(flashTimerRef.current);
    flashSeqRef.current += 1;
    setFlash({ id, seq: flashSeqRef.current });
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      setFlash(null);
    }, FLASH_MS);
  };
  // Every render, guarded by the ref: cheap, and the readiness it waits on
  // (features arriving, the container being measured) all arrive as renders.
  useEffect(() => {
    if (pendingFocusRef.current) tryFocusPending();
  });
  useEffect(
    () => () => {
      if (flashTimerRef.current != null) clearTimeout(flashTimerRef.current);
    },
    [],
  );

  // ---- imperative handle for the toolbar ----
  const todayMargin = () => todayMarginFor(containerRef.current?.clientWidth ?? 0);

  useImperativeHandle(ref, () => ({
    fitRoadmap: () => {
      // Horizontal extent across BOTH tasks and epic bands (a manually-widened
      // epic can reach past its tasks).
      const bands = epicBands.filter((b) => b.minX != null && b.maxX != null);
      const starts = [...displayFeatures.map((f) => f.x), ...bands.map((b) => b.minX as number)];
      const ends = [...displayFeatures.map((f) => f.x + f.duration), ...bands.map((b) => b.maxX as number)];
      const cont = containerRef.current;
      const width = cont?.clientWidth ?? containerWidth;
      const height = cont?.clientHeight ?? 400;
      if (starts.length === 0) {
        setViewZoom(1);
        setOffsetX(todayMargin() - dayWidth * todayIndex());
        return;
      }
      const minDay = Math.min(...starts);
      const maxDay = Math.max(...ends);
      // The canvas scales in BOTH axes, so fit to whichever is the binding
      // constraint — otherwise tall roadmaps stay cut off after a "fit".
      const yMax = Math.max(1, ...displayFeatures.map((f) => f.y + boxHeight(f, graph)), ...epicBands.map((b) => b.y1));
      const marginX = 32;
      const marginY = 24;
      const zX = Math.max(120, width - marginX * 2) / Math.max(1, (maxDay - minDay) * dayWidth);
      const zY = Math.max(80, height - marginY * 2) / yMax;
      const z = clamp(Math.round(Math.min(zX, zY) * 100) / 100, 0.1, 1);
      setViewZoom(z);
      setOffsetX(marginX / z - minDay * dayWidth);
      if (cont) cont.scrollTop = 0;
    },
    // Zoom in/out by a step, anchored at the CENTRE of the visible viewport —
    // whatever is in front of you stays fixed and the roadmap scales around it
    // (the same "keep the point in place" the trackpad pinch does at the
    // cursor, minus the cursor).
    zoomStep: (delta: number) => {
      const anchor = (containerRef.current?.clientWidth ?? containerWidth) / 2;
      setViewZoom((zPrev) => {
        const next = clamp(Math.round((zPrev + delta) * 100) / 100, 0.2, 2);
        const worldX = anchor / zPrev - offsetXRef.current;
        setOffsetX(anchor / next - worldX);
        return next;
      });
    },
    timeScaleStep: (dir, anchorClientX) => applyTimeScale(stepTimeScale(timeScaleRef.current, dir), anchorClientX),
    setTimeScaleAnchored: (next, anchorClientX) => applyTimeScale(next, anchorClientX),
    resetTimeScale: () => applyTimeScale(1),
    resetView: () => {
      setViewZoom(1);
      setOffsetX(todayMargin() / 1 - dayWidth * todayIndex());
    },
    centerOnToday: () => {
      setOffsetX(todayMargin() / viewZoom - dayWidth * todayIndex());
    },
    centerOnDay: (day: number) => {
      setOffsetX(todayMargin() / viewZoom - dayWidth * day);
    },
    centerOnFeature: (id: string) => {
      pendingFocusRef.current = id;
      tryFocusPending();
    },
    addTaskAtCenter: async (opts) => {
      const cont = containerRef.current;
      const scrollTop = cont ? cont.scrollTop : 0;
      const visH = cont ? cont.clientHeight : 400;
      const baseY = opts?.baseY ?? Math.max(10, Math.round((scrollTop + visH / 2) / viewZoom) - 40);
      // New tasks always start at today's date, regardless of where the canvas
      // is currently scrolled horizontally — offset by the cascade so a second
      // add doesn't land on the first and hide it.
      // `baseY` is a suggestion: the cascade keeps its own origin once a run is
      // under way, so scrolling between adds cannot fold the stack back onto
      // itself.
      const { slot, dx, y } = nextPlacement(baseY);
      const x = todayIndex() + dx;
      const geom = { x, y, duration: 8, work: 1 };
      const id = await addFeature({ ...geom, status: "planned", resources: [], ...(opts?.epicId ? { epicId: opts.epicId } : {}) });
      if (id) {
        claim(id, slot, geom);
        // Not awaited: the caller has a `markAdded` and a selection to do, and
        // the box cannot exist until those have rendered.
        revealFeature(id);
      }
      return id;
    },
    getScrollTop: () => containerRef.current?.scrollTop ?? 0,
    restoreScrollTop: (value: number) => {
      const cont = containerRef.current;
      if (cont) cont.scrollTop = Math.max(0, value);
    },
    addEpicAtCenter: async () => {
      const cont = containerRef.current;
      const scrollTop = cont ? cont.scrollTop : 0;
      const visH = cont ? cont.clientHeight : 400;
      const y0 = Math.max(10, Math.round((scrollTop + visH / 2) / viewZoom) - 60);
      // Place the band on the timeline the reader is actually looking at.
      //
      // A new epic has no features, so it has no horizontal extent of its own,
      // and the render fell back to a fixed 8px from the left edge of the
      // viewport — an arbitrary spot with no relationship to the dates on
      // screen or to where a task added next would land (today's line, a
      // quarter in). It read as the epic having been dropped somewhere random.
      //
      // Anchored to the marker line and started a little before it, so the line
      // falls inside the band rather than on its edge. See `newEpicSpan`.
      return addEpic(y0, newEpicSpan(referenceDay, dayWidth));
    },
  }));

  return (
    <div className="flex flex-1 flex-col overflow-hidden no-select" style={{ background: "#FDFCF8" }}>
      {/* Ruler */}
      <div ref={rulerRef} className="flex flex-shrink-0" style={{ height: 46, background: "#FFFFFF", borderBottom: "1px solid #E2DFD9", touchAction: "none" }}>
        <div style={{ position: "relative", flex: 1, overflow: "hidden" }}>
          <div style={{ position: "absolute", inset: 0, transform: `scaleX(${viewZoom})`, transformOrigin: "left top" }}>
            {weekends.map((d) => (
              <div key={`wr${d}`} style={{ position: "absolute", left: xForDay(d), top: 0, bottom: 0, width: dayWidth, background: "rgba(100,116,139,0.10)" }} />
            ))}
            <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: 20, borderBottom: "1px solid #F1F5F9" }}>
              {timeline.primary.map((seg) => (
                <div key={seg.label + seg.left} style={{ position: "absolute", left: xForDay(seg.left), width: (seg.right - seg.left) * dayWidth, top: 0, height: 20, borderRight: "1px solid #F1F5F9", paddingLeft: 6, display: "flex", alignItems: "center", overflow: "hidden" }}>
                  {(seg.right - seg.left) * dayWidth * viewZoom >= seg.label.length * 6.5 + 12 && <span className="mono text-xs font-medium truncate" style={{ color: "#64748B", transform: `scaleX(${1 / viewZoom})`, transformOrigin: "left" }}>{seg.label}</span>}
                </div>
              ))}
            </div>
            {timeline.secondary.map((t, i) => {
              const nextDay = timeline.secondary[i + 1]?.day ?? t.day + (density === "day" ? 1 : density === "week" ? 7 : 30);
              return (
                <div key={t.day} style={{ position: "absolute", left: xForDay(t.day), width: (nextDay - t.day) * dayWidth, top: 20, bottom: 0, borderLeft: "1px solid #D9DEE6", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
                  {(nextDay - t.day) * dayWidth * viewZoom >= t.label.length * 6.5 + 6 && <span className="mono text-xs" style={{ color: "#64748B", transform: `scaleX(${1 / viewZoom})` }}>{t.label}</span>}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Canvas */}
      <div
        ref={containerRef}
        className="relative"
        style={{ flex: "1 1 60%", overflowX: "hidden", overflowY: "auto", cursor: isPanning ? "grabbing" : "grab", touchAction: "none" }}
        onPointerDown={handlePanPointerDown}
        onDoubleClick={(e) => {
          if (e.target === e.currentTarget) setViewZoom(1);
        }}
      >
        {epics.length === 0 && features.length === 0 && (
          <div className="absolute z-30 flex flex-col items-center gap-2 text-center" style={{ left: "50%", top: 140, transform: "translateX(-50%)", width: 320, pointerEvents: "none" }}>
            <span className="font-display text-sm font-medium" style={{ color: "#334155" }}>{t("canvas.emptyTitle")}</span>
            <span className="text-xs" style={{ color: "#94A3B8" }}>
              {canEdit ? t("canvas.emptyHintEdit") : t("canvas.emptyHintRead")}
            </span>
          </div>
        )}

        <div style={{ position: "relative", height: contentHeight * viewZoom, width: "100%" }}>
          <div style={{ position: "absolute", left: 0, top: 0, minHeight: contentHeight, right: 0, transform: `scale(${viewZoom})`, transformOrigin: "left top" }}>
            <div style={{ position: "absolute", inset: 0, backgroundImage: "radial-gradient(circle, #E2E5E4 1px, transparent 1px)", backgroundSize: "24px 24px", backgroundPosition: `${offsetX % 24}px 0px`, pointerEvents: "none" }} />
            {weekends.map((d) => (
              <div key={`we${d}`} style={{ position: "absolute", left: xForDay(d), top: 0, height: contentHeight, width: dayWidth, background: "rgba(100,116,139,0.10)", pointerEvents: "none" }} />
            ))}
            {timeline.secondary.map((t) => (
              <div key={t.day} style={{ position: "absolute", left: xForDay(t.day), top: 0, height: contentHeight, width: 1, background: "#F1F3F5", pointerEvents: "none" }} />
            ))}
            <div style={{ position: "absolute", left: xForDay(referenceDay), top: 0, height: contentHeight, width: 2, background: "#EE7240", opacity: 0.7, pointerEvents: "none" }}>
              <span className="mono" style={{ position: "absolute", top: 4, left: 6, fontSize: 10, color: "#D85A28", background: "#F7E8DA", padding: "1px 5px", borderRadius: 3, whiteSpace: "nowrap" }}>
                {referenceDay === (today ?? todayIndex()) ? "today" : dateForDay(referenceDay).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}
              </span>
            </div>

            {panArmed && (
              <div style={{ position: "absolute", top: 8, left: "50%", transform: "translateX(-50%)", zIndex: 40, pointerEvents: "none" }} className="mono text-xs px-2 py-1 rounded">
                <span style={{ background: "#123359", color: "#F0A875", padding: "3px 8px", borderRadius: 4 }}><Icon name="pan_tool" size={12} /> panning the timeline</span>
              </div>
            )}

            {/* Epic bands */}
            {epicBands.map((ep) => {
              // A span, not a feature count. An epic with no features can still
              // have a place on the timeline — `manualMinX`/`manualMaxX`, which
              // is what a hand-resized band carries and what a newly added one
              // is now given. Keying this on `count` meant such an epic was
              // drawn at a fixed 8px from the left edge instead, ignoring the
              // bounds it actually had.
              const { left: bandLeft, width: bandWidth } = epicBandRect(
                ep,
                displayFeatures.filter((f) => f.epicId === ep.id),
                { dayWidth, offsetX },
              );
              // Shown despite the filter, exactly as a just-added task is.
              const epicExempt = !!alwaysShowEpicIds?.has(ep.id);
              // Created and not yet engaged with — see isNewEpic. Drives both
              // how strongly the band is drawn and whether it sits in front.
              const isNew = isNewEpic(ep, DEFAULT_EPIC_NAME);
              return (
                // Settles with the tasks inside it: a band that snapped to its
                // new height while its boxes were still gliding would read as
                // the band and its contents coming apart.
                //
                // Excluded while THIS band is the one being resized by its own
                // handle, for the same reason the dragged task is: the edge has
                // to stay under the pointer.
                // `epic-just-added` glows in the epic's own colour and fades
                // to the ordinary band. It is an animation rather than a style
                // keyed on the exemption, because the exemption lasts until the
                // filters change — which can be never, leaving the highlight
                // permanently on. See index.css.
                <div
                  key={ep.id}
                  className={[
                    epicOverlay?.id === ep.id ? "" : "canvas-settle",
                    epicExempt ? "epic-just-added" : "",
                  ].filter(Boolean).join(" ") || undefined}
                  style={{
                    position: "absolute",
                    left: bandLeft,
                    top: ep.y0,
                    width: bandWidth,
                    height: ep.y1 - ep.y0,
                    // A new epic is drawn in full colour over a solid wash,
                    // not as a faint dashed hint: it is empty, so it has no
                    // tasks to give it presence, and it is the one thing on the
                    // canvas actually asking for attention. It drops to the
                    // standard treatment the moment anyone names it, recolours
                    // it, or puts a task in it.
                    background: hexA(ep.color, isNew ? 0.18 : 0.05),
                    border: isNew ? `2px solid ${ep.color}` : `1px dashed ${hexA(ep.color, 0.5)}`,
                    borderRadius: 10,
                    // The band never takes pointer events — only its header
                    // does (below). That is what lets it sit in FRONT of the
                    // task boxes without swallowing clicks meant for them.
                    pointerEvents: "none",
                    // In front of ordinary and selected task boxes (10 and 20)
                    // while new, so the header stays reachable: the band
                    // establishes its
                    // own stacking context, so a header buried at z1 cannot be
                    // lifted out on its own, and a box overlapping the band's
                    // top-left corner covered the name field and the delete
                    // button entirely.
                    //
                    // Below the dragged box (30) on purpose. "In front of
                    // everything" would mean a task being dragged disappears
                    // under a band as it passes, and drag feedback has to stay
                    // on top to be read.
                    zIndex: isNew ? 25 : epicExempt ? 2 : 1,
                    ...({
                      "--epic-glow": hexA(ep.color, 0.35),
                      "--epic-strong": hexA(ep.color, 0.95),
                      // The just-added animation fades TO this, so it has to be
                      // the resting colour for the state the epic is actually
                      // in — otherwise the glow settles onto a faint border and
                      // undoes the emphasis a moment after granting it.
                      "--epic-normal": isNew ? ep.color : hexA(ep.color, 0.5),
                    } as React.CSSProperties),
                  }}
                >
                  <div style={{ position: "absolute", top: 6, left: 8, display: "flex", alignItems: "center", gap: 6, pointerEvents: "auto" }}>
                    <span style={{ width: 9, height: 9, borderRadius: 3, background: ep.color, flexShrink: 0 }} />
                    <EpicNameInput
                      name={ep.name}
                      color={ep.color}
                      disabled={!epicEditable(ep.id)}
                      onCommit={(name) => void patchEpic(ep.id, { name })}
                    />
                    <span className="mono" style={{ fontSize: 9, color: "#64748B" }}>{ep.count} feat{ep.count === 1 ? "" : "s"}</span>
                    {/* Same badge, same reason, as the one on an exempt task:
                        without it the epic being visible under a filter that
                        excludes it reads as the filter having quietly failed. */}
                    {epicExempt && filterActive && (
                      <Icon name="filter_alt" size={12} title={t("canvas.shownDespiteFilter")} style={{ color: "#D85A28" }} />
                    )}
                    {canEdit && (
                      <button
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={async (e) => {
                          if (await confirmAt(e, { message: `Delete epic "${ep.name}"?`, detail: "Its features stay but become unassigned." })) void removeEpic(ep.id);
                        }}
                        title={t("canvas.deleteEpic")}
                        style={{ fontSize: 11, color: hexA(ep.color, 0.7) }}
                      >
                        <Icon name="delete" size={13} />
                      </button>
                    )}
                  </div>
                  {epicEditable(ep.id) && ep.count === 0 && (
                    <>
                      <div onPointerDown={(e) => startEpicResize("top", ep, e)} title={t("canvas.resizeTop")} style={{ position: "absolute", top: -4, left: 12, right: 12, height: 8, cursor: "ns-resize", pointerEvents: "auto" }} />
                      <div onPointerDown={(e) => startEpicResize("bottom", ep, e)} title={t("canvas.resizeBottom")} style={{ position: "absolute", bottom: -4, left: 12, right: 12, height: 8, cursor: "ns-resize", pointerEvents: "auto" }} />
                      <div onPointerDown={(e) => startEpicResize("left", ep, e)} title={t("canvas.resizeLeft")} style={{ position: "absolute", left: -4, top: 12, bottom: 12, width: 8, cursor: "ew-resize", pointerEvents: "auto" }} />
                      <div onPointerDown={(e) => startEpicResize("right", ep, e)} title={t("canvas.resizeRight")} style={{ position: "absolute", right: -4, top: 12, bottom: 12, width: 8, cursor: "ew-resize", pointerEvents: "auto" }} />
                      <div onPointerDown={(e) => startEpicResize("bottom right", ep, e)} title={t("canvas.resize")} style={{ position: "absolute", right: -5, bottom: -5, width: 12, height: 12, cursor: "nwse-resize", pointerEvents: "auto", background: hexA(ep.color, 0.5), borderRadius: 3 }} />
                    </>
                  )}
                </div>
              );
            })}

            {/* Baseline "ghost": where each task was planned, drawn on the box's
                OWN row (behind the box) so a slip reads as a left/right shift.
                The delay figure rides on the box as a badge (rendered after the
                boxes, below) — nothing is drawn in the gap between rows, which is
                what used to make ownership ambiguous and overlap neighbours. */}
            {showDelays &&
              displayFeatures
                // Same resource filter as the boxes below. A ghost outlives its
                // box otherwise: the task vanishes and its dashed baseline stays
                // behind, belonging to nothing on screen.
                .filter((b) => matchesResourceFilter(b, filterResource))
                .filter((b) => b.plannedX != null && b.plannedDuration != null)
                .map((b) => {
                  const pStart = b.plannedX as number;
                  const pEnd = pStart + (b.plannedDuration as number);
                  const dStart = b.x - pStart;
                  const dEnd = b.x + b.duration - pEnd;
                  if (dStart === 0 && dEnd === 0) return null; // no slip → no ghost
                  const ghostLeft = xForDay(pStart);
                  const ghostW = Math.max(3, (pEnd - pStart) * dayWidth);
                  const h = epicsShrunk ? 26 : boxHeight(b, graph);
                  return (
                    <div
                      key={`ghost${b.id}`}
                      title={t("canvas.plannedRange", { start: fmtDate(pStart), end: fmtDate(pEnd) })}
                      style={{ position: "absolute", left: ghostLeft, top: b.y, width: ghostW, height: h, borderRadius: 8, border: "1.5px dashed #AEB6C2", background: "rgba(148,163,184,0.10)", zIndex: 3, pointerEvents: "none" }}
                    >
                      <span className="mono" style={{ position: "absolute", top: 1, left: 4, fontSize: 8, color: "#8B94A3", letterSpacing: 0.3 }}>plan</span>
                    </div>
                  );
                })}

            {/* Feature boxes */}
            {displayFeatures.map((box) => {
              const meta = statusMetaInCycle(box.status, box, pulse);
              const left = xForDay(box.x);
              const width = Math.max(box.duration * dayWidth, MIN_TASK_PX);
              // Slide the name along the box when the box starts off the left,
              // so a long task says which task it is instead of filling the
              // screen anonymously. Zero for every box whose start is visible.
              const labelShift = stickyLabelShift(left, width, 0, STICKY_LABEL_RESERVE_PX);
              const top = box.y;
              const hasChildren = Array.isArray(box.children) && box.children.length > 0;
              const expanded = hasChildren && !box.collapsed && !epicsShrunk;
              const bodyHeight = 18 + clamp(workOf(box, graph) / graph.workPerStep, 1, 24) * graph.stepPx;
              const height = epicsShrunk ? 26 : boxHeight(box, graph);
              const unassigned = !box.resources || box.resources.length === 0;
              const selected = selectedId === box.id;
              const flashing = flash?.id === box.id;
              // Accepts a dropped subtask: the same gate as moving the box.
              const subtaskDroppable = canEditFeature(box) && box.status !== "done";
              const subtaskSlot = subtaskTarget?.taskId === box.id ? subtaskTarget.slot : null;
              const dragOver = dragOverBoxId === box.id || (subtaskSlot != null && !expanded);
              // `matchOf`, not a fifth copy of the predicate. This block used to
              // recompute the whole thing inline, which is how the just-added
              // exemption came to work in compact mode and not here: the
              // compactor asked matchOf, the renderer asked itself, and the new
              // task was dropped to 0.22 and greyed while claiming to be
              // exempt. The file's own comment above matchOf warned that three
              // copies is how they end up disagreeing; this was the fourth.
              const exempt = !!alwaysShowIds?.has(box.id);
              const matches = matchOf(box);
              const matchesRes = exempt || matchesResourceFilter(box, filterResource);
              // Selecting a resource HIDES the rest rather than fading them.
              // The canvas dimmed to 0.22 while the Kanban filtered the same
              // predicate out of its array — so the identical click narrowed one
              // view and merely greyed the other, which reads as the filter not
              // working. Kanban's own comment claimed the two agreed; they never
              // did. Picking a person is a "show me their work" request, and a
              // ghost of everyone else's answers a different question.
              //
              // Only the resource filter hides. Query/status/epic still dim,
              // because those narrow *within* what you are looking at, where
              // seeing the surrounding shape is the point.
              if (!matchesRes) return null;
              const est = estimateEffort(box, graph);
              const assigned = assignedEffort(box);
              const coverage = Math.round((assigned / Math.max(0.1, est)) * 100);
              // Every leaf/collapsed box gets the full-detail hover card, so the
              // behaviour is consistent regardless of the box's size and the
              // md/allocation figures are always reachable. Expanded boxes are
              // excluded — they already list their subtasks and assignees inline.
              const showHover = !expanded;
              // Schedule-delay chips (shown inside the box's top-right when the
              // delays toggle is on and there's a baseline that has slipped).
              const hasBaseline = box.plannedX != null && box.plannedDuration != null;
              const dStart = hasBaseline ? box.x - (box.plannedX as number) : 0;
              const dEnd = hasBaseline ? box.x + box.duration - ((box.plannedX as number) + (box.plannedDuration as number)) : 0;
              const showDelayChips = showDelays && hasBaseline && (dStart !== 0 || dEnd !== 0);
              const fmtD = (n: number) => (n > 0 ? `+${n}d` : `${n}d`);
              const deltaColor = (n: number) => (n > 0 ? "#E5484D" : n < 0 ? "#0F6B5C" : "#94A3B8");

              return (
                <div
                  key={box.id}
                  {...{ [FEATURE_ATTR]: box.id }}
                  {...(subtaskDroppable ? { [DROP_ATTR]: box.id, [DROP_COUNT_ATTR]: (box.children || []).length } : {})}
                  // Glide to a new lane when a neighbour's move or resize
                  // repacks the layout. The box being dragged is the exception,
                  // where a transition reads as lag rather than as motion — but
                  // when its row is pinned it keeps a TOP-only transition, so
                  // the settle on release actually animates instead of jumping.
                  // See `.canvas-settle` and `.canvas-settle--top` in index.css.
                  className={
                    // `canvas-box` always: it carries the dim/undim fade, which
                    // used to be an inline style and in that form cancelled the
                    // settle it sat beside.
                    (dragId !== box.id
                      ? "canvas-box canvas-settle"
                      : dragOverlay?.lockY != null
                        ? "canvas-box canvas-settle--top"
                        : "canvas-box") + (flashing ? (flash.seq % 2 ? " canvas-box--flash-a" : " canvas-box--flash-b") : "")
                  }
                  onPointerDown={(e) => startBoxInteraction(box, e)}
                  onContextMenu={(e) => e.preventDefault()}
                  onPointerEnter={(e) => { if (!coarse && showHover && !dragId && !isPanning && !subtaskDrag) setHoverCard({ x: e.clientX, y: e.clientY, box }); }}
                  onPointerLeave={() => { if (!coarse) setHoverCard((h) => (h && h.box.id === box.id ? null : h)); }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverBoxId(box.id);
                  }}
                  onDragLeave={() => setDragOverBoxId((id) => (id === box.id ? null : id))}
                  onDrop={(e) => {
                    e.preventDefault();
                    const rid = e.dataTransfer.getData("text/plain");
                    if (rid && canEditFeature(box) && box.status !== "done") void usePulseStore.getState().assignResource(box.id, rid);
                    setDragOverBoxId(null);
                    // Deliberately doesn't call onSelect() here — assigning
                    // a resource by drag-and-drop shouldn't switch the left
                    // panel away from the Team tab the user is dragging
                    // from, especially mid-assigning several people.
                  }}
                  style={{
                    position: "absolute",
                    left,
                    top,
                    width,
                    height,
                    background: meta.bg,
                    border: `2px ${unassigned ? "dashed" : "solid"} ${dragOver ? "#EE7240" : meta.border}`,
                    borderRadius: 8,
                    boxShadow: dragOver ? "0 0 0 3px rgba(34,211,238,0.35)" : flashing ? "0 0 0 3px #EE7240, 0 0 0 8px rgba(238,114,64,0.4), 0 6px 14px rgba(15,23,42,.15)" : selected ? "0 0 0 2px #EE7240, 0 6px 14px rgba(15,23,42,.15)" : "0 1px 3px rgba(15,23,42,.08)",
                    cursor: dragId === box.id ? (vertBlocked ? "not-allowed" : "grabbing") : "grab",
                    zIndex: dragId === box.id ? 30 : selected || flashing ? 20 : 10,
                    userSelect: "none",
                    overflow: "hidden",
                    touchAction: "none",
                    opacity: matches ? 1 : 0.22,
                    filter: matches ? "none" : "grayscale(0.4)",
                  }}
                >
                  {filterResource && matches && !unassigned && (
                    <div
                      title={resourceById[filterResource]?.name}
                      style={{ position: "absolute", top: 0, right: 0, background: colorForName(filterResource), color: "#fff", fontSize: 8, fontWeight: 700, padding: "1px 4px", borderBottomLeftRadius: 5 }}
                      className="mono"
                    >
                      {resourceById[filterResource]?.initials ?? filterResource}
                    </div>
                  )}
                  {showDelayChips && (
                    <div className="mono" style={{ position: "absolute", top: 2, right: 2, display: "flex", gap: 2, zIndex: 3, pointerEvents: "none" }}>
                      <span title={t("canvas.startedVsPlan", { delta: fmtD(dStart) })} style={{ fontSize: 8, fontWeight: 700, color: "#fff", background: deltaColor(dStart), borderRadius: 4, padding: "0 3px", lineHeight: "13px" }}>S{fmtD(dStart)}</span>
                      <span title={t("canvas.endedVsPlan", { delta: fmtD(dEnd) })} style={{ fontSize: 8, fontWeight: 700, color: "#fff", background: deltaColor(dEnd), borderRadius: 4, padding: "0 3px", lineHeight: "13px" }}>E{fmtD(dEnd)}</span>
                    </div>
                  )}
                  {unassigned && <div style={{ position: "absolute", inset: 0, backgroundImage: "repeating-linear-gradient(135deg, rgba(148,163,184,0.18) 0 6px, transparent 6px 12px)", pointerEvents: "none" }} />}
                  {box.labelColor && <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 10, background: box.labelColor, pointerEvents: "none" }} />}
                  <div className="flex items-center justify-between px-2" style={{ height: 28, borderBottom: "1px solid rgba(15,23,42,0.08)" }}>
                    {/* The whole cluster travels, not just the text: the
                        staffing dot and the expand arrow identify and operate
                        THIS task, and leaving them at the box's start would
                        strand them off screen beside a name that is not.

                        No CSS transition, and no `will-change`. The shift is
                        already a continuous function of the pan, so the name
                        tracks the viewport edge exactly and appears to hold
                        still while the box slides under it — easing it would
                        make it trail the edge, which reads as lag rather than
                        polish. `will-change` would be worse than useless:
                        `displayFeatures` is not viewport-culled, so on a Beat
                        panned to its right-hand end EVERY earlier box has a
                        shift and would be promoted to its own compositor layer;
                        and it buys nothing anyway, because the transform value
                        changes on each React render, so the element repaints
                        whether or not it has a layer. */}
                    <div
                      className="flex items-center gap-1 overflow-hidden"
                      style={labelShift > 0 ? {
                        transform: `translateX(${labelShift}px)`,
                        maxWidth: stickyLabelWidth(width, labelShift, STICKY_LABEL_ICON_ROOM_PX),
                      } : undefined}
                    >
                      {hasChildren && (
                        <button onPointerDown={(e) => e.stopPropagation()} onClick={(e) => toggleCollapsed(box, e)} className="flex-shrink-0 flex items-center justify-center" title={expanded ? t("canvas.collapseSubtasks") : t("canvas.expandSubtasks")} style={{ width: 22, height: 22, borderRadius: 5, background: hexA(meta.border, 0.15), marginRight: 2 }}>
                          <Icon name={expanded ? "keyboard_arrow_down" : "chevron_right"} size={19} style={{ color: meta.border }} />
                        </button>
                      )}
                      <span style={{ width: 10, height: 10, borderRadius: "50%", background: staffingColor(box, graph), flexShrink: 0, border: "1px solid rgba(255,255,255,0.7)", boxShadow: "0 0 0 1px rgba(15,23,42,0.1)" }} />
                      {box.labelColor && <span style={{ width: 10, height: 10, borderRadius: 2, background: box.labelColor, flexShrink: 0 }} />}
                      <span className="text-xs font-semibold truncate" title={box.title} style={{ color: "#1F2330", textDecoration: box.status === DONE_STATUS_ID ? "line-through" : undefined }}>{box.title}</span>
                    </div>
                    {box.plannedX != null && !showDelayChips && <Icon name="keep" size={12} title={t("canvas.baselineSet")} className="flex-shrink-0" />}
                    {(box.attachments || []).length > 0 && <span className="mono flex-shrink-0" style={{ fontSize: 9, color: "#D85A28" }}><Icon name="attach_file" size={11} />{box.attachments!.length}</span>}
                    {box.ai && <Icon name="bolt" size={14} style={{ color: "#8B5CF6" }} className="flex-shrink-0" />}
                    {box.status === "done" && <Icon name="lock" size={13} title={t("canvas.doneLocked")} className="flex-shrink-0" />}
                    {/* Why this one is here when the filter says it shouldn't
                        be. Without it the exemption reads as the filter having
                        quietly failed — and the task is at full opacity
                        precisely so it doesn't have to be squinted at, which
                        removes the only other clue that it is a special case.
                        Sits with the other per-task state icons rather than
                        inventing a second place for them. */}
                    {exempt && filterActive && (
                      <Icon name="filter_alt" size={12} title={t("canvas.shownDespiteFilter")} className="flex-shrink-0" style={{ color: "#D85A28" }} />
                    )}
                  </div>
                  {epicsShrunk ? null : !expanded ? (
                    <div className="px-2 py-1.5 flex flex-col justify-end" style={{ height: bodyHeight, position: "relative" }}>
                      <div className="mono" style={{ position: "absolute", top: 2, right: 4, fontSize: 9, fontWeight: 700, color: meta.text, opacity: 0.6, pointerEvents: "none" }}>{Math.round(workOf(box, graph) * 10) / 10}/d</div>
                      {/* Bottom line: assignee badges on the left, assignment %
                          (assigned effort ÷ estimate) on the right. Thin/short
                          boxes that can't fit both clip here and reveal the full
                          detail via the hover card (see hoverCard render below). */}
                      <div className="flex items-center justify-between gap-1" style={{ position: "relative", zIndex: 1 }}>
                        <div className="flex items-center gap-1" style={{ overflow: "hidden", minWidth: 0 }}>
                          {(box.resources || []).map((r) => (
                            <ResourceBadge
                              key={r}
                              resourceId={r}
                              size={17}
                              title={resourceById[r]?.name}
                              style={box.lead === r ? LEAD_BADGE_STYLE : undefined}
                            />
                          ))}
                        </div>
                        <span className="mono flex-shrink-0" title={t("canvas.coverage", { assigned, est })} style={{ fontSize: 9, fontWeight: 700, color: meta.text, opacity: 0.8 }}>{coverage}%</span>
                      </div>
                    </div>
                  ) : (
                    <div className="px-2 py-1" style={{ overflow: "hidden" }}>
                      {box.children!.map((c, i, all) => {
                        const cm = statusMetaInCycle(c.status, box, pulse);
                        const resp = c.resources?.[0] ? resourceById[c.resources[0]] : null;
                        const lifted = subtaskDrag?.fromId === box.id && subtaskDrag.subtaskId === c.id;
                        const line = subtaskSlot === i ? "inset 0 2px 0 #EE7240" : subtaskSlot === all.length && i === all.length - 1 ? "inset 0 -2px 0 #EE7240" : undefined;
                        // Grips on the selected box only (SM7), like the side
                        // resize grips. Sized in screen pixels, capped at the row.
                        const grip = Math.min(27, 16 / viewZoom);
                        return (
                          <div
                            key={c.id}
                            {...{ [ROW_ATTR]: i, [ROW_TASK_ATTR]: box.id }}
                            className="flex items-center gap-1.5"
                            style={{ height: 27, borderBottom: "1px solid rgba(15,23,42,0.05)", boxShadow: line, opacity: lifted ? 0.4 : 1 }}
                          >
                            {selected && subtaskDroppable && (
                              <span
                                role="button"
                                aria-label={t("canvas.dragSubtask")}
                                title={t("canvas.dragSubtask")}
                                onPointerDown={(e) => beginSubtaskDrag(e, { fromId: box.id, subtaskId: c.id, fromIndex: i, title: c.title }, (toId) => {
                                  const to = usePulseStore.getState().features.find((f) => f.id === toId);
                                  showToast(t("details.subtaskMoved", { title: c.title, task: to?.title || t("common.untitledTask") }));
                                })}
                                className="flex items-center justify-center"
                                // Above the side resize handle, which overlaps
                                // the row's left edge and is later in the DOM.
                                style={{ position: "relative", zIndex: 4, width: grip, height: grip, marginLeft: -4, flexShrink: 0, cursor: "grab", touchAction: "none", color: "#94A3B8" }}
                              >
                                <Icon name="drag_indicator" size={grip} />
                              </span>
                            )}
                            <span style={{ width: 7, height: 7, borderRadius: "50%", background: cm.border, flexShrink: 0 }} />
                            <SubtaskRowTitle text={c.title} done={c.status === DONE_STATUS_ID} />
                            {resp ? (
                              <ResourceBadge resourceId={resp.id} size={16} title={resp.name} />
                            ) : (
                              <span className="mono" style={{ fontSize: 9, color: "#9F1D23", flexShrink: 0 }}>—</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {canEditFeature(box) && box.status !== "done" && (() => {
                    // Sized in SCREEN pixels and converted, so the target does
                    // not shrink as you zoom out — see resizeHandleSizes.
                    const { edge, outside, effort } = resizeHandleSizes({ width, height, viewZoom, coarse });
                    return (
                    <>
                      {/* A small lip outside the border, the rest inside. Half
                          outside — which this used to be — put most of the
                          target on the canvas or on the neighbouring box, which
                          shares its z-index and can take the event, leaving
                          barely any of it on the box being aimed at. */}
                      <div
                        onPointerDown={(e) => startDrag("resize-left", box, e)}
                        title={t("canvas.resizeLeft")}
                        style={{ position: "absolute", left: -outside, top: 0, bottom: 0, width: edge, cursor: "col-resize" }}
                      />
                      <div
                        onPointerDown={(e) => startDrag("resize-right", box, e)}
                        title={t("canvas.resizeRight")}
                        style={{ position: "absolute", right: -outside, top: 0, bottom: 0, width: edge, cursor: "col-resize" }}
                      />
                      {/* Inset by the side handles' width. Full-width, this
                          covered both bottom corners and — being last in the
                          DOM — won them, so reaching for the side of a box near
                          its bottom got a vertical resize. That is what made
                          resizing in both directions feel like a fight. */}
                      {!expanded && (
                        <div
                          onPointerDown={(e) => startDrag("resize-effort", box, e)}
                          title={t("canvas.dragWork")}
                          style={{ position: "absolute", left: edge - outside, right: edge - outside, bottom: 0, height: effort, cursor: "ns-resize", display: "flex", alignItems: "flex-end", justifyContent: "center", paddingBottom: 1 }}
                        >
                          <div style={{ width: 26, height: 3, borderRadius: 2, background: meta.border, opacity: 0.5 }} />
                        </div>
                      )}
                      {/* Side grips, shown only on the selected box. The bottom
                          edge has always advertised itself with a bar; the
                          sides had nothing, so the only way to discover them
                          was to sweep the cursor along the border and watch for
                          it to change. Selection-scoped rather than hover-
                          revealed: hover does not exist on touch, and a grip on
                          every box at once is noise. */}
                      {selected && (
                        <>
                          <div style={{ position: "absolute", left: 2, top: "50%", width: 3, height: Math.min(18, height / 3), borderRadius: 2, background: meta.border, opacity: 0.5, transform: "translateY(-50%)", pointerEvents: "none" }} />
                          <div style={{ position: "absolute", right: 2, top: "50%", width: 3, height: Math.min(18, height / 3), borderRadius: 2, background: meta.border, opacity: 0.5, transform: "translateY(-50%)", pointerEvents: "none" }} />
                        </>
                      )}
                    </>
                    );
                  })()}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {dimHint && (
        <div className="mono fixed pointer-events-none px-2 py-1 rounded text-xs font-semibold" style={{ left: dimHint.x + 14, top: dimHint.y + 14, background: "#123359", color: "#F0A875", border: "1px solid #EE7240", zIndex: 100 }}>
          {dimHint.text}
        </div>
      )}

      {hoverCard && !dimHint && (() => {
        const hb = hoverCard.box;
        const hm = statusMetaInCycle(hb.status, hb, pulse);
        // The only status NAME the canvas draws — everything else on a box is
        // colour. Resolved from the task's own cycle so a seeded stage reads in
        // the viewer's language (SCT7).
        const hmLabel = labelOf(
          { ...hm, i18nKey: statusesForTask(hb, pulse).find((s) => s.id === hb.status)?.i18nKey },
          t,
        );
        const hEst = estimateEffort(hb, graph);
        const hAssigned = assignedEffort(hb);
        const hCov = Math.round((hAssigned / Math.max(0.1, hEst)) * 100);
        const hRes = hb.resources || [];
        return (
          <div className="fixed pointer-events-none rounded-lg" style={{ left: hoverCard.x + 14, top: hoverCard.y + 14, maxWidth: 260, background: "#123359", border: "1px solid #EE7240", padding: "8px 10px", boxShadow: "0 8px 24px rgba(0,0,0,0.35)", zIndex: 100 }}>
            <div className="text-xs font-semibold" style={{ color: "#F7F6F2", marginBottom: 3 }}>{hb.title}</div>
            <div className="mono" style={{ fontSize: 9, color: hm.border, textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: 5 }}>{hmLabel}</div>
            {/* End is the LAST day of the task, not the day after it: `x + duration`
                is the exclusive bound, and showing it would read as a task
                running a day longer than the box drawn on screen. */}
            <div className="mono" style={{ fontSize: 10, color: "#E2E8F0", marginBottom: 5 }}>
              {fmtDate(hb.x)} → {fmtDate(hb.x + Math.max(1, hb.duration) - 1)}
            </div>
            <div className="mono" style={{ fontSize: 10, color: "#F0A875", marginBottom: hRes.length ? 6 : 0 }}>{hEst}md est · {hAssigned}md assigned · {hCov}%</div>
            {hRes.length === 0 ? (
              <div className="mono" style={{ fontSize: 10, color: "#9FB3C8" }}>{t("canvas.noOneAssigned")}</div>
            ) : (
              <div className="flex flex-col gap-1">
                {hRes.map((r) => {
                  const lead = hb.lead === r;
                  return (
                    <div key={r} className="flex items-center gap-1.5">
                      <ResourceBadge resourceId={r} size={16} title={resourceById[r]?.name} style={lead ? LEAD_BADGE_STYLE : undefined} />
                      <span className="text-xs" style={{ color: "#E2E8F0" }}>{resourceById[r]?.name ?? r}</span>
                      <span className="mono flex-shrink-0" style={{ fontSize: 9, color: "#94A3B8", marginLeft: "auto" }}>{allocOf(hb.alloc, r)}%</span>
                      {lead && <span className="mono flex-shrink-0" style={{ fontSize: 8, color: "#F5A524" }}>{t("canvas.lead")}</span>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
});

/** A subtask's title on an expanded box. Rows are narrow and truncate, so the
 * full title shows on hover — through `useFullTextTip`, not the browser's
 * `title` attribute it replaces, which waits about a second and cannot be
 * styled. On touch, the full title is in the Details panel, one tap away. */
function SubtaskRowTitle({ text, done }: { text: string; done?: boolean }) {
  const { handlers, tip } = useFullTextTip(text);
  return (
    <>
      {/* Done subtasks are struck through and muted, so what is left reads at a glance. */}
      <span className="text-xs truncate flex-1" {...handlers} style={{ color: done ? "#94A3B8" : "#334155", textDecoration: done ? "line-through" : undefined }}>{text}</span>
      {tip}
    </>
  );
}
