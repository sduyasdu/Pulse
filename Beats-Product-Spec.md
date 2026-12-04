# Beats — Product Spec

**by Yasdu** · Visual project planning on an infinite canvas

## 1. What Beats is

Beats is a graph-first project management tool. Instead of a conventional Gantt chart, features and tasks live as draggable boxes on an infinite 2D canvas: the x-axis is time (start date and duration), and the y-axis is grouped into "epics" — user-defined swimlanes. A box's height is not decorative — it encodes **work intensity** (parallel effort per day), so effort is a visual, graphable property alongside schedule, not a separate spreadsheet.

A working HTML/React prototype exists (`Pulse-Prototype.html` in this delivery) and is the source of truth for interaction design and the effort model. This spec describes what it does so a real, persisted, multi-user version can be built from it.

## 2. Goals

- Let a PM lay out a roadmap visually: drag features across time, drag to resize duration, drag to resize effort (height), group into epics.
- Make staffing health visible at a glance: is a task under-, over-, or right-staffed relative to its estimate.
- Track plan vs. actual: freeze a baseline (planned dates) and see delay/recovery deltas over time.
- Give a resource-centric view: per-person timeline of assignments, utilization against a configurable capacity limit, and per-period (day/week/month) allocation load.
- Stay fast and fluid — canvas panning/zooming, inline editing, drag-and-drop assignment — with no page reloads or modal-heavy workflows.

## 3. Core entities

**Beats** — one roadmap instance (the prototype's code calls this a "board"; the product-facing name for it is a **Beats**, not to be confused with the app name). Has a name (e.g. "Beats de conciliaciones"), used as the browser tab title (`{boardName} — Pulse`). A user has access to several Beats — see §8.

**Epic** — a swimlane: `id, name, color, y0, y1` (vertical extent), plus optional manual overrides (`manualY0/Y1/MinX/MaxX`) that extend but never clip the auto-fit extent computed from its features. Resizable via edge/corner drag handles on the canvas.

**Feature (box)** — the core planning unit:
- `x` (start day, integer offset from an epoch), `y` (vertical position)
- `duration` (calendar-day span; the box's on-canvas width)
- `work` (or legacy `effort`) — drives box height via the Graph Effort scale (see §4)
- `status`: planned / in-progress / blocked / done, each with its own border/bg/text color
- `resources`: array of assigned resource IDs, plus `alloc: {resourceId: pct}` for % time per person (default 100%)
- `lead`: resource ID marked as team leader (★), rendered with a square badge
- `epicId`: which swimlane it belongs to (auto-detected on vertical drag-drop by overlap with epic bands)
- `labelColor`: optional color dot/stripe to visually group unrelated tasks across epics
- `ai`: boolean, "AI-assisted estimate" flag (✨ badge)
- `useWeekends`: boolean — if false (default), weekends are excluded from working-day math
- `estEffort`: manual override for Estimate Effort; when unset, Estimate Effort = Graph Effort
- `plannedX` / `plannedDuration`: frozen baseline snapshot, set via "📌 set plan"
- `attachments`: array of `{id, title, url, isData}` — pasted links or uploaded files (stored as data URLs in the prototype)
- `children`: optional subtasks (see below); when present the box can expand inline to list them
- `collapsed`: whether an expandable box is showing its subtask list

**Subtask (child)** — lightweight nested task: `id, title, status, resources, effort, alloc, attachments`. No independent schedule — it inherits the parent's time span.

**Resource** — a team member: `id` (2-3 letter initials, auto-generated and de-duplicated), `name`, `capacity` (occupation limit %, default 100), `type` (freeform category like Dev, QA, Consulting, Devops, Producto — user-manageable list, addable/renameable/deletable).

**Cost** *(planned — see `Costs-Spec.md`)* — what a task costs in money, recorded against the task it belongs to. Deliberately **not** a kind of Resource: a Resource is a person with capacity and assignments, whereas cost is a separate, typed entity, so "AI" is a *cost type* rather than a teammate. A cost type declares what it measures (tokens for AI, hours for people) and which type-specific attributes it carries (AI: brand, model, and the human who used it). Only the **AI** type is in scope for the first phase; costing human utilization from assignments is specified but deferred.

## 4. The Graph Effort model

This is Beat's key differentiator vs. a plain Gantt chart: box **height** is a first-class, editable unit of work, not styling.

- Global scale: `stepPx` (pixels per step, default 16) and `workPerStep` (work units per step, default 1) — user-adjustable via an "Effort scale" settings popover.
- `workOf(box)` = work units implied by the box's height, snapped to whole steps.
- `boxHeight(box)` = `18 + steps × stepPx` (plus subtask rows if expanded).
- **Elapsed Time** = the box's length in working days (weekends excluded unless `useWeekends`).
- **Graph Effort** = Elapsed Time × work-per-day (i.e., what the box's shape literally encodes). Unit: man-days.
- **Estimate Effort** = manual value if the user has "locked" it (🔒), otherwise always equals Graph Effort. Editable inline; a ↺ button resets it back to tracking Graph Effort.
- **Assigned Effort** = Elapsed Time × Σ(assigned resources' % allocation).
- **Theoretical Elapsed** = Estimate Effort ÷ Σ(assigned %) — "if this crew works on it, how long should it actually take."
- **Staffing dot** (shown on every box): compares Assigned vs. Estimate Effort with a 5% tolerance — red = under-staffed, green = right-staffed, yellow = over-staffed.
- "⇥ adjust length to resources" button: resizes the box's calendar span so the currently assigned team delivers the Estimate Effort exactly.
- Dragging a box's bottom edge changes `work` in discrete steps (visually "graphing" more or less parallel effort); dragging left/right edges changes `duration`/start; dragging the body moves it in time and can re-assign its epic.

## 5. Canvas & navigation

- Infinite pan: drag empty canvas background to scrub through time (horizontal) and scroll rows (vertical). Long-press arms an explicit "panning" indicator.
- Two independent zoom controls: **view zoom** (scales the whole canvas image, ctrl/cmd+scroll or +/− buttons, 20–200%) and **day width / scale** (stretches/compresses the time axis itself, 40–250%).
- Density modes — **day / week / month** — each with different primary bands (months/quarters/years) and secondary gridlines (days/weeks/months), plus a `fit` button that zooms/pans to show the entire roadmap.
- Weekend shading in day view; a persistent "today" marker line.
- Feature search/filter bar (text + status) that dims non-matching boxes rather than hiding them.
- "Compact" — repacks all epics and their features into the minimum vertical space using a lane-packing algorithm (features that don't overlap in time share a row).
- "Shrink epics" — toggles a title-only compact rendering of every box, useful for a bird's-eye view; restores the prior layout on toggle-off.
- "Delays" toggle — draws each box's frozen planned span as a dashed bar beneath it, with dotted connectors and delta labels (`start +Nd`, `end +Nd`) to the actual span, plus a "▲ Nd recovered" badge when a late start is clawed back by delivery.

## 6. Resource & assignment views

- **Team tab** (left panel): searchable roster, drag-a-chip-onto-a-box to assign (defaults to 100% allocation), click a person to filter the whole canvas + assignment panel down to just their work, per-person load bars over three forward 4-week windows, and — per row, on demand — that person's name, type, occupation limit and hourly rate. Resource-type management (add/rename/delete categories) sits behind its own control in the tab header. **Superseded the separate Capacity tab (PR1).**
- **Details tab**: full editor for the selected box — title, epic, team leader, subtasks (inline add/edit/delete/reassign/attach), resource list with per-person % allocation slider, the effort panel from §4, status, label color, AI flag, attachments, delete.
- **Cost view** *(planned — see `Costs-Spec.md` §6)*: an alternate view in the same bottom panel, switched by a segmented control. Rows nest cost type › model › person; columns are day/week/month periods sharing the canvas ruler; a task's money is prorated across its span so spend appears where the work is. A total column sits on the left (all-time, so panning never changes it) and a sticky total row at the bottom.
- **Assignment-by-resource panel** (bottom, full width, resizable via drag handle, time-aligned with the main canvas ruler): one row per person showing their assignment bars (stacked into lanes when overlapping) plus a per-period (day/week/month) allocation-% strip color-coded green/amber/red. Filters: by resource, by status, under-allocated (<70%) / over-allocated (>100%) toggle, hide-idle toggle, and a compact mode that collapses each row to just a % bar.

## 7. Branding

- Wordmark "Beats" with a small Yasdu logo mark and an uppercase "by Yasdu" tag in the toolbar.
- Yasdu color tokens: background `#FDFCF8`, ink `#1F2330`, primary orange `#D85A28`/`#EE7240`, navy `#123359`/`#0A1428`, plus per-status colors (planned/in-progress/blocked/done).
- Typography: Inter (body), Space Grotesk (display/headings), JetBrains Mono (numeric/technical labels).
- Every board can be given its own name, shown next to the Beats wordmark and reflected in the document title.

## 8. Accounts, multi-tenancy & sharing

The real app is multi-tenant and multi-user, modeled on the same shape Trello uses for workspaces and boards:

- **Every signed-in user lands on a home/dashboard listing every Beat they have access to** — the ones they created plus any they've been invited to collaborate on. This is the top-level "several beats" view the user always starts from.
- **Workspace** — the tenancy boundary. Each user gets a personal workspace automatically on signup (so they can start working alone immediately), and can additionally belong to any number of shared/team workspaces. A workspace has members with roles (owner / member, at minimum) and owns a set of Beats.
- **Beats membership & invites** — a Beat belongs to exactly one workspace. Within that, an owner or editor can invite a collaborator by email to a specific Beat (not necessarily the whole workspace) — mirrors Trello's ability to add someone to one board without making them a full workspace member. Invited users who don't have an account yet go through sign-up first, then land directly on the Beat they were invited to.
- **Roles per Beat** (suggested, refine with the team before building): **Owner** (full control, can delete the Beat, manage members), **Editor** (can edit everything §3–§6 covers), **Viewer** (read-only — useful for stakeholders who just want to watch progress). Enforce this both in the UI (hide/disable controls) and at the data layer (security rules / server-side checks) — never rely on the client alone.
- **Data isolation** — every query and every write must be scoped to a workspace/Beats the requesting user is actually a member of. This is a hard multi-tenant requirement, not a nice-to-have: one tenant must never be able to read or write another's data, even via a crafted request.
- **Resources vs. real accounts** — today a "Resource" (§3) is just a freeform name/initials with no login. Decide during implementation whether every Resource must map 1:1 to a real invited user (cleanest for permissions and notifications) or whether "placeholder" resources without accounts should still be allowed for lightweight capacity planning (matches the prototype's current freedom to add a resource by typing a name). Recommendation: allow both, but visually distinguish resources that are linked to a real account from ones that aren't.

### Authentication

- Use **Firebase Authentication** for identity:
  - **Google sign-in** (OAuth) as the primary, frictionless path.
  - **Email + password** as the fallback for users who don't want to use Google.
- Firebase issues the session/identity token; the app's backend verifies it and resolves it to an internal user record (workspace memberships, role per Beat, etc.) — Firebase itself doesn't need to know about workspaces or Beats, it's purely the identity provider.
- Invite-by-email should tie into this cleanly: an invited email gets a pending-invite record; when that email signs in via Google or registers with matching email/password, the invite auto-resolves into workspace/Beats membership.
- Firebase's own project (Firestore + Firebase Auth, optionally Cloud Functions) is a reasonable default datastore choice given the auth choice, but that's an implementation decision for §9/build time, not a hard requirement of this spec — Postgres-with-Firebase-Auth-only is equally valid if the team prefers a relational store for the roadmap data.

## 9. What the prototype does NOT yet do (gap for the real build)

- **No persistence.** All state (`INITIAL_BOXES`, `INITIAL_RESOURCES`, `INITIAL_EPICS`) is hardcoded in the file and resets on reload. There is no save, no backend, no database.
- **No auth / multi-user / multi-tenancy.** Single implicit user, no accounts, no workspaces, no permissions, no concurrent-editing story. §8 specifies what needs to replace this.
- **No API.** It's a static, single-file HTML page (React + Babel + Tailwind all loaded from CDN, JSX transpiled in-browser) — fine for a prototype, not for production.
- **Sample data is domain-specific.** The seeded resources/epics/features describe a real internal roadmap (a Nubceo-style delivery team and epics like "Conciliaciones", "Drakaris") — this needs to become empty/onboarding state or a proper seed/demo mode, not shipped as the default.
- **File attachments are base64 data URLs** held in memory — not viable for real file storage at scale.

## 10. Suggested scope for v1 of the real app

1. Firebase Authentication wired up: Google sign-in + email/password, with a personal workspace auto-created per new user.
2. Multi-tenant data model: Workspace → Beats (§8) with membership, roles, and per-Beat email invites; data access scoped and enforced server-side, not just hidden in the UI.
3. Multi-Beat support with real persistence (each Beat = one roadmap), backed by a real datastore, replacing the prototype's in-memory `INITIAL_*` state.
4. Everything in §3–§6 reproduced faithfully — this is the differentiated UX, don't simplify it away.
5. Real file storage for attachments (object storage + signed URLs) instead of inline data URLs.
6. Autosave / optimistic updates so nothing is lost on refresh; ideally realtime sync if multiple collaborators edit the same Beat at once.


## 11. Decisions

1. **PR1 — Capacity merged into Team.** *(2026-09-10.)* The two tabs are one.

   The split as written in §6 was: Team owns *who is here and assigning them*,
   Capacity owns *how loaded they are and configuring them*. In the code it had
   already collapsed. Both tabs declared the same three 4-week load windows and
   rendered the same bars from the same computation, character for character,
   differing only in a bar 4px tall versus 5px. Both filtered the same list on
   the same four axes, with a comment in `CapacityTab` acknowledging it
   duplicated Team's. Team's row already printed `type · limit N%`, so the
   remaining distinction was **seeing a value** versus **editing the same
   value** — which is the shape that makes people bounce between tabs to do one
   job.

   Capacity's own stated content had gone too. §6 gave it "peak/limit/used stats
   per person"; that line was deleted in an earlier pass because the load bars
   and the capacity slider already showed it. What was left was Team's row with
   the read-only fields made editable.

   *Rejected: keeping both and extracting a shared load-bar component.* It
   removes the duplication — which was worth doing either way — but leaves the
   see-versus-edit split, which was the actual complaint, and leaves five tabs
   in a 320px panel whose labels had to be truncated to fit.

   *The cost, and what it bought.* Merging naively would double the row height:
   a 320px row already carries a badge, a name, three actions, a link select and
   three bars. So the per-person editors are disclosed one row at a time
   (`TeamTab.tsx`, the `editing` state) rather than always shown, and resource
   types — which are Beats configuration, not a fact about any person — moved
   behind an icon button in the header.

2. **PR2 — The over-allocation count is raised on the bell, not printed in a
   tab.** *(2026-09-10.)* "N people are assigned past their own limit" used to
   sit in the Capacity tab's overview box, collapsed by default: the one number
   worth interrupting someone about was visible only if they opened a tab and
   expanded a box. It is now an alert on the notifications bell, which recolours
   while it stands (`NotificationsBell.tsx`, `BellAlert`).

   It is **not** a `Notification` document. Those are addressed to one person and
   stored; this is derived from the plan and changes with every drag, so writing
   it would mean a document per recalculation, addressed to everyone.

   Dismissal follows the dashboard's quota notice (PL-era `PulseQuotaBanner`):
   × hides it for the session, "don't show again" persists. The two stay
   separate answers because collapsing them forces a permanent decision about a
   temporary annoyance.

   *Deviation from that precedent, deliberately:* the quota notice keys its
   persisted dismissal on the **limit**, so an upgrade is a new fact and the
   notice returns. This one keys on the **Beats**. A plan limit changes when you
   upgrade; this number moves with every drag, so keying on it would resurface
   the warning mid-edit — the opposite of dismissing it.

3. **PR3 — Epics are created on a phone from an Epics tab, not from a menu on
   the task "+".** *(2026-11-29.)* The mobile view gains a fourth bottom tab,
   Epics, between Tasks and Team (`MobilePulseView.tsx:51`), which renders the
   desktop `EpicsTab` unchanged in behaviour. The floating "+" adds an epic on
   that tab and a task on Tasks (`MobilePulseView.tsx:218`); it stays editor-only,
   so an archived Beat or a Scoped Editor gets no create control — the same
   gate as desktop and as `firestore.rules` (`canWriteContent`, OW7).

   The deciding fact: **the mobile task list cannot show an empty epic.** It
   groups tasks by epic and drops groups with no tasks, and says "no tasks yet"
   when there are none at all (`MobileTaskList.tsx`). A new epic has no tasks,
   so created from the Tasks tab it would vanish the moment it was made — the
   same "nothing happened" failure the desktop fallback in `PulsePage.tsx`
   already guards against. Creating an epic is also two steps (make it, then
   name it), and the second step needs a surface that lists epics. The Epics tab
   is that surface, and on desktop it already does both, plus colour, owners,
   cycle, delete and "add a task to this epic".

   A new epic goes below the existing bands, spanning from today at the default
   zoom (`MobilePulseView.tsx:105`), because a phone has no viewport to centre
   it on; the canvas will show it in a sensible place when the Beat is next
   opened on a desktop.

   *Rejected: a "Task / Epic" chooser on the existing "+".* One fewer tab, but
   the created epic lands nowhere visible, and naming it would need a new
   mobile-only form duplicating `EpicsTab`. *Rejected: also showing empty epics
   in the task list.* It fixes visibility but not naming, and a list of task
   rows interleaved with empty headings reads as a broken list.

   Under a coarse pointer `EpicsTab` gets touch-sized targets and 16px inputs
   (iOS zooms the page on focus into anything smaller); a fine pointer keeps
   the dense desktop sizing.

4. **PR4 — On a phone, the Epics tab's filter narrows the Tasks tab.**
   *(2026-11-29.)* Desktop's epic filter drives the canvas, which a phone does
   not have, so left alone the filter buttons on mobile would toggle state that
   changes nothing visible. It now narrows the mobile task list and board, and
   while it is on a chip in the Tasks toolbar shows how many epics are selected
   and clears them on tap (`MobilePulseView.tsx:166`).

   The chip is the half that matters: without it, a filter set on one tab hides
   tasks on another with no indication why. *Rejected: hiding the filter
   buttons on mobile.* That needs a mobile-only branch in `EpicsTab` and removes
   the one way to see a single epic's tasks on a phone.

5. **PR5 — A new epic's name field focuses when the epic becomes selected, not
   when its row mounts.** *(2026-11-29.)* Applies to desktop as well. The
   effect that focuses and selects "New epic" was mount-only, on the assumption
   that the row first mounts already selected. It does not: Firestore's local
   snapshot adds the row immediately, but `addEpic`'s `setDoc` resolves only on
   server acknowledgement, so the selection arrives after the row exists and the
   name was never focused. The effect now runs on `autoFocus` turning true
   (`EpicsTab.tsx:72`); `autoFocus` is "selected and still the default name"
   (`EpicsTab.tsx:277`), so it only turns on from the user's own action.

   *Rejected: awaiting the snapshot inside `addEpic`, or selecting before the
   write.* The first couples the store to subscription timing; the second
   selects an id that may fail to write. `MobilePulseView.test.tsx` covers the
   snapshot-first ordering and fails on the mount-only version.

6. **PR6 — Links in a note open from a bar shown while the caret is on one.**
   *(2026-11-29.)* Inside a `contentEditable`, clicking a link only places the
   caret. ⌘/Ctrl-click already opened it, but nothing on screen said so and a
   phone has no modifier key, so a link added to an editable note could not be
   followed there at all. When the caret is inside a link — by click, tap or
   arrow keys — `RichTextEditor` shows a bar under the toolbar with the URL as a
   real `target="_blank" rel="noopener noreferrer"` anchor and an edit button
   (`RichTextEditor.tsx:237`). Its controls suppress `mousedown` so the editor
   keeps focus and the bar is not torn down before the click lands
   (`RichTextEditor.tsx:246`). Links in notes also get the hand cursor
   (`index.css:256`). Read-only notes keep opening a link on plain click.

   This is the one editor for every notes field (task and subtask notes), so
   any notes field added later inherits it.

   *Rejected: making a plain click open the link while editing.* Then there is
   no way to put the caret inside a link to edit its text — the reason editors
   (Docs, Notion) show a link bubble instead. *Rejected: a hover tooltip.* Hover
   does not exist on touch, which is where the problem was worst.
