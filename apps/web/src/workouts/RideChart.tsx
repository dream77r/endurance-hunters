import { useTranslation } from "react-i18next";

import type { Step } from "./rides";

export function clock(seconds: number) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return Math.floor(seconds / 60) + ":" + pad(seconds % 60);
}

export function RideChart({ steps }: { steps: Step[] }) {
  const { t } = useTranslation();
  const ceiling = Math.max(100, ...steps.map(([, percent]) => percent));
  return (
    <div aria-hidden="true" className="flex h-24 items-end overflow-hidden rounded-lg bg-[var(--eh-subtle)]">
      {steps.map(([minutes, percent], index) => (
        <div key={index} className="rounded-t-sm shadow-[inset_-1px_0_var(--eh-bg)] bg-[var(--eh-salmon)]"
          title={t("workouts.step", { minutes: +minutes.toFixed(2), percent })}
          style={{ flex: minutes, height: percent / ceiling * 100 + "%", opacity: Math.min(1, 0.2 + percent / 125) }} />
      ))}
    </div>
  );
}
