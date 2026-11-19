import { Icon } from "@/components/shared/Icon";
import { useT } from "@/i18n";

/**
 * Co-owners of a task or an epic (Ownership-Spec §5): the chosen resources as
 * removable chips, plus an "add" picker over the rest of the roster.
 *
 * A native <select> for adding, not a custom menu: it is the platform picker on
 * a phone (design-ui-mobile-first) and it carries no hover scale to drop a click.
 * The chip's remove button is a full 24px target for the same reason.
 *
 * Read-only when `disabled` — the chips stay, the controls go: who co-owns a
 * task is information a reader still wants.
 */
export function CoOwnersField({
  resources,
  value,
  disabled,
  onChange,
}: {
  resources: readonly { id: string; name: string }[];
  value: readonly string[] | undefined;
  disabled?: boolean;
  onChange: (next: string[]) => void;
}) {
  const t = useT();
  const chosen = value ?? [];
  const nameOf = (id: string) => resources.find((r) => r.id === id)?.name ?? id;
  const addable = resources.filter((r) => !chosen.includes(r.id));

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {/* Nothing chosen and nothing to offer (read-only, or a Beat with no
          people yet): say so, rather than a label over empty space. */}
      {chosen.length === 0 && (disabled || addable.length === 0) && (
        <span className="mono text-xs" style={{ color: "#78859A" }}>{t("common.none")}</span>
      )}
      {chosen.map((id) => (
        <span
          key={id}
          className="inline-flex max-w-full items-center gap-0.5 rounded-full border py-0.5 pl-2 text-xs"
          style={{ borderColor: "#E2DFD9", background: "#F8FAFC", color: "#334155", paddingRight: disabled ? 8 : 2 }}
        >
          <span className="truncate">{nameOf(id)}</span>
          {!disabled && (
            <button
              type="button"
              onClick={() => onChange(chosen.filter((x) => x !== id))}
              title={t("owners.remove", { name: nameOf(id) })}
              aria-label={t("owners.remove", { name: nameOf(id) })}
              className="no-press hoverable flex flex-shrink-0 items-center justify-center rounded-full"
              style={{ width: 24, height: 24, color: "#64748B" }}
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </span>
      ))}
      {!disabled && addable.length > 0 && (
        <select
          value=""
          onChange={(e) => e.target.value && onChange([...chosen, e.target.value])}
          aria-label={t("owners.addCoOwner")}
          className="min-w-0 flex-1 rounded border px-2 py-1 text-xs"
          style={{ borderColor: "#E2DFD9", background: "#FFFFFF", color: "#64748B", minWidth: 120 }}
        >
          <option value="">{t("owners.addCoOwner")}</option>
          {addable.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
      )}
    </div>
  );
}
