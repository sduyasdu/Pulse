// Granular permissions — the capability model (Permissions-Spec.md §3).
//
// Each role maps to a `Capabilities` bundle. A member's effective caps are their
// explicit `caps` if present, else the preset for their (canonicalized) role —
// the backward-compatible fallback for legacy docs. Firestore rules mirror this
// table once enforcement ships; for now it drives the client (labels, badges,
// canEdit) with behaviour identical to today's owner/editor/viewer.

import type { Capabilities, EditScope, Epic, Feature, PulseMember, PulseRole } from "@/types";

/** Roles that carry a fixed preset (everything except the legacy alias). */
type PresetRole = Exclude<PulseRole, "viewer">;

/** Legacy "viewer" reads as "fullViewer". */
export function canonicalRole(role: PulseRole): PresetRole {
  return role === "viewer" ? "fullViewer" : role;
}

export const PRESET_CAPS: Record<PresetRole, Capabilities> = {
  owner: { readScope: "all", editScope: "all", editEpics: true, editResources: true, editConfig: true, comment: true, invite: true, manageMembers: true, deletePulse: true, viewPeopleCost: true },
  editor: { readScope: "all", editScope: "all", editEpics: true, editResources: true, editConfig: true, comment: true, invite: true, manageMembers: false, deletePulse: false, viewPeopleCost: false },
  fullViewer: { readScope: "all", editScope: "none", editEpics: false, editResources: false, editConfig: false, comment: true, invite: false, manageMembers: false, deletePulse: false, viewPeopleCost: false },
  myBeatViewer: { readScope: "beat", editScope: "none", editEpics: false, editResources: false, editConfig: false, comment: true, invite: false, manageMembers: false, deletePulse: false, viewPeopleCost: false },
  taskLead: { readScope: "all", editScope: "lead", editEpics: false, editResources: false, editConfig: false, comment: true, invite: false, manageMembers: false, deletePulse: false, viewPeopleCost: false },
  // `custom` requires explicit `caps`; this is only the safety fallback.
  custom: { readScope: "all", editScope: "none", editEpics: false, editResources: false, editConfig: false, comment: true, invite: false, manageMembers: false, deletePulse: false, viewPeopleCost: false },
};

/** May this member see and set hourly rates, and the labour costs derived from
 * them? Owner-only by preset (Costs-Spec §8.7 / CO15). Absent on a legacy `caps`
 * bundle reads as false — pay data fails closed. */
export function canViewPeopleCost(member: Pick<PulseMember, "role" | "caps">): boolean {
  return capsOf(member).viewPeopleCost === true;
}

/** The capability bundle a role preset carries — materialized onto the member doc. */
export function capsForRole(role: PulseRole): Capabilities {
  return PRESET_CAPS[canonicalRole(role)];
}

/** A member's effective capabilities: explicit `caps`, else the role preset. */
export function capsOf(member: Pick<PulseMember, "role" | "caps">): Capabilities {
  return member.caps ?? capsForRole(member.role);
}

export function canEditAnything(caps: Capabilities): boolean {
  return caps.editScope !== "none";
}

export interface RoleMeta {
  label: string;
  hint: string;
  badgeBg: string;
  badgeFg: string;
}

export const ROLE_META: Record<PresetRole, RoleMeta> = {
  owner: { label: "Owner", hint: "Full control — manage members & delete", badgeBg: "#FEF0E7", badgeFg: "#C2410C" },
  editor: { label: "Editor", hint: "Edits everything", badgeBg: "#EAF1FB", badgeFg: "#1D4ED8" },
  fullViewer: { label: "Full Viewer", hint: "Reads & comments on the whole Beat", badgeBg: "#F1F5F9", badgeFg: "#475569" },
  myBeatViewer: { label: "My-To-Do Viewer", hint: "Sees only tasks their linked resource is on", badgeBg: "#E7F6F1", badgeFg: "#0F766E" },
  // Stored value stays `taskLead` (Ownership-Spec OW1); the label is OW8.
  taskLead: { label: "Scoped Editor", hint: "Edits the tasks and epics they lead, own or co-own; reads the rest", badgeBg: "#F1ECFE", badgeFg: "#7C3AED" },
  custom: { label: "Custom", hint: "Custom capabilities", badgeBg: "#F1F5F9", badgeFg: "#64748B" },
};

export function roleMeta(role: PulseRole): RoleMeta {
  return ROLE_META[canonicalRole(role)];
}

/**
 * Roles the assign-role / invite pickers offer. `taskLead` (Scoped Editor) and
 * `myBeatViewer` are enforced in firestore.rules (Permissions-Spec §4.3–4.4,
 * Ownership-Spec §4). Both scoped roles
 * need the member linked to a resource. The stored value for read-only stays the
 * legacy `"viewer"` (rules-compatible) but is labelled "Full Viewer".
 */
export const ASSIGNABLE_ROLES: { value: PulseRole; label: string; hint: string }[] = [
  { value: "editor", label: "Editor", hint: "Edits everything" },
  { value: "taskLead", label: "Scoped Editor", hint: "Edits the tasks and epics they lead, own or co-own; needs a linked resource" },
  { value: "myBeatViewer", label: "My-To-Do Viewer", hint: "Sees only tasks their linked resource is on" },
  { value: "viewer", label: "Full Viewer", hint: "Reads & comments" },
];

// ---------------------------------------------------------------------------
// Scoped Editor reach (Ownership-Spec §3) — the client mirror of the helpers in
// firestore.rules. Every function takes the caller's edit scope, so naming a
// viewer as lead / owner / co-owner grants nothing (OW2). Kept pure so the UI
// offers exactly what the rules will accept.
// ---------------------------------------------------------------------------

type EpicLike = Pick<Epic, "id" | "ownerUid" | "coOwnerUids">;
type TaskLike = Pick<Feature, "leadUid" | "coOwnerUids" | "epicId">;

/** Does `uid` own or co-own this epic (ignoring role)? */
export function ownsEpic(epic: EpicLike | null | undefined, uid: string | null | undefined): boolean {
  return !!epic && !!uid && ((epic.ownerUid ?? null) === uid || (epic.coOwnerUids ?? []).includes(uid));
}

/** Does `uid` lead or co-own this task (ignoring role)? */
export function ownsTask(task: TaskLike, uid: string | null | undefined): boolean {
  return !!uid && ((task.leadUid ?? null) === uid || (task.coOwnerUids ?? []).includes(uid));
}

const epicById = (epics: readonly EpicLike[], id: string | null | undefined) => (id ? epics.find((e) => e.id === id) : undefined);

/** May this caller edit this epic — its name, colour, cycle, layout? */
export function canEditEpicFor(scope: EditScope, epic: EpicLike | null | undefined, uid: string | null | undefined): boolean {
  return scope === "all" || (scope === "lead" && ownsEpic(epic, uid));
}

/** May this caller create or delete a task in this epic (OW4)? A task with no
 * epic is editor-only. */
export function canCreateInEpicFor(scope: EditScope, epicId: string | null | undefined, epics: readonly EpicLike[], uid: string | null | undefined): boolean {
  return scope === "all" || (scope === "lead" && ownsEpic(epicById(epics, epicId), uid));
}

/** May this caller update this task (task scope or epic scope)? */
export function canEditTaskFor(scope: EditScope, task: TaskLike | null | undefined, epics: readonly EpicLike[], uid: string | null | undefined): boolean {
  if (!task) return false;
  return scope === "all" || (scope === "lead" && (ownsTask(task, uid) || ownsEpic(epicById(epics, task.epicId), uid)));
}

/** May this caller change who leads / co-owns this task (OW5)? Only from the
 * level above: an editor, or a Scoped Editor through the task's epic. */
export function canChangeTaskOwnershipFor(scope: EditScope, task: TaskLike | null | undefined, epics: readonly EpicLike[], uid: string | null | undefined): boolean {
  if (!task) return false;
  return scope === "all" || (scope === "lead" && ownsEpic(epicById(epics, task.epicId), uid));
}

/** May this caller move this task into `targetEpicId` (OW6 — still in scope
 * after the move)? */
export function canMoveTaskToEpicFor(scope: EditScope, task: TaskLike, targetEpicId: string | null, epics: readonly EpicLike[], uid: string | null | undefined): boolean {
  return canEditTaskFor(scope, task, epics, uid) && canEditTaskFor(scope, { ...task, epicId: targetEpicId }, epics, uid);
}
