import { describe, expect, it } from "vitest";
import { anchoredOffsetX, clampTimeScale, stepTimeScale } from "./timeScale";

describe("clampTimeScale", () => {
  it("clamps and rounds", () => {
    expect(clampTimeScale(0.1)).toBe(0.25);
    expect(clampTimeScale(10)).toBe(4);
    expect(clampTimeScale(1.23456)).toBe(1.23);
  });
  it("falls back to 1 for non-finite", () => {
    expect(clampTimeScale(NaN)).toBe(1);
    expect(clampTimeScale(Infinity)).toBe(1);
  });
});

describe("stepTimeScale", () => {
  it("multiplies and divides by the step", () => {
    expect(stepTimeScale(1, 1)).toBe(1.25);
    expect(stepTimeScale(1.25, -1)).toBe(1);
  });
  it("returns to exactly 1 after in/out cycles", () => {
    let v = 1;
    for (let i = 0; i < 4; i++) v = stepTimeScale(v, 1);
    for (let i = 0; i < 4; i++) v = stepTimeScale(v, -1);
    expect(v).toBe(1);
  });
  it("stops at the limits", () => {
    let v = 1;
    for (let i = 0; i < 30; i++) v = stepTimeScale(v, 1);
    expect(v).toBe(4);
    for (let i = 0; i < 60; i++) v = stepTimeScale(v, -1);
    expect(v).toBe(0.25);
  });
});

describe("anchoredOffsetX", () => {
  it("keeps the anchored day under the anchor", () => {
    const offsetX = -300, oldDayWidth = 26, newDayWidth = 52, anchorCanvasX = 400;
    const dayBefore = (anchorCanvasX - offsetX) / oldDayWidth;
    const o = anchoredOffsetX({ offsetX, oldDayWidth, newDayWidth, anchorCanvasX });
    expect(o + dayBefore * newDayWidth).toBeCloseTo(anchorCanvasX);
  });
  it("is the identity when the width does not change", () => {
    expect(anchoredOffsetX({ offsetX: -50, oldDayWidth: 10, newDayWidth: 10, anchorCanvasX: 123 })).toBeCloseTo(-50);
  });
  it("leaves offset alone for a degenerate old width", () => {
    expect(anchoredOffsetX({ offsetX: -50, oldDayWidth: 0, newDayWidth: 10, anchorCanvasX: 123 })).toBe(-50);
  });
});
