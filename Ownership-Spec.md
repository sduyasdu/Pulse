# Ownership — epic owners, co-owners, and the Scoped Editor role

Status: **specified and built 2026-11-19**; deployed the same day (§6).
Extends `Permissions-Spec.md` §4.4 (Task Lead) and reverses its §2 non-goal
"per-epic ACLs" for one narrow case: edit rights that follow *ownership*.
Server side extends `Server-Functions-Spec.md` SF1 and SF8.

## 1. What the user asked for

> Add an owner for the epic. A role that can edit and update all tasks within the
> epic. For tasks and epics, a co-owner field that multi-selects resources; the
> resources there have editing permissions on that task or epic.

Clarified with the user the same day:

- **One role, not two.** The existing Task Lead is redefined and renamed; there is
  no separate "Epic Owner" role (OW1).
- **The fields grant nothing by themselves.** A viewer named lead, owner or
  co-owner stays read-only. Only a member whose *role* is the scoped one gains
  anything from being named (OW2).
- **Within an epic they own or co-own, they can do anything** (OW4).

## 2. Data model

| Doc | Field | Written by | Meaning |
|---|---|---|---|
| `features/{id}` | `coOwners?: string[]` | client | resource ids co-owning the task |
| `features/{id}` | `coOwnerUids?: string[]` | **SF1** | linked uids of `coOwners` |
| `epics/{id}` | `owner?: string \| null` | client | resource id owning the epic |
| `epics/{id}` | `coOwners?: string[]` | client | resource ids co-owning the epic |
| `epics/{id}` | `ownerUid?: string \| null` | **SF1** | linked uid of `owner` |
| `epics/{id}` | `coOwnerUids?: string[]` | **SF1** | linked uids of `coOwners` |

Same shape as the existing `lead` → `leadUid` pair: the client names *resources*
(people on the roster, who may have no account yet); the server resolves each to
the account it is linked to (`Resource.linkedUid`), and the rules read only the
resolved uids. An unlinked resource resolves to nothing and grants nothing.

## 3. Who can edit what

A member with the **Scoped Editor** role (stored `taskLead`) can:

| Target | Condition | Allowed |
|---|---|---|
| A task | they lead it or co-own it (*task scope*) | update it, its costs; **not** change who leads / co-owns it |
| A task | it sits in an epic they own or co-own (*epic scope*) | create, update, delete it, its costs, and change who leads / co-owns it |
| An epic | they own or co-own it | update it (name, colour, cycle, layout), add tasks to it |

They cannot create or delete epics, change an epic's owner or co-owners, or
touch resources, config, members. Owners and editors already edit everything
and are unaffected. Viewers (full and My-To-Do) are unaffected.

## 4. Enforcement

`firestore.rules` helpers (all behind `callerEditScope(pulseId) == 'lead'`):

```
ownsEpicDoc(d)        = uid == d.ownerUid || uid in d.coOwnerUids
epicScoped(p, epicId) = epicId is string && exists(epic) && ownsEpicDoc(get(epic).data)
taskScoped(d)         = uid == d.leadUid  || uid in d.coOwnerUids
featureInScope(p, d)  = taskScoped(d) || epicScoped(p, d.epicId)
```

- `features` **create**: epic scope on the *new* `epicId`.
- `features` **delete**: epic scope on the existing `epicId`. The owner exemption
  for the `deletePulse` cascade is untouched (owners have scope `'all'`).
- `features` **update**: in scope **before and after** (OW6), and if the caller
  is only task-scoped, the ownership keys `lead`, `coOwners`, `leadUid`,
  `coOwnerUids` must not be among the changed keys (OW5).
- `epics` **update**: owner/co-owner, and none of `owner`, `coOwners`,
  `ownerUid`, `coOwnerUids` changed (OW7). Create/delete stay editor-only.
- `costs`: `leadsFeature()` becomes `featureInScopeById()` — the cost follows its
  task's scope, as before.

The client mirrors these in `src/domain/permissions.ts`
(`featureInScope`, `epicInScope`, `canChangeTaskOwnership`) so the UI only offers
what the rules will accept.

## 5. UI

- **Details panel (task):** a *Co-owners* field under Lead — chips plus an
  "add" picker over every resource in the Beat. Lead and Co-owners are disabled
  for a task-scoped-only caller (OW5). The Epic picker disables epics a
  caller could not move the task into (OW6). Duplicate and Delete show only when
  the caller may create / delete in that epic.
- **Epics tab:** a selected epic expands to show *Owner* (single picker over the
  roster) and *Co-owners* (same chip field), editable by owners/editors,
  read-only otherwise. Rows the caller can edit get an "add task" button, which
  creates the task already in that epic.
- **Canvas and board:** a Scoped Editor renames and resizes the bands of epics
  they own or co-own, renames those epic groups on the board and adds tasks to
  them; deleting an epic stays editor-only (OW7). A drag that would re-home a task
  into an epic outside their reach (canvas Ctrl/Cmd-drag, a board drop onto
  another epic group) keeps the task in its epic instead of writing a move the
  rules refuse (OW9).
- **Role pickers:** Task Lead is relabelled **Scoped Editor** — "Edits the tasks
  and epics they lead, own or co-own".

## 6. Rollout order

Per CLAUDE.md, worked out from the data dependency:

1. **Functions** first. The new rule branches read `coOwnerUids` / `ownerUid`,
   which nothing writes yet; shipping rules first is an inert gate.
2. **Hosting** before or with **rules**. The new OW5 pin *restricts* something the
   live client does: a Task Lead can change a task's Lead today. Ship the client
   that disables that field before the rule that refuses it, or a Task Lead's
   lead-picker fails visibly in the window.
3. **Rules** last.

No backfill is needed: existing docs have no `coOwners`/`owner`, which reads as
"nobody", and SF1 writes the uids the first time each doc is touched.

## 7. Decisions

- **OW1 — One role, stored value unchanged.** The scoped role keeps its stored
  value `taskLead`; only its label, hint and reach change. *Rejected:* renaming
  the stored value — it would need a migration of every `pulseMembers` doc and
  every live invite token, plus rules that accept both values during the window,
  to change a word nobody sees.
- **OW2 — Naming grants nothing without the role.** Lead/owner/co-owner extend a
  Scoped Editor's reach and nothing else. *Rejected:* "co-owner grants edit
  whatever the role" — the user's call: a viewer who is a co-owner stays a viewer,
  so sharing roles remain the single source of who can write.
- **OW3 — Co-owners are resources, resolved server-side.** As with `lead`. An
  unlinked resource grants nothing until its person joins. *Rejected:* storing
  uids picked from members — the roster is how people are named everywhere else,
  and the client must not write the uids the rules trust (SF1 does).
- **OW4 — Epic scope is everything inside the epic.** Create, edit, delete its
  tasks; edit the epic record; manage who leads/co-owns its tasks. The user's
  call ("they can do anything within the epic").
- **OW5 — Ownership is assigned from the level above.** A task-scoped-only
  caller cannot change a task's lead or co-owners; an epic-scoped caller can; no
  scoped caller can change an epic's owner/co-owners. Enforced with
  `diff().affectedKeys()`, which also closes the old gap where a Task Lead could
  rewrite `lead` (only `leadUid` was pinned). *Rejected:* letting co-owners add
  co-owners — a Scoped Editor could then widen another Scoped Editor's reach on
  their own authority.
- **OW6 — In scope before and after an update.** A task can't be moved into an
  epic the caller doesn't own unless they remain its lead/co-owner. *Rejected:*
  checking only the before-state — an epic owner could push tasks into someone
  else's epic.
- **OW7 — Epic create/delete stay editor-only.** Deleting an epic orphans its
  tasks out of everyone's epic scope; it is structure, not work inside the epic.
  *Rejected:* letting the owner delete their own epic — reasonable, but not
  something "within the epic", and reversible later if wanted.
- **OW9 — A refused re-home is a no-op, not an error.** On the canvas the box
  still moves in time and height, and the drag hint says "can't move here"; on the
  board the drop is ignored. `domain/dropEpic.ts` decides it. *Rejected:* letting
  the write go and the rules refuse it — the task snaps back under a generic
  "couldn't save", which explains nothing. *Rejected:* hiding disallowed groups
  as drop targets on the board — the dragover handler doesn't know which card is
  in flight; a possible later refinement.
- **OW8 — Label "Scoped Editor".** Short enough for a badge, says it edits, says
  it is limited. *Rejected:* "Lead & Co-owner" (too long for a badge), "Owner"
  (collides with the Beat owner).
