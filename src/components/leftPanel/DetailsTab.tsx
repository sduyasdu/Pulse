import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/components/shared/Icon";
import { ResourceBadge } from "@/components/shared/ResourceBadge";
import type { Feature, Resource, StatusDef, Subtask } from "@/types";
import { usePulseStore, graphConfigOf } from "@/stores/pulseStore";
import { confirmAt } from "@/stores/confirmStore";
import {
  allocSum,
  assignedEffort,
  durationForAssignedResources,
  elapsedOf,
  estimateEffort,
  graphEffort,
  isEstimateLocked,
  theoreticalElapsed,
} from "@/domain/graphEffort";
import { dayIndexFromDateInputValue, fmtDate, toDateInputValue, todayIndex } from "@/domain/dateUtils";
import { LABEL_COLORS, colorForName, statusesForTask, statusMetaOf, cyclesOf, cycleOfTask, DONE_STATUS_ID } from "@/domain/constants";
import { cycleChangeEffect, remapSubtasksToCycle } from "@/domain/cycleBoard";
import { labelOf, translateStatuses } from "@/domain/seedLabels";
import { Attachments } from "@/components/shared/Attachments";
import { RichTextEditor } from "@/components/shared/RichTextEditor";
import { Comments } from "@/components/comments/Comments";
import { FeatureActivity } from "./FeatureActivity";
import { FeatureCosts } from "./FeatureCosts";
import { COSTS_ENABLED } from "@/domain/flags";
import { useDebouncedText } from "@/hooks/useDebouncedText";
import { useT } from "@/i18n";
import { MoveSubtaskPicker } from "./MoveSubtaskPicker";
import { beginSubtaskDrag } from "@/components/shared/subtaskDrag";
import { useSubtaskDragStore } from "@/stores/subtaskDragStore";
import { DROP_ATTR, DROP_COUNT_ATTR, ROW_ATTR, ROW_TASK_ATTR } from "@/domain/subtaskDrop";
import { showToast } from "@/stores/undoStore";
import { useFullTextTip } from "@/components/shared/useFullTextTip";
import { CoOwnersField } from "@/components/shared/CoOwnersField";

interface DetailsTabProps {
  feature: Feature;
  canEdit: boolean;
  onClose: () => void;
  onDuplicate: () => void;
  /** Show this task on the canvas (switches view if needed). Absent = no button. */
  onLocate?: () => void;
  /** Desktop hosts comments in their own right-panel tab, so hide the inline
   * thread there; mobile keeps it inline (no tabs). */
  hideComments?: boolean;
  /** May the user write to this other task? Decides where a subtask can be
   * moved (Subtask-Move-Spec SM1). Absent = nowhere, which hides the button. */
  canEditTarget?: (f: Feature) => boolean;
  /** What the caller may do to this task beyond editing it (Ownership-Spec §3).
   * Absent = everything `canEdit` allows, which is the editor's answer. */
  access?: TaskAccess;
}

/** Ownership-Spec §3, per task: computed by the host from the caller's scope
 * (domain/permissions), mirrored by firestore.rules. */
export interface TaskAccess {
  /** May set who leads / co-owns it (OW5). */
  changeOwnership: boolean;
  /** May duplicate or delete it — creating/deleting in its epic (OW4). */
  createDelete: boolean;
  /** May move it into this epic (OW6). */
  moveToEpic: (epicId: string | null) => boolean;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Baseline-plan state colours, shared by the header icon and the SCHEDULE &
 * EFFORT control so "set" reads identically in both. Orange-on-ink is the
 * toolbar's active-button palette (`Toolbar.tsx` — `#EE7240` / `#0A1428`);
 * `#0A1428` rather than white because small text on this orange needs the
 * contrast. Grey matches the neighbouring duplicate button. */
/** The shared look for the panel's three full-width orange actions — Assign
 * resource, add subtask, adjust length. Defined once because they had drifted
 * into three different oranges (#D85A28/#C2410C on #F7E8DA/#FFF1E9 with a solid,
 * dashed and third border), and a shared constant is the only thing that keeps
 * them together the next time one is edited.
 *
 * Design tokens, not hex: `yasdu-primary`, `yasdu-accent` and
 * `yasdu-orange-soft` already existed in index.css and are what "the Yasdu
 * orange" means. The one-off values these replace appeared 1–5 times in the
 * whole codebase, against 47 for the token. */
const PANEL_ACTION =
  "hoverable mono flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-sm " +
  "border-yasdu-orange-soft bg-yasdu-accent text-yasdu-primary";

/** Same shape, no colour — for the disabled case, which must not read as
 * actionable. */
const PANEL_ACTION_OFF =
  "mono flex w-full items-center gap-2 rounded-lg border px-3 py-2.5 text-sm " +
  "border-yasdu-border bg-yasdu-secondary";

const PLAN_ON = { background: "#EE7240", color: "#0A1428" } as const;
const PLAN_OFF = { background: "#F1F5F9", color: "#64748B" } as const;

export function DetailsTab({ feature, canEdit: canEditProp, onClose, onDuplicate, onLocate, hideComments, canEditTarget, access }: DetailsTabProps) {
  // A "done" task is locked: every content field is read-only. Only the status
  // (so it can be reopened) and the duplicate/delete actions stay on the real
  // permission. Reusing the name `canEdit` means all field bindings below pick
  // up the lock automatically.
  const t = useT();
  const locked = feature.status === "done";
  const canEdit = canEditProp && !locked;
  const canChangeOwnership = canEdit && (access?.changeOwnership ?? true);
  const canCreateDelete = canEditProp && (access?.createDelete ?? true);
  const epics = usePulseStore((s) => s.epics);
  const resources = usePulseStore((s) => s.resources);
  const pulse = usePulseStore((s) => s.pulse);
  // This task's own cycle, not the Beat's list (CY11). It feeds the status
  // picker, so getting it wrong does not merely mislabel — it offers a stage
  // the task's workflow does not contain, and writes it when chosen.
  // Subtasks have no cycle of their own and follow their parent, which is this
  // same list.
  // Display-only (SCT2): the picker writes ids, never labels.
  const statuses = translateStatuses(statusesForTask(feature, pulse), t);
  const patchFeature = usePulseStore((s) => s.patchFeature);
  const setFeatureStatus = usePulseStore((s) => s.setFeatureStatus);
  const moveFeatureToEpic = usePulseStore((s) => s.moveFeatureToEpic);
  const removeFeature = usePulseStore((s) => s.removeFeature);
  const setAlloc = usePulseStore((s) => s.setAlloc);
  const assignResource = usePulseStore((s) => s.assignResource);
  const unassignResource = usePulseStore((s) => s.unassignResource);
  const addSubtask = usePulseStore((s) => s.addSubtask);
  const patchSubtask = usePulseStore((s) => s.patchSubtask);
  const removeSubtask = usePulseStore((s) => s.removeSubtask);
  const moveSubtask = usePulseStore((s) => s.moveSubtask);
  const features = usePulseStore((s) => s.features);
  // Subtask moves (Subtask-Move-Spec §2–4).
  const [movePicker, setMovePicker] = useState<{ subtaskId: string; anchor: DOMRect } | null>(null);
  const [announce, setAnnounce] = useState("");
  const dragging = useSubtaskDragStore((s) => (s.drag?.fromId === feature.id ? s.drag.subtaskId : null));
  const dropSlot = useSubtaskDragStore((s) => (s.drag && s.target?.taskId === feature.id ? s.target.slot : null));
  const confirmMoved = (subtaskTitle: string, toId: string) => {
    const to = usePulseStore.getState().features.find((f) => f.id === toId);
    showToast(t("details.subtaskMoved", { title: subtaskTitle, task: to?.title || t("common.untitledTask") }));
  };
  const canMoveOut = !!canEditTarget && features.some((f) => f.id !== feature.id && f.status !== DONE_STATUS_ID && canEditTarget(f));
  const addAttachment = usePulseStore((s) => s.addAttachment);
  const removeAttachment = usePulseStore((s) => s.removeAttachment);

  const cycles = cyclesOf(pulse);
  /**
   * CY2b: a done task's cycle does not change. Its workflow is part of the
   * record of how it was completed and `finishedAt` is already stamped.
   *
   * Deliberately NOT the `locked`/`canEdit` pair above: that one is also false
   * for a viewer, and this control needs to say *why* it is unavailable rather
   * than merely being grey. Reopening the task makes it editable again.
   */
  const cycleLocked = feature.status === DONE_STATUS_ID;

  const changeCycle = async (targetId: string, anchor: { clientX: number; clientY: number }) => {
    const target = cycles.find((c) => c.id === targetId);
    if (!target) return;
    const effect = cycleChangeEffect(feature, target, DONE_STATUS_ID);
    if (effect.blocked) return;
    // CY2b: the user is shown WHICH status would be orphaned before
    // confirming — never "are you sure?" over an unnamed consequence.
    if (effect.orphanedStatus) {
      const label = statusMetaOf(effect.orphanedStatus, statuses).label;
      const ok = await confirmAt(anchor, {
        message: t("cycle.changeOrphans", { status: label, cycle: target.name }),
      });
      if (!ok) return;
    }
    // Subtasks follow the parent's cycle, so any holding a stage the target
    // lacks move with it, in the SAME write as cycleId: two writes would leave
    // a moment where the subtask reads as an unknown stage (grey badge).
    const children = remapSubtasksToCycle(feature.children, target);
    void patchFeature(feature.id, children !== feature.children ? { cycleId: targetId, children } : { cycleId: targetId });
  };

  const [expandedSubs, setExpandedSubs] = useState<Record<string, boolean>>({});
  const [title, onTitleChange] = useDebouncedText(feature.title, (v) => void patchFeature(feature.id, { title: v }));

  const graph = graphConfigOf(pulse);
  const elapsed = elapsedOf(feature);
  const theo = theoreticalElapsed(feature, graph);
  const graph_ = graphEffort(feature, graph);
  const est = estimateEffort(feature, graph);
  const estFixed = isEstimateLocked(feature);
  const assigned = assignedEffort(feature);
  const hasRes = allocSum(feature) > 0;
  const gap = round1(assigned - est);
  const over = gap > 0.05;
  const under = gap < -0.05;
  const stateColor = !hasRes ? "#94A3B8" : over ? "#92400E" : under ? "#9F1D23" : "#0F6B5C";
  const stateBg = !hasRes ? "#F1F5F9" : over ? "#FFF6E2" : under ? "#FDEBEC" : "#E6F7F4";

  const adjustLengthToResources = () => {
    const duration = durationForAssignedResources(feature, graph);
    if (duration != null) void patchFeature(feature.id, { duration });
  };

  // Baseline plan. Both controls (the header icon and the one in SCHEDULE &
  // EFFORT) drive this same toggle: setting freezes today's dates, and clicking
  // again *clears* them. Before this there was no unset — the button only ever
  // re-froze the baseline to the current dates, so the only way to remove one
  // was the small × in the PLAN (frozen) block, which isn't visible until a plan
  // exists.
  const planSet = feature.plannedX != null;
  const togglePlan = () =>
    void patchFeature(
      feature.id,
      planSet ? { plannedX: null, plannedDuration: null } : { plannedX: feature.x, plannedDuration: feature.duration },
    );
  // Both plan controls stay visible on a locked task, so the tooltip has to
  // describe the state rather than invite a click that won't be accepted.
  const planTooltip = canEdit
    ? planSet
      ? t("details.unsetPlanTitle")
      : t("details.setPlanTitle")
    : planSet
      ? t("details.planSetTitle")
      : t("details.noPlanSetTitle");

  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  // Changing a subtask's status also maintains its finished date: stamp today
  // when it first becomes done, clear it when reopened. (Manual edits to the
  // date field go straight through patchSubtask and aren't touched here.)
  const setSubtaskStatus = (c: Subtask, status: Subtask["status"]) => {
    const patch: Partial<Subtask> = { status };
    const wasDone = c.status === "done";
    const nowDone = status === "done";
    if (nowDone && !wasDone) patch.finishedAt = todayISO();
    else if (!nowDone && wasDone) patch.finishedAt = null;
    void patchSubtask(feature.id, c.id, patch);
  };

  return (
    <div className="p-4 flex flex-col gap-4">
      {/* Header + title stay pinned to the top of the scrolling panel: the form
       * is long enough that you lose track of which task you are editing. The
       * negative margins let the opaque background cover the container's p-4,
       * so content scrolls under it rather than beside it. */}
      <div
        className="sticky flex flex-col gap-2"
        style={{ top: 0, zIndex: 30, background: "#FFFFFF", margin: "-16px -16px 0", padding: "16px 16px 8px", borderBottom: "1px solid #F1F5F9" }}
      >
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold mono" style={{ color: "#64748B" }}>{t("details.taskDetails")}</span>
          {(canEditProp || onLocate) && (
            <div className="flex items-center gap-1.5">
              {/* Read-only, so viewers get it too — outside the canEditProp gate. */}
              {onLocate && (
              <button
                title={t("details.showOnCanvas")}
                aria-label={t("details.showOnCanvas")}
                onClick={onLocate}
                className="rounded"
                style={{ width: 20, height: 20, display: "flex", alignItems: "center", justifyContent: "center", background: "#F1F5F9" }}
              >
                <Icon name="my_location" size={13} style={{ color: "#64748B" }} />
              </button>
              )}
              {canEditProp && (<>
              {/* Always rendered, disabled rather than hidden when the task is
                  locked (status done). Whether a baseline exists is information
                  a reader still wants; hiding the control removed the answer
                  along with the ability to change it. Colours stay at full
                  strength for that reason — `disabled` alone carries the
                  not-actionable part, since index.css already gives disabled
                  buttons a default cursor and excludes them from the hover
                  scale/brightness. */}
              <button
                title={planTooltip}
                aria-label={planTooltip}
                aria-pressed={planSet}
                disabled={!canEdit}
                onClick={togglePlan}
                className="rounded"
                style={{ width: 20, height: 20, display: "flex", alignItems: "center", justifyContent: "center", ...(planSet ? PLAN_ON : PLAN_OFF) }}
              >
                <Icon name="keep" size={13} />
              </button>
              {canCreateDelete && (<>
              <button
                title={t("details.duplicateTask")}
                onClick={onDuplicate}
                className="rounded"
                style={{ width: 20, height: 20, display: "flex", alignItems: "center", justifyContent: "center", background: "#F1F5F9" }}
              >
                <Icon name="content_copy" size={13} style={{ color: "#64748B" }} />
              </button>
              <button
                title={t("details.deleteTask")}
                onClick={async (e) => {
                  if (await confirmAt(e, { message: t("details.deleteTaskMsg", { title: feature.title || t("details.thisTask") }), detail: t("details.deleteTaskDetail"), confirmLabel: t("common.delete") })) {
                    void removeFeature(feature.id);
                    onClose();
                  }
                }}
                className="rounded"
                style={{ width: 20, height: 20, display: "flex", alignItems: "center", justifyContent: "center", background: "#FDEBEC" }}
              >
                <Icon name="delete" size={13} style={{ color: "#9F1D23" }} />
              </button>
              </>)}
              </>)}
            </div>
          )}
        </div>

        <input
          value={title}
          disabled={!canEdit}
          onChange={(e) => onTitleChange(e.target.value)}
          className="text-sm font-semibold border rounded px-2 py-1.5"
          style={{ borderColor: "#E2DFD9" }}
        />
      </div>

      {locked && (
        <div className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs" style={{ background: "#E6F7F4", border: "1px solid #A7E3D8", color: "#0F6B5C" }}>
          <Icon name="lock" size={14} />
          <span>{t("details.doneLocked")}</span>
        </div>
      )}

      <div className="flex gap-2">
        <div className="flex-1">
          <span className="mono text-xs" style={{ color: "#64748B" }}>{t("details.epic")}</span>
          <select
            value={feature.epicId || ""}
            disabled={!canEdit}
            onChange={(e) => void moveFeatureToEpic(feature.id, e.target.value || null)}
            className="mt-1 w-full text-sm border rounded px-2 py-1.5"
            style={{ borderColor: "#E2DFD9" }}
          >
            <option value="" disabled={access ? !access.moveToEpic(null) : false}>{t("common.none")}</option>
            {epics.map((ep) => (
              // OW6: an epic the task would fall out of the caller's reach in.
              <option key={ep.id} value={ep.id} disabled={access && ep.id !== feature.epicId ? !access.moveToEpic(ep.id) : false}>{ep.name}</option>
            ))}
          </select>
        </div>
        <div className="flex-1">
          <span className="mono text-xs" style={{ color: "#64748B" }}>{t("details.teamLeader")}</span>
          <select
            value={feature.lead || ""}
            disabled={!canChangeOwnership}
            onChange={(e) => void patchFeature(feature.id, { lead: e.target.value || null })}
            className="mt-1 w-full text-sm border rounded px-2 py-1.5"
            style={{ borderColor: feature.lead ? "#F5A524" : "#E2DFD9" }}
          >
            <option value="">{t("common.none")}</option>
            {(feature.resources || []).map((r) => (
              <option key={r} value={r}>★ {resources.find((x) => x.id === r)?.name || r}</option>
            ))}
          </select>
          {(feature.resources || []).length === 0 && <div className="mono text-xs mt-1" style={{ color: "#78859A" }}>{t("details.assignFirst")}</div>}
        </div>
      </div>

      {/* Ownership-Spec §5. Any resource in the Beat, not only those assigned:
          co-owning is about who may edit it, not who does the work. */}
      <div>
        <span className="mono text-xs" style={{ color: "#64748B" }}>{t("owners.coOwners")}</span>
        <CoOwnersField
          resources={resources}
          value={feature.coOwners}
          disabled={!canChangeOwnership}
          onChange={(next) => void patchFeature(feature.id, { coOwners: next })}
        />
      </div>

      <div>
        <span className="mono text-xs" style={{ color: "#64748B" }}>{t("details.status")}</span>
        <div className="mt-1">
          <StatusSelect
            statuses={statuses}
            value={feature.status}
            disabled={!canEditProp}
            onChange={(id) => void setFeatureStatus(feature.id, id as Feature["status"])}
          />
        </div>
        {/* CY2b — the task's cycle, alongside its status, because that is the
            pair the question is about. Only once the Beat has more than one:
            with one workflow there is nothing to choose between. */}
        {cycles.length > 1 && (
          <div className="mt-2">
            <span className="mono text-xs" style={{ color: "#64748B" }}>{t("cycle.title")}</span>
            <select
              value={cycleOfTask(feature, pulse).id}
              disabled={!canEditProp || cycleLocked}
              title={cycleLocked ? t("cycle.lockedWhenDone") : undefined}
              onChange={(e) => {
                // Read synchronously: the confirm below awaits, and the anchor
                // must be the control's position at the moment of the change.
                const r = e.currentTarget.getBoundingClientRect();
                void changeCycle(e.target.value, { clientX: r.left, clientY: r.bottom });
              }}
              className="mt-1 text-sm border rounded px-2 py-1.5 w-full"
              style={{ borderColor: "#E2DFD9", background: !canEditProp || cycleLocked ? "#F8FAFC" : "#FFFFFF", color: "#334155" }}
            >
              {cycles.map((c) => (
                <option key={c.id} value={c.id}>{labelOf(c, t)}</option>
              ))}
            </select>
            {cycleLocked && (
              <div className="mono text-xs mt-1" style={{ color: "#78859A" }}>{t("cycle.lockedWhenDone")}</div>
            )}
          </div>
        )}
        {(feature.status === "done" || feature.finishedAt) && (
          <div className="flex items-center gap-1.5 mt-1.5">
            <span className="mono" style={{ fontSize: 10, color: "#64748B" }}>{t("details.finished")}</span>
            <input
              type="date"
              disabled={!canEditProp}
              value={feature.finishedAt || ""}
              onChange={(e) => void patchFeature(feature.id, { finishedAt: e.target.value || null })}
              title="Actual completion date (set automatically when marked done, editable)"
              className="text-sm border rounded px-1.5 py-1"
              style={{ borderColor: "#E2DFD9", color: "#334155" }}
            />
            {feature.finishedAt && canEditProp && (
              <button onClick={() => void patchFeature(feature.id, { finishedAt: null })} title="Clear finished date">
                <Icon name="close" size={12} style={{ color: "#94A3B8" }} />
              </button>
            )}
          </div>
        )}
      </div>

      <div>
        <span className="mono text-xs" style={{ color: "#64748B" }}>
          {t("details.subtasks")} {(feature.children || []).length > 0 && `(${feature.children!.length})`}
        </span>
        <div
          className="flex flex-col gap-1.5 mt-2"
          {...(canEdit ? { [DROP_ATTR]: feature.id, [DROP_COUNT_ATTR]: (feature.children || []).length } : {})}
        >
          {(feature.children || []).length === 0 && <span className="mono text-xs" style={{ color: "#78859A" }}>{t("details.noSubtasks")}</span>}
          {(feature.children || []).map((c, i, all) => {
            const cm = statusMetaOf(c.status, statuses);
            const lifted = dragging === c.id;
            const open = !!expandedSubs[c.id] && !lifted;
            // Insertion line: above this row, or below the last one.
            const lineAbove = dropSlot === i;
            const lineBelow = dropSlot === all.length && i === all.length - 1;
            const respId = c.resources?.[0] ?? null;
            const resp = respId ? resources.find((x) => x.id === respId) ?? null : null;
            return (
              <div
                key={c.id}
                {...{ [ROW_ATTR]: i, [ROW_TASK_ATTR]: feature.id }}
                className="rounded"
                style={{
                  border: "1px solid #E2DFD9",
                  opacity: lifted ? 0.4 : 1,
                  boxShadow: lineAbove ? "0 -3px 0 -1px #EE7240" : lineBelow ? "0 3px 0 -1px #EE7240" : undefined,
                }}
              >
                <div className="flex items-center gap-1.5 px-2 py-1.5">
                  {canEdit && (
                    // Always visible, not hover-revealed (SM3): hover does not
                    // exist on touch and this is the phone's only subtask list.
                    // touch-action on the grip alone, so the row still scrolls.
                    <button
                      className="no-press flex items-center justify-center"
                      title={t("details.dragToReorder")}
                      aria-label={t("details.dragToReorder")}
                      onPointerDown={(e) => beginSubtaskDrag(e, { fromId: feature.id, subtaskId: c.id, fromIndex: i, title: c.title }, (toId) => confirmMoved(c.title, toId))}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                        e.preventDefault();
                        const to = e.key === "ArrowUp" ? i - 1 : i + 1;
                        if (to < 0 || to >= all.length) return;
                        void moveSubtask(feature.id, c.id, feature.id, to).then((ok) => {
                          if (ok) setAnnounce(t("details.subtaskPosition", { n: to + 1, total: all.length }));
                        });
                      }}
                      style={{ flexShrink: 0, width: 16, marginLeft: -4, cursor: "grab", touchAction: "none", color: "#94A3B8" }}
                    >
                      <Icon name="drag_indicator" size={16} />
                    </button>
                  )}
                  <button onClick={() => setExpandedSubs((s) => ({ ...s, [c.id]: !s[c.id] }))} title={open ? t("details.collapse") : t("details.expand")} className="flex items-center justify-center" style={{ flexShrink: 0, width: 22 }}>
                    <Icon name={open ? "keyboard_arrow_down" : "chevron_right"} size={22} style={{ color: "#475569" }} />
                  </button>
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={c.status === "done"}
                    onChange={(e) => setSubtaskStatus(c, e.target.checked ? "done" : "planned")}
                    title={c.status === "done" ? t("details.markNotDone") : t("details.markDone")}
                    style={{ flexShrink: 0, accentColor: "#12A594", cursor: canEdit ? "pointer" : "default" }}
                  />
                  <span style={{ width: 8, height: 8, borderRadius: "50%", background: cm.border, flexShrink: 0 }} />
                  <SubtaskTitleInput title={c.title} disabled={!canEdit} done={c.status === "done"} onCommit={(v) => void patchSubtask(feature.id, c.id, { title: v })} />
                  {resp && <ResourceBadge resourceId={resp.id} size={16} title={t("details.responsibleName", { name: resp.name })} />}
                  {canEdit && canMoveOut && (
                    <button
                      onClick={(e) => setMovePicker({ subtaskId: c.id, anchor: e.currentTarget.getBoundingClientRect() })}
                      title={t("details.moveSubtask")}
                      aria-label={t("details.moveSubtask")}
                      aria-haspopup="dialog"
                    >
                      <Icon name="move_item" size={14} style={{ color: "#64748B" }} />
                    </button>
                  )}
                  {canEdit && (
                    <button onClick={async (e) => { if (await confirmAt(e, { message: t("details.deleteSubtaskMsg", { title: c.title }) })) void removeSubtask(feature.id, c.id); }} title={t("details.deleteSubtask")}>
                      <Icon name="close" size={13} style={{ color: "#64748B" }} />
                    </button>
                  )}
                </div>
                {open && (
                  <div className="px-2 pb-2 border-t" style={{ borderColor: "#F1F5F9" }}>
                    <div className="flex items-center gap-1.5 mt-1.5 min-w-0">
                      <select
                        value={c.status}
                        disabled={!canEdit}
                        onChange={(e) => setSubtaskStatus(c, e.target.value as Subtask["status"])}
                        className="mono text-xs border rounded px-1 py-0.5 flex-1 min-w-0 max-w-full"
                        style={{ borderColor: "#E2DFD9" }}
                      >
                        {statuses.map((s) => (
                          <option key={s.id} value={s.id}>{s.label}</option>
                        ))}
                      </select>
                    </div>
                    <SubtaskDates subtask={c} disabled={!canEdit} onPatch={(p) => void patchSubtask(feature.id, c.id, p)} />
                    <div className="mt-1.5">
                      <span className="mono" style={{ fontSize: 9, color: "#64748B" }}>{t("details.responsible")}</span>
                      <div className="mt-1">
                        <ResponsibleSelect
                          resources={resources}
                          value={respId}
                          disabled={!canEdit}
                          onChange={(id) => void patchSubtask(feature.id, c.id, { resources: id ? [id] : [] })}
                        />
                      </div>
                    </div>
                    <div className="mt-1.5">
                      <span className="mono" style={{ fontSize: 9, color: "#64748B" }}>{t("details.notesLower")}</span>
                      <RichTextEditor value={c.notes || ""} disabled={!canEdit} placeholder={t("details.addNotesShort")} minHeight={44} onChange={(v) => void patchSubtask(feature.id, c.id, { notes: v })} />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <span aria-live="polite" className="sr-only">{announce}</span>
        {movePicker && canEditTarget && (() => {
          const sub = (feature.children || []).find((c) => c.id === movePicker.subtaskId);
          if (!sub) return null;
          return (
            <MoveSubtaskPicker
              source={feature}
              subtask={sub}
              canEditTarget={canEditTarget}
              anchor={movePicker.anchor}
              onClose={() => setMovePicker(null)}
              onPick={(target) => {
                setMovePicker(null);
                // Appended, and the panel stays on this task (SM2).
                void moveSubtask(feature.id, sub.id, target.id, (target.children || []).length).then((ok) => {
                  if (ok) confirmMoved(sub.title, target.id);
                });
              }}
            />
          );
        })()}
        {canEdit && (
          <button onClick={() => void addSubtask(feature.id)} className={`${PANEL_ACTION} mt-2`}>
            <Icon name="add" size={17} />
            <span className="font-semibold">{t("details.addSubtask")}</span>
          </button>
        )}
      </div>

      <div>
        <div className="flex items-center justify-between">
          <span className="mono text-xs" style={{ color: "#64748B" }}>{t("details.resourcesTime")}</span>
          <span className="mono text-xs" style={{ color: "#64748B", display: "inline-flex", alignItems: "center", gap: 4 }}><Icon name="star" size={11} /> {t("details.teamLeaderLegend")}</span>
        </div>
        <div className="flex flex-col gap-2 mt-2">
          {(feature.resources || []).length === 0 && <span className="text-xs" style={{ color: "#9F1D23" }}>{t("details.noneAssigned")}</span>}
          {(feature.resources || []).map((r) => {
            const pctVal = feature.alloc?.[r] ?? 100;
            const isLead = feature.lead === r;
            return (
              <div key={r} className="rounded px-2 py-2" style={{ border: isLead ? "1px solid #F5A524" : "1px solid #E2DFD9", background: isLead ? "#FFFBEB" : "#fff" }}>
                <div className="flex items-center gap-2">
                  <button disabled={!canEdit} title={isLead ? "Team leader — click to unset" : "Make team leader"} onClick={() => void patchFeature(feature.id, { lead: isLead ? null : r })} style={{ fontSize: 13, lineHeight: 1, color: isLead ? "#F5A524" : "#CBD5E1", flexShrink: 0 }}><Icon name="star" size={14} /></button>
                  <ResourceBadge resourceId={r} size={18} ring={isLead ? "#F5A524" : undefined} />
                  <span className="text-xs flex-1" style={{ color: "#334155" }}>
                    {resources.find((x) => x.id === r)?.name || r}
                    {isLead && <span className="mono ml-1" style={{ fontSize: 9, color: "#B45309" }}>lead</span>}
                  </span>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="5"
                    disabled={!canEdit}
                    value={pctVal}
                    onChange={(e) => void setAlloc(feature.id, r, Math.max(0, Math.min(100, parseInt(e.target.value || "0", 10))))}
                    className="mono text-xs text-right border rounded px-1 py-0.5"
                    style={{ width: 48, borderColor: "#E2DFD9" }}
                  />
                  <span className="mono text-xs" style={{ color: "#64748B" }}>%</span>
                  {canEdit && (
                    <button
                      onClick={() => void unassignResource(feature.id, r)}
                      title={t("details.unassign")}
                      className="flex items-center justify-center rounded"
                      style={{ width: 24, height: 24, flexShrink: 0, background: "#FDEBEC" }}
                    >
                      <Icon name="close" size={13} style={{ color: "#9F1D23" }} />
                    </button>
                  )}
                </div>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="5"
                  disabled={!canEdit}
                  value={pctVal}
                  onChange={(e) => void setAlloc(feature.id, r, parseInt(e.target.value, 10))}
                  className="w-full mt-1.5"
                  style={{ accentColor: colorForName(r) }}
                />
              </div>
            );
          })}
          {canEdit && (
            <AssignResourcePicker
              resources={resources}
              assignedIds={feature.resources || []}
              onAssign={(id) => void assignResource(feature.id, id)}
            />
          )}
        </div>
      </div>

      <div className="rounded px-3 py-2.5" style={{ border: "1px solid #E2DFD9" }}>
        <div className="flex items-center justify-between">
          <span className="mono text-xs" style={{ color: "#64748B" }}>SCHEDULE &amp; EFFORT</span>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 mono text-xs cursor-pointer" style={{ color: feature.useWeekends ? "#D85A28" : "#94A3B8" }} title="Count weekends as working days (urgent)">
              <input type="checkbox" disabled={!canEdit} checked={!!feature.useWeekends} onChange={(e) => void patchFeature(feature.id, { useWeekends: e.target.checked })} /> weekends
            </label>
            {/* Same rule as the header icon: always rendered, disabled rather
                than swapped for a chip. It used to render a static chip when
                locked, and only when a plan existed — so a locked task with no
                baseline showed nothing at all, which reads as "no such feature"
                rather than "not set". */}
            <button
              onClick={togglePlan}
              title={planTooltip}
              aria-pressed={planSet}
              disabled={!canEdit}
              className="mono text-xs px-2 py-0.5 rounded"
              style={planSet ? PLAN_ON : PLAN_OFF}
            >
              <Icon name="keep" size={13} /> {planSet ? t("details.planSet") : t("details.setPlan")}
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
          <input
            type="date"
            disabled={!canEdit}
            value={toDateInputValue(feature.x)}
            title="Start date — moves the whole box, keeping its duration"
            onChange={(e) => {
              if (!e.target.value) return;
              void patchFeature(feature.id, { x: dayIndexFromDateInputValue(e.target.value) });
            }}
            className="text-sm border rounded px-1.5 py-1"
            style={{ borderColor: "#E2DFD9", color: "#334155" }}
          />
          <span className="text-sm" style={{ color: "#334155" }}>→ {fmtDate(feature.x + feature.duration)}</span>
          <span className="mono text-xs" style={{ color: "#94A3B8" }}>{feature.duration} cal · {elapsed} wd{feature.useWeekends ? " · wknd on" : ""}</span>
        </div>

        <div className="grid grid-cols-2 gap-2 mt-2">
          <div className="rounded px-2 py-1.5" style={{ background: "#F8FAFC" }}>
            <div className="mono" style={{ fontSize: 9, color: "#64748B" }}>ELAPSED TIME</div>
            <div className="text-sm font-semibold mt-0.5" style={{ color: "#1F2330" }}>{elapsed} <span className="text-xs font-normal" style={{ color: "#64748B" }}>wd</span></div>
            <div className="mono" style={{ fontSize: 8, color: "#94A3B8" }}>box length</div>
          </div>
          <div className="rounded px-2 py-1.5" style={{ background: "#F8FAFC" }}>
            <div className="mono" style={{ fontSize: 9, color: "#64748B" }}>THEOR. ELAPSED</div>
            <div className="text-sm font-semibold mt-0.5" style={{ color: theo != null ? "#1F2330" : "#B4BECC" }}>{theo != null ? `${theo} wd` : "—"}</div>
            <div className="mono" style={{ fontSize: 8, color: "#94A3B8" }}>estimate ÷ resources</div>
          </div>
          <div className="rounded px-2 py-1.5" style={{ background: "#F8FAFC" }}>
            <div className="mono" style={{ fontSize: 9, color: "#64748B" }}>GRAPH EFFORT</div>
            <div className="text-sm font-semibold mt-0.5" style={{ color: "#1F2330" }}>{graph_} <span className="text-xs font-normal" style={{ color: "#64748B" }}>md</span></div>
            <div className="mono" style={{ fontSize: 8, color: "#94A3B8" }}>{elapsed}wd × {feature.work ?? feature.effort ?? 1} work</div>
          </div>
          <div className="rounded px-2 py-1.5" style={{ background: estFixed ? "#FFF7F1" : "#F8FAFC", border: estFixed ? "1px solid #F0A875" : "1px solid transparent" }}>
            <div className="mono flex items-center justify-between" style={{ fontSize: 9, color: "#64748B" }}>
              <span>ESTIMATE EFFORT</span>
              {canEdit &&
                (estFixed ? (
                  <button title="Reset to Graph Effort" onClick={() => void patchFeature(feature.id, { estEffort: null })}>
                    <Icon name="refresh" size={12} style={{ color: "#D85A28" }} />
                  </button>
                ) : (
                  <button title="Fix this value" onClick={() => void patchFeature(feature.id, { estEffort: graph_ })}>
                    <Icon name="lock" size={11} style={{ color: "#94A3B8" }} />
                  </button>
                ))}
            </div>
            <div className="flex items-baseline gap-1">
              <input
                type="number"
                min="0"
                step="0.5"
                disabled={!canEdit}
                value={est}
                onChange={(e) => void patchFeature(feature.id, { estEffort: Math.max(0, parseFloat(e.target.value || "0")) })}
                className="text-sm font-semibold border rounded px-1 py-0.5 w-full mt-0.5"
                style={{ borderColor: "#E2DFD9", color: "#1F2330", background: estFixed ? "#fff" : "#F1F5F9" }}
              />
              <span className="text-xs" style={{ color: "#64748B" }}>md</span>
            </div>
            <div className="mono" style={{ fontSize: 8, color: "#94A3B8" }}>{estFixed ? "fixed manually" : "= graph effort"}</div>
          </div>
          <div className="rounded px-2 py-1.5 col-span-2" style={{ background: stateBg }}>
            <div className="flex items-center justify-between">
              <div>
                <div className="mono" style={{ fontSize: 9, color: "#64748B" }}>ASSIGNED EFFORT</div>
                <div className="text-sm font-semibold" style={{ color: stateColor }}>{hasRes ? `${assigned} md` : "—"}</div>
                <div className="mono" style={{ fontSize: 8, color: "#94A3B8" }}>{elapsed}wd × Σ resources %</div>
              </div>
              <div className="text-right">
                <div className="mono" style={{ fontSize: 10, fontWeight: 700, color: stateColor }}>{!hasRes ? "no resources" : over ? "over-assigned" : under ? "under-assigned" : "✓ balanced"}</div>
                {hasRes && <div className="mono" style={{ fontSize: 10, color: stateColor, fontWeight: 600 }}>{gap > 0 ? "+" : ""}{gap} md vs est.</div>}
              </div>
            </div>
          </div>
        </div>

        {canEdit && (
          <button
            onClick={adjustLengthToResources}
            disabled={!hasRes}
            // Was a hardcoded English label AND a hardcoded English tooltip, in a
            // six-language product — invisible because the panel around it was
            // translated.
            title={t("details.adjustLengthTitle")}
            className={`${hasRes ? PANEL_ACTION : PANEL_ACTION_OFF} mt-2`}
            style={hasRes ? undefined : { color: "#B4BECC" }}
          >
            <Icon name="swap_horiz" size={17} />
            <span className="font-semibold">{t("details.adjustLength")}</span>
          </button>
        )}
        <div className="mono mt-2" style={{ fontSize: 9, color: "#94A3B8" }}>
          {elapsed}wd over {feature.duration} calendar days · {feature.useWeekends ? "weekends count as working days" : "weekdays only"}.
        </div>

        {feature.plannedX != null && (
          <div className="mt-2 rounded px-2 py-1.5" style={{ background: "#F8FAFC", border: "1px solid #EEF1F4" }}>
            <div className="flex items-center justify-between">
              <span className="mono text-xs" style={{ color: "#64748B" }}>PLAN (frozen)</span>
              {canEdit && (
                <button onClick={() => void patchFeature(feature.id, { plannedX: null, plannedDuration: null })} title="Clear the frozen plan">
                  <Icon name="close" size={12} style={{ color: "#94A3B8" }} />
                </button>
              )}
            </div>
            <div className="text-xs mt-0.5" style={{ color: "#334155" }}>
              {fmtDate(feature.plannedX)} → {fmtDate(feature.plannedX + (feature.plannedDuration ?? 0))}
            </div>
            {(() => {
              const dStart = feature.x - (feature.plannedX ?? 0);
              const late = dStart > 0;
              return (
                <div className="mono text-xs mt-1" style={{ color: dStart === 0 ? "#0F6B5C" : late ? "#9F1D23" : "#0F6B5C", fontWeight: 600 }}>
                  {dStart === 0 ? "✓ started on plan" : late ? `▶ start delayed ${dStart}d` : `◀ started ${-dStart}d early`}
                </div>
              );
            })()}
          </div>
        )}
      </div>

      <div>
        <span className="mono text-xs" style={{ color: "#64748B" }}>{t("details.labelColor")} <span style={{ opacity: 0.7 }}>{t("details.groupRelated")}</span></span>
        <div className="flex items-center gap-1.5 mt-2 flex-wrap">
          {LABEL_COLORS.map((lc) => {
            const active = (feature.labelColor || null) === lc.color;
            return (
              <button
                key={lc.id}
                disabled={!canEdit}
                title={lc.name}
                onClick={() => void patchFeature(feature.id, { labelColor: lc.color })}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: "50%",
                  background: lc.color || "#fff",
                  border: lc.color ? (active ? "2px solid #123359" : "2px solid #fff") : "1px dashed #CBD5E1",
                  boxShadow: active ? "0 0 0 2px #EE7240" : "0 0 0 1px rgba(15,23,42,0.08)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                }}
              >
                {!lc.color && <Icon name="block" size={12} style={{ color: "#64748B" }} />}
                {lc.color && active && <Icon name="check" size={13} style={{ color: "#fff" }} />}
              </button>
            );
          })}
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm" style={{ color: "#334155" }}>
        <input type="checkbox" disabled={!canEdit} checked={!!feature.ai} onChange={(e) => void patchFeature(feature.id, { ai: e.target.checked })} /> {t("details.aiEstimate")} <Icon name="bolt" size={14} style={{ color: "#8B5CF6" }} />
      </label>

      <div>
        <div className="mono mb-1" style={{ fontSize: 9, color: "#64748B", textTransform: "uppercase", letterSpacing: "0.04em" }}>{t("details.notes")}</div>
        <RichTextEditor value={feature.notes || ""} disabled={!canEdit} placeholder={t("details.notesPlaceholder")} minHeight={72} onChange={(v) => void patchFeature(feature.id, { notes: v })} />
      </div>

      {COSTS_ENABLED && <FeatureCosts featureId={feature.id} canEdit={canEdit} />}

      <Attachments
        canEdit={canEdit}
        items={feature.attachments}
        onAdd={(t, u) => void addAttachment(feature.id, t, u)}
        onDelete={(aid) => void removeAttachment(feature.id, aid)}
      />

      {!hideComments && pulse && <Comments pulseId={pulse.id} targetId={feature.id} />}

      <FeatureActivity featureId={feature.id} />

    </div>
  );
}

function SubtaskTitleInput({ title, disabled, done, onCommit }: { title: string; disabled: boolean; done?: boolean; onCommit: (v: string) => void }) {
  const [local, onChange] = useDebouncedText(title, onCommit);
  // The field is narrow and a long title is clipped mid-word; show it whole.
  const { handlers, tip } = useFullTextTip(local);
  return (
    <>
      <input
        value={local}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        {...handlers}
        className="text-xs font-medium flex-1 bg-transparent"
        style={{ border: "none", outline: "none", color: done ? "#94A3B8" : "#334155", textDecoration: done ? "line-through" : "none", minWidth: 0 }}
      />
      {tip}
    </>
  );
}

/** One labelled metric under a subtask date — same shape as the SCHEDULE &
 * EFFORT tiles, one notch smaller for the nested subtask panel. */
function DateStat({ label, value, color }: { label: string; value: string; color?: string }) {
  const empty = value === "—";
  return (
    <div className="rounded px-1.5 py-1" style={{ background: "#F8FAFC", minWidth: 0 }}>
      <div className="mono" style={{ fontSize: 8, color: "#64748B", letterSpacing: "0.03em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</div>
      <div className="mono" style={{ fontSize: 11, fontWeight: 600, color: empty ? "#B4BECC" : (color ?? "#1F2330") }}>{value}</div>
    </div>
  );
}

/** A subtask's three dates: created (stamped once by addSubtask, read-only),
 * planned and finished (both editable). Each editable date carries two
 * labelled fields: how long it is from creation, and how it stands against the
 * plan. Anything that can't be computed — no creation date on subtasks that
 * predate the field, no plan, not finished yet — reads "—" rather than
 * disappearing, so the row of fields stays put as the dates get filled in. */
function SubtaskDates({ subtask, disabled, onPatch }: { subtask: Subtask; disabled: boolean; onPatch: (patch: Partial<Subtask>) => void }) {
  const t = useT();
  const created = subtask.createdAt ?? null;
  const planned = subtask.plannedAt ?? null;
  const finished = subtask.finishedAt ?? null;
  const span = (from: string, to: string) => dayIndexFromDateInputValue(to) - dayIndexFromDateInputValue(from);
  const days = (n: number) => t("details.nDays", { n });

  // Against today only while the subtask is still open — once it is finished
  // the honest comparison is finished-vs-planned, which is the pair of fields
  // under the finished date.
  const live = planned && !finished ? dayIndexFromDateInputValue(planned) - todayIndex() : null;
  const slip = planned && finished ? span(planned, finished) : null;

  const label = (s: string) => (
    <span className="mono" style={{ fontSize: 9, color: "#64748B", flexShrink: 0, width: 48, whiteSpace: "nowrap" }}>{s}</span>
  );
  const clear = (title: string, patch: Partial<Subtask>) =>
    !disabled && (
      <button onClick={() => onPatch(patch)} title={title}>
        <Icon name="close" size={12} style={{ color: "#94A3B8" }} />
      </button>
    );
  const dateInput = (value: string | null, onSet: (v: string | null) => void, title: string) => (
    <input
      type="date"
      disabled={disabled}
      value={value || ""}
      onChange={(e) => onSet(e.target.value || null)}
      title={title}
      className="mono text-xs border rounded px-1 py-0.5"
      style={{ borderColor: "#E2DFD9", color: "#334155" }}
    />
  );

  return (
    <div className="flex flex-col gap-1.5 mt-1.5">
      <div className="flex items-center gap-1.5">
        {label(t("details.created"))}
        <span className="mono" style={{ fontSize: 11, color: created ? "#334155" : "#B4BECC" }} title={t("details.createdTitle")}>
          {created ? fmtDate(dayIndexFromDateInputValue(created)) : "—"}
        </span>
      </div>

      <div className="flex items-center gap-1.5">
        {label(t("details.planned"))}
        {dateInput(planned, (v) => onPatch({ plannedAt: v }), t("details.plannedTitle"))}
        {planned && clear(t("details.clearPlanned"), { plannedAt: null })}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <DateStat label={t("details.plannedElapsed")} value={created && planned ? days(span(created, planned)) : "—"} />
        <DateStat
          label={t("details.delayPending")}
          value={live == null ? "—" : live < 0 ? t("details.nDelay", { n: -live }) : live > 0 ? t("details.nPending", { n: live }) : t("details.dueToday")}
          color={live == null ? undefined : live < 0 ? "#9F1D23" : live > 0 ? "#0F6B5C" : "#92400E"}
        />
      </div>

      <div className="flex items-center gap-1.5">
        {label(t("details.finished"))}
        {dateInput(finished, (v) => onPatch({ finishedAt: v }), t("details.finishedTitle"))}
        {finished && clear(t("details.clearFinished"), { finishedAt: null })}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <DateStat label={t("details.finalElapsed")} value={created && finished ? days(span(created, finished)) : "—"} />
        <DateStat
          label={t("details.finalDelayPending")}
          value={slip == null ? "—" : slip > 0 ? t("details.nDelay", { n: slip }) : slip < 0 ? t("details.nEarly", { n: -slip }) : t("details.onPlan")}
          color={slip == null ? undefined : slip > 0 ? "#9F1D23" : "#0F6B5C"}
        />
      </div>
    </div>
  );
}

/** Status picker in the panel's standard dropdown shape (button + panel, same
 * as ResponsibleSelect) instead of a native <select>: a native option list
 * can't carry the status colour, and the colour is how the board is read. */
function StatusSelect({
  statuses,
  value,
  disabled,
  onChange,
}: {
  statuses: StatusDef[];
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = statusMetaOf(value, statuses);
  const dot = (color: string) => <span style={{ width: 10, height: 10, borderRadius: "50%", background: color, flexShrink: 0, pointerEvents: "none" }} />;
  return (
    <div className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        // no-press: the global hover scale moves a full-width trigger's edges out from under the cursor between hover and press, so clicks on the arrow/edges were dropped.
        className={`no-press hoverable flex items-center gap-2 w-full text-sm border rounded px-2 py-1.5 ${disabled ? "cursor-default" : "cursor-pointer"}`}
        style={{ borderColor: "#E2DFD9", background: disabled ? "#F8FAFC" : "#FFFFFF", minWidth: 0 }}
      >
        {dot(current.border)}
        <span className="pointer-events-none flex-1 min-w-0 text-left truncate" style={{ color: "#334155" }}>{current.label}</span>
        <Icon name={open ? "keyboard_arrow_up" : "keyboard_arrow_down"} size={15} className="pointer-events-none" style={{ marginLeft: "auto", color: "#94A3B8" }} />
      </button>
      {open && !disabled && (
        <>
          <div className="fixed inset-0" style={{ zIndex: 40 }} onClick={() => setOpen(false)} />
          <div
            className="absolute rounded border"
            style={{ top: "calc(100% + 4px)", left: 0, right: 0, zIndex: 50, background: "#FFFFFF", borderColor: "#E2DFD9", boxShadow: "0 8px 24px rgba(15,23,42,0.18)" }}
          >
            <div style={{ maxHeight: 220, overflowY: "auto" }}>
              {statuses.map((s) => {
                const m = statusMetaOf(s.id, statuses);
                return (
                  <button
                    key={s.id}
                    onClick={() => { onChange(s.id); setOpen(false); }}
                    className="flex items-center gap-2 w-full px-2 py-1.5 text-left"
                    style={{ background: s.id === value ? "#FFF7F1" : undefined }}
                  >
                    {dot(m.border)}
                    <span className="text-sm truncate" style={{ color: "#334155" }}>{m.label}</span>
                    {s.id === value && <Icon name="check" size={14} style={{ marginLeft: "auto", color: "#EE7240" }} />}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function ResponsibleSelect({ resources, value, disabled, onChange }: { resources: Resource[]; value: string | null; disabled: boolean; onChange: (id: string | null) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const current = resources.find((r) => r.id === value) ?? null;
  const query = q.trim().toLowerCase();
  const filtered = resources.filter((r) => !query || r.name.toLowerCase().includes(query) || (r.type || "").toLowerCase().includes(query));
  const pick = (id: string | null) => {
    onChange(id);
    setOpen(false);
    setQ("");
  };
  const badge = (r: Resource, size: number) => <ResourceBadge resourceId={r.id} size={size} />;
  return (
    <div>
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
          // no-press: same reason as StatusSelect (full-width trigger; global scale drops edge clicks).
          className={`no-press hoverable flex items-center gap-1.5 flex-1 border rounded px-2 py-1 ${disabled ? "cursor-default" : "cursor-pointer"}`}
          style={{ borderColor: "#E2DFD9", background: disabled ? "#F8FAFC" : "#FFFFFF", minWidth: 0 }}
        >
          {current ? (
            <>
              {badge(current, 16)}
              <span className="pointer-events-none text-xs truncate" style={{ color: "#334155" }}>{current.name}</span>
            </>
          ) : (
            <span className="pointer-events-none text-xs" style={{ color: "#94A3B8" }}>{t("details.setResponsible")}</span>
          )}
          <Icon name={open ? "keyboard_arrow_up" : "keyboard_arrow_down"} size={13} className="pointer-events-none" style={{ marginLeft: "auto", color: "#94A3B8" }} />
        </button>
        {current && !disabled && (
          <button onClick={() => pick(null)} title={t("details.removeResponsible")} className="flex-shrink-0 rounded" style={{ width: 24, height: 24, display: "flex", alignItems: "center", justifyContent: "center", background: "#FDEBEC" }}>
            <Icon name="close" size={12} style={{ color: "#9F1D23" }} />
          </button>
        )}
      </div>
      {open && !disabled && (
        <div className="mt-1 rounded border" style={{ borderColor: "#E2DFD9", background: "#FFFFFF" }}>
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("filter.search")}
            className="text-xs w-full px-2 py-1 border-b"
            style={{ borderColor: "#F1F5F9", outline: "none" }}
          />
          <div style={{ maxHeight: 150, overflowY: "auto" }}>
            <button onClick={() => pick(null)} className="flex items-center gap-1.5 w-full px-2 py-1 text-left">
              <span className="text-xs" style={{ color: "#94A3B8" }}>{t("common.none")}</span>
            </button>
            {filtered.map((r) => (
              <button key={r.id} onClick={() => pick(r.id)} className="flex items-center gap-1.5 w-full px-2 py-1 text-left" style={{ background: r.id === value ? "#FFF7F1" : undefined }}>
                {badge(r, 16)}
                <span className="text-xs truncate" style={{ color: "#334155" }}>{r.name}</span>
                {r.type && <span className="mono" style={{ marginLeft: "auto", fontSize: 9, color: "#94A3B8" }}>{r.type}</span>}
              </button>
            ))}
            {filtered.length === 0 && <div className="text-xs px-2 py-1.5" style={{ color: "#94A3B8" }}>{t("filter.noMatches")}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Adds resources to a task straight from the form — the keyboard/tap
 * alternative to dragging someone from the Team tab onto the box. Lists only
 * the not-yet-assigned resources and stays open after a pick so several can be
 * added in a row. */
export function AssignResourcePicker({ resources, assignedIds, onAssign }: { resources: Resource[]; assignedIds: string[]; onAssign: (id: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  // The list opens in flow at the foot of the details, inside the sidebar's own
  // scroller. With the bottom panel open that scroller is short, so the list
  // opened below its visible edge — against the bottom panel, which looks like
  // the panel is covering it — and nothing said to scroll. Bring it into view.
  // `nearest`: no jump when it is already visible, and the least movement when
  // it is not.
  //
  // Closing it puts the scroller back where it was, so the reveal is a detour
  // rather than a place you are left. On close only, not after each pick: the
  // list stays open for several picks, and scrolling back mid-run would hide
  // it again.
  const returnTo = useRef<{ el: HTMLElement; top: number } | null>(null);
  useEffect(() => {
    const panel = panelRef.current;
    if (open && panel) {
      const el = scrollParentOf(panel);
      returnTo.current = el ? { el, top: el.scrollTop } : null;
      panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [open]);
  const toggle = () => {
    if (open && returnTo.current) {
      const { el, top } = returnTo.current;
      el.scrollTo({ top, behavior: "smooth" });
      returnTo.current = null;
    }
    setOpen((o) => !o);
  };
  const query = q.trim().toLowerCase();
  const available = resources.filter((r) => !assignedIds.includes(r.id));
  const filtered = available.filter((r) => !query || r.name.toLowerCase().includes(query) || (r.type || "").toLowerCase().includes(query));
  return (
    <div>
      {/* Filled while the picker below is open, the same `PLAN_ON` treatment
          every other toggle in this panel uses for "on".

          The chevron alone was carrying the whole open/closed distinction, and
          it could not: this button already looks emphatic when CLOSED — orange
          border, accent fill — so opening it changed a 15px arrow and nothing
          else. Unlike the status and responsible dropdowns beside it, this
          panel deliberately stays open after a pick so several people can be
          added in a row, which makes "open" a mode you sit in rather than a
          menu that flashes past. A mode has to look like one.

          `aria-expanded`/`aria-controls` rather than `aria-pressed`: this
          discloses a region, it does not toggle a setting — and a screen reader
          had no way to tell either, since the chevron is decorative. */}
      <button
        onClick={toggle}
        aria-expanded={open}
        aria-controls={panelId}
        className={PANEL_ACTION}
        style={open ? PLAN_ON : undefined}
      >
        <Icon name="person_add" size={17} />
        <span className="font-semibold">{t("details.assignResource")}</span>
        <Icon name={open ? "keyboard_arrow_up" : "keyboard_arrow_down"} size={15} style={{ marginLeft: "auto" }} />
      </button>
      {open && (
        <div id={panelId} ref={panelRef} className="mt-1 rounded border" style={{ borderColor: "#E2DFD9", background: "#FFFFFF" }}>
          {available.length > 3 && (
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("filter.search")}
              className="text-xs w-full px-2 py-1.5 border-b"
              style={{ borderColor: "#F1F5F9", outline: "none" }}
            />
          )}
          <div style={{ maxHeight: 180, overflowY: "auto" }}>
            {filtered.map((r) => (
              <button
                key={r.id}
                onClick={() => { onAssign(r.id); setQ(""); }}
                className="flex items-center gap-2 w-full px-2.5 py-2.5 text-left"
                style={{ borderBottom: "1px solid #F5F3EF" }}
              >
                <ResourceBadge resourceId={r.id} size={18} />
                <span className="text-xs truncate" style={{ color: "#334155" }}>{r.name}</span>
                <Icon name="add" size={14} style={{ marginLeft: "auto", color: "#12A594" }} />
                {r.type && <span className="mono" style={{ fontSize: 9, color: "#94A3B8" }}>{r.type}</span>}
              </button>
            ))}
            {filtered.length === 0 && (
              <div className="text-xs px-2 py-1.5" style={{ color: "#94A3B8" }}>
                {available.length === 0 ? t("details.allAssigned") : t("filter.noMatches")}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}


/** The nearest ancestor that scrolls vertically — the sidebar's scroller here,
 * found rather than passed in so the picker does not depend on where it sits. */
function scrollParentOf(node: HTMLElement): HTMLElement | null {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight) return el;
  }
  return null;
}
