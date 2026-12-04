import { useMemo, useState } from "react";
import { Icon } from "@/components/shared/Icon";
import type { Epic, Feature, Resource } from "@/types";
import { usePulseStore, graphConfigOf } from "@/stores/pulseStore";
import { buildBoard } from "@/domain/kanban";
import { allStatusesOf, statusesForTask, statusMetaOf, hexA } from "@/domain/constants";
import { translateStatuses } from "@/domain/seedLabels";
import { dateForDay, taskActiveInPeriod, type DatePeriod } from "@/domain/dateUtils";
import { staffingColor } from "@/domain/graphEffort";
import { DatePeriodFilter } from "@/components/shared/DatePeriodFilter";
import { ResourceBadge } from "@/components/shared/ResourceBadge";
import { useT } from "@/i18n";

interface MobileBoardProps {
  features: Feature[];
  epics: Epic[];
  resources: Resource[];
  canEdit: boolean;
  onSelect: (id: string) => void;
  myResourceIds?: string[] | null;
  /** Epic filter from the Epics tab; null/empty = all epics. */
  epicIds?: Set<string> | null;
}

const fmt = (day: number) => dateForDay(day).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function MobileBoard({ features, epics, resources, canEdit, onSelect, myResourceIds, epicIds }: MobileBoardProps) {
  const t = useT();
  const pulse = usePulseStore((s) => s.pulse);
  const setFeatureStatus = usePulseStore((s) => s.setFeatureStatus);
  const graph = graphConfigOf(pulse);
  // Every cycle's stages, not just the default's. `buildBoard` keeps only the
  // features whose status appears in the list it is given, so with the Beat's
  // list a task in any other cycle landed in NO column — gone from the mobile
  // board entirely, with no empty state to say so. CY7's rule is that work is
  // shown awkwardly rather than hidden.
  const statuses = translateStatuses(allStatusesOf(pulse), t);
  const byId = useMemo(() => Object.fromEntries(resources.map((r) => [r.id, r])), [resources]);

  const [query, setQuery] = useState("");
  const [datePeriod, setDatePeriod] = useState<DatePeriod>("all");
  const q = query.trim().toLowerCase();
  // Match on task title, its epic's name, and any assigned resource's name or
  // initials — same handles as the list view's search — plus the date period.
  const filtered = useMemo(
    () =>
      features.filter((f) => {
        if (!taskActiveInPeriod(f, datePeriod)) return false;
        if (epicIds && !(f.epicId && epicIds.has(f.epicId))) return false;
        if (myResourceIds && !((f.resources || []).some((r) => myResourceIds.includes(r)) || (f.children || []).some((c) => (c.resources || []).some((r) => myResourceIds.includes(r))))) return false;
        if (!q) return true;
        if ((f.title || "").toLowerCase().includes(q)) return true;
        const ep = epics.find((e) => e.id === f.epicId);
        if (ep && ep.name.toLowerCase().includes(q)) return true;
        return (f.resources || []).some((rid) => {
          const r = byId[rid];
          return r && (r.name.toLowerCase().includes(q) || r.initials.toLowerCase().includes(q));
        });
      }),
    [features, epics, byId, q, datePeriod, myResourceIds, epicIds],
  );

  const narrowed = !!q || datePeriod !== "all" || !!myResourceIds || !!epicIds;
  const columns = useMemo(() => buildBoard(filtered, epics, statuses, !narrowed), [filtered, epics, statuses, narrowed]);
  const [active, setActive] = useState<string | null>(null);
  const col = columns.find((c) => c.status === active) ?? columns[0];

  if (columns.length === 0) return null;

  return (
    <div>
      <div className="sticky top-0 z-10" style={{ background: "#F7F6F2", borderBottom: "1px solid #E2DFD9" }}>
        {/* Search */}
        <div className="px-3 pt-3 pb-2">
          <div className="relative">
            <Icon name="search" size={16} style={{ position: "absolute", left: 11, top: "50%", transform: "translateY(-50%)", color: "#94A3B8", pointerEvents: "none" }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("mobile.searchPlaceholder")}
              className="w-full rounded-lg border text-sm"
              style={{ borderColor: "#E2DFD9", background: "#FFFFFF", color: "#1F2330", padding: "9px 34px 9px 34px", outline: "none" }}
            />
            {query && (
              <button onClick={() => setQuery("")} aria-label={t("dashboard.clearSearch")} className="no-press" style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", width: 24, height: 24, display: "flex", alignItems: "center", justifyContent: "center", color: "#94A3B8", fontSize: 16, lineHeight: 1 }}>
                <Icon name="close" size={16} />
              </button>
            )}
          </div>
        </div>
        {/* Date-period filter — tasks active in the period. */}
        <div className="px-3 pb-2">
          <DatePeriodFilter value={datePeriod} onChange={setDatePeriod} />
        </div>
        {/* Status picker — one column at a time. */}
        <div className="flex gap-1.5 overflow-x-auto px-3 pb-2">
          {columns.map((c) => {
          const meta = statusMetaOf(c.status, statuses);
          const on = c.status === col.status;
          return (
            <button
              key={c.status}
              onClick={() => setActive(c.status)}
              className="flex items-center gap-1.5 rounded-full px-3 py-1.5 flex-shrink-0"
              style={{ background: on ? meta.border : "#FFFFFF", border: `1px solid ${on ? meta.border : "#E2DFD9"}` }}
            >
              {!on && <span style={{ width: 8, height: 8, borderRadius: "50%", background: meta.border }} />}
              <span className="text-xs font-semibold" style={{ color: on ? "#FFFFFF" : "#334155" }}>{meta.label}</span>
              <span className="mono text-xs" style={{ color: on ? "rgba(255,255,255,0.8)" : "#94A3B8" }}>{c.count}</span>
            </button>
          );
        })}
        </div>
      </div>

      <div className="flex flex-col gap-4 p-3">
        {col.groups.length === 0 && <div className="p-8 text-center text-sm" style={{ color: "#94A3B8" }}>{t("mobile.noTasksInStatus", { status: statusMetaOf(col.status, statuses).label })}</div>}
        {col.groups.map((g) => (
          <div key={g.epicId ?? "none"}>
            <div className="flex items-center gap-1.5 mb-1.5 rounded" style={{ background: hexA(g.color || "#94A3B8", 0.16), borderLeft: `3px solid ${g.color || "#94A3B8"}`, padding: "3px 8px" }}>
              <span className="mono text-xs uppercase tracking-wide truncate" style={{ color: "#334155", fontWeight: 600 }}>{g.name}</span>
              <span className="mono text-xs" style={{ color: "#64748B", marginLeft: "auto" }}>{g.tasks.length}</span>
            </div>
            <div className="flex flex-col gap-1.5">
              {g.tasks.map((f) => {
                const done = f.status === "done";
                const subs = f.children || [];
                const subDone = subs.filter((c) => c.status === "done").length;
                return (
                  <div key={f.id} className="w-full rounded-xl border" style={{ borderColor: "#E2DFD9", background: "#FFFFFF" }}>
                    <button onClick={() => onSelect(f.id)} className="w-full text-left px-3 py-2.5 active:brightness-95">
                      <div className="flex items-center gap-2">
                        <span style={{ width: 9, height: 9, borderRadius: "50%", background: staffingColor(f, graph), flexShrink: 0 }} />
                        <span className="text-sm font-medium flex-1 truncate" style={{ color: "#1F2330", textDecoration: done ? "line-through" : "none" }}>{f.title || t("common.untitledTask")}</span>
                        {f.plannedX != null && <Icon name="keep" size={12} />}
                        {done && <Icon name="lock" size={13} />}
                      </div>
                      <div className="flex items-center gap-2 mt-1.5">
                        <span className="mono" style={{ fontSize: 10, color: "#64748B" }}>{fmt(f.x)} → {fmt(f.x + f.duration)}</span>
                        {subs.length > 0 && <span className="mono" style={{ fontSize: 10, color: "#94A3B8" }}>☑ {subDone}/{subs.length}</span>}
                        <div className="flex items-center gap-0.5" style={{ marginLeft: "auto" }}>
                          {(f.resources || []).slice(0, 4).map((rid) => {
                            const r = byId[rid];
                            return r ? (
                              <ResourceBadge key={rid} resourceId={rid} size={18} title={r.name} />
                            ) : null;
                          })}
                        </div>
                      </div>
                    </button>
                    {canEdit && (
                      <div className="flex items-center gap-1.5 px-3 py-1.5" style={{ borderTop: "1px solid #F1F5F9" }}>
                        <span className="mono" style={{ fontSize: 10, color: "#94A3B8" }}>move to</span>
                        <select
                          value={f.status}
                          onChange={(e) => void setFeatureStatus(f.id, e.target.value)}
                          className="mono text-xs flex-1 rounded px-1.5 py-1"
                          style={{ border: "1px solid #E2DFD9", color: "#334155", background: "#FFFFFF" }}
                        >
                          {/* This task's own cycle — the picker WRITES what it
                              offers, so it must not offer another cycle's
                              stage. Only the columns above span the Beat. */}
                          {translateStatuses(statusesForTask(f, pulse), t).map((s) => (
                            <option key={s.id} value={s.id}>{s.label}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
