/**
 * Stands in for `@/services/firestore/activity` while the probe runs. The
 * Details panel mounts a per-task activity feed whose real subscription calls
 * `collection(db, …)` on the probe's bare-object `db`, which throws and blanks
 * the whole scene (the subtask-move scene did exactly that on its first run).
 * An empty feed is all a layout/drag check needs from it.
 */
export const newActivityId = () => "a1";
export const fetchLatestActivityAt = async () => null;
export const logActivity = async () => {};
export const subscribeActivity = (_p: string, cb: (e: never[]) => void) => { cb([]); return () => {}; };
export const subscribeFeatureActivity = (_p: string, _f: string, cb: (e: never[]) => void) => { cb([]); return () => {}; };
