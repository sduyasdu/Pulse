import { createPortal } from "react-dom";
import { usePulseStore } from "@/stores/pulseStore";
import { useSubtaskDragStore } from "@/stores/subtaskDragStore";
import { isNoopDrop, resolveDropAt, toIndexAfterRemoval } from "@/domain/subtaskDrop";
import { Icon } from "@/components/shared/Icon";

/** Movement before a press on a grip becomes a drag, so a tap stays a tap. */
const THRESHOLD = 4;
/** How close to a scroll container's edge the pointer must be to scroll it. */
const EDGE = 40;

interface DragSource {
  fromId: string;
  subtaskId: string;
  fromIndex: number;
  title: string;
}

/**
 * Starts a subtask drag from a grip's pointerdown (Subtask-Move-Spec §3–4).
 *
 * Pointer events on `window`, not HTML5 drag-and-drop: that never fires on
 * touch (SM4), which is why the Kanban board's drag does not work on a phone.
 * The grip carries `touch-action: none` so a finger on it drags rather than
 * scrolls, while the rest of the row scrolls as before.
 *
 * Stops propagation first, so a grip on a canvas box never also starts the
 * box's own move drag or the canvas pan.
 *
 * `onMoved` runs after a successful move to ANOTHER task, so the caller can
 * confirm it in its own language; a reorder is visible where it happened.
 */
export function beginSubtaskDrag(e: React.PointerEvent, src: DragSource, onMoved?: (toId: string) => void): void {
  e.stopPropagation();
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const startX = e.clientX;
  const startY = e.clientY;
  const scroller = scrollParentOf(e.currentTarget as HTMLElement);
  let active = false;
  let pointer = { x: startX, y: startY };
  let raf = 0;
  const store = useSubtaskDragStore;

  const retarget = () => {
    const hit = resolveDropAt(document.elementsFromPoint(pointer.x, pointer.y), pointer.y);
    store.setState({ target: hit, drag: { ...src, x: pointer.x, y: pointer.y } });
    document.body.style.cursor = hit ? "grabbing" : "no-drop";
  };

  // Scroll the container the drag started in while the pointer sits near its
  // edge, so a long list can be reordered end to end.
  const tick = () => {
    if (!active) return;
    if (scroller) {
      const r = scroller.getBoundingClientRect();
      const inside = pointer.x >= r.left && pointer.x <= r.right;
      const dy = !inside ? 0 : pointer.y < r.top + EDGE ? -8 : pointer.y > r.bottom - EDGE ? 8 : 0;
      if (dy) {
        scroller.scrollTop += dy;
        retarget();
      }
    }
    raf = requestAnimationFrame(tick);
  };

  const onMove = (ev: PointerEvent) => {
    pointer = { x: ev.clientX, y: ev.clientY };
    if (!active) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < THRESHOLD) return;
      active = true;
      document.body.style.userSelect = "none";
      raf = requestAnimationFrame(tick);
    }
    ev.preventDefault();
    retarget();
  };

  const finish = (commit: boolean) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    cancelAnimationFrame(raf);
    const hit = store.getState().target;
    store.setState({ drag: null, target: null });
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    if (!commit || !active || !hit || isNoopDrop(src.fromId, src.fromIndex, hit)) return;
    const toIndex = toIndexAfterRemoval(src.fromId, src.fromIndex, hit);
    void usePulseStore.getState().moveSubtask(src.fromId, src.subtaskId, hit.taskId, toIndex).then((ok) => {
      if (ok && hit.taskId !== src.fromId) onMoved?.(hit.taskId);
    });
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || !active) return;
    ev.stopPropagation(); // don't also close the panel or deselect
    finish(false);
  };

  window.addEventListener("pointermove", onMove, { passive: false });
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
}

function scrollParentOf(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement ?? null; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}

/** The row following the pointer. Portalled to `body` so it crosses from the
 * panel onto the canvas unclipped, and click-through so it never hides the
 * target it is over from `elementsFromPoint`. Mount once per page. */
export function SubtaskDragGhost() {
  const drag = useSubtaskDragStore((s) => s.drag);
  const hasTarget = useSubtaskDragStore((s) => s.target != null);
  if (!drag) return null;
  return createPortal(
    <div
      aria-hidden
      className="flex items-center gap-1.5 rounded text-xs"
      style={{
        position: "fixed", left: drag.x + 12, top: drag.y - 14, zIndex: 400, pointerEvents: "none",
        maxWidth: 260, padding: "5px 9px", background: "#FFFFFF", color: "#334155",
        border: `1px solid ${hasTarget ? "#EE7240" : "#E2DFD9"}`, boxShadow: "0 8px 24px rgba(15,23,42,0.18)",
        opacity: hasTarget ? 1 : 0.75,
      }}
    >
      <Icon name="drag_indicator" size={14} style={{ color: "#94A3B8", flexShrink: 0 }} />
      <span className="truncate">{drag.title}</span>
    </div>,
    document.body,
  );
}
