import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { GraphConfig } from "@/types";
import type { Density } from "@/domain/constants";
import { clamp } from "@/domain/constants";
import { toDateInputValue, dayIndexFromDateInputValue } from "@/domain/dateUtils";
import { useDebouncedText } from "@/hooks/useDebouncedText";
import { useT } from "@/i18n";
import { MultiSelectFilter, type Option } from "@/components/shared/MultiSelectFilter";
import { SharePulseButton } from "@/components/shared/SharePulseButton";
import { Icon } from "@/components/shared/Icon";
import { BeatsLockup } from "@/components/shared/Logo";
import { ConnectionStatus } from "@/components/shared/ConnectionStatus";
import { CycleEditorDialog } from "@/components/shared/CycleEditorDialog";

/** The top row's square icon buttons — help, settings, comments, and the bell
 * (passed `size={ICON_BTN}` by PulsePage) — one size so the cluster lines up. */
export const ICON_BTN = 26;
const iconBtn: React.CSSProperties = { width: ICON_BTN, height: ICON_BTN, flexShrink: 0 };

interface ToolbarProps {
  pulseName: string;
  /** Enables the connection indicator's Firestore reachability probe. */
  uid?: string | null;
  onRenamePulse: (name: string) => void;
  onInvite: () => void;
  commentsOpen: boolean;
  onToggleComments: () => void;
  presence?: ReactNode;
  notifications?: ReactNode;
  viewMode: "canvas" | "board";
  setViewMode: (m: "canvas" | "board") => void;
  viewZoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  timeScale: number; // 1 = 100%
  onTimeScaleIn: () => void; // wider
  onTimeScaleOut: () => void; // narrower
  onTimeScaleReset: () => void;
  density: Density;
  setDensity: (d: Density) => void;
  onResetView: () => void;
  onFitRoadmap: () => void;
  referenceDay: number;
  onGoToday: () => void;
  onReferenceDayChange: (day: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  featureQuery: string;
  setFeatureQuery: (v: string) => void;
  featureStatusFilter: Set<string>;
  setFeatureStatusFilter: (v: Set<string>) => void;
  epicFilter: Set<string>;
  setEpicFilter: (v: Set<string>) => void;
  /**
   * The cycle filter (CY13/CY15), here for the clear-all button alone.
   *
   * Its dropdown is gone — cycle now lives inside the status filter as a
   * heading, so selecting a cycle means selecting its stages. But the board's
   * chips still set this, and a "clear filters" control that leaves one
   * standing is worse than not having one: the board would keep filtering with
   * nothing on screen admitting to it.
   */
  cycleFilter: Set<string>;
  setCycleFilter: (v: Set<string>) => void;
  compactFilter: boolean;
  onToggleCompactFilter: () => void;
  myPulse: boolean;
  onToggleMyPulse: () => void;
  canMyPulse: boolean;
  epicOptions: Option[];
  statusOptions: Option[];
  showDelays: boolean;
  setShowDelays: (v: boolean) => void;
  epicsShrunk: boolean;
  onToggleShrinkEpics: () => void;
  onCompact: () => void;
  onAddEpic: () => void;
  onAddTask: () => void;
  graph: GraphConfig;
  onSetGraphConfig: (stepPx: number, workPerStep: number) => void;
  canEdit: boolean;
  roleLabel: string;
  /** Shared archive state — shows a chip beside the role, so the freeze stays
   * visible after the banner scrolls away (Hide-and-Archive-Spec §5.2). */
  archived?: boolean;
  /** Help is available to EVERY role — the button therefore sits outside the
   * canEdit block below, or viewers (who need it most) never see it. */
  helpOpen: boolean;
  onToggleHelp: () => void;
}

export function Toolbar({
  pulseName,
  uid,
  onRenamePulse,
  onInvite,
  commentsOpen,
  onToggleComments,
  presence,
  notifications,
  viewMode,
  setViewMode,
  viewZoom,
  onZoomIn,
  onZoomOut,
  timeScale,
  onTimeScaleIn,
  onTimeScaleOut,
  onTimeScaleReset,
  density,
  setDensity,
  onResetView,
  onFitRoadmap,
  referenceDay,
  onGoToday,
  onReferenceDayChange,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  featureQuery,
  setFeatureQuery,
  featureStatusFilter,
  setFeatureStatusFilter,
  epicFilter,
  setEpicFilter,
  cycleFilter,
  setCycleFilter,
  compactFilter,
  onToggleCompactFilter,
  myPulse,
  onToggleMyPulse,
  canMyPulse,
  epicOptions,
  statusOptions,
  showDelays,
  setShowDelays,
  epicsShrunk,
  onToggleShrinkEpics,
  onCompact,
  onAddEpic,
  onAddTask,
  graph,
  onSetGraphConfig,
  canEdit,
  roleLabel,
  archived,
  helpOpen,
  onToggleHelp,
}: ToolbarProps) {
  const t = useT();
  const [editCycles, setEditCycles] = useState(false);
  const [name, onNameChange] = useDebouncedText(pulseName, onRenamePulse, 600);
  const densityLabel: Record<Density, string> = {
    day: t("toolbar.densityDay"),
    week: t("toolbar.densityWeek"),
    month: t("toolbar.densityMonth"),
  };

  return (
    <div className="flex flex-col flex-shrink-0 border-b" style={{ background: "#123359", borderColor: "#24406B" }}>
      {/* Wraps, like the row below it. It used to be a fixed-height no-wrap
          row, which meant its contents simply ran off the right of the screen
          once they no longer fitted — taking the view switch, help and effort
          scale with them, with no scrollbar to reach them by. Measured at
          64px over at 768px in English and 431px over in German with a long
          Pulse name (`npm run test:layout`).
          `minHeight` rather than `height`: a fixed height on a wrapping row
          clips the second line instead of growing. */}
      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4"
        style={{ minHeight: 34, paddingTop: 4, paddingBottom: 4, borderBottom: "1px solid #24406B" }}
      >
        <Link to="/" className="flex items-center gap-2" title={t("toolbar.backToDashboard")}>
          <BeatsLockup variant="dark" size={15} word="Beat" />
        </Link>
        <div className="flex min-w-0 items-center gap-1" style={{ borderLeft: "1px solid #24406B", paddingLeft: 12 }}>
          <span className="font-display" style={{ color: "#EE7240", fontSize: 14, fontWeight: 500 }}>›</span>
          {/* The width tracks the name so the field looks like a heading rather
              than an input, but it is CAPPED: uncapped, a long name pushed the
              rest of the row off the screen, and there is no length limit on a
              Pulse name. `minWidth` stays small enough that the field can give
              ground before the row has to wrap. */}
          <input
            value={name}
            disabled={!canEdit}
            onChange={(e) => onNameChange(e.target.value)}
            placeholder={t("toolbar.namePlaceholder")}
            title={name || t("toolbar.nameTitle")}
            className="font-display bg-transparent"
            style={{ color: "#F7F6F2", fontSize: 14, fontWeight: 500, letterSpacing: "-0.01em", outline: "none", border: "none", width: Math.max(140, (name.length || 14) * 8.5), minWidth: 0, maxWidth: 260 }}
          />
        </div>
        <span className="mono px-2 py-0.5 rounded" style={{ fontSize: 9, background: "#1B3A63", color: "#94A3B8", textTransform: "uppercase" }}>{roleLabel}</span>
        {archived && (
          <span className="mono flex items-center gap-1 px-2 py-0.5 rounded" style={{ fontSize: 9, background: "#2A3F5F", color: "#CBD5E1", textTransform: "uppercase" }} title={t("pulse.archivedChip")}>
            <Icon name="archive" size={11} /> {t("pulse.archivedChip")}
          </span>
        )}
        <SharePulseButton name={pulseName} dark />
        {canEdit && (
          <button
            onClick={onInvite}
            className="flex items-center gap-1 px-2 py-0.5 rounded transition-colors hover:brightness-125"
            style={{ fontSize: 10, fontWeight: 600, background: "#1B3A63", color: "#EE7240", border: "1px solid #24406B" }}
            title={t("toolbar.inviteTitle")}
          >
            <Icon name="add" size={12} /> {t("toolbar.invite")}
          </button>
        )}
        {/* Its own button, not a suggestion to re-pick today in the input
            beside it: a date input fires no change event when you choose the
            value it already holds, so that route silently did nothing in the
            one case you'd reach for it — scrolled away, marker still on today.
            Canvas-only, because on the board the canvas is unmounted and there
            is no viewport to move — a button that quietly does nothing is the
            thing being fixed here. */}
        {viewMode === "canvas" && (
        <button
          onClick={onGoToday}
          className="flex items-center rounded p-1.5 hover:brightness-125"
          style={{ background: "#1B3A63", border: "1px solid #24406B" }}
          title={t("toolbar.todayTitle")}
          aria-label={t("toolbar.todayTitle")}
        >
          <Icon name="today" size={14} style={{ color: "#EE7240" }} />
        </button>
        )}
        {/* No onClick here, deliberately. Centring the canvas when this field is
            merely opened means the view jumps before the reader has picked
            anything, which is worse than the problem it was reaching for — the
            native picker's own Today button doing nothing when the marker is
            already on today. That is not interceptable: it writes a value the
            input already holds, and no DOM event fires for an unchanged value.
            The `today` button beside this field is the reliable route. */}
        <input
          type="date"
          value={toDateInputValue(referenceDay)}
          onChange={(e) => {
            const d = dayIndexFromDateInputValue(e.target.value);
            if (Number.isFinite(d)) onReferenceDayChange(d);
          }}
          title={t("toolbar.markerDate")}
          className="mono rounded px-2 py-0.5"
          style={{ colorScheme: "dark", fontSize: 10, background: "#1B3A63", color: "#EE7240", border: "1px solid #24406B", outline: "none" }}
        />
        <div className="flex rounded overflow-hidden" style={{ background: "#1B3A63" }} title={t("toolbar.switchView")}>
          {(["canvas", "board"] as const).map((m) => (
            <button key={m} onClick={() => setViewMode(m)} className="px-2.5 py-1 text-xs capitalize" style={{ background: viewMode === m ? "#EE7240" : "transparent", color: viewMode === m ? "#0A1428" : "#EE7240", fontWeight: 600 }}>
              {m === "canvas" ? t("toolbar.viewCanvas") : t("toolbar.viewBoard")}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        {/* The right-hand cluster, read right to left: bell, comments,
            settings, help, connection, then whoever else is here. Presence is
            last so it is the one that grows — each new viewer adds a badge on
            its left edge, and nothing to its right moves. */}
        <div className="flex items-center gap-2" style={{ flexShrink: 0 }}>
          {presence}
          {/* Status, not a control — so it sits ahead of the buttons, and
              stays the same size in both states. */}
          <ConnectionStatus uid={uid} />
          <button
            onClick={onToggleHelp}
            title={t("help.open")}
            aria-label={t("help.open")}
            aria-expanded={helpOpen}
            className="flex items-center justify-center rounded"
            style={{ ...iconBtn, background: helpOpen ? "#EE7240" : "#1B3A63", color: helpOpen ? "#0A1428" : "#EE7240", border: "1px solid " + (helpOpen ? "#EE7240" : "#24406B") }}
          >
            <Icon name="help" size={15} />
          </button>
          {/* One gear for the Beat-wide settings — cycles (CY9: they govern
              every view, so they live here rather than in the board header)
              and the effort scale. Both are editor-only, so the gear is too:
              a menu of nothing would be a dead button for viewers. */}
          {canEdit && (
            <SettingsMenu
              onEditCycles={() => setEditCycles(true)}
              graph={graph}
              onSetGraphConfig={onSetGraphConfig}
            />
          )}
          {editCycles && <CycleEditorDialog onClose={() => setEditCycles(false)} />}
          <button
            onClick={onToggleComments}
            title={t("toolbar.comments")}
            aria-label={t("toolbar.comments")}
            aria-expanded={commentsOpen}
            className="flex items-center justify-center rounded"
            style={{ ...iconBtn, background: commentsOpen ? "#EE7240" : "#1B3A63", color: commentsOpen ? "#0A1428" : "#EE7240", border: "1px solid " + (commentsOpen ? "#EE7240" : "#24406B") }}
          >
            <Icon name="forum" size={15} />
          </button>
          {notifications}
        </div>
      </div>

      <div className="flex items-center gap-2 px-4" style={{ minHeight: 44, paddingTop: 5, paddingBottom: 5 }}>
        <div className="flex flex-wrap items-center gap-1.5 flex-1" style={{ minWidth: 0 }}>
        {canEdit && viewMode === "canvas" && (
          <div className="flex items-center gap-1.5" style={{ borderRight: "1px solid #24406B", paddingRight: 6, marginRight: 2 }}>
            <button onClick={onAddEpic} className="flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold" style={{ background: "#1B3A63", color: "#EE7240", border: "1px solid #24406B" }}>
              <Icon name="view_agenda" size={14} /> {t("toolbar.addEpic")}
            </button>
            {/* #0A1428 like every other orange-filled button in this toolbar
                (view switch, help, effort scale, compact filter) — this was the
                only one on near-white, which also read at ~2.9:1 against the
                orange versus ~7:1 for the ink. */}
            <button onClick={onAddTask} className="flex items-center gap-1 px-3 py-1.5 rounded text-xs font-semibold" style={{ background: "#EE7240", color: "#0A1428" }}>
              {t("toolbar.addTask")}
            </button>
          </div>
        )}

        {/* My to do — only tasks involving my linked account. */}
        <button
          onClick={onToggleMyPulse}
          disabled={!canMyPulse}
          title={canMyPulse ? t("toolbar.myTodoOn") : t("toolbar.myTodoOff")}
          className="flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold"
          style={{ background: myPulse ? "#EE7240" : "#1B3A63", color: myPulse ? "#0A1428" : "#EE7240", border: "1px solid " + (myPulse ? "#EE7240" : "#24406B"), opacity: canMyPulse ? 1 : 0.45, cursor: canMyPulse ? "pointer" : "not-allowed" }}
        >
          <Icon name="person" size={13} /> {t("toolbar.myTodo")}
        </button>
        {viewMode === "canvas" && (
          <>
        <div className="flex items-center gap-1 rounded px-1" style={{ background: "#1B3A63" }} title={t("toolbar.zoomTitle")}>
          <button onClick={onZoomOut} className="p-1.5 rounded"><Icon name="zoom_out" size={16} style={{ color: "#EE7240" }} /></button>
          <span className="mono text-xs w-9 text-center" style={{ color: "#EE7240" }}>{Math.round(viewZoom * 100)}%</span>
          <button onClick={onZoomIn} className="p-1.5 rounded"><Icon name="zoom_in" size={16} style={{ color: "#EE7240" }} /></button>
          <button onClick={onFitRoadmap} className="px-1.5 py-1 rounded mono text-xs" style={{ color: "#EE7240" }} title={t("toolbar.fitTitle")}>{t("toolbar.fit")}</button>
        </div>

        <div className="flex rounded overflow-hidden ml-1" style={{ background: "#1B3A63" }}>
          {(["day", "week", "month"] as Density[]).map((d) => (
            <button key={d} onClick={() => setDensity(d)} className="px-2.5 py-1.5 text-xs capitalize" style={{ background: density === d ? "#EE7240" : "transparent", color: density === d ? "#0A1428" : "#EE7240", fontWeight: 600 }}>
              {densityLabel[d]}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1 rounded px-1 ml-1" style={{ background: "#1B3A63" }} title={t("toolbar.timeScaleTitle")}>
          <button onClick={onTimeScaleOut} className="p-1.5 rounded" title={t("toolbar.timeScaleOut")} aria-label={t("toolbar.timeScaleOut")}><Icon name="remove" size={16} style={{ color: "#EE7240" }} /></button>
          <button onClick={onTimeScaleReset} className="flex items-center gap-1 p-1.5 rounded" title={t("toolbar.timeScaleReset")} aria-label={t("toolbar.timeScaleReset")}>
            <Icon name="arrow_range" size={16} style={{ color: "#EE7240" }} />
            <span className="mono text-xs w-9 text-center" style={{ color: "#EE7240" }}>{Math.round(timeScale * 100)}%</span>
          </button>
          <button onClick={onTimeScaleIn} className="p-1.5 rounded" title={t("toolbar.timeScaleIn")} aria-label={t("toolbar.timeScaleIn")}><Icon name="add" size={16} style={{ color: "#EE7240" }} /></button>
        </div>
        <button onClick={onResetView} className="p-1.5 rounded ml-1" style={{ background: "#1B3A63" }} title={t("toolbar.resetView")}><Icon name="refresh" size={16} style={{ color: "#EE7240" }} /></button>
          </>
        )}

        {canEdit && (
          <div className="flex items-center gap-1 rounded px-1 ml-1" style={{ background: "#1B3A63" }} title={t("toolbar.undoRedo")}>
            <button onClick={onUndo} disabled={!canUndo} className="p-1.5 rounded" title={t("toolbar.undo")} style={{ opacity: canUndo ? 1 : 0.5, cursor: canUndo ? "pointer" : "default" }}><Icon name="undo" size={16} style={{ color: "#EE7240" }} /></button>
            <button onClick={onRedo} disabled={!canRedo} className="p-1.5 rounded" title={t("toolbar.redo")} style={{ opacity: canRedo ? 1 : 0.5, cursor: canRedo ? "pointer" : "default" }}><Icon name="redo" size={16} style={{ color: "#EE7240" }} /></button>
          </div>
        )}

        <div className="flex items-center gap-1.5 ml-1">
          <div className="flex items-center gap-1 rounded px-1.5" style={{ background: "#F4F7FB", border: "1px solid #24406B" }}>
            <Icon name="search" size={13} style={{ color: "#64748B" }} />
            <input value={featureQuery} onChange={(e) => setFeatureQuery(e.target.value)} placeholder={t("toolbar.filterFeatures")} className="bg-transparent text-xs py-1.5" style={{ color: "#1F2330", outline: "none", width: 90 }} />
            {featureQuery && (
              <button onClick={() => setFeatureQuery("")} title={t("toolbar.clearTaskFilter")} aria-label={t("toolbar.clearTaskFilter")} className="no-press" style={{ color: "#64748B", display: "flex" }}>
                <Icon name="close" size={13} />
              </button>
            )}
          </div>
          <MultiSelectFilter
            label={t("toolbar.statuses")}
            dark
            options={statusOptions}
            selected={featureStatusFilter}
            onChange={setFeatureStatusFilter}
          />
          <MultiSelectFilter
            label={t("toolbar.epics")}
            searchable
            dark
            options={epicOptions}
            selected={epicFilter}
            onChange={setEpicFilter}
          />
          {/* The cycle filter joins this condition AND the handler. A filter
              the clear button neither reveals itself for nor clears is one the
              user cannot get out of from here. */}
          {(featureQuery || featureStatusFilter.size > 0 || epicFilter.size > 0 || cycleFilter.size > 0) && (
            <button
              onClick={() => {
                setFeatureQuery("");
                setFeatureStatusFilter(new Set());
                setEpicFilter(new Set());
                setCycleFilter(new Set());
              }}
              title={t("toolbar.clearFeatureFilter")}
            >
              <Icon name="close" size={13} style={{ color: "#94A3B8" }} />
            </button>
          )}
        </div>
        {viewMode === "canvas" && (
          <>
            <button onClick={onToggleCompactFilter} title={t("toolbar.compactFilterTitle")} className="flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold" style={{ background: compactFilter ? "#EE7240" : "#1B3A63", color: compactFilter ? "#0A1428" : "#EE7240", border: "1px solid " + (compactFilter ? "#EE7240" : "#24406B") }}>
              <Icon name={compactFilter ? "collapse_all" : "expand_all"} size={13} /> {t("toolbar.compactFilter")}
            </button>
            <button onClick={() => setShowDelays(!showDelays)} title={t("toolbar.delaysTitle")} className="flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold" style={{ background: showDelays ? "#3A0E12" : "#1B3A63", color: showDelays ? "#FCA5A5" : "#EE7240", border: showDelays ? "1px solid #E5484D" : "1px solid #24406B" }}>
              <Icon name="timeline" size={13} /> {showDelays ? t("toolbar.delaysOn") : t("toolbar.delays")}
            </button>
            <button onClick={onToggleShrinkEpics} title={t("toolbar.shrinkTitle")} className="flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold" style={{ background: epicsShrunk ? "#123359" : "#1B3A63", color: "#EE7240", border: epicsShrunk ? "1px solid #EE7240" : "1px solid #24406B" }}>
              <Icon name="compress" size={13} /> {epicsShrunk ? t("toolbar.unshrink") : t("toolbar.shrinkEpics")}
            </button>
            {canEdit && (
              <button onClick={onCompact} title={t("toolbar.layoutTitle")} className="flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold" style={{ background: "#1B3A63", color: "#EE7240", border: "1px solid #24406B" }}>
                <Icon name="auto_awesome_mosaic" size={13} /> {t("toolbar.layout")}
              </button>
            )}
          </>
        )}
        </div>

      </div>
    </div>
  );
}

/**
 * The settings gear: a menu of the Beat-wide settings. Cycles opens its dialog;
 * Effort scale is a submenu, unfolding its two fields in place, since they are
 * small enough not to need a dialog of their own.
 */
function SettingsMenu({ onEditCycles, graph, onSetGraphConfig }: {
  onEditCycles: () => void;
  graph: GraphConfig;
  onSetGraphConfig: (stepPx: number, workPerStep: number) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [effortOpen, setEffortOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = () => {
    setOpen((v) => !v);
    setEffortOpen(false);
  };

  return (
    <div ref={ref} className="relative" style={{ flexShrink: 0 }}>
      <button
        onClick={toggle}
        title={t("toolbar.settings")}
        aria-label={t("toolbar.settings")}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center justify-center rounded"
        style={{ ...iconBtn, background: open ? "#EE7240" : "#1B3A63", color: open ? "#0A1428" : "#EE7240", border: "1px solid " + (open ? "#EE7240" : "#24406B") }}
      >
        <Icon name="settings" size={15} />
      </button>
      {open && (
        <div role="menu" className="absolute z-50 mt-1 rounded-lg py-1" style={{ top: "100%", right: 0, width: 240, background: "#FFFFFF", border: "1px solid #E2DFD9", boxShadow: "0 8px 24px rgba(0,0,0,0.12)" }}>
          <button
            role="menuitem"
            onClick={() => { setOpen(false); onEditCycles(); }}
            title={t("cycle.manageTitle")}
            className="hoverable--row flex w-full items-center gap-2 px-3 text-left text-xs font-semibold"
            style={{ minHeight: 34, color: "#1F2330" }}
          >
            <Icon name="conversion_path" size={15} style={{ color: "#EE7240" }} /> {t("cycle.title")}
          </button>
          <button
            role="menuitem"
            onClick={() => setEffortOpen((v) => !v)}
            title={t("toolbar.effortScaleTitle")}
            aria-expanded={effortOpen}
            className="hoverable--row flex w-full items-center gap-2 px-3 text-left text-xs font-semibold"
            style={{ minHeight: 34, color: "#1F2330" }}
          >
            <Icon name="height" size={15} style={{ color: "#EE7240" }} />
            <span className="flex-1">{t("toolbar.effortScale")}</span>
            <Icon name={effortOpen ? "keyboard_arrow_up" : "keyboard_arrow_down"} size={15} style={{ color: "#94A3B8" }} />
          </button>
          {effortOpen && (
            <div className="px-3 pt-1 pb-2" style={{ borderTop: "1px solid #F1F5F9" }}>
              <label className="block mb-2 mt-1">
                <span className="mono" style={{ fontSize: 10, color: "#64748B" }}>{t("toolbar.pixelsPerStep")}</span>
                <input
                  type="number"
                  min="6"
                  max="60"
                  step="1"
                  value={graph.stepPx}
                  onChange={(e) => onSetGraphConfig(clamp(parseInt(e.target.value || "16", 10), 6, 60), graph.workPerStep)}
                  className="w-full text-sm border rounded px-2 py-1 mt-0.5"
                  style={{ borderColor: "#E2DFD9", color: "#1F2330" }}
                />
              </label>
              <label className="block">
                <span className="mono" style={{ fontSize: 10, color: "#64748B" }}>{t("toolbar.workUnitsPerStep")}</span>
                <input
                  type="number"
                  min="1"
                  max="40"
                  step="1"
                  value={graph.workPerStep}
                  onChange={(e) => onSetGraphConfig(graph.stepPx, clamp(parseInt(e.target.value || "1", 10), 1, 40))}
                  className="w-full text-sm border rounded px-2 py-1 mt-0.5"
                  style={{ borderColor: "#E2DFD9", color: "#1F2330" }}
                />
              </label>
              <div className="mono mt-2" style={{ fontSize: 9, color: "#94A3B8" }}>
                {t(graph.workPerStep > 1 ? "toolbar.effortScaleNoteOther" : "toolbar.effortScaleNoteOne", { px: graph.stepPx, n: graph.workPerStep })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
