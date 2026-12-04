import { describe, expect, it } from "vitest";
import { isNoopDrop, resolveDropAt, toIndexAfterRemoval } from "./subtaskDrop";

/** Builds `<div drop=task><div row=0/><div row=1/></div>`, rows 20px tall from y=100. */
function list(taskId: string, rows: number, eligible = true) {
  const box = document.createElement("div");
  if (eligible) {
    box.setAttribute("data-subtask-drop", taskId);
    box.setAttribute("data-subtask-count", String(rows));
  }
  const rowEls = Array.from({ length: rows }, (_, i) => {
    const r = document.createElement("div");
    r.setAttribute("data-subtask-row", String(i));
    r.setAttribute("data-subtask-task", taskId);
    r.getBoundingClientRect = () => ({ top: 100 + i * 20, height: 20, bottom: 120 + i * 20, left: 0, right: 100, width: 100, x: 0, y: 100 + i * 20, toJSON: () => ({}) });
    box.appendChild(r);
    return r;
  });
  document.body.appendChild(box);
  return { box, rowEls };
}

describe("resolveDropAt", () => {
  it("splits a row at its midpoint", () => {
    const { box, rowEls } = list("A", 3);
    expect(resolveDropAt([rowEls[1], box], 125)).toEqual({ taskId: "A", slot: 1 });
    expect(resolveDropAt([rowEls[1], box], 135)).toEqual({ taskId: "A", slot: 2 });
    expect(resolveDropAt([rowEls[2], box], 159)).toEqual({ taskId: "A", slot: 3 });
  });

  it("appends over a container with no row under the point (a collapsed box)", () => {
    const { box } = list("B", 4);
    expect(resolveDropAt([box], 0)).toEqual({ taskId: "B", slot: 4 });
  });

  it("finds nothing over an ineligible task, or nothing at all", () => {
    const { box, rowEls } = list("C", 2, false);
    expect(resolveDropAt([rowEls[0], box], 105)).toBeNull();
    expect(resolveDropAt([document.body], 105)).toBeNull();
  });
});

describe("drawn slot → index after removal", () => {
  it("shifts only for a later slot in the subtask's own task", () => {
    expect(toIndexAfterRemoval("A", 1, { taskId: "A", slot: 3 })).toBe(2);
    expect(toIndexAfterRemoval("A", 1, { taskId: "A", slot: 0 })).toBe(0);
    expect(toIndexAfterRemoval("A", 1, { taskId: "B", slot: 3 })).toBe(3);
  });

  it("knows the two slots either side of the subtask are no-ops", () => {
    expect(isNoopDrop("A", 1, { taskId: "A", slot: 1 })).toBe(true);
    expect(isNoopDrop("A", 1, { taskId: "A", slot: 2 })).toBe(true);
    expect(isNoopDrop("A", 1, { taskId: "A", slot: 3 })).toBe(false);
    expect(isNoopDrop("A", 1, { taskId: "B", slot: 1 })).toBe(false);
  });
});
