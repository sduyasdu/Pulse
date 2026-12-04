import { useEffect, useMemo, useRef, useState } from "react";
import type { Feature, Subtask } from "@/types";
import { usePulseStore } from "@/stores/pulseStore";
import { statusesForTask, statusMetaOf, DONE_STATUS_ID } from "@/domain/constants";
import { translateStatuses } from "@/domain/seedLabels";
import { statusAfterMove } from "@/domain/subtaskMove";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useT } from "@/i18n";

interface Props {
  source: Feature;
  subtask: Subtask;
  /** Whether the user may write to a task — the same predicate the canvas
   * uses, so a Task Lead is offered only the tasks they lead (SM1). */
  canEditTarget: (f: Feature) => boolean;
  anchor: DOMRect;
  onPick: (target: Feature) => void;
  onClose: () => void;
}

const W = 300;

/**
 * "Move to task" (Subtask-Move-Spec §2). Lists only the tasks the subtask can
 * actually go to (SM1) — not the source, not a done task (it is locked, so a
 * subtask dropped there could never be edited again), not one the user cannot
 * write — grouped by epic in canvas order, ignoring canvas filters so a hidden
 * task is still reachable by search. A popover by the button on desktop, a
 * bottom sheet on a phone.
 */
export function MoveSubtaskPicker({ source, subtask, canEditTarget, anchor, onPick, onClose }: Props) {
  const t = useT();
  const sheet = useIsMobile();
  const features = usePulseStore((s) => s.features);
  const epics = usePulseStore((s) => s.epics);
  const pulse = usePulseStore((s) => s.pulse);
  const [q, setQ] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const eligible = features
      .filter((f) => f.id !== source.id && f.status !== DONE_STATUS_ID && canEditTarget(f))
      .filter((f) => !needle || (f.title || "").toLowerCase().includes(needle))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    const byEpic = [...epics].sort((a, b) => a.y0 - b.y0);
    const out = byEpic
      .map((ep) => ({ key: ep.id, name: ep.name || t("mobile.noEpic"), color: ep.color, tasks: eligible.filter((f) => f.epicId === ep.id) }))
      .filter((g) => g.tasks.length > 0);
    const loose = eligible.filter((f) => !f.epicId || !epics.some((e) => e.id === f.epicId));
    if (loose.length) out.push({ key: "none", name: t("mobile.noEpic"), color: "#94A3B8", tasks: loose });
    return out;
  }, [features, epics, source.id, canEditTarget, q, t]);

  // Keep the popover fully on screen: below the button, flipped above when
  // there is no room, clamped horizontally.
  const maxH = 360;
  const below = window.innerHeight - anchor.bottom - 12;
  const top = below >= 240 ? anchor.bottom + 4 : Math.max(12, anchor.top - Math.min(maxH, anchor.top - 12) - 4);
  const left = Math.max(12, Math.min(anchor.right - W, window.innerWidth - W - 12));

  const panelStyle: React.CSSProperties = sheet
    ? { position: "fixed", left: 0, right: 0, bottom: 0, maxHeight: "75vh", borderRadius: "14px 14px 0 0", paddingBottom: "env(safe-area-inset-bottom)" }
    : { position: "fixed", top, left, width: W, maxHeight: Math.min(maxH, window.innerHeight - 24), borderRadius: 10 };

  return (
    <div className="fixed inset-0" style={{ zIndex: 250, background: sheet ? "rgba(15,23,42,0.3)" : "transparent" }} onPointerDown={onClose}>
      <div
        role="dialog"
        aria-label={t("details.moveSubtaskTitle", { title: subtask.title })}
        className="flex flex-col border"
        style={{ ...panelStyle, background: "#FFFFFF", borderColor: "#E2DFD9", boxShadow: "0 12px 32px rgba(15,23,42,0.18)" }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="px-3 pt-3 pb-2 border-b" style={{ borderColor: "#F1F5F9" }}>
          <div className="mono text-xs mb-1.5 truncate" style={{ color: "#64748B" }}>{t("details.moveSubtaskTitle", { title: subtask.title })}</div>
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("details.moveSubtaskSearch")}
            className="w-full text-sm border rounded px-2"
            style={{ borderColor: "#E2DFD9", height: sheet ? 40 : 30 }}
          />
        </div>
        <div className="overflow-y-auto py-1" style={{ flex: 1 }}>
          {groups.length === 0 && (
            <div className="px-3 py-4 text-xs text-center" style={{ color: "#78859A" }}>{t("details.moveSubtaskEmpty")}</div>
          )}
          {groups.map((g) => (
            <div key={g.key} className="mb-1">
              <div className="mono text-xs uppercase tracking-wide truncate px-3 py-1" style={{ color: "#64748B", borderLeft: `3px solid ${g.color || "#94A3B8"}` }}>{g.name}</div>
              {g.tasks.map((f) => {
                const statuses = translateStatuses(statusesForTask(f, pulse), t);
                const next = statusAfterMove(subtask.status, f, pulse);
                const changes = next !== subtask.status;
                const meta = statusMetaOf(f.status, statuses);
                const n = (f.children || []).length;
                return (
                  <button
                    key={f.id}
                    onClick={() => onPick(f)}
                    className="hoverable--row flex w-full flex-col px-3 text-left"
                    style={{ minHeight: sheet ? 48 : 34, justifyContent: "center", paddingTop: 4, paddingBottom: 4 }}
                  >
                    <span className="flex w-full items-center gap-2">
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: meta.border, flexShrink: 0 }} />
                      <span className="text-sm truncate flex-1" style={{ color: "#1F2330" }}>{f.title || t("common.untitledTask")}</span>
                      <span className="mono flex-shrink-0" style={{ fontSize: 10, color: "#94A3B8" }}>☑ {n}</span>
                    </span>
                    {changes && (
                      <span className="mono" style={{ fontSize: 10, color: "#B45309", paddingLeft: 16 }}>
                        {t("details.moveSubtaskStatusChange", { status: statusMetaOf(next, statuses).label })}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
