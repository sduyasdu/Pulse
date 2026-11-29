import { describe, it, expect } from "vitest";
import { pinchDistance, pinchRatio, MIN_PINCH_DIST } from "./pinchScale";

describe("pinchScale", () => {
  it("uses horizontal distance when wide enough", () => {
    expect(pinchDistance({ x: 0, y: 0 }, { x: 100, y: 300 })).toBe(100);
  });
  it("falls back to euclidean when nearly vertical", () => {
    expect(pinchDistance({ x: 0, y: 0 }, { x: 5, y: 12 })).toBe(13);
  });
  it("ratio scales with distance", () => {
    expect(pinchRatio(100, 200)).toBe(2);
    expect(pinchRatio(100, 50)).toBe(0.5);
  });
  it("guards tiny or invalid distances", () => {
    expect(pinchRatio(MIN_PINCH_DIST - 1, 100)).toBe(1);
    expect(pinchRatio(0, 100)).toBe(1);
    expect(pinchRatio(100, 0)).toBe(1);
    expect(pinchRatio(100, NaN)).toBe(1);
  });
});
