import type { Cycle, Feature, StatusDef, Subtask } from "@/types";
import type { DocOp } from "@/stores/undoStore";
import { cycleOfTask, initialStatusOf } from "./constants";

/**
 * Where a subtask goes, worked out without touching Firestore
 * (Subtask-Move-Spec §5, SM9). Reorder is the `from === to` case of a move, so
 * both go through here and through one store action.
 */

type PulseCycles = { cycles?: Cycle[]; statuses?: StatusDef[]; defaultCycleId?: string } | null | undefined;
type Task = Pick<Feature, "id" | "children" | "cycleId">;

export type SubtaskMovePlan =
  | { kind: "reorder"; children: Subtask[] }
  | { kind: "move"; fromChildren: Subtask[]; toChildren: Subtask[]; subtask: Subtask };

export function newSubtaskId(): string {
  return `st-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
}

/**
 * `toIndex` is the slot in the target list as it will be once the subtask has
 * left it — for a reorder, the index *after* removal. Clamped, so a drop past
 * the end appends. Returns null when nothing would change (dropped where it
 * already was, or the subtask is not on `from`), so the caller writes nothing.
 */
export function planSubtaskMove(
  from: Task,
  to: Task,
  subtaskId: string,
  toIndex: number,
  pulse: PulseCycles,
  makeId: () => string = newSubtaskId,
): SubtaskMovePlan | null {
  const source = from.children || [];
  const at = source.findIndex((c) => c.id === subtaskId);
  if (at < 0) return null;
  const moving = source[at];
  const rest = source.filter((_, i) => i !== at);

  if (from.id === to.id) {
    const slot = clamp(toIndex, 0, rest.length);
    if (slot === at) return null;
    return { kind: "reorder", children: [...rest.slice(0, slot), moving, ...rest.slice(slot)] };
  }

  const target = to.children || [];
  const slot = clamp(toIndex, 0, target.length);
  let subtask: Subtask = { ...moving };
  // SM11: ids are unique only within a task, and a duplicated task shares its
  // original's (pulseStore duplicateFeature). Two rows with one id would both
  // be hit by patchSubtask/removeSubtask, which match by id.
  if (target.some((c) => c.id === subtask.id)) {
    let id = makeId();
    while (target.some((c) => c.id === id)) id = makeId();
    subtask = { ...subtask, id };
  }
  const status = statusAfterMove(subtask.status, to, pulse);
  if (status !== subtask.status) subtask = { ...subtask, status };
  return {
    kind: "move",
    fromChildren: rest,
    toChildren: [...target.slice(0, slot), subtask, ...target.slice(slot)],
    subtask,
  };
}

/**
 * SM12 / CY10: a subtask follows its parent's cycle. It keeps its status when
 * the target's cycle has that stage — `done` always does (CY5) — and otherwise
 * starts at the cycle's first stage, as a new subtask would, rather than
 * arriving as an orphan (CY7).
 */
export function statusAfterMove(status: Subtask["status"], to: Pick<Feature, "cycleId">, pulse: PulseCycles): Subtask["status"] {
  const cycle = cycleOfTask(to, pulse);
  if (status === "done" || cycle.statuses.some((s) => s.id === status)) return status;
  return initialStatusOf(cycle);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

/**
 * A subtask moved between two tasks (Subtask-Move-Spec §6): one command, two
 * feature ops, one `children` array gaining an id the other loses. Read off the
 * ops rather than the undo label, which is display text. Without
 * this the entry is an opaque "subtask" edit on the target, and a moved
 * subtask's responsible shows up as both assigned and unassigned.
 */
export function subtaskMoveOf(ops: DocOp[]): { title: string; fromId: string; toId: string } | null {
  if (ops.length !== 2) return null;
  const childIds = (d: Record<string, unknown>) =>
    Array.isArray(d.children) ? (d.children as { id: string; title?: string }[]) : null;
  for (const [to, from] of [[ops[0], ops[1]], [ops[1], ops[0]]]) {
    if (to.kind !== "feature" || from.kind !== "feature" || to.op !== "patch" || from.op !== "patch") return null;
    const toBefore = childIds(to.before), toAfter = childIds(to.after);
    const fromBefore = childIds(from.before), fromAfter = childIds(from.after);
    if (!toBefore || !toAfter || !fromBefore || !fromAfter) return null;
    if (toAfter.length !== toBefore.length + 1 || fromAfter.length !== fromBefore.length - 1) continue;
    const added = toAfter.find((c) => !toBefore.some((b) => b.id === c.id));
    if (added) return { title: added.title || "a subtask", fromId: from.id, toId: to.id };
  }
  return null;
}
