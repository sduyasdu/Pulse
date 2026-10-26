import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** Long enough that sweeping the pointer across a list does not flash a tip on
 * every row, short enough to beat the browser's own `title` delay. */
const DELAY_MS = 300;

/**
 * The full text of a truncated label, on demand — for subtask titles, which
 * are cut off on canvas rows and in the Details panel's title field.
 *
 * Only when the text is actually clipped (`scrollWidth > clientWidth`): a tip
 * that repeats a label you can already read is noise. Works on an <input> too,
 * whose scrollWidth is its content's width.
 *
 * Functional hover, so it has a touch path (hover-effects skill, class B):
 * - fine pointer: hover, after DELAY_MS;
 * - touch or pen: while the element has focus — tapping a subtask title to
 *   edit it shows the whole name. Decided by the press that gave it focus,
 *   not by `(pointer: coarse)`, so a hybrid device (an iPad with a trackpad,
 *   a touchscreen laptop) gets the path matching the input actually used —
 *   and a keyboard focus never pops one.
 *
 * Portalled to `body`, because canvas boxes clip their content
 * (`overflow: hidden`) and would cut the tip off at the box edge. Dismissed on
 * press, on leaving, and on any scroll (it is positioned once, from a rect).
 */
export function useFullTextTip(text: string) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const timer = useRef(0);
  const touchPress = useRef(false);

  const show = (el: HTMLElement) => {
    if (!text || el.scrollWidth <= el.clientWidth + 1) return;
    setRect(el.getBoundingClientRect());
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setRect(null);
  };

  useEffect(() => {
    if (!rect) return;
    window.addEventListener("scroll", hide, true);
    window.addEventListener("wheel", hide, { passive: true });
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("wheel", hide);
    };
  }, [rect]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const handlers = {
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType !== "mouse") return;
      const el = e.currentTarget;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => show(el), DELAY_MS);
    },
    onPointerLeave: hide,
    // A press is the start of an edit or a drag; the tip would sit under it.
    // Not on touch: there the press is what gives the field focus, and focus
    // is what shows it.
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      touchPress.current = e.pointerType !== "mouse";
      if (!touchPress.current) hide();
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      if (touchPress.current) show(e.currentTarget);
      touchPress.current = false;
    },
    onBlur: hide,
  };

  let tip: React.ReactNode = null;
  if (rect) {
    const W = 320;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - W - 8));
    // Below the label, or above when it sits near the bottom of the screen.
    const below = rect.bottom + 6;
    const style: React.CSSProperties = window.innerHeight - below < 80
      ? { bottom: window.innerHeight - rect.top + 6 }
      : { top: below };
    tip = createPortal(
      <div
        role="tooltip"
        className="text-xs"
        style={{
          position: "fixed", left, maxWidth: W, zIndex: 450, pointerEvents: "none",
          padding: "6px 9px", borderRadius: 6, background: "#123359", color: "#FFFFFF",
          lineHeight: 1.35, overflowWrap: "anywhere", boxShadow: "0 8px 24px rgba(15,23,42,0.25)",
          ...style,
        }}
      >
        {text}
      </div>,
      document.body,
    );
  }
  return { handlers, tip };
}
