import { useEffect, useState } from "react";
import { todayIndex } from "@/domain/dateUtils";

/** Milliseconds from now until just after the next local midnight. */
function msUntilNextMidnight(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return next.getTime() - now.getTime();
}

/**
 * The current day-index, kept fresh while the page is open.
 *
 * `todayIndex()` read once at mount freezes "today" for the life of the page,
 * so a tab left open across days kept drawing the canvas today line on the old
 * day. This re-reads the clock when the tab becomes visible again, when the
 * window regains focus, and at local midnight (the timer covers a visible tab
 * left open over midnight; browsers throttle timers in background tabs, which
 * is why the visibility and focus listeners are the primary mechanism).
 *
 * State only changes when the day actually changes, so consumers do not
 * re-render on every refresh.
 */
export function useToday(): number {
  const [today, setToday] = useState(() => todayIndex());

  useEffect(() => {
    const refresh = () => {
      const next = todayIndex();
      setToday((prev) => (prev === next ? prev : next));
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        refresh();
        schedule();
      }, msUntilNextMidnight(new Date()) + 1000);
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", refresh);
    schedule();

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", refresh);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);

  return today;
}
