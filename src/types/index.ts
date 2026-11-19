// Core data model — spec §3 (Core entities) + §8 (Accounts, multi-tenancy &
// sharing). Firestore layout is documented in /firestore.rules.

export type Timestamp = number; // Date.now() / Firestore serverTimestamp() millis

// ---------------------------------------------------------------------------
// Accounts, workspaces, Pulses, membership & invites (spec §8)
// ---------------------------------------------------------------------------

export interface UserDoc {
  uid: string;
  email: string;
  displayName: string | null;
  photoURL: string | null;
  personalWorkspaceId: string;
  createdAt: Timestamp;
  /** The user's preferred UI language override (a supported `Lang` code).
   * Absent/null = follow browser detection (null is the "cleared override"
   * written when reverting to Auto). Synced across devices; also mirrored to
   * localStorage for instant application on reload (see i18nStore). */
  language?: string | null;
}

export interface Workspace {
  id: string;
  name: string;
  isPersonal: boolean;
  ownerId: string;
  createdAt: Timestamp;
  /** The org's managed list of roles (Resource-Master-Spec RM22). The same shape
   * as a Pulse's `resourceTypes`, one level up: free text on the roster meant
   * "Backend" and "backend" were two roles with nothing to reconcile them.
   * A roster entry's `type` is chosen from here. */
  resourceRoles?: string[];
  /** Cycle templates for the organisation (Cycles-Spec CY1). Copied into a Beat
   * when chosen; never read at render time, and never written back to from a
   * Beat (CY1a). */
  cycles?: Cycle[];
  /** The highest baseline seed version this workspace has been **offered**
   * (CY12). Distinct from what it holds: a template it deleted is still one it
   * has been offered, which is what stops the seeder putting it back. Absent
   * means 1 where `cycles` exists, 0 where it does not. */
  cyclesSeedVersion?: number;
  /** Org/legal identity for billing (Plans-Spec §1.1/§7). A Workspace *is* the
   * billing Organization (PL6), so these live here. Set when the org subscribes;
   * absent = never subscribed (Free). `country` is ISO 3166-1 alpha-2. */
  country?: string;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  /** The org's **licensed editor seats** (Plans-Spec §3.1, PL9 option B) — the
   * uids allowed to hold owner/editor on this org's Pulses (and thus create/edit
   * them). Owner-managed; the owner is always included; rules cap its length at
   * the tier's editor-seat limit (`editorSeatLimit`). Absent ⇒ just the owner
   * (Pro, 1 seat). Collaborators are NOT here — they're free, per-Pulse. */
  editorUids?: string[];
  /** Server-maintained quota counter — see WorkspaceCounters. Read by the
   * Pulse-create rule; rejected on any client write. */
  pulseCount?: number;
}

/**
 * An AI assistant connected over MCP (`MCP-Spec.md` §3). Lives under the user
 * because it is theirs alone to see and revoke: `users/{uid}/connections/{id}`.
 *
 * **Server-owned except for deletion.** The MCP service writes `lastUsedAt` and
 * the OAuth flow creates the record; the customer's only write is revoking,
 * which is what `revokedAt` records. Rules enforce that split — a client that
 * could edit `scope` could grant its own assistant write access.
 */
export interface McpConnection {
  id: string;
  /** Customer-supplied, shown in the connection list and in activity
   * attribution once writes ship ("Ana's Claude (via MCP)", MC7). */
  name: string;
  /** What the AI client reported about itself, for the list. Untrusted. */
  client?: string;
  scope: McpScope;
  createdAt: Timestamp;
  /** Refreshed by the MCP service, so an unused connection is visibly prunable
   * (MC12). Absent until first use. */
  lastUsedAt?: Timestamp;
  /** Set on revoke. Present ⇒ the connection is dead and cannot refresh. Kept
   * rather than deleted so the customer can see it was revoked, not lost. */
  revokedAt?: Timestamp | null;
}

/** v1 issues only `read` (MC5); `write` is Phase 2. */
export type McpScope = "read" | "write";

export type WorkspaceRole = "owner" | "member";

export interface WorkspaceMember {
  uid: string;
  role: WorkspaceRole;
  joinedAt: Timestamp;
  /** The member's avatar, self-synced from their user doc so the roster can show
   * a real face on a linked person — the same denormalization `PulseMember`
   * already carries, and for the same reason: members cannot read each other's
   * user documents. */
  photoURL?: string | null;
  /** Denormalized on join, in `emailKey()` form (Resource-Master-Spec RM16).
   * Lets the roster resolve `MasterResource.linkedEmail` to a uid with one
   * query instead of a member read followed by a `users/{uid}` lookup. Absent
   * on member docs written before the roster existed. */
  email?: string;
}

// ---------------------------------------------------------------------------
// Resource master (Resource-Master-Spec.md) — the workspace roster a Pulse
// copies from. A Pulse never reads these: it holds its own copy, because Pulse
// membership is independent of workspace membership (RM1).
// ---------------------------------------------------------------------------

/** A grouping of roster people, at `workspaces/{wsId}/teams/{teamId}` (RM4).
 *
 * Membership lives on the *resource* as `teamIds[]`, not as a list here — a
 * person belongs to many teams, and an array on the resource answers both
 * directions with `array-contains` and needs no join collection. */
export interface Team {
  id: string;
  name: string;
  /** Card accent. Chosen from a fixed palette so a workspace stays legible. */
  color: string;
  createdAt: Timestamp;
}

/** One Pulse a roster person appears in, at
 * `workspaces/{wsId}/resources/{rid}/usage/{pulseId}` (RM7). Server-maintained;
 * `pulseName` is denormalized so a Pulse the viewer cannot open can still be
 * named — a disclosure that is deliberate and decided (RM19). */
export interface RosterUsage {
  pulseId: string;
  pulseName: string;
  workspaceId: string;
  updatedAt: Timestamp;
}

/** A person in the workspace roster, at `workspaces/{wsId}/resources/{rid}`. */
export interface MasterResource {
  id: string;
  name: string;
  initials: string;
  /** The org role, chosen from `Workspace.resourceRoles` (RM22). This is the
   * roster's ONLY category — a Pulse's `type` is a separate, local thing
   * (RM24). */
  role?: string | null;
  /** @deprecated Where the role lived before RM24 split the two concepts. Read
   * as a fallback so entries written before the split keep their role; never
   * written. */
  type?: string | null;
  /** The default a copy starts from. Never propagates after that — capacity is
   * per-Pulse by nature (RM2). */
  capacity: number;
  /** WHO this is, durably (RM6). Stored in `emailKey()` form. May name someone
   * who has no account yet — that is the normal case for a roster. */
  linkedEmail?: string | null;
  /** What `linkedEmail` resolved to, once that person was a workspace member.
   * **Server-owned** — resolved by trigger (RM16), never written by a client,
   * or the UI's live/waiting distinction (RM20) could be forged. */
  linkedUid?: string | null;
  /** Teams this person belongs to (RM4). Many-to-many via array-contains. */
  teamIds?: string[];
  createdAt: Timestamp;
}

// ---------------------------------------------------------------------------
// Plans & entitlements (Plans-Spec.md). The billing entity is the Organization,
// which *is* the Workspace (PL6) — so the billing doc is keyed by workspaceId.
// ---------------------------------------------------------------------------

// Three tiers, differentiated ONLY by quantity limits — every tier has every
// feature (Plans-Spec §3). Pro is the free default (absent billing doc = Pro).
export type PlanTier = "starter" | "pro" | "business";

/** Mirrors the subset of Stripe subscription states we act on. */
export type BillingStatus = "active" | "trialing" | "past_due" | "canceled" | "incomplete";

/**
 * `billing/{workspaceId}` — the server-authoritative plan doc (Plans-Spec §4).
 * Written ONLY by the Stripe webhook (Server-Functions-Spec SF3) via the Admin
 * SDK; never client-writable. Absent doc = Starter (the free tier). `seats` = the
 * number of paid **editor** seats the org has bought (the billing quantity;
 * $/editor/mo). Billed monthly in arrears via Stripe.
 */
export interface BillingDoc {
  tier: PlanTier;
  status: BillingStatus;
  currentPeriodEnd?: Timestamp;
  seats?: number; // purchased editor seats
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  country?: string; // ISO 3166-1 alpha-2
  currency?: string; // "usd" (VAT-inclusive for MX customers via Stripe Tax)
  source: "stripe" | "manual";
  updatedAt: Timestamp;
  /** When the org first went `past_due` — the start of the delinquency grace
   * window (Plans-Spec §5.1). Set by SF3 on entering past_due, carried across
   * dunning retries, and removed on recovery. Absent while not delinquent.
   * `domain/entitlements` resolves the org to Pro once the window closes. */
  pastDueSince?: Timestamp;
  /** The Stripe event this doc was last computed from. SF3 uses these to drop
   * duplicate and out-of-order deliveries (Stripe delivers at-least-once);
   * `stripeEventCreated` is the event's unix seconds. Not read by the UI. */
  stripeEventId?: string;
  stripeEventCreated?: number;
  // ---- the free month and referrals (Trials-and-Referrals-Spec TR1–TR14) ----
  // All written by SF3 or a TR callable; absent on orgs that never had them.
  /** When the org's one free month started (TR1). */
  trialUsedAt?: Timestamp;
  /** The free month's end — KEPT after it, because a trial that never paid is what
   * earns the 3-day grace (TR5). */
  trialEnd?: Timestamp;
  /** Set by Stripe's `trial_will_end`, three days before the end (TR4). */
  trialEndingAt?: Timestamp;
  /** The first invoice above zero (TR5). */
  paidSince?: Timestamp;
  /** The subscription's card, for the trial line (TR4). */
  card?: { brand: string; last4: string };
  /** What the next invoice will be, minor units, tax included — set while trialing. */
  nextAmount?: number;
  /** TR14: the latest referral reward, and when the owner dismissed its notice. */
  referralEarnedAt?: Timestamp;
  referralEarnedAmount?: number;
  referralEarnedCurrency?: string;
  referralNoticeDismissedAt?: Timestamp;
}

/**
 * A tier's quantity limits (Plans-Spec §3). `null` = unlimited. There are no
 * feature flags — all tiers unlock all features; only these quotas differ.
 * Combined with role capabilities as `entitlement ∧ capability`
 * (Permissions-Spec §6.5). Resolved from the tier by `domain/entitlements.ts`.
 *
 * `maxEditors` is the tier's hard cap on **editor seats** (roles owner/editor,
 * the paid users who can create Pulses): Pro = 1, Teams/Business = `null` (bounded
 * instead by purchased seats, `BillingDoc.seats`). `maxCollaborators` caps free
 * collaborator members (fullViewer / myBeatViewer / taskLead) per org.
 */
export interface Entitlements {
  maxEditors: number | null;
  maxPulses: number | null;
  maxCollaborators: number | null;
  maxResourcesPerPulse: number | null;
}

/** Quota counters materialized onto the workspace doc by SF11
 * (`functions/src/counters.ts`), because security rules can't count a
 * collection. **Server-owned** — `firestore.rules` rejects any client write to
 * them, since a client that could set its own counter could set it to 0 and the
 * quota gate would be decoration. Absent on workspaces that predate SF11 and on
 * any that have never had a Pulse created or deleted since. */
export interface WorkspaceCounters {
  /** Every Pulse the org holds, archived and hidden included (PL12). */
  pulseCount?: number;
}

export interface Pulse {
  id: string;
  workspaceId: string;
  name: string;
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  graphConfig: GraphConfig;
  /** User-managed category list for Resources (spec §3's "user-manageable
   * list, addable/renameable/deletable"). Starts empty for a new Pulse —
   * the prototype's Nubceo-flavored starter list isn't shipped as a
   * default (spec §9/§11: no domain-specific sample data in the real app). */
  resourceTypes: string[];
  /** The Beat's workflows (Cycles-Spec CY1). Unset = one cycle computed from
   * `statuses`, written only when someone first edits — `cyclesOf` resolves it,
   * so no Beat is migrated in the database (CY11). */
  cycles?: Cycle[];
  /** Which of `cycles` new tasks inherit when their epic names none (CY2/CY4).
   * Unset = the first. */
  defaultCycleId?: string;
  /** User-managed, ordered Kanban statuses. Unset/empty = the built-in four
   * (DEFAULT_STATUSES). "done" is a reserved terminal status: always present,
   * can't be removed or reordered out of last position, and moving a task into
   * it stamps the finished date and locks it. */
  statuses?: StatusDef[];
  /** Active copy-link invite (owner/editor generated). Null/absent = none. */
  invite?: InviteLink | null;
  /** Working hours in a day, for costing human effort (Costs-Spec §8.4, CO16).
   * Unset = DEFAULT_HOURS_PER_DAY (8). 7.5 and "6 productive hours" are both
   * common, so it's a per-Pulse number rather than a constant. */
  hoursPerDay?: number;
  /** Shared archive state (Hide-and-Archive-Spec §3). Null/absent = active; set
   * = read-only for EVERY member until an owner unarchives. Lives on the shared
   * doc because the state is shared — unlike `hidden`, which is per-user. */
  archivedAt?: Timestamp | null;
  /** Uid of the owner who archived it — for display only. Rules never consult
   * it (any owner may unarchive, not just this one). */
  archivedBy?: string | null;
}

/** One Kanban/status column. `id` is what Feature.status / Subtask.status
 * reference; `color` drives the badge/column tint (bg/text derived). */
/** A named workflow: an ordered status list ending in the reserved `done`
 * (Cycles-Spec CY5/CY6). */
export interface Cycle {
  id: string;
  name: string;
  /** As on `StatusDef`: set only when Beats wrote this name, cleared on edit
   * (Seed-Cycle-Translation SCT3/SCT4). */
  i18nKey?: string;
  statuses: StatusDef[];
}

/**
 * What a status *means*, independent of what a cycle calls it.
 *
 * A cycle names its own stages — "Triage", "In review", "Executing" — which is
 * the point of cycles. But anything that summarises across cycles (the roadmap
 * report's four buckets, any future rollup) has to know whether "Triage" is
 * work not started or work underway, and cannot be expected to guess from the
 * word. So each stage declares it.
 *
 * `done` is deliberately absent: it is not a qualification but the terminal
 * status itself (Cycles-Spec CY5), hard-coded and present in every cycle.
 */
export type StatusQualification = "planned" | "stalled" | "ongoing";

export interface StatusDef {
  id: string;
  label: string;
  color: string;
  /** Which of the three qualifications this stage counts as. Absent on statuses
   * that predate cycles; `qualificationOf` resolves those. */
  qualifies?: StatusQualification;
  /**
   * Set only on strings **Beats supplied** (Seed-Cycle-Translation SCT3), and
   * the whole basis on which a label may be translated: provenance, not
   * content. `label` beside it is the English fallback.
   *
   * Cleared the moment a human edits the label (SCT4) — their words are then
   * what the stage is called, in every language.
   */
  i18nKey?: string;
}

/** Graph Effort scale (spec §4) — user-adjustable per Pulse. */
export interface GraphConfig {
  stepPx: number; // px per height step, default 16
  workPerStep: number; // work units per step, default 1
}

export const DEFAULT_GRAPH_CONFIG: GraphConfig = { stepPx: 16, workPerStep: 1 };

/** Per-Pulse role (Permissions-Spec §3.3).
 *  owner: full control incl. delete Pulse, manage members.
 *  editor: edits everything §3–§6 covers.
 *  fullViewer: read-only on the whole Pulse (may comment).
 *  myBeatViewer: read-only, only tasks their linked resource is on.
 *  taskLead: "Scoped Editor" — edits the tasks they lead or co-own and every
 *    task in an epic they own or co-own; reads the rest (Ownership-Spec OW1).
 *  custom: capabilities set explicitly (see `PulseMember.caps`).
 *  "viewer" is the LEGACY value for fullViewer — read as fullViewer everywhere
 *  (see domain/permissions `canonicalRole`); still the stored value until the
 *  enforcement phase migrates it. */
export type PulseRole = "owner" | "editor" | "fullViewer" | "myBeatViewer" | "taskLead" | "custom" | "viewer";

export type ReadScope = "all" | "beat"; // "beat" = only features where the member's linked uid ∈ assignedUids
export type EditScope = "none" | "lead" | "all"; // "lead" = only what the member leads, owns or co-owns (Ownership-Spec §3)

/** A member's materialized permission bundle (Permissions-Spec §3.2). Firestore
 * rules read these values directly once enforcement ships. Absent on legacy
 * docs → derived from `role` via the preset (see domain/permissions `capsOf`). */
export interface Capabilities {
  readScope: ReadScope;
  editScope: EditScope;
  editEpics: boolean;
  editResources: boolean;
  editConfig: boolean;
  comment: boolean;
  invite: boolean;
  manageMembers: boolean;
  deletePulse: boolean;
  /** See and set people cost — hourly rates and the labour figures derived from
   * them (Costs-Spec §8.7, CO15). Deliberately narrower than `editResources`: an
   * editor may rename people and change their capacity without being trusted with
   * their pay. Absent on legacy docs → false everywhere except owner. */
  viewPeopleCost?: boolean;
}

export interface PulseMember {
  uid: string;
  email: string;
  role: PulseRole;
  joinedAt: Timestamp;
  /** Materialized capability bundle for `role` (Permissions-Spec §4.1). Absent
   * on legacy docs — resolved from `role` by the preset fallback. */
  caps?: Capabilities;
  /** Present when the member joined via a copy-link; the security rule checks
   * it matches the Pulse's active invite token. */
  joinToken?: string;
  /** The member's avatar (a data-URI), self-synced from their user doc so
   * other members can show it — e.g. on resources linked to this account.
   * Members can only read each other's user docs is disallowed, hence this
   * denormalized, member-readable copy. */
  photoURL?: string | null;
}

// ---------------------------------------------------------------------------
// Activity log (Changelog-Spec.md) — durable, shared, per-Pulse "who changed
// what, when", at pulses/{id}/activity/{entryId}. Append-only; client-emitted
// in v1 (server-authoritative later, Server-Functions-Spec SF4).
// ---------------------------------------------------------------------------

export type ActivityEntityKind = "feature" | "epic" | "resource" | "member" | "invite" | "pulse" | "cost";

export type ActivityVerb =
  | "create" | "delete" | "edit"
  | "status" | "assign" | "unassign" | "lead" | "move-epic" | "subtask" // feature
  | "link" | "unlink" // resource
  | "add" | "remove" | "role-change" | "leave" // member
  | "link-created" | "link-revoked" // invite
  | "rename" | "config" | "transfer" | "archive" | "unarchive"; // pulse

/** A curated before→after for a high-signal field, as display strings. */
export interface ActivityDelta {
  key: string;
  before: string | null;
  after: string | null;
}

export interface ActivityEntry {
  id: string;
  actorUid: string;
  actorEmail: string;
  actorName?: string | null;
  at: Timestamp;
  entityKind: ActivityEntityKind;
  entityId: string;
  entityName: string; // name-at-time (rename/delete-proof)
  verb: ActivityVerb;
  summary: string; // pre-rendered human line
  changedKeys?: string[];
  deltas?: ActivityDelta[];
  /** For feature entries = the feature's `assignedUids` at write time; drives
   * the My-Beat Viewer read scope. Absent on non-feature entries (hidden from
   * beat viewers). */
  scopeUids?: string[];
  source: "client" | "server";
  clientKey?: string;
}

/** An @-mention of a task or resource embedded in a comment. `label` is the
 * name at authoring time (kept so a mention still renders if the entity is
 * later renamed or removed). */
export interface CommentRef {
  kind: "task" | "resource";
  id: string;
  label: string;
}

/** A comment, at pulses/{id}/comments/{cid}. `targetId` is what it's attached
 * to — a task or resource (see `targetKind`), or null for a Pulse-level
 * comment; `parentId` is set on a reply. `mentions` are inline @-tags. */
export interface Comment {
  id: string;
  targetId: string | null;
  /** What `targetId` refers to when set. Absent/"task" = a task (back-compat
   * with pre-resource-comment data). */
  targetKind?: "task" | "resource";
  parentId: string | null;
  authorUid: string;
  authorEmail: string;
  text: string;
  createdAt: number;
  editedAt?: number;
  /** Tasks/resources @-tagged in the body. */
  mentions?: CommentRef[];
}

/** An in-Pulse notification for a member, at pulses/{id}/notifications/{nid}. */
export interface Notification {
  id: string;
  targetUid: string;
  actorUid: string;
  actorEmail: string;
  type: "comment";
  featureId: string;
  featureTitle: string;
  text: string; // short snippet
  createdAt: number;
  read?: boolean;
}

/** Live presence heartbeat — one per viewer, at pulses/{id}/presence/{uid}. */
export interface PresenceEntry {
  uid: string;
  email: string;
  lastSeen: number; // ms epoch; stale entries are filtered client-side
}

/** A shareable "copy-link" invite living on the Pulse doc. The token is the
 * unguessable capability; the role is what a joiner is granted. Null/absent =
 * no active link. */
export interface InviteLink {
  token: string;
  role: PulseRole;
}

/**
 * Pending invite. Document ID is the invited email, lowercased and sanitized
 * (see `inviteDocId` in services/firestore/invites.ts) rather than an
 * auto-id — security rules can only `get()` a document by a known path, not
 * run a query, so the invite a signing-in user should resolve against must
 * be addressable directly from their own auth token email.
 */
export interface Invite {
  email: string;
  role: PulseRole;
  invitedBy: string;
  createdAt: Timestamp;
  /** If set, accepting this invite links the new member to this existing
   * freeform Resource row instead of creating a fresh one. */
  linkResourceId?: string;
}

/**
 * users/{uid}/myPulses/{pulseId} — denormalized "every Pulse I can access"
 * index the dashboard reads directly, instead of a collectionGroup query
 * (see firestore.rules for why). Pure convenience cache: real access to a
 * Pulse's data is always independently re-checked against its pulseMembers
 * doc, so a stale/corrupt entry here can only break the owning user's own
 * dashboard card, never grant anyone unauthorized access.
 */
export interface MyPulseIndexEntry {
  pulseId: string;
  name: string;
  workspaceId: string;
  role: PulseRole;
  joinedAt: Timestamp;
  /** Per-user: moves the Pulse into the dashboard's Hidden section. A pure view
   * filter — no access, notification or quota effect (Hide-and-Archive-Spec §2.2). */
  hidden?: boolean;
  /** @deprecated Pre-split name for `hidden`. Migrated by the dashboard's
   * self-heal loop; read through `hiddenOf()` for one release, then drop. */
  archived?: boolean;
  /** Denormalized cache of the shared `Pulse.archivedAt`, refreshed by the same
   * self-heal pass that reconciles the name (so it costs no extra read). Drives
   * the card's Archived chip ONLY — never a security boundary. */
  archivedAt?: Timestamp | null;
  /** Denormalized copy of `Pulse.createdAt`. The ideal thing to denormalize:
   * immutable, so unlike `name`/`archivedAt` it is written once and can never
   * drift. Backfilled by the same self-heal pass, from a Pulse doc it already
   * fetched. Absent on entries written before this field existed. */
  createdAt?: Timestamp;
}

/** Per-user hidden state, tolerating the pre-split `archived` field for one
 * release (Hide-and-Archive-Spec §8). */
export function hiddenOf(entry: MyPulseIndexEntry): boolean {
  return entry.hidden ?? entry.archived ?? false;
}

/**
 * inviteIndex/{emailId}/pending/{pulseId} — lets a not-yet-member user
 * discover which Pulses invited them (by email) without already knowing the
 * pulseId, and without a collection-group query (see firestore.rules).
 */
export interface PendingInviteEntry {
  pulseId: string;
  role: PulseRole;
  invitedBy: string;
  createdAt: Timestamp;
}

// ---------------------------------------------------------------------------
// Canvas entities (spec §3, §4) — live under pulses/{pulseId}/...
// ---------------------------------------------------------------------------

// A status id. The built-in ids are "planned" | "in-progress" | "blocked" |
// "done"; Pulses may define additional custom ids (see Pulse.statuses). "done"
// is always reserved/terminal. Kept as a plain string so custom statuses work.
export type FeatureStatus = string;

export interface Attachment {
  id: string;
  title: string;
  url: string;
  isData?: boolean;
}

export interface Epic {
  id: string;
  name: string;
  color: string;
  /** The cycle stamped onto tasks created in this epic (Cycles-Spec CY2).
   * Absent = the Beat's default. Changing it never touches existing tasks
   * unless the user asks (CY3). */
  cycleId?: string;
  y0: number;
  y1: number;
  // Nullable rather than `| undefined` — Firestore's updateDoc() rejects
  // `undefined` field values, so clearing an override (e.g. after
  // "Compact") writes `null`, not `undefined`.
  manualY0?: number | null;
  manualY1?: number | null;
  manualMinX?: number | null;
  manualMaxX?: number | null;
  /** The colour this epic was CREATED with, written once and never updated.
   * It is how the canvas can tell an auto-assigned colour from one the user
   * picked, which is one of the three signs that an epic is no longer new
   * (see `isNewEpic`). Absent on epics created before that existed, which
   * therefore read as never recoloured. */
  initialColor?: string | null;
  /** Ownership (Ownership-Spec §2): resource ids, written by the client. A
   * Scoped Editor named here may edit the epic and everything in it (OW4). */
  owner?: string | null;
  coOwners?: string[];
  /** Server-owned (SF1): the linked uids of `owner` / `coOwners`, which the
   * rules read. Never written by a client. */
  ownerUid?: string | null;
  coOwnerUids?: string[];
}

export interface Subtask {
  id: string;
  title: string;
  status: FeatureStatus;
  resources: string[];
  alloc?: Record<string, number>;
  notes?: string; // rich-text (HTML) detail annotation
  // The three subtask dates, all YYYY-MM-DD. `createdAt` is stamped once by
  // addSubtask and never editable; it is absent on subtasks created before the
  // field existed, so every reader must tolerate undefined.
  createdAt?: string;
  plannedAt?: string | null; // target date, set by hand
  finishedAt?: string | null; // auto-set when marked done, cleared when reopened, editable
}

export interface Feature {
  /** The workflow this task follows, stamped at creation and changed only by a
   * deliberate act (Cycles-Spec CY2/CY2a). Absent on tasks predating cycles,
   * which resolve to the Beat's default. Never rewritten by a move between
   * epics. */
  cycleId?: string;
  id: string;
  title: string;
  x: number; // start day, integer offset from epoch
  y: number; // vertical position (px)
  duration: number; // calendar-day span
  work?: number; // drives box height via the Graph Effort scale
  effort?: number; // legacy alias for `work`, kept for data compat
  status: FeatureStatus;
  resources: string[];
  alloc?: Record<string, number>; // resourceId -> % time (default 100)
  finishedAt?: string | null; // YYYY-MM-DD; auto-set when marked done, cleared when reopened, editable
  notes?: string; // rich-text (HTML) detail annotation
  lead?: string | null; // resource id marked as team leader
  epicId?: string | null;
  labelColor?: string | null;
  ai?: boolean; // "AI-assisted estimate" flag
  useWeekends?: boolean;
  estEffort?: number | null; // manual Estimate Effort override; null/unset = tracks Graph Effort
  // Frozen baseline snapshot ("📌 set plan"). Nullable rather than
  // `| undefined` on purpose — Firestore's updateDoc() rejects `undefined`
  // field values, so "clear the plan" writes `null`, not `undefined`.
  plannedX?: number | null;
  plannedDuration?: number | null;
  attachments?: Attachment[];
  children?: Subtask[];
  collapsed?: boolean;
  // Permission denorms (Permissions-Spec §4.2 / Server-Functions-Spec SF1),
  // client-maintained by the store's reconcile loop. `assignedUids` = the
  // linked account uids of every resource on this task or its subtasks;
  // `leadUid` = the linked uid of the `lead` resource. Rules use these to
  // enforce the My-Beat (read) and Task Lead (write) scopes.
  assignedUids?: string[];
  leadUid?: string | null;
  /** Co-owners (Ownership-Spec §2): resource ids, written by the client. A
   * Scoped Editor named here may edit this task (OW2). */
  coOwners?: string[];
  /** Server-owned (SF1): linked uids of `coOwners`, read by the rules. */
  coOwnerUids?: string[];
}

// ---------------------------------------------------------------------------
// Costs (Costs-Spec.md) — what a task costs in money. Deliberately NOT a kind
// of Resource: a Resource is a person with capacity and assignments, whereas a
// cost is a separate typed entity, so "AI" is a *cost type*, not a teammate.
// Entries live at pulses/{pulseId}/costs/{costId}.
// ---------------------------------------------------------------------------

/** Built-in types: "ai" (tokens) and "people" (hours) — Costs-Spec §2.1 and §8. */
export type CostTypeId = string;

/**
 * A resource's hourly cost, at pulses/{pulseId}/rates/{resourceId}.
 *
 * Deliberately NOT a field on `Resource`: Firestore security is per document,
 * never per field, and the resource doc must stay readable by every member (names,
 * initials, capacity all render on the canvas). A rate stored there would be public
 * to the whole Pulse no matter what the UI did. This document is admin-only
 * (Costs-Spec §8.3 / §8.7), which is also why a non-admin's client physically
 * cannot compute labour cost.
 */
export interface ResourceRate {
  resourceId: string;
  hourlyCost: number; // USD per hour
  currency: "USD";
  updatedAt: Timestamp;
  updatedBy: string;
}

/** Which side of quantity × unit cost = amount is derived (spec §3).
 *  amount: quantity + amount known, unit cost derived — every AI entry.
 *  rate:   quantity + unit cost known, amount derived — the future human type. */
export type CostBasis = "rate" | "amount";

/** One thing a cost type counts. `priceScale` is how many units a unit cost is
 * quoted over — 1 for hours ($/h), 1_000_000 for tokens ($/Mtok) — so the
 * figure stays human-readable instead of $0.000332. */
export interface CostMeasureDef {
  id: string;
  label: string; // i18n key
  unit: string; // i18n key
  priceScale: number;
}

/** A type-specific field on an entry. `inheritFrom` pulls the default off the
 * referenced Resource master (reserved for the human type, spec §8). */
export interface CostAttributeDef {
  id: string;
  label: string; // i18n key
  kind: "enum" | "text" | "resourceRef";
  options?: string[];
  required?: boolean;
  inheritFrom?: "type" | "capacity" | "hourlyRate";
}

export interface CostTypeDef {
  id: CostTypeId;
  label: string; // i18n key
  measures: CostMeasureDef[];
  attributes: CostAttributeDef[];
  defaultBasis: CostBasis;
  /** Ordered attribute ids the Cost view nests under the type row. AI:
   * ["model", "resourceId"] → type › model › person. */
  groupBy?: string[];
  color: string;
}

/** One recorded cost. Money is integer micro-dollars (1e-6 USD): floats drift
 * once a total is prorated across 23 working days and re-summed, and cents are
 * too coarse for a per-token figure. Round only at render. */
export interface CostEntry {
  id: string;
  typeId: CostTypeId;
  /** The task this cost belongs to. Required (spec CO5) — it's what gives the
   * entry a span to prorate over and a permission scope to inherit. */
  featureId: string;
  quantities: Record<string, number>; // measureId -> quantity
  basis: CostBasis;
  amountMicros: number;
  /** Unit cost per measure, only when basis="rate". Absent on AI entries,
   * where unit cost is derived from amount ÷ quantity. */
  unitCosts?: Record<string, number> | null;
  currency: "USD";
  attrs: Record<string, string | null>; // brand/model/resourceId for ai
  /** When it happened. Unset = spread across the parent task's span. */
  at?: number | null; // day index
  spanStart?: number | null;
  spanEnd?: number | null;
  note?: string | null;
  createdBy: string;
  createdAt: Timestamp;
  /** Mirrors Feature.assignedUids at write time so My-Beat readers can be
   * scoped in rules without a join (Permissions-Spec §4.2). Kept fresh by the
   * store's reconcile loop when the parent task is reassigned. */
  scopeUids?: string[];
}

/**
 * A team member. Unlike the prototype (where 2-3 letter `id` initials were
 * themselves the primary key), the persisted Resource's canonical `id` is an
 * opaque Firestore doc id — safe under concurrent multi-tenant writes, where
 * two people could otherwise race to create the same initials. `initials` is
 * a separate, still-deduplicated-at-creation-time display field.
 */
export interface Resource {
  id: string;
  initials: string;
  name: string;
  capacity: number; // occupation limit %, default 100
  /** The Pulse's OWN category, chosen from `Pulse.resourceTypes`. Always local,
   * always editable, never inherited — a Pulse groups people its own way
   * (RM24). */
  type: string | null;
  /** The organisation's role, propagated from the roster and read-only here
   * (RM24). Absent on a resource added straight into this Pulse, which has no
   * organisation-level identity to inherit. */
  role?: string | null;
  /** The workspace roster entry this was copied from (RM1). Provenance only —
   * never dereferenced when reading a Pulse, because a Pulse must stay readable
   * by collaborators who are not workspace members. Absent on a resource typed
   * in here, and cleared if its master is deleted (RM13), so it never dangles. */
  masterId?: string;
  /** WHO this resource is, durably (Resource-Master-Spec RM6). Stored in
   * `emailKey()` form. May name someone who is not a collaborator on this
   * Pulse — the normal case for a resource copied from the workspace roster. */
  linkedEmail?: string | null;
  /** What `linkedEmail` resolved to against THIS Pulse's membership. Present
   * ⇒ that person is a current collaborator here; absent with an email set ⇒
   * rostered but waiting (RM20). Server-owned — resolved by trigger, cleared by
   * SF7 on removal. */
  linkedUid?: string | null;
}
