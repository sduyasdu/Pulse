/**
 * Where a dragged subtask would land, read off the DOM under the pointer
 * (Subtask-Move-Spec §4.1, SM15). The Details panel and the canvas are separate
 * trees in different coordinates — the canvas is zoomed and panned — so neither
 * computes targets from its own geometry. Both mark their drop areas with data
 * attributes and this resolves them from `document.elementsFromPoint`, which
 * already accounts for every transform.
 *
 * - `data-subtask-row={index}` + `data-subtask-task={taskId}` — one subtask row.
 * - `data-subtask-drop={taskId}` + `data-subtask-count={n}` — anything that
 *   accepts a drop: the panel's list, a canvas box. Only rendered on targets the
 *   user may write to, so eligibility is decided where the target is drawn.
 */
export const ROW_ATTR = "data-subtask-row";
export const ROW_TASK_ATTR = "data-subtask-task";
export const DROP_ATTR = "data-subtask-drop";
export const DROP_COUNT_ATTR = "data-subtask-count";

/** `slot` is an insertion point in the target list as it is drawn now, i.e.
 * still containing the dragged subtask when the target is its own task. */
export interface DropHit {
  taskId: string;
  slot: number;
}

/** The first drop area under the point, innermost first. A row splits at its
 * vertical midpoint: the top half inserts before it, the bottom half after. */
export function resolveDropAt(elements: readonly Element[], clientY: number): DropHit | null {
  for (const el of elements) {
    const row = el.getAttribute(ROW_ATTR);
    const rowTask = el.getAttribute(ROW_TASK_ATTR);
    if (row != null && rowTask) {
      // A row only counts inside a task that accepts drops; a row drawn on an
      // ineligible box carries no drop container and is skipped past.
      if (!el.closest(`[${DROP_ATTR}="${cssEscape(rowTask)}"]`)) continue;
      const r = el.getBoundingClientRect();
      const index = Number(row);
      return { taskId: rowTask, slot: clientY < r.top + r.height / 2 ? index : index + 1 };
    }
    const drop = el.getAttribute(DROP_ATTR);
    if (drop) return { taskId: drop, slot: Number(el.getAttribute(DROP_COUNT_ATTR) ?? 0) };
  }
  return null;
}

/** Converts a drawn slot to the index `moveSubtask` takes — the slot once the
 * subtask has left its list. Only differs when dropping later in its own task. */
export function toIndexAfterRemoval(fromId: string, fromIndex: number, hit: DropHit): number {
  return hit.taskId === fromId && hit.slot > fromIndex ? hit.slot - 1 : hit.slot;
}

/** True when the drop would leave the subtask exactly where it is. */
export function isNoopDrop(fromId: string, fromIndex: number, hit: DropHit): boolean {
  return hit.taskId === fromId && (hit.slot === fromIndex || hit.slot === fromIndex + 1);
}

function cssEscape(s: string): string {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, "\\$&");
}
