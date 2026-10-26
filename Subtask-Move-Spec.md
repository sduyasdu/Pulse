# Beats — Moving & Reordering Subtasks Specification

Status: **Built** (2026-10-26) · decisions confirmed SM1–SM15 (owner, 2026-10-26). SM2,
SM7 and SM8 were answered explicitly; the other product calls (SM1, SM3, SM6,
SM12) were accepted as recommended, and the technical ones stand as written. · Scope:
three ways to change where a subtask lives — a **Move to task** button on each
subtask, **drag to reorder** within a task, and **drag between tasks** on the canvas,
including from the Details panel onto a canvas box. No rules change, no new collection, no
migration.

## 0. What this is (and isn't)

**Is:** the interaction, the write, and how a moved subtask behaves under cycles,
permissions, the done lock, undo, the activity log and the `assignedUids` denorm.

**Isn't:** turning a subtask into a task or a task into a subtask, moving subtasks
between Beats, multi-select, or any drag on the Kanban board (§10).

## 1. What ships today

- **Storage.** A subtask is an element of the embedded `Feature.children[]` array
  (`src/types/index.ts:611`, `:656`), not a document. Every subtask write rewrites
  the whole array on its parent task through `updateFeature`.
- **Order.** Array order is display order, everywhere: the Details panel
  (`src/components/leftPanel/DetailsTab.tsx:363`), the canvas's expanded box
  (`src/components/canvas/CanvasView.tsx:1552`), MCP's `search_tasks`
  (`functions/src/mcpServer.ts:284`). New subtasks append (`src/stores/pulseStore.ts:687`).
  Nothing can change the order once written.
- **Actions.** `addSubtask` / `patchSubtask` / `removeSubtask` /
  `toggleSubtaskResource` (`pulseStore.ts:673-728`), each one `updateFeature` and
  one `recordSingle` undo entry. There is no way to move a subtask: today the user
  deletes it and retypes it on the other task, losing its notes, dates and
  `createdAt`.
- **Ids are unique only within a task.** `duplicateFeature` copies `children`
  verbatim (`pulseStore.ts:532-536`), so a task and its copy share subtask ids.
- **Drag in the app.** The canvas uses pointer events with a touch path
  (`CanvasView.tsx:899`, `:919`). The Kanban board uses native HTML5 drag
  (`src/components/kanban/KanbanView.tsx:537`), which **does not fire on touch** —
  the precedent not to follow (SM4).

## 2. Move to task — the button (SM1, SM2)

### 2.1 Where

A new icon button in each subtask row header in the Details panel
(`DetailsTab.tsx:371-389`), between the responsible badge and the delete `×`.
Icon `move_item`, title "Move to another task". Shown only when the row is
editable — the same `canEdit` that already folds in the done lock
(`DetailsTab.tsx:76-77`), the plan read-only lock and archive.

`move_item` is **not** in `src/components/shared/icons.ts`; extract it from
`@material-symbols/svg-400` (CLAUDE.md: `Icon` renders nothing for a missing name).

### 2.2 The picker

Opens a popover anchored to the button (desktop) or a bottom sheet (phone width,
`MobilePulseView` reuses `DetailsTab`, so this is the same component):

- A search field, focused on open, matching task titles case-insensitively (as the
  canvas search does, `CanvasView.tsx:344`).
- Tasks **grouped by epic**, in canvas order, "No epic" last. Each row: status dot,
  title, `n subtasks`.
- **Excluded**, not shown disabled: the current task; done tasks (locked — a
  subtask dropped into one could never be edited again); tasks the user cannot
  edit (`canEditFeature`, i.e. a Task Lead sees only the tasks they lead).
- Canvas filters do **not** apply — the picker lists every eligible task, so a
  filtered-out target is still reachable by search.
- A target in a **different cycle** whose cycle lacks the subtask's status shows
  the consequence inline: "Status becomes *Planned*" (§5.3).
- Empty state: "No other task you can move this to."
- Rows ≥ 44px tall on touch (mobile-first).

### 2.3 After the move

The subtask is **appended** to the target. The Details panel **stays on the
source task** (the user is usually clearing a list, not following one item), and
a toast says *Moved "Draft copy" to "Landing page"* — with **no** action to open
the target (SM2). Undo is the normal undo (§6).

## 3. Drag to reorder — the Details panel (SM3, SM4, SM5)

- A `drag_indicator` grip (already in `icons.ts:46`) at the left of each editable
  row, before the expand chevron. **Always visible**, muted (`#94A3B8`) — not
  hover-revealed: hover does not exist on touch, and the panel is the phone's only
  subtask surface. (Run the `hover-effects` skill if any hover state is added.)
- **Pointer events, not HTML5 drag.** The press starts on the grip only, which
  carries `touch-action: none`, so the rest of the row still scrolls the panel on
  a phone and text in the title stays selectable on desktop. A 4px move threshold
  separates a drag from a tap.
- While dragging: the row dims in place and a ghost of it follows the pointer
  (§4.1), a 2px insertion line marks the drop slot, the panel auto-scrolls within
  40px of its top/bottom edge. An expanded row's body hides for the duration and
  returns on drop.
- **Escape**, or releasing anywhere that is neither the list nor an eligible
  canvas box (§4.2), cancels — nothing is written.
- **Keyboard:** the grip is a focusable button; `↑`/`↓` while focused move the
  subtask one slot and announce "Moved to position 3 of 7" via an `aria-live`
  region. Each keypress is one write and one undo entry.
- Dropping in the same slot writes nothing.

## 4. Drag between tasks — the canvas (SM6, SM7, SM8)

The canvas is the only surface showing more than one task's subtasks at once
(expanded boxes, `CanvasView.tsx:1551-1566`), so it is where cross-task drag lives.
A drag can **start** in two places — a row on the selected canvas box, or a row in
the Details panel — and **end** on any eligible box. It also reorders within a box
with the same gesture.

### 4.1 One drag controller for both surfaces (SM15)

The Details panel and the canvas are separate component trees with different
coordinates (the canvas is zoomed and panned). So the drag is not owned by
either:

- A small `subtaskDragStore` (zustand) holds the live drag: `{ fromId, subtaskId,
  title, pointer }`, set on the grip's `pointerdown`, cleared on `pointerup` /
  Escape / `pointercancel`.
- The ghost renders in a **portal at `document.body`**, in screen pixels, so it
  crosses the panel/canvas boundary without clipping.
- Drop targets are found by **hit-testing** `document.elementsFromPoint` against
  data attributes, not by per-surface coordinate math: each eligible box carries
  `data-subtask-drop={taskId}`, each subtask row `data-subtask-row={index}` (both
  in the panel and in an expanded box). The upper or lower half of the row under
  the pointer picks the slot. Canvas zoom and pan therefore need no conversion.
- The controller resolves `(toId, toIndex)` and calls `moveSubtask` (§5.1) — one
  write path whatever the gesture started from.

The panel reorder of §3 is the same controller with the panel list as the only
target in reach.

### 4.2 Starting from the Details panel

The panel grip (§3) drags out of the panel onto the canvas wherever both are on
screen (desktop, and a tablet layout that shows both). While the pointer is over
the canvas the panel's insertion line disappears and the canvas targets take
over; dragging back over the panel resumes reordering. The panel stays on the
source task throughout and after the drop (SM2). The source task's own box is a
valid target (reorder).

On phone width the Details panel covers the screen and no canvas is in reach, so
the drag can only reorder; cross-task there is the button.

### 4.3 Starting from the canvas

- **Grips appear on the selected box's rows only** — the same selection-scoped
  rule as the side resize grips (`CanvasView.tsx`, comment above the side grips):
  a grip on every row of every box is noise, and hover-reveal fails on touch.
  Grips are sized in screen pixels like `resizeHandleSizes`, so they do not shrink
  with zoom.
- The grip sits above the side resize handle (`z-index`), which overlaps the
  row's left edge and is later in the DOM; resizing stays available along the
  rest of the edge.
- The grip's `pointerdown` stops propagation, so it never starts the box `move`
  drag (`startDrag`, `CanvasView.tsx:899`). It works on touch without the
  long-press that box drags need, because the grip is a dedicated target.

### 4.4 Targets and behaviour (both starts)

- The portal ghost (§4.1) follows the pointer.
- **Drop targets:** any box the user can edit that is not done.
  - Over an **expanded** box: insertion line between its rows → exact index.
  - Over a **collapsed** box: the whole box outlines → appended at the end.
  - Over the source box: reorder.
  - Anything else (canvas, epic band, ineligible box): no highlight,
    `not-allowed` cursor; release cancels.
- **No auto-pan** in v1, from either start. Distant targets are what the button
  is for.
- Compact / Layout mode: allowed. Moving a subtask changes both boxes' heights
  (`boxHeight`, `src/domain/graphEffort.ts:23`), which the auto-pack absorbs.
- A move does not touch either task's `collapsed` flag. A target that had no
  subtasks starts rendering expanded, as it does after `addSubtask`.

Phones have no canvas; there, cross-task moves are by the button only. That is
deliberate (SM6), not a gap.

## 5. The write

### 5.1 One store action, one pure function (SM9)

```ts
moveSubtask(fromId: string, subtaskId: string, toId: string, toIndex: number): Promise<void>
```

handles reorder (`fromId === toId`) and move. The arithmetic lives in a pure
`src/domain/subtaskMove.ts` — `planSubtaskMove(from, to, subtaskId, toIndex, pulse)`
returns `{ fromPatch, toPatch }` or `null` for a no-op — so it is unit-testable
without Firestore. `toIndex` is clamped to `[0, children.length]`; for a reorder
it is the index **after** removal.

### 5.2 Atomic: one `writeBatch` over both tasks (SM10)

A cross-task move is a new service function in `src/services/firestore/features.ts`
committing both `children` patches in **one `writeBatch`** (precedent:
`src/services/firestore/pulses.ts:350`). The rules evaluate each document in the
batch, and any refusal fails the whole commit — so the subtask is never in both
tasks and never in neither.

Built from the current snapshot, like every other subtask write — the same
read-modify-write exposure to a concurrent teammate edit as today (Undo-Spec §2).

A reorder is a single `updateFeature`, labelled "Reorder subtasks".

### 5.3 What travels with the subtask (SM11, SM12)

Everything: `id`, `title`, `status`, `resources`, `alloc`, `notes`, `createdAt`,
`plannedAt`, `finishedAt`. Two adjustments:

- **Id collision.** If the target already holds a subtask with this `id` (a task
  and its duplicate, §1), the moved subtask gets a fresh `st-…` id. Otherwise
  `patchSubtask`/`removeSubtask`, which match by id, would hit both rows.
- **Status across cycles (CY10).** A subtask follows its parent's cycle. If the
  target's cycle contains the subtask's status, it is kept — `done` always
  qualifies (CY5: `done` is last in every cycle). Otherwise it becomes
  `initialStatusOf(target cycle)`, as a new subtask would, rather than arriving
  as an orphan (CY7). `finishedAt` is untouched in both cases, since a kept
  status keeps its meaning and a remapped one was never `done`.

The responsible (`resources[0]`) moves with the subtask even when that person is
not on the target task — subtask assignments are responsibility markers, not
capacity (`src/domain/costs.ts:122`). SF1 recomputes `assignedUids` on both
tasks, so a My-Beat Viewer's visibility follows the subtask: they may lose the
source task and gain the target. That is correct, and needs no client code.

## 6. Undo, activity log

- **Undo:** a move records **one** entry with two ops —
  `recordMany("Move subtask", pulseId, [patchOp(from…), patchOp(to…)])`
  (`src/stores/undoStore.ts:194`) — so a single undo puts it back on the source in
  its old slot. A reorder is `recordSingle("Reorder subtasks", …)`.
- **Undo order.** Undo replays a command's ops in reverse and redo in order, one
  write at a time (`undoStore.ts` `applyCommand`) — not batched. So the move
  records the **target op first**: undo then restores the source before
  emptying the target, and redo fills the target before emptying the source. A
  half-failed undo or redo leaves the subtask in both tasks (visible, fixable),
  never in neither.
- **Activity:** one command makes one entry, on the target task (its op is
  first). `subtaskMoveOf` (`src/domain/subtaskMove.ts`) recognises a move from
  the two ops themselves and the recorder then writes the summary
  *Moved subtask "Draft copy"* with a single `subtask: Hero → Landing page`
  delta, instead of a generic subtask edit whose responsible would read as both
  assigned and unassigned. Its `scopeUids` are the union of both tasks', so a
  My-Beat Viewer of either sees it. A reorder is the generic
  *Reorder subtasks*.
- **Toasts on phones.** The undo toast and the failed-write banner lived inline
  in `PulsePage`, which the phone view never reaches — so on a phone a refused
  write said nothing. Both now live in `StoreToasts`
  (`src/components/shared/StoreToasts.tsx`), mounted by both layouts.

## 7. Permissions

No rules change. A move needs **update on both tasks**, which the existing rule
already expresses (`firestore.rules:589-594`):

| Role | Reorder | Move |
|---|---|---|
| Editor / Admin / Owner | any non-done task | between any two non-done tasks |
| Task Lead | tasks they lead | only between two tasks they lead |
| Viewer | — | — |

The UI offers only what the rules allow (picker filter, drop-target eligibility),
so a refusal should not happen in practice; if one does (a lead was swapped
mid-drag), the batch fails whole and the normal write toast reports it.

Done source or target, archived Beat, plan read-only lock: all already fold into
`canEdit` / `canEditFeature`, and the rules' `isPulseActive` backs the archive case.

## 8. i18n

New keys, in all six languages (`src/i18n/{en,es,pt,fr,de,it}.ts`):
`details.moveSubtask`, `details.moveSubtaskTitle` (`{title}`), `details.moveSubtaskSearch`, `details.moveSubtaskEmpty`,
`details.moveSubtaskStatusChange` (`{status}`), `details.subtaskMoved`
(`{title}`, `{task}`), `details.dragToReorder`,
`details.subtaskPosition` (`{n}`, `{total}`), `canvas.dragSubtask`. Activity
summaries stay English, like every other entry's label.

## 9. Testing

- **`src/domain/subtaskMove.test.ts`** — reorder up/down/to ends; same-slot is
  `null`; cross-task at head, middle, end; index clamping; id collision re-ids
  only on collision; status kept / `done` kept / remapped across cycles; every
  other field carried byte-for-byte.
- **Store** — a move calls the batch writer **once** with both patches and records
  **one** undo entry with two ops; undo restores both arrays.
- **`rules/security.test.ts`** (`npm run test:rules`) — the rules are unchanged,
  but the atomicity claim rests on them, so pin it: editor batch move allowed;
  lead moving between two led tasks allowed; lead moving from a led task to an
  unled one **denied and neither doc changed**; move into a done task by the
  client is still allowed by rules (the done lock is UI-only — note it, don't
  tighten it here).
- **`src/domain/subtaskDrop.test.ts`** — row midpoint split, append over a
  container, an ineligible task resolves to nothing, slot → index after
  removal, the two no-op slots.
- **`npm run test:subtasks`** (`build/layoutProbe/subtaskMove.check.mjs`) — the
  real panel and canvas in headless Chrome, driven by CDP pointer and touch
  events: panel reorder; panel → canvas box with the ghost and insertion line
  checked mid-drag; selected-box grip → collapsed box, box itself unmoved; a
  done box refuses; Escape cancels; a drop at 60% zoom; keyboard reorder and its
  announcement; the picker's list and pick; at 390px a finger drag on the grip
  reorders without scrolling the panel, and the picker is a bottom sheet with
  48px rows. Screenshots in `.probe-shots/subtaskMove-*.png`.
- **Visual, on the target surfaces** — desktop Details panel and canvas (mouse),
  canvas on a touch device, Details panel at phone width: grip starts a drag
  without scrolling the panel; the rest of the row still scrolls; the box `move`
  drag is not triggered from a grip; insertion line lands where the row drops;
  a drag from the panel carries its ghost over the canvas, onto a box at
  several zoom levels and after panning, and the panel stays on the source.
- **Controller** — the hit-test resolver, given a stack of elements carrying the
  data attributes, returns the right `(toId, toIndex)` for row halves, a
  collapsed box, an ineligible box (none) and empty canvas (none).

## 10. Phased plan

1. **Domain + write + button** — `planSubtaskMove`, `moveSubtask`, the batch
   service, the picker. Delivers moving on every surface, phones included.
2. **Reorder in the Details panel** — grip, pointer drag, keyboard.
3. **Canvas drag** — the shared controller and portal ghost, grips on the
   selected box, cross-box drop targets, and dragging from the panel onto a box.

Hosting only (`npm run deploy`); no rules or functions deploy.

## 11. Non-goals

- Promoting a subtask to a task, or demoting a task to a subtask.
- Multi-select move; moving between Beats.
- Subtask drag on the Kanban board or its mobile board (cards show only `n/total`).
- Auto-panning the canvas during a drag.

## 12. Decisions (SM1–SM15)

1. **SM1 — The button lives on every editable subtask row, and the picker lists
   only valid targets** *(decided, owner, 2026-10-26)*. Excluding beats disabling: a lead with
   two eligible tasks among sixty should see two. *Rejected:* listing every task
   with ineligible ones greyed — the reason can't be read off a greyed row.
2. **SM2 — A moved subtask appends to the target, and the panel stays on the
   source, with no action to open the target** *(decided, owner, 2026-10-26)*.
   The toast confirms and undo reverses; that is all a move needs. *Rejected:*
   following the subtask — it breaks the common case of triaging one list; and
   an Open action on the toast.
3. **SM3 — Grips are always visible in the Details panel** *(decided, owner, 2026-10-26)*. Hover
   reveal fails on touch, and the panel is the phone's only subtask surface.
4. **SM4 — All subtask drag uses pointer events, never HTML5 drag-and-drop.**
   HTML5 DnD does not fire on touch (the Kanban board's does not work on phones).
5. **SM5 — Keyboard reorder with arrow keys on the focused grip.** Drag alone
   leaves keyboard users no way to order a list.
6. **SM6 — Cross-task drag is a canvas affordance; the button is the universal
   path** *(decided, owner, 2026-10-26)*. Only the canvas shows two tasks' subtasks at once, and
   phones have no canvas.
7. **SM7 — Canvas grips show on the selected box only** *(decided, owner,
   2026-10-26)*, matching the side resize grips. *Rejected:* grips on every expanded row — noise, and
   tiny at low zoom.
8. **SM8 — Dragging from the Details panel onto a canvas box ships in v1**
   *(decided, owner, 2026-10-26)*. The panel is where a subtask is edited, so it
   is where the hand already is. The cost — two component trees in different
   coordinates — is paid once by SM15. *Rejected:* deferring it and leaving the
   button as the panel's only cross-task path.
9. **SM9 — One `moveSubtask` action over a pure `planSubtaskMove`.** Reorder is
   the `from === to` case; one tested function instead of two drifting ones.
10. **SM10 — A cross-task move is one `writeBatch`.** *Rejected:* two sequential
    `updateFeature`s — a half-failure duplicates or loses the subtask, and for a
    Task Lead who leads only one side it is deterministic, not rare.
    *Rejected:* `runTransaction` — it needs the server, and the app works offline
    on `persistentLocalCache`; a batch queues.
11. **SM11 — Re-id only on collision.** Keeping the id where possible keeps any
    reference to it stable; re-id where it would collide, because id-matched
    writes would otherwise hit two rows.
12. **SM12 — Status is kept when the target cycle has it, else reset to that
    cycle's first stage** *(decided, owner, 2026-10-26)*. *Rejected:* keeping it as an orphan
    (CY7) — it renders as a stage the task's workflow does not contain.
13. **SM13 — One undo entry per move, holding both tasks' ops.** Two entries would
    make one undo leave the subtask in both tasks or neither.
14. **SM14 — No rules change.** The existing per-document update rule already
    requires edit on both tasks; the batch makes that all-or-nothing.
15. **SM15 — One drag controller shared by the panel and the canvas, resolving
    targets by hit-testing data attributes.** It follows from SM8: a drag that
    crosses surfaces cannot belong to either. Hit-testing with
    `elementsFromPoint` makes canvas zoom and pan irrelevant to the drop maths.
    *Rejected:* each surface computing its own targets from its own coordinates
    and handing the drag over at the boundary — two implementations of the same
    resolution that would drift, and a handover seam to get wrong.
