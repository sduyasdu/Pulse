/**
 * Which epic a dropped task should end up in (Ownership-Spec OW6).
 *
 * A drop that would change the epic into one the caller may not re-home the
 * task into keeps the current epic instead — silently, so the server never has
 * to refuse the write. `allowed` is the per-task `canMoveToEpic` check; absent
 * means always.
 */
export function resolveDropEpic(
  origEpicId: string | null | undefined,
  targetEpicId: string | null,
  allowed: boolean,
): { epicId: string | null; blocked: boolean } {
  const orig = origEpicId ?? null;
  if (targetEpicId === orig || allowed) return { epicId: targetEpicId, blocked: false };
  return { epicId: orig, blocked: true };
}
