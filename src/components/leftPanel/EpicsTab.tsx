import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Icon } from "@/components/shared/Icon";
import { usePulseStore, graphConfigOf, EPIC_PALETTE, DEFAULT_EPIC_NAME } from "@/stores/pulseStore";
import { epicBandsFor, isNewEpic, sortEpicsForList } from "@/domain/layout";
import { useDebouncedText } from "@/hooks/useDebouncedText";
import { useReorderAnimation } from "@/hooks/useReorderAnimation";
import { confirmAt } from "@/stores/confirmStore";
import { useT } from "@/i18n";
import { useCoarsePointer } from "@/hooks/useIsMobile";
import { cyclesOf, cycleOfTask, DONE_STATUS_ID } from "@/domain/constants";
import { epicCycleApply } from "@/domain/cycleTemplate";
import { remapSubtasksToCycle } from "@/domain/cycleBoard";
import type { Cycle, Epic } from "@/types";
import { CoOwnersField } from "@/components/shared/CoOwnersField";

interface EpicsTabProps {
  canEdit: boolean;
  /** Per-epic edit gate (Ownership-Spec §3): editors, or a Scoped Editor who
   * owns or co-owns it. Absent = `canEdit` for every epic. */
  canEditEpic?: (epic: Epic) => boolean;
  /** May the caller add a task to this epic (OW4)? Absent = `canEdit`. */
  canCreateInEpic?: (epicId: string) => boolean;
  /** Create a task already inside this epic. */
  onAddTaskToEpic?: (epicId: string) => void;
  /** The canvas's epic filter — the same set the toolbar's Epics dropdown
   * drives, so the two are one control in two places rather than two filters. */
  epicFilter: Set<string>;
  setEpicFilter: (v: Set<string>) => void;
  onAddEpic: () => void;
  /** The epic to highlight — set when one is created, so the tab opens on it. */
  selectedEpicId: string | null;
  onSelectEpic: (id: string | null) => void;
}

/** Debounced so typing doesn't write a Firestore doc per keystroke — the same
 * treatment the name field on the canvas band gets. */
function EpicName({
  name,
  disabled,
  autoFocus,
  onCommit,
}: {
  name: string;
  disabled: boolean;
  /** Focus and select when this turns true. True only for the selected epic
   * while it still has the default name — in practice one just created — so it
   * flips on from a user's own action and cannot steal focus from typing
   * elsewhere. */
  autoFocus?: boolean;
  onCommit: (v: string) => void;
}) {
  const t = useT();
  const coarse = useCoarsePointer();
  const [local, onChange] = useDebouncedText(name, onCommit);
  const ref = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!autoFocus || disabled) return;
    const el = ref.current;
    if (!el) return;
    el.focus();
    // Select rather than just focus: the field holds the placeholder name the
    // product chose, so the first keystroke should replace it, not append to it.
    el.select();
    // On the false→true edge, not on mount: Firestore's local snapshot adds the
    // row *before* addEpic's write is acknowledged and its id comes back, so the
    // row is usually already mounted, unselected, when the selection arrives.
    // A mount-only effect missed that and the new name was never focused.
    // `autoFocus` is "selected and still the default name", so it only flips on
    // for an epic that was just created (or one picked while still unnamed).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFocus]);

  return (
    <input
      ref={ref}
      value={local}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      placeholder={t("epics.namePlaceholder")}
      title={local || t("epics.namePlaceholder")}
      className="min-w-0 flex-1 bg-transparent text-sm"
      // 16px on touch: iOS zooms the page on focus into anything smaller.
      style={{ color: "#1F2330", border: "none", outline: "none", ...(coarse ? { fontSize: 16, padding: "6px 0" } : null) }}
    />
  );
}

/**
 * Epics as a list you can actually work with.
 *
 * Everything here was already possible on the canvas, and awkward: the name
 * field lives inside a band that may be scrolled off-screen or sitting under a
 * task box, recolouring was not possible at all, and filtering by epic meant
 * the toolbar dropdown, which is a different place from where the epics are.
 *
 * The filter writes the SAME `epicFilter` the toolbar's dropdown does. Two
 * controls over one piece of state, deliberately — a second, tab-local epic
 * filter would silently disagree with the toolbar and with the canvas.
 */
export function EpicsTab({ canEdit, canEditEpic, canCreateInEpic, onAddTaskToEpic, epicFilter, setEpicFilter, onAddEpic, selectedEpicId, onSelectEpic }: EpicsTabProps) {
  const t = useT();
  // Touch gets 32-40px targets and 16px text; a fine pointer keeps the dense
  // desktop sizing untouched.
  const coarse = useCoarsePointer();
  const tap: CSSProperties | undefined = coarse ? { padding: 9 } : undefined;
  const epics = usePulseStore((s) => s.epics);
  const resources = usePulseStore((s) => s.resources);
  const features = usePulseStore((s) => s.features);
  const pulse = usePulseStore((s) => s.pulse);
  // `graphConfigOf`, not a literal fallback: a different default here would
  // give bands a different geometry from the canvas's for the same Pulse.
  const graph = graphConfigOf(pulse);
  const patchEpic = usePulseStore((s) => s.patchEpic);
  const removeEpic = usePulseStore((s) => s.removeEpic);
  const [query, setQuery] = useState("");
  const [paletteFor, setPaletteFor] = useState<string | null>(null);
  const patchFeature = usePulseStore((s) => s.patchFeature);
  const cycles = cyclesOf(pulse);
  const defaultCycleId = cycleOfTask(null, pulse).id;
  /** CY3: the epic whose cycle has just changed, and what applying it would do.
   * Held rather than acted on, because the offer defaults to NOT. */
  const [applyFor, setApplyFor] = useState<{ epicId: string; cycle: Cycle } | null>(null);

  const changeEpicCycle = (epicId: string, cycleId: string) => {
    const target = cycles.find((c) => c.id === cycleId);
    if (!target) return;
    // The epic's own cycle governs FUTURE tasks and changes immediately —
    // that is the field the user edited. Existing tasks are a separate,
    // opt-in question (CY3).
    void patchEpic(epicId, { cycleId });
    const impact = epicCycleApply(epicId, target, features, defaultCycleId, DONE_STATUS_ID);
    if (impact.moving.length > 0) setApplyFor({ epicId, cycle: target });
  };

  const applyToExisting = async () => {
    if (!applyFor) return;
    const impact = epicCycleApply(applyFor.epicId, applyFor.cycle, features, defaultCycleId, DONE_STATUS_ID);
    setApplyFor(null);
    for (const f of impact.moving) {
      // Subtasks move with the task, in the same write (see DetailsTab.changeCycle).
      const children = remapSubtasksToCycle(f.children, applyFor.cycle);
      await patchFeature(f.id, children !== f.children ? { cycleId: applyFor.cycle.id, children } : { cycleId: applyFor.cycle.id });
    }
  };

  // The task count comes from the same band computation the canvas uses, so the
  // number here and the one on the band cannot disagree. Ordered by `y0` — the
  // canvas's own vertical order — with untouched epics staged at the top; see
  // `sortEpicsForList`.
  const bands = useMemo(
    () => sortEpicsForList(epicBandsFor(epics, features, graph), DEFAULT_EPIC_NAME),
    [epics, features, graph],
  );

  const q = query.trim().toLowerCase();
  // The highlighted epic is always listed, even when the search excludes it.
  // Adding one while a search is active would otherwise open the tab on an epic
  // that is not in the list — the same "created it, and it is nowhere" the
  // canvas exemption exists to prevent, since a new epic is called "New epic"
  // and matches almost nothing anyone would have typed.
  const shown = useMemo(
    () => (q ? bands.filter((b) => b.id === selectedEpicId || (b.name || "").toLowerCase().includes(q)) : bands),
    [bands, q, selectedEpicId],
  );

  // Bring the highlighted epic into view. A Pulse can have more epics than the
  // panel shows, and opening the tab on one that is scrolled out of sight is
  // the same as not opening it on anything.
  const selectedRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (!selectedEpicId) return;
    selectedRef.current?.scrollIntoView({ block: "nearest" });
  }, [selectedEpicId]);

  // Follow a row to its new place when the order changes — an epic leaves the
  // staging area the instant it is named, and the eye needs to be able to
  // follow it there from the field it was just typed into.
  const registerRow = useReorderAnimation(shown.map((b) => b.id).join("|"));

  const toggleFilter = (id: string) => {
    const next = new Set(epicFilter);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setEpicFilter(next);
  };

  return (
    <div className="p-3">
      <div className="mb-3 flex items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 rounded px-1.5" style={{ background: "#F4F7FB", border: "1px solid #E2DFD9" }}>
          <Icon name="search" size={13} style={{ color: "#64748B" }} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("epics.searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent py-1.5 text-xs"
            style={{ color: "#1F2330", outline: "none", ...(coarse ? { fontSize: 16, padding: "9px 0" } : null) }}
          />
          {query && (
            <button onClick={() => setQuery("")} className="no-press" title={t("epics.clearSearch")} aria-label={t("epics.clearSearch")} style={{ color: "#64748B", display: "flex", ...tap }}>
              <Icon name="close" size={13} />
            </button>
          )}
        </div>
        {canEdit && (
          <button
            onClick={onAddEpic}
            className="hoverable mono flex flex-shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-semibold"
            style={{ background: "#F7E8DA", color: "#D85A28", ...(coarse ? { minHeight: 40 } : null) }}
            title={t("toolbar.addEpic")}
          >
            <Icon name="view_agenda" size={13} /> {t("toolbar.addEpic")}
          </button>
        )}
      </div>

      {epicFilter.size > 0 && (
        <button
          onClick={() => setEpicFilter(new Set())}
          className="hoverable mb-2 flex w-full items-center justify-center gap-1 rounded py-1 text-xs font-semibold"
          style={{ background: "#FCEEE4", color: "#C2410C" }}
        >
          <Icon name="filter_alt" size={12} /> {t("epics.clearFilter", { n: epicFilter.size })}
        </button>
      )}

      {bands.length === 0 ? (
        <p className="px-1 py-6 text-center text-xs" style={{ color: "#94A3B8" }}>{t("epics.empty")}</p>
      ) : shown.length === 0 ? (
        <p className="px-1 py-6 text-center text-xs" style={{ color: "#94A3B8" }}>{t("epics.noMatch")}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {shown.map((ep) => {
            // The stored epic (bands carry layout, not ownership).
            const stored = epics.find((e) => e.id === ep.id);
            const editable = stored ? (canEditEpic ? canEditEpic(stored) : canEdit) : canEdit;
            const canAddTask = !!onAddTaskToEpic && (canCreateInEpic ? canCreateInEpic(ep.id) : canEdit);
            const filtered = epicFilter.has(ep.id);
            const isNew = isNewEpic(ep, DEFAULT_EPIC_NAME);
            const selected = selectedEpicId === ep.id;
            return (
              <li
                key={ep.id}
                ref={(el) => {
                  registerRow(ep.id, el);
                  if (selected) selectedRef.current = el;
                }}
                onPointerDown={() => onSelectEpic(ep.id)}
                className="hoverable rounded-lg border p-2"
                style={{
                  // Selection and filtering are different facts, so they read
                  // differently: selection is the orange ring the canvas uses
                  // for a selected task, filtering tints the row.
                  borderColor: filtered ? "#EE7240" : "#E2DFD9",
                  background: filtered ? "#FFF8F3" : "#FFFFFF",
                  boxShadow: selected ? "0 0 0 2px #EE7240" : undefined,
                }}
              >
                <div className="flex items-center gap-2">
                  {/* Swatch doubles as the colour picker's trigger. Disabled
                      for a viewer, who still sees the colour. */}
                  <button
                    onClick={() => editable && setPaletteFor((cur) => (cur === ep.id ? null : ep.id))}
                    disabled={!editable}
                    title={t("epics.color")}
                    aria-label={t("epics.color")}
                    className="no-press flex-shrink-0 rounded"
                    style={{ width: coarse ? 26 : 14, height: coarse ? 26 : 14, background: ep.color, border: "1px solid rgba(15,23,42,0.15)", cursor: editable ? "pointer" : "default" }}
                  />
                  <EpicName
                    name={ep.name}
                    disabled={!editable}
                    // Only for one just created: `isNew` is false the moment it
                    // is named, recoloured or given a task, so an epic being
                    // re-selected later never grabs the caret.
                    autoFocus={selected && isNew}
                    onCommit={(name) => void patchEpic(ep.id, { name })}
                  />
                  {isNew && (
                    <Icon name="info" size={12} title={t("epics.new")} style={{ color: "#D85A28", flexShrink: 0 }} />
                  )}
                  <span className="mono flex-shrink-0 text-xs" style={{ color: "#64748B" }}>
                    {t(ep.count === 1 ? "epics.tasksOne" : "epics.tasksOther", { n: ep.count })}
                  </span>
                  {/* Always visible, never hover-revealed: on a touch device a
                      hover-only control is unreachable (see the hover-effects
                      skill, and PulseCard's menu for the same decision). */}
                  {canAddTask && (
                    <button
                      onClick={() => onAddTaskToEpic!(ep.id)}
                      title={t("epics.addTask")}
                      aria-label={t("epics.addTask")}
                      className="no-press hoverable flex flex-shrink-0 items-center rounded"
                      style={{ color: "#94A3B8", ...tap }}
                    >
                      <Icon name="add" size={14} />
                    </button>
                  )}
                  <button
                    onClick={() => toggleFilter(ep.id)}
                    title={filtered ? t("epics.filterOff") : t("epics.filterOn")}
                    aria-label={filtered ? t("epics.filterOff") : t("epics.filterOn")}
                    aria-pressed={filtered}
                    className="no-press flex flex-shrink-0 items-center"
                    style={{ color: filtered ? "#D85A28" : "#94A3B8", ...tap }}
                  >
                    <Icon name="filter_alt" size={14} />
                  </button>
                  {canEdit && (
                    <button
                      onClick={async (e) => {
                        if (await confirmAt(e, { message: t("epics.deleteConfirm", { name: ep.name || DEFAULT_EPIC_NAME }), detail: t("epics.deleteDetail") })) {
                          void removeEpic(ep.id);
                        }
                      }}
                      title={t("canvas.deleteEpic")}
                      aria-label={t("canvas.deleteEpic")}
                      className="no-press flex flex-shrink-0 items-center"
                      style={{ color: "#94A3B8", ...tap }}
                    >
                      <Icon name="delete" size={14} />
                    </button>
                  )}
                </div>

                {/* CY3. The select changes the epic's own cycle at once — that
                    is the field being edited, and it governs tasks created
                    here from now on. Existing tasks are the separate question
                    below, and it defaults to leaving them alone. */}
                {editable && cycles.length > 1 && (
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <Icon name="conversion_path" size={12} style={{ color: "#94A3B8", flexShrink: 0 }} />
                    <select
                      value={ep.cycleId ?? defaultCycleId}
                      onChange={(e) => changeEpicCycle(ep.id, e.target.value)}
                      className="mono min-w-0 flex-1 rounded border px-1 py-0.5 text-[10px]"
                      style={{ borderColor: "#E2DFD9", background: "#FFFFFF", color: "#475569", ...(coarse ? { fontSize: 16, padding: "6px 4px" } : null) }}
                    >
                      {cycles.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Ownership-Spec §5 — on the selected epic only, so the list
                    stays one line per epic. Editors/owners set it; a Scoped
                    Editor sees it but cannot change it (OW5). */}
                {selected && stored && (
                  <div className="mt-2 flex flex-col gap-1.5" onPointerDown={(e) => e.stopPropagation()}>
                    <label className="flex items-center gap-1.5">
                      <span className="mono w-16 flex-shrink-0 text-[10px]" style={{ color: "#64748B" }}>{t("owners.owner")}</span>
                      <select
                        value={stored.owner ?? ""}
                        disabled={!canEdit}
                        onChange={(e) => void patchEpic(ep.id, { owner: e.target.value || null })}
                        className="min-w-0 flex-1 rounded border px-1 py-0.5 text-xs"
                        style={{ borderColor: stored.owner ? "#F5A524" : "#E2DFD9", background: canEdit ? "#FFFFFF" : "#F8FAFC", color: "#334155", ...(coarse ? { fontSize: 16, padding: "6px 4px" } : null) }}
                      >
                        <option value="">{t("common.none")}</option>
                        {resources.map((r) => (
                          <option key={r.id} value={r.id}>{r.name}</option>
                        ))}
                      </select>
                    </label>
                    <div>
                      <span className="mono text-[10px]" style={{ color: "#64748B" }}>{t("owners.coOwners")}</span>
                      <CoOwnersField
                        resources={resources}
                        value={stored.coOwners}
                        disabled={!canEdit}
                        onChange={(next) => void patchEpic(ep.id, { coOwners: next })}
                      />
                    </div>
                  </div>
                )}

                {applyFor?.epicId === ep.id && (() => {
                  const impact = epicCycleApply(ep.id, applyFor.cycle, features, defaultCycleId, DONE_STATUS_ID);
                  return (
                    <div className="mt-1.5 rounded border px-2 py-1.5" style={{ borderColor: "#E9B949", background: "#FFFBEB" }}>
                      <div className="text-[10px]" style={{ color: "#8A6100" }}>
                        {t("cycle.applyToTasks", { n: impact.moving.length, cycle: applyFor.cycle.name })}
                        {impact.done.length > 0 && ` ${t("cycle.applyDoneExcluded", { n: impact.done.length })}`}
                        {impact.orphaning.length > 0 && ` ${t("cycle.applyOrphans", { n: impact.orphaning.length })}`}
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <button onClick={() => void applyToExisting()}
                          className="hoverable no-press rounded border px-1.5 py-0.5 text-[10px] font-semibold"
                          style={{ borderColor: "#E9B949", color: "#8A6100" }}>
                          {t("cycle.applyYes")}
                        </button>
                        {/* The default. Dismissing changes nothing — the epic's
                            own cycle is already saved. */}
                        <button onClick={() => setApplyFor(null)} className="no-press text-[10px]" style={{ color: "#64748B" }}>
                          {t("cycle.applyNo")}
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {paletteFor === ep.id && editable && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {EPIC_PALETTE.map((c) => (
                      <button
                        key={c}
                        onClick={() => {
                          void patchEpic(ep.id, { color: c });
                          setPaletteFor(null);
                        }}
                        title={c}
                        aria-label={c}
                        className="no-press rounded"
                        style={{
                          width: coarse ? 32 : 18,
                          height: coarse ? 32 : 18,
                          background: c,
                          border: c === ep.color ? "2px solid #1F2330" : "1px solid rgba(15,23,42,0.15)",
                        }}
                      />
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
