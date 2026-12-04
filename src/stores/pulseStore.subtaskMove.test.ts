import { beforeEach, describe, expect, it, vi } from "vitest";

const updateFeature = vi.fn();
const moveSubtaskBetween = vi.fn();
const createFeature = vi.fn();
vi.mock("@/lib/firebase", () => ({ db: {}, auth: {}, googleProvider: {}, functions: {} }));
const updateCycles = vi.fn();
const updatePulseStatuses = vi.fn();
vi.mock("@/services/firestore/pulses", () => ({
  subscribePulse: () => () => {}, updatePulse: vi.fn(), renamePulse: vi.fn(),
  updateGraphConfig: vi.fn(), updateResourceTypes: vi.fn(), updateStatuses: vi.fn(),
  updateCycles: (...a: unknown[]) => updateCycles(...a),
  updatePulseStatuses: (...a: unknown[]) => updatePulseStatuses(...a), patchPulse: vi.fn(),
}));
vi.mock("@/services/firestore/epics", () => ({
  subscribeEpics: () => () => {}, createEpic: vi.fn(), updateEpic: vi.fn(),
  deleteEpic: vi.fn(), newEpicId: () => "e1",
}));
vi.mock("@/services/firestore/resources", () => ({
  subscribeResources: () => () => {}, createResource: vi.fn(), updateResource: vi.fn(),
  deleteResource: vi.fn(), newResourceId: () => "r1", uniqueInitials: () => "AB",
}));
vi.mock("@/services/firestore/features", () => ({
  subscribeFeatures: () => () => {},
  createFeature: (...a: unknown[]) => createFeature(...a), deleteFeature: vi.fn(), newFeatureId: () => "f1",
  updateFeature: (...a: unknown[]) => updateFeature(...a),
  moveSubtaskBetween: (...a: unknown[]) => moveSubtaskBetween(...a),
}));
vi.mock("@/services/firestore/memberships", () => ({ subscribeMembers: () => () => {} }));
vi.mock("@/services/firestore/costs", () => ({
  subscribeCosts: () => () => {}, createCost: vi.fn(), updateCost: vi.fn(),
  deleteCost: vi.fn(), newCostId: () => "c1",
}));
vi.mock("@/services/firestore/rates", () => ({ subscribeRates: () => () => {}, setRate: vi.fn(), clearRate: vi.fn() }));
vi.mock("@/services/firestore/activity", () => ({ subscribeActivity: () => () => {}, recordActivity: vi.fn() }));

const { usePulseStore } = await import("./pulseStore");
const { useUndoStore } = await import("./undoStore");

/**
 * Subtask moves (Subtask-Move-Spec §5–6). The two halves that matter: a move
 * between tasks is ONE batched write (SM10), and it is ONE undo entry whose
 * replay adds the subtask before removing it, in both directions (SM13).
 */
const st = (id: string) => ({ id, title: id, status: "planned", resources: [] });
const A = { id: "A", title: "A", x: 0, y: 0, duration: 5, status: "planned", resources: [], children: [st("a1"), st("a2"), st("a3")] };
const B = { id: "B", title: "B", x: 0, y: 0, duration: 5, status: "planned", resources: [], children: [st("b1")] };
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

beforeEach(() => {
  vi.clearAllMocks();
  updateFeature.mockResolvedValue(undefined);
  moveSubtaskBetween.mockResolvedValue(undefined);
  useUndoStore.setState({ pulseId: "p1", past: [], future: [], busy: false, toast: null });
  usePulseStore.setState({ pulseId: "p1", pulse: null, features: [A as never, B as never], writeError: null });
});

describe("moveSubtask", () => {
  it("reorders with one updateFeature and one undo entry", async () => {
    expect(await usePulseStore.getState().moveSubtask("A", "a1", "A", 2)).toBe(true);
    expect(moveSubtaskBetween).not.toHaveBeenCalled();
    expect(updateFeature).toHaveBeenCalledTimes(1);
    expect(ids(updateFeature.mock.calls[0][2].children)).toEqual(["a2", "a3", "a1"]);
    expect(useUndoStore.getState().past.map((c) => c.label)).toEqual(["Reorder subtasks"]);
  });

  it("writes nothing for a drop in place", async () => {
    expect(await usePulseStore.getState().moveSubtask("A", "a2", "A", 1)).toBe(false);
    expect(updateFeature).not.toHaveBeenCalled();
    expect(useUndoStore.getState().past).toHaveLength(0);
  });

  it("moves between tasks in ONE batched write", async () => {
    expect(await usePulseStore.getState().moveSubtask("A", "a2", "B", 0)).toBe(true);
    expect(updateFeature).not.toHaveBeenCalled();
    expect(moveSubtaskBetween).toHaveBeenCalledTimes(1);
    const [pulseId, fromId, fromChildren, toId, toChildren] = moveSubtaskBetween.mock.calls[0];
    expect([pulseId, fromId, toId]).toEqual(["p1", "A", "B"]);
    expect(ids(fromChildren)).toEqual(["a1", "a3"]);
    expect(ids(toChildren)).toEqual(["a2", "b1"]);
  });

  it("records one undo entry, whose undo restores the source before the target", async () => {
    await usePulseStore.getState().moveSubtask("A", "a2", "B", 1);
    const past = useUndoStore.getState().past;
    expect(past).toHaveLength(1);
    expect(past[0].label).toBe("Move subtask");
    expect(past[0].ops.map((o) => o.id)).toEqual(["B", "A"]);

    await useUndoStore.getState().undo();
    // Source first: the subtask is back on A before it leaves B.
    expect(updateFeature.mock.calls.map((c) => c[1])).toEqual(["A", "B"]);
    expect(ids(updateFeature.mock.calls[0][2].children)).toEqual(["a1", "a2", "a3"]);
    expect(ids(updateFeature.mock.calls[1][2].children)).toEqual(["b1"]);

    updateFeature.mockClear();
    await useUndoStore.getState().redo();
    // Redo: target first, so it is on B before it leaves A.
    expect(updateFeature.mock.calls.map((c) => c[1])).toEqual(["B", "A"]);
  });

  it("a refused batch records nothing and says so", async () => {
    moveSubtaskBetween.mockRejectedValue(new Error("PERMISSION_DENIED"));
    expect(await usePulseStore.getState().moveSubtask("A", "a2", "B", 0)).toBe(false);
    expect(useUndoStore.getState().past).toHaveLength(0);
    expect(usePulseStore.getState().writeError?.key).toBe("write.failed");
  });
});
