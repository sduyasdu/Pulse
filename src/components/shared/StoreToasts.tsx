import { useEffect } from "react";
import { Icon } from "@/components/shared/Icon";
import { usePulseStore } from "@/stores/pulseStore";
import { useUndoStore } from "@/stores/undoStore";
import { useT } from "@/i18n";

/**
 * The failed-write banner and the undo/confirmation toast, shared by the
 * desktop page and the phone view. They lived inline in PulsePage only, so on a
 * phone a refused write said nothing at all — the same silent fault the write
 * path was swept for, just one layout over.
 *
 * `bottom` lifts them clear of the phone's tab bar.
 */
export function StoreToasts({ bottom = 24 }: { bottom?: number | string }) {
  const t = useT();
  const toast = useUndoStore((s) => s.toast);
  const clearToast = useUndoStore((s) => s.clearToast);
  const writeError = usePulseStore((s) => s.writeError);
  const clearWriteError = usePulseStore((s) => s.clearWriteError);

  // A failed write is dismissed by hand, not on a timer: it is the only sign
  // the change did not happen, and it must outlast a glance away.
  // Auto-dismiss the undo/redo toast.
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => clearToast(), 2200);
    return () => clearTimeout(id);
  }, [toast, clearToast]);

  return (
    <>
      {writeError && (
        <div
          role="alert"
          style={{ position: "fixed", left: "50%", bottom, transform: "translateX(-50%)", zIndex: 201, background: "#FDECEA", color: "#8C2F22", border: "1px solid #F3C7C1", padding: "10px 14px", borderRadius: 8, fontSize: 12, maxWidth: 420, boxShadow: "0 8px 24px rgba(0,0,0,0.2)", display: "flex", alignItems: "flex-start", gap: 8 }}
        >
          <Icon name="warning" size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span style={{ flex: 1 }}>{t(writeError.key)}</span>
          <button onClick={clearWriteError} className="no-press" aria-label={t("common.close")} style={{ color: "#8C2F22" }}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      {toast && (
        <div
          className="mono"
          role="status"
          style={{ position: "fixed", left: "50%", bottom, transform: "translateX(-50%)", zIndex: 200, background: "#123359", color: "#F0A875", border: "1px solid #EE7240", padding: "8px 14px", borderRadius: 8, fontSize: 12, maxWidth: "calc(100vw - 32px)", boxShadow: "0 8px 24px rgba(0,0,0,0.35)", pointerEvents: "none" }}
        >
          {toast.text}
        </div>
      )}
    </>
  );
}
