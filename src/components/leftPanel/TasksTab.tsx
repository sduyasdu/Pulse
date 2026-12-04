import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@/components/shared/Icon";
import { statusMetaInCycle } from "@/domain/constants";
import { fold } from "@/lib/fold";
import { usePulseStore } from "@/stores/pulseStore";
import { useCoarsePointer } from "@/hooks/useIsMobile";
import { useT } from "@/i18n";
import type { Epic, Feature } from "@/types";

interface TasksTabProps {
  features: Feature[];
  epics: Epic[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** The task details form. Shown below the search box while a task is
   * selected and the query is empty. */
  details: ReactNode;
}

interface Hit {
  feature: Feature;
  /** Title of the first subtask that matched, when the parent title did not. */
  subtaskTitle: string | null;
}

/**
 * The Tasks tab: a search box pinned above a scroll area that holds either the
 * task list (no selection, or a query) or the selected task's details.
 *
 * The box is NOT sticky inside the scroller — it sits outside it. DetailsTab
 * pins its own header at top:0 of its scroller, so a second sticky element in
 * the same scroller would overlap it; a separate scroll area gives each its own
 * top.
 */
export function TasksTab({ features, epics, selectedId, onSelect, details }: TasksTabProps) {
  const t = useT();
  const coarse = useCoarsePointer();
  const pulse = usePulseStore((s) => s.pulse);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement | null>(null);

  const q = fold(query.trim());
  const epicColor = useMemo(() => new Map(epics.map((e) => [e.id, e.color])), [epics]);

  // Same order the canvas reads in: by start day, then vertical position.
  const hits = useMemo<Hit[]>(() => {
    const sorted = [...features].sort((a, b) => a.x - b.x || a.y - b.y || (a.title || "").localeCompare(b.title || ""));
    const out: Hit[] = [];
    for (const f of sorted) {
      if (!q) {
        out.push({ feature: f, subtaskTitle: null });
      } else if (fold(f.title || "").includes(q)) {
        out.push({ feature: f, subtaskTitle: null });
      } else {
        const c = (f.children || []).find((s) => fold(s.title || "").includes(q));
        if (c) out.push({ feature: f, subtaskTitle: c.title || "" });
      }
    }
    return out;
  }, [features, q]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    const el = listRef.current?.children[active] as HTMLElement | undefined;
    el?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const searching = q !== "";
  const showDetails = !!details && selectedId != null && !searching;

  const open = (id: string) => {
    onSelect(id);
    setQuery("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      if (query) {
        e.preventDefault();
        setQuery("");
      }
    } else if (e.key === "ArrowDown" && hits.length) {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, hits.length - 1));
    } else if (e.key === "ArrowUp" && hits.length) {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && searching && hits[active]) {
      e.preventDefault();
      open(hits[active].feature.id);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-shrink-0 px-3 py-2" style={{ background: "#FFFFFF", borderBottom: "1px solid #F1F5F9" }}>
        <div className="flex items-center gap-1 rounded px-1.5" style={{ background: "#F4F7FB", border: "1px solid #E2DFD9" }}>
          <Icon name="search" size={13} style={{ color: "#64748B" }} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t("tasks.search")}
            aria-label={t("tasks.search")}
            className="min-w-0 flex-1 bg-transparent py-1.5 text-xs"
            style={{ color: "#1F2330", outline: "none", ...(coarse ? { fontSize: 16, padding: "9px 0" } : null) }}
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              className="no-press"
              title={t("tasks.clearSearch")}
              aria-label={t("tasks.clearSearch")}
              style={{ color: "#64748B", display: "flex", ...(coarse ? { padding: 9 } : null) }}
            >
              <Icon name="close" size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {showDetails ? (
          details
        ) : features.length === 0 ? (
          <div className="p-6 text-center text-sm" style={{ color: "#64748B" }}>{t("tasks.empty")}</div>
        ) : hits.length === 0 ? (
          <div className="p-6 text-center text-sm" style={{ color: "#64748B" }}>{t("tasks.noMatch", { query: query.trim() })}</div>
        ) : (
          <ul ref={listRef} aria-label={t("tasks.results")} className="flex flex-col gap-0.5 p-2">
            {hits.map(({ feature: f, subtaskTitle }, i) => {
              const selected = f.id === selectedId;
              const isActive = searching && i === active;
              return (
                <li key={f.id}>
                  <button
                    onClick={() => open(f.id)}
                    aria-current={selected ? "true" : undefined}
                    className="hoverable flex w-full items-center gap-2 rounded px-2 py-2 text-left"
                    style={{
                      background: selected ? "#FFF1EA" : isActive ? "#F1F5F9" : "transparent",
                      boxShadow: selected ? "inset 2px 0 0 #EE7240" : undefined,
                    }}
                  >
                    <span style={{ width: 9, height: 9, borderRadius: "50%", flexShrink: 0, background: (f.epicId && epicColor.get(f.epicId)) || "#94A3B8" }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium" style={{ color: "#1F2330" }}>{f.title || t("common.untitledTask")}</span>
                      {subtaskTitle != null && (
                        <span className="block truncate text-xs" style={{ color: "#64748B" }}>{t("tasks.subtaskMatch", { title: subtaskTitle })}</span>
                      )}
                    </span>
                    <span className="flex-shrink-0 text-xs" style={{ color: "#64748B" }}>{statusMetaInCycle(f.status, f, pulse).label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
