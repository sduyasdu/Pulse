import { useState } from "react";
import { Icon } from "@/components/shared/Icon";
import { ResourceBadge } from "@/components/shared/ResourceBadge";
import type { Resource } from "@/types";
import { useT } from "@/i18n";
import { useCoarsePointer } from "@/hooks/useIsMobile";

/** Single-resource picker that shows each person's badge — a native <select>
 * can't carry it, and the badge is how people are recognised across the app.
 * Used for a subtask's responsible, a task's team leader and an epic's owner,
 * so all three look and behave the same. */
export function ResourceSelect({
  resources,
  value,
  disabled,
  onChange,
  placeholder,
  removeTitle,
  accent,
  ariaLabel,
}: {
  resources: Resource[];
  value: string | null;
  disabled: boolean;
  onChange: (id: string | null) => void;
  /** Shown when nothing is picked. Defaults to "Set responsible…". */
  placeholder?: string;
  /** Tooltip of the × that clears it. Defaults to "Remove responsible". */
  removeTitle?: string;
  /** Border colour while a resource is set (e.g. the leader/owner gold). */
  accent?: string;
  /** Accessible name for the trigger, e.g. the field caption ("Owner"). */
  ariaLabel?: string;
}) {
  const t = useT();
  // Touch: 16px in the search box, or iOS zooms the page when it takes focus.
  const coarse = useCoarsePointer();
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
          aria-label={ariaLabel ? `${ariaLabel}: ${current ? current.name : placeholder ?? t("details.setResponsible")}` : undefined}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          // no-press: the global hover scale moves a full-width trigger's edges out from under the cursor between hover and press, so clicks on the arrow/edges were dropped.
          className={`no-press hoverable flex items-center gap-1.5 flex-1 border rounded px-2 py-1 ${disabled ? "cursor-default" : "cursor-pointer"}`}
          style={{ borderColor: current && accent ? accent : "#E2DFD9", background: disabled ? "#F8FAFC" : "#FFFFFF", minWidth: 0 }}
        >
          {current ? (
            <>
              {badge(current, 16)}
              <span className="pointer-events-none text-xs truncate" style={{ color: "#334155" }}>{current.name}</span>
            </>
          ) : (
            <span className="pointer-events-none text-xs" style={{ color: "#94A3B8" }}>{placeholder ?? t("details.setResponsible")}</span>
          )}
          <Icon name={open ? "keyboard_arrow_up" : "keyboard_arrow_down"} size={13} className="pointer-events-none" style={{ marginLeft: "auto", color: "#94A3B8" }} />
        </button>
        {current && !disabled && (
          <button onClick={() => pick(null)} title={removeTitle ?? t("details.removeResponsible")} aria-label={removeTitle ?? t("details.removeResponsible")} className="flex-shrink-0 rounded" style={{ width: 24, height: 24, display: "flex", alignItems: "center", justifyContent: "center", background: "#FDEBEC" }}>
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
            style={{ borderColor: "#F1F5F9", outline: "none", ...(coarse ? { fontSize: 16 } : null) }}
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
