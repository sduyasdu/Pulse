import { collection, deleteDoc, doc, getDocs, onSnapshot, query, setDoc, updateDoc, where, writeBatch } from "firebase/firestore";
import { db } from "@/lib/firebase";
import type { Feature, Subtask } from "@/types";
import { stripUndefined } from "./patch";

export function newFeatureId(pulseId: string): string {
  return doc(collection(db, "pulses", pulseId, "features")).id;
}

/**
 * Live features. Full readers get the whole collection; pass `beatUid` for a
 * My-Beat Viewer — the rules require the scoped `array-contains` query, and an
 * unconstrained read would be rejected wholesale (Permissions-Spec §4.3).
 */
export function subscribeFeatures(
  pulseId: string,
  cb: (features: Feature[]) => void,
  beatUid?: string,
  onError?: (message: string) => void,
): () => void {
  const base = collection(db, "pulses", pulseId, "features");
  const q = beatUid ? query(base, where("assignedUids", "array-contains", beatUid)) : base;
  // NOT `() => cb([])`. An empty array is what a Pulse with no tasks sends, so
  // collapsing a failure into one renders a denied or torn-down listener as a
  // Pulse whose work has vanished — no error, nothing to retry, and it looks
  // like data loss rather than a fault. A read that fails is a fault; a read
  // that returns nothing is a state.
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => d.data() as Feature)), (err) => onError?.(err.message));
}

/** One-shot read — for the dashboard's card thumbnails, where a live
 * listener per card would be wasted (the cards aren't interactive). Returns []
 * on a rejected read (a My-Beat Viewer can't run the unconstrained list — their
 * card just shows no task thumbnail rather than failing the whole summary). */
export async function fetchFeatures(pulseId: string): Promise<Feature[]> {
  try {
    const snap = await getDocs(collection(db, "pulses", pulseId, "features"));
    return snap.docs.map((d) => d.data() as Feature);
  } catch {
    return [];
  }
}

export async function createFeature(pulseId: string, feature: Feature): Promise<void> {
  await setDoc(doc(db, "pulses", pulseId, "features", feature.id), feature);
}

/** Whole-document patch (subtasks/attachments/alloc are embedded arrays and
 * maps, not subcollections — the prototype's shape, kept as-is). */
export async function updateFeature(pulseId: string, featureId: string, patch: Partial<Feature>): Promise<void> {
  await updateDoc(doc(db, "pulses", pulseId, "features", featureId), stripUndefined(patch));
}

/** A subtask moving between two tasks: both `children` arrays in ONE batch
 * (Subtask-Move-Spec SM10). The rules judge each doc, and a refusal on either
 * fails the commit whole — so the subtask is never in both tasks, and never in
 * neither. Two updateFeature calls would make that a coin toss, and for a Task
 * Lead who leads only one side, a certainty. Not a transaction: those need the
 * server, and a batch queues offline like every other write here. */
export async function moveSubtaskBetween(
  pulseId: string,
  fromId: string,
  fromChildren: Subtask[],
  toId: string,
  toChildren: Subtask[],
): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, "pulses", pulseId, "features", fromId), stripUndefined({ children: fromChildren }));
  batch.update(doc(db, "pulses", pulseId, "features", toId), stripUndefined({ children: toChildren }));
  await batch.commit();
}

export async function deleteFeature(pulseId: string, featureId: string): Promise<void> {
  await deleteDoc(doc(db, "pulses", pulseId, "features", featureId));
}
