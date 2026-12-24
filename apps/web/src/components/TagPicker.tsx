import { useTranslation } from "react-i18next";

import { LABEL } from "../styles";

export function TagPicker({ tags, options, onChange, disabled, label }: {
  tags: string[];
  options: readonly string[];
  onChange: (tags: string[]) => void;
  disabled?: boolean;
  label: string;
}) {
  const { t } = useTranslation();
  const toggle = (tag: string) => {
    onChange(tags.includes(tag) ? tags.filter(item => item !== tag) : [...tags, tag]);
  };
  return <div>
    <span className={LABEL}>{label}</span>
    <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {options.map(tag => {
        const active = tags.includes(tag);
        return <button
          key={tag}
          type="button"
          aria-pressed={active}
          disabled={disabled}
          onClick={() => toggle(tag)}
          className={
            "rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:opacity-60 " +
            (active
              ? "border-[var(--eh-salmon)] bg-[var(--eh-blush)] text-[var(--eh-salmon-deep)]"
              : "border-[var(--eh-border)] bg-[var(--eh-subtle)] text-[var(--eh-ink-2)] hover:border-[var(--eh-border-strong)] hover:text-[var(--eh-ink)]")
          }
        >
          {t(`contextTags.${tag}`)}
        </button>;
      })}
    </div>
  </div>;
}
