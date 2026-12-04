import { describe, expect, it } from "vitest";
import { isBoxInView, type ViewRect } from "./CanvasView";

/** View is 800 x 600 at the origin; tolerance is the default 2px. */
const VIEW: ViewRect = { left: 0, top: 0, width: 800, height: 600 };
const box = (left: number, top: number, width: number, height: number): ViewRect => ({ left, top, width, height });

describe("isBoxInView", () => {
  it("is true for a box fully inside the view", () => {
    expect(isBoxInView(box(100, 100, 50, 40), VIEW)).toBe(true);
  });

  it("is true for a box exactly on the view edges", () => {
    expect(isBoxInView(box(0, 0, 800, 600), VIEW)).toBe(true);
    expect(isBoxInView(box(0, 0, 100, 600), VIEW)).toBe(true);
    expect(isBoxInView(box(700, 500, 100, 100), VIEW)).toBe(true);
  });

  it("is true when clipped by 1px, within the 2px tolerance", () => {
    expect(isBoxInView(box(-1, 100, 50, 40), VIEW)).toBe(true);
    expect(isBoxInView(box(100, -1, 50, 40), VIEW)).toBe(true);
    expect(isBoxInView(box(751, 100, 50, 40), VIEW)).toBe(true);
    expect(isBoxInView(box(100, 561, 50, 40), VIEW)).toBe(true);
  });

  it("is false when clipped by 10px on each side", () => {
    expect(isBoxInView(box(-10, 100, 50, 40), VIEW)).toBe(false); // left
    expect(isBoxInView(box(760, 100, 50, 40), VIEW)).toBe(false); // right
    expect(isBoxInView(box(100, -10, 50, 40), VIEW)).toBe(false); // top
    expect(isBoxInView(box(100, 570, 50, 40), VIEW)).toBe(false); // bottom
  });

  it("is false for a box entirely outside the view", () => {
    expect(isBoxInView(box(900, 100, 50, 40), VIEW)).toBe(false);
    expect(isBoxInView(box(100, 700, 50, 40), VIEW)).toBe(false);
    expect(isBoxInView(box(-200, 100, 50, 40), VIEW)).toBe(false);
  });

  describe("box wider than the view", () => {
    // min(100, 800/2) = 100 px of required horizontal overlap.
    it("is true when it overlaps the view by at least 100px", () => {
      expect(isBoxInView(box(-900, 100, 1000, 40), VIEW)).toBe(true); // overlap 100
      expect(isBoxInView(box(700, 100, 1000, 40), VIEW)).toBe(true); // overlap 100
    });

    it("is false when it overlaps the view by less than 100px", () => {
      expect(isBoxInView(box(-950, 100, 1000, 40), VIEW)).toBe(false); // overlap 50
      expect(isBoxInView(box(780, 100, 1000, 40), VIEW)).toBe(false); // overlap 20
    });
  });

  describe("box taller than the view", () => {
    // min(100, 600/2) = 100 px of required vertical overlap.
    it("is true when it overlaps the view by at least 100px", () => {
      expect(isBoxInView(box(100, -900, 50, 1000), VIEW)).toBe(true); // overlap 100
      expect(isBoxInView(box(100, 500, 50, 1000), VIEW)).toBe(true); // overlap 100
    });

    it("is false when it overlaps the view by less than 100px", () => {
      expect(isBoxInView(box(100, -950, 50, 1000), VIEW)).toBe(false); // overlap 50
      expect(isBoxInView(box(100, 580, 50, 1000), VIEW)).toBe(false); // overlap 20
    });
  });
});
