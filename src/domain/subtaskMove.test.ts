import { describe, expect, it } from "vitest";
import type { Subtask } from "@/types";
import type { DocOp } from "@/stores/undoStore";
import { planSubtaskMove, statusAfterMove, subtaskMoveOf } from "./subtaskMove";

const st = (id: string, extra: Partial<Subtask> = {}): Subtask => ({ id, title: id.toUpperCase(), status: "planned", resources: [], ...extra });
const ids = (xs: Subtask[]) => xs.map((x) => x.id);

const pulse = {
  cycles: [
    { id: "std", name: "Standard", statuses: [{ id: "planned", label: "Planned", color: "#000" }, { id: "in-progress", label: "In progress", color: "#000" }, { id: "done", label: "Done", color: "#000" }] },
    { id: "rev", name: "Review", statuses: [{ id: "draft", label: "Draft", color: "#000" }, { id: "review", label: "Review", color: "#000" }, { id: "done", label: "Done", color: "#000" }] },
  ],
  defaultCycleId: "std",
};

describe("planSubtaskMove — reorder", () => {
  const task = { id: "t1", children: [st("a"), st("b"), st("c"), st("d")] };
  const reorder = (id: string, to: number) => {
    const p = planSubtaskMove(task, task, id, to, pulse);
    return p && p.kind === "reorder" ? ids(p.children) : p;
  };

  it("moves down, up, to the ends", () => {
    expect(reorder("a", 2)).toEqual(["b", "c", "a", "d"]);
    expect(reorder("d", 1)).toEqual(["a", "d", "b", "c"]);
    expect(reorder("b", 0)).toEqual(["b", "a", "c", "d"]);
    expect(reorder("b", 3)).toEqual(["a", "c", "d", "b"]);
  });

  it("is a no-op in its own slot", () => {
    expect(reorder("c", 2)).toBeNull();
  });

  it("clamps past the end", () => {
    expect(reorder("a", 99)).toEqual(["b", "c", "d", "a"]);
    expect(reorder("d", -5)).toEqual(["d", "a", "b", "c"]);
  });

  it("is a no-op for a subtask that is not there", () => {
    expect(planSubtaskMove(task, task, "zz", 0, pulse)).toBeNull();
  });
});

describe("planSubtaskMove — between tasks", () => {
  const full = st("b", { title: "Draft copy", status: "in-progress", resources: ["r1"], alloc: { r1: 50 }, notes: "<p>n</p>", createdAt: "2026-10-01", plannedAt: "2026-10-20", finishedAt: null });
  const from = { id: "t1", cycleId: "std", children: [st("a"), full, st("c")] };
  const to = { id: "t2", cycleId: "std", children: [st("x"), st("y")] };

  it("removes from the source and inserts at head, middle, end", () => {
    for (const [i, want] of [[0, ["b", "x", "y"]], [1, ["x", "b", "y"]], [2, ["x", "y", "b"]], [50, ["x", "y", "b"]]] as const) {
      const p = planSubtaskMove(from, to, "b", i, pulse);
      expect(p?.kind).toBe("move");
      if (p?.kind !== "move") return;
      expect(ids(p.fromChildren)).toEqual(["a", "c"]);
      expect(ids(p.toChildren)).toEqual(want);
    }
  });

  it("carries every field unchanged", () => {
    const p = planSubtaskMove(from, to, "b", 0, pulse);
    expect(p?.kind === "move" && p.subtask).toEqual(full);
  });

  it("into a task with no subtasks", () => {
    const p = planSubtaskMove(from, { id: "t3", cycleId: "std" }, "b", 0, pulse);
    expect(p?.kind === "move" && ids(p.toChildren)).toEqual(["b"]);
  });

  it("re-ids only on collision", () => {
    const twin = { id: "t2", cycleId: "std", children: [st("b"), st("st-1")] };
    let n = 0;
    const make = () => `st-${++n}`;
    const p = planSubtaskMove(from, twin, "b", 2, pulse, make);
    if (p?.kind !== "move") throw new Error("expected a move");
    expect(p.subtask.id).toBe("st-2"); // st-1 is taken too
    expect(ids(p.toChildren)).toEqual(["b", "st-1", "st-2"]);
    expect({ ...p.subtask, id: "b" }).toEqual(full);

    const q = planSubtaskMove(from, to, "b", 0, pulse, make);
    expect(q?.kind === "move" && q.subtask.id).toBe("b");
  });

  it("remaps a status the target's cycle lacks, keeps one it has", () => {
    const review = { id: "t9", cycleId: "rev", children: [] };
    const p = planSubtaskMove(from, review, "b", 0, pulse);
    expect(p?.kind === "move" && p.subtask.status).toBe("draft");
    expect(statusAfterMove("done", review, pulse)).toBe("done");
    expect(statusAfterMove("review", review, pulse)).toBe("review");
    expect(statusAfterMove("in-progress", { cycleId: "std" }, pulse)).toBe("in-progress");
  });
});

describe("subtaskMoveOf — reading a move back off the undo ops", () => {
  const patch = (id: string, before: Subtask[], after: Subtask[]) =>
    ({ kind: "feature", id, op: "patch", keys: ["children"], before: { children: before }, after: { children: after } }) as DocOp;

  it("names the subtask and both tasks, in either op order", () => {
    const toOp = patch("B", [st("b1")], [st("b1"), st("a2", { title: "Draft copy" })]);
    const fromOp = patch("A", [st("a1"), st("a2")], [st("a1")]);
    expect(subtaskMoveOf([toOp, fromOp])).toEqual({ title: "Draft copy", fromId: "A", toId: "B" });
    expect(subtaskMoveOf([fromOp, toOp])).toEqual({ title: "Draft copy", fromId: "A", toId: "B" });
  });

  it("is not fooled by a reorder or a single-task edit", () => {
    expect(subtaskMoveOf([patch("A", [st("a"), st("b")], [st("b"), st("a")])])).toBeNull();
    expect(subtaskMoveOf([patch("A", [st("a")], [st("a"), st("b")]), patch("B", [st("x")], [st("x")])])).toBeNull();
  });
});
