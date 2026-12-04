import { renderHook, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useToday } from "@/hooks/useToday";
import { todayIndex } from "@/domain/dateUtils";

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
}

function restoreVisibility() {
  // Remove the own-property override so the prototype getter is visible again.
  delete (document as unknown as Record<string, unknown>).visibilityState;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  restoreVisibility();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useToday", () => {
  it("returns today's index on mount", () => {
    vi.setSystemTime(new Date(2026, 11, 3, 15, 0));
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe(todayIndex());
  });

  it("refreshes on visibilitychange when the tab becomes visible after a day change", () => {
    vi.setSystemTime(new Date(2026, 11, 3, 15, 0));
    const start = todayIndex();
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe(start);

    // Background tab: the clock moves on but no timers run.
    vi.setSystemTime(new Date(2026, 11, 4, 9, 0));
    setVisibility("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe(start + 1);
  });

  it("refreshes on window focus after a day change", () => {
    vi.setSystemTime(new Date(2026, 11, 3, 15, 0));
    const start = todayIndex();
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe(start);

    vi.setSystemTime(new Date(2026, 11, 4, 9, 0));
    setVisibility("visible");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe(start + 1);
  });

  it("ignores visibilitychange while the document is hidden", () => {
    vi.setSystemTime(new Date(2026, 11, 3, 15, 0));
    const start = todayIndex();
    const { result } = renderHook(() => useToday());

    vi.setSystemTime(new Date(2026, 11, 4, 9, 0));
    setVisibility("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe(start);
  });

  it("advances at local midnight via the timer, then reschedules for the following midnight", () => {
    vi.setSystemTime(new Date(2026, 11, 3, 23, 59, 30));
    const start = todayIndex();
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe(start);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current).toBe(start + 1);

    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    });
    expect(result.current).toBe(start + 2);
  });

  it("does not change value on focus within the same day", () => {
    vi.setSystemTime(new Date(2026, 11, 3, 15, 0));
    const start = todayIndex();
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useToday();
    });
    expect(result.current).toBe(start);

    const before = renders;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe(start);
    // Same value: the functional setState bails out, so no re-render.
    expect(renders).toBe(before);
  });

  it("removes its focus and visibilitychange listeners and timer on unmount", () => {
    vi.setSystemTime(new Date(2026, 11, 3, 15, 0));
    const winRemove = vi.spyOn(window, "removeEventListener");
    const docRemove = vi.spyOn(document, "removeEventListener");

    const { unmount } = renderHook(() => useToday());
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(winRemove).toHaveBeenCalledWith("focus", expect.any(Function));
    expect(docRemove).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });
});
