import { act, render, screen } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Epic, Feature, Pulse } from "@/types";
import { usePulseStore } from "@/stores/pulseStore";
import { CanvasView, type CanvasViewHandle } from "./CanvasView";

/**
 * `centerOnFeature` is the handle behind "Show on canvas". Two promises:
 *  - the task's box is flashed (the `canvas-box--flash-*` class) so the reader
 *    can find it, and the flash clears after FLASH_MS (1200);
 *  - an id that is not drawn is dropped quietly, never thrown.
 *
 * jsdom has no layout, so the container is given a non-zero clientWidth and
 * the ResizeObserver is stubbed. Boxes are found by their title text.
 */

vi.mock("@/hooks/useIsMobile", () => ({ useCoarsePointer: () => false, useIsMobile: () => false }));

const FLASH_MS = 1200;

const pulse = { id: "p1", name: "Test Beat" } as Pulse;
const epic = (id: string, over: Partial<Epic> = {}): Epic =>
  ({ id, name: "Billing", color: "#8B5CF6", initialColor: "#8B5CF6", y0: 0, y1: 400, ...over }) as Epic;
const feat = (id: string, title: string, x: number, y: number): Feature =>
  ({ id, title, x, y, duration: 5, work: 1, status: "planned", resources: [], children: [], epicId: "e1" }) as Feature;

const FEATURES = [feat("f1", "Invoice PDF", 2, 20), feat("f2", "Welcome email", 10, 80)];

// Harness: CanvasView is controlled, so it needs state for the view props.
function Harness({
  handle,
  initialOffset = 0,
  onOffset,
}: {
  handle: React.RefObject<CanvasViewHandle | null>;
  initialOffset?: number;
  onOffset?: (next: number) => void;
}) {
  const [scale, setScale] = useState(1);
  const [viewZoom, setViewZoom] = useState(1);
  const [offsetX, setOffsetXState] = useState(initialOffset);
  const setOffsetX: React.Dispatch<React.SetStateAction<number>> = (v) => {
    setOffsetXState((prev) => {
      const next = typeof v === "function" ? v(prev) : v;
      onOffset?.(next);
      return next;
    });
  };
  return (
    <CanvasView
      ref={handle}
      graph={{ stepPx: 16, workPerStep: 1 }}
      density="day"
      scale={scale}
      setScale={setScale}
      viewZoom={viewZoom}
      setViewZoom={setViewZoom}
      offsetX={offsetX}
      setOffsetX={setOffsetX}
      epicsShrunk={false}
      showDelays={false}
      selectedId={null}
      onSelect={() => {}}
      filterResource={null}
      featureQuery=""
      featureStatusFilter={new Set()}
      epicFilter={new Set()}
      cycleFilter={new Set()}
      defaultCycleId="c1"
      compactFilter={false}
      myResourceIds={null}
      referenceDay={0}
      canEdit={true}
      canEditFeature={() => true}
    />
  );
}

const origWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
const origHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");

beforeEach(() => {
  // The container must measure as laid out, or tryFocusPending keeps waiting.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  usePulseStore.setState({
    pulse,
    epics: [epic("e1")],
    features: FEATURES,
    resources: [],
    patchFeature: vi.fn(),
    patchEpic: vi.fn(),
    addFeature: vi.fn(),
    addEpic: vi.fn(),
    removeEpic: vi.fn(),
  } as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (origWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", origWidth);
  if (origHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origHeight);
});

/** The positioned box that carries the task's title. */
const boxFor = (title: string) => screen.getByTitle(title).closest(".canvas-box") as HTMLElement;

describe("CanvasView.centerOnFeature (Show on canvas)", () => {
  it("flashes the box of the requested task", () => {
    const ref = createRef<CanvasViewHandle>();
    render(<Harness handle={ref} />);
    expect(boxFor("Invoice PDF")).toBeTruthy();
    act(() => ref.current!.centerOnFeature("f1"));
    const cls = boxFor("Invoice PDF").className;
    expect(cls).toMatch(/canvas-box--flash-[ab]/);
    // Only the requested box flashes.
    expect(boxFor("Welcome email").className).not.toMatch(/canvas-box--flash/);
  });

  it("clears the flash after FLASH_MS", () => {
    vi.useFakeTimers();
    const ref = createRef<CanvasViewHandle>();
    render(<Harness handle={ref} />);
    act(() => ref.current!.centerOnFeature("f1"));
    expect(boxFor("Invoice PDF").className).toMatch(/canvas-box--flash/);
    act(() => { vi.advanceTimersByTime(FLASH_MS - 1); });
    expect(boxFor("Invoice PDF").className).toMatch(/canvas-box--flash/);
    act(() => { vi.advanceTimersByTime(1); });
    expect(boxFor("Invoice PDF").className).not.toMatch(/canvas-box--flash/);
  });

  it("drops an unknown id without throwing and flashes nothing", () => {
    const ref = createRef<CanvasViewHandle>();
    render(<Harness handle={ref} />);
    expect(() => act(() => ref.current!.centerOnFeature("does-not-exist"))).not.toThrow();
    expect(document.querySelectorAll(".canvas-box--flash-a, .canvas-box--flash-b").length).toBe(0);
  });
});

describe("CanvasView.centerOnFeature: visible task leaves the canvas alone", () => {
  let scrollTopSets: number[];
  let origScrollTop: PropertyDescriptor | undefined;

  beforeEach(() => {
    scrollTopSets = [];
    origScrollTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop");
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
      configurable: true,
      get() { return 0; },
      set(v: number) { scrollTopSets.push(v); },
    });
  });

  afterEach(() => {
    if (origScrollTop) Object.defineProperty(HTMLElement.prototype, "scrollTop", origScrollTop);
  });

  it("does not change offsetX or scrollTop when the box is already in view, but still flashes", () => {
    vi.useFakeTimers();
    const ref = createRef<CanvasViewHandle>();
    const onOffset = vi.fn();
    render(<Harness handle={ref} initialOffset={0} onOffset={onOffset} />);
    act(() => ref.current!.centerOnFeature("f1"));
    expect(onOffset).not.toHaveBeenCalled();
    expect(scrollTopSets).toEqual([]);
    expect(boxFor("Invoice PDF").className).toMatch(/canvas-box--flash-[ab]/);
    vi.useRealTimers();
  });
});

describe("CanvasView.centerOnFeature: off-screen task is recentred", () => {
  let scrollTopSets: number[];
  let origScrollTop: PropertyDescriptor | undefined;

  beforeEach(() => {
    scrollTopSets = [];
    origScrollTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop");
    Object.defineProperty(HTMLElement.prototype, "scrollTop", {
      configurable: true,
      get() { return 0; },
      set(v: number) { scrollTopSets.push(v); },
    });
  });

  afterEach(() => {
    if (origScrollTop) Object.defineProperty(HTMLElement.prototype, "scrollTop", origScrollTop);
  });

  it("moves offsetX so the box lands in view, and flashes it", () => {
    const ref = createRef<CanvasViewHandle>();
    const onOffset = vi.fn();
    // Far to the left: the box at world x=2 sits well left of the 800px view.
    render(<Harness handle={ref} initialOffset={-5000} onOffset={onOffset} />);
    act(() => ref.current!.centerOnFeature("f1"));
    expect(onOffset).toHaveBeenCalled();
    const newOffset = onOffset.mock.calls[onOffset.mock.calls.length - 1][0] as number;
    expect(newOffset).not.toBe(-5000);
    // The recentring write targets the container scroll too.
    expect(scrollTopSets.length).toBeGreaterThan(0);
    expect(boxFor("Invoice PDF").className).toMatch(/canvas-box--flash-[ab]/);
  });
});
