import { useTranslation } from "react-i18next";

import { BODY, CARD, MUTED, PAGE, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";
import { rideFiles, rides } from "../workouts/rides";

const guides = [
  ["Zwift", "zwift", "https://support.zwift.com/en_us/-ryGOTVEPs"],
  ["TrainerDay", "trainerday", "https://forums.trainerday.com/t/faq-how-can-i-import-mrc-zwo-or-erg-files/22"],
  ["Intervals.icu", "intervals", "https://forum.intervals.icu/t/bulk-import-of-zwo-mrc-and-erg-files/5312"],
];

export function WorkoutsPage() {
  const { t } = useTranslation();
  return (
    <main className={PAGE + " space-y-6"}>
      <header className="max-w-2xl space-y-2">
        <h2>{t("workouts.heading")}</h2>
        <p className={BODY}>{t("workouts.intro")}</p>
        <p className={MUTED}>{t("workouts.guide")}</p>
      </header>
      <div className="grid gap-4 md:grid-cols-2">
        {rides.map((ride) => {
          const { id, steps } = ride;
          const minutes = steps.reduce((total, [duration]) => total + duration, 0);
          const title = t(`workouts.${id}.title`);
          const labels = steps.map(([minutes, percent]) => t("workouts.step", { minutes, percent }));
          return (
            <article id={id} key={id} className={CARD + " flex flex-col gap-3"}>
              <header className="flex flex-wrap items-center justify-between gap-2">
                <h3 className={SECTION_TITLE}>{title}</h3>
                <time className="font-mono text-sm" dateTime={`PT${minutes}M`}>
                  {t("workouts.duration", { minutes })}
                </time>
              </header>
              <p className={BODY + " grow"}>{t(`workouts.${id}.description`)}</p>
              <div aria-hidden="true" className="flex h-24 items-end gap-0.5 bg-[var(--eh-subtle)]">
                {steps.map(([duration, percent], index) => (
                  <div key={index} title={labels[index]} className="rounded-t-sm bg-[var(--eh-salmon)]"
                    style={{ flex: duration, height: percent + "%", opacity: percent / 100 }} />
                ))}
              </div>
              <details className={BODY}>
                <summary className="cursor-pointer font-semibold">{t("workouts.details")}</summary>
                <ol className="mt-2 list-decimal pl-6 tabular-nums">
                  {labels.map((label, index) => <li key={index}>{label}</li>)}
                </ol>
              </details>
              <div className="flex flex-wrap gap-2">
                {rideFiles(ride).map(({ format, filename, href }) => (
                  <a key={format} className={SECONDARY_BUTTON} download={filename} href={href}>
                    {t("workouts.download", { format })}<span className="sr-only"> · {title}</span>
                  </a>
                ))}
              </div>
            </article>
          );
        })}
      </div>
      <section className={CARD + " space-y-3"}>
        <h3 className={SECTION_TITLE}>{t("workouts.import")}</h3>
        {guides.map(([name, key, url]) => (
          <p key={key} className={BODY}>
            <a className="font-semibold underline underline-offset-4" href={url}>{name}</a>
            {" · "}{t(`workouts.${key}`)}
          </p>
        ))}
      </section>
    </main>
  );
}
