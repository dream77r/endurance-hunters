import { useState } from "react";
import { useTranslation } from "react-i18next";

import { localizedPath } from "../publicPages";
import { BODY, CARD, INPUT, LABEL, MUTED, PAGE, PRIMARY_BUTTON, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";
import { RideChart } from "../workouts/RideChart";
import { duration, levels, rideFiles, rides } from "../workouts/rides";

const guides = [
  ["Zwift", "zwift", "https://support.zwift.com/en_us/-ryGOTVEPs"],
  ["TrainerDay", "trainerday", "https://forums.trainerday.com/t/faq-how-can-i-import-mrc-zwo-or-erg-files/22"],
  ["Intervals.icu", "intervals", "https://forum.intervals.icu/t/bulk-import-of-zwo-mrc-and-erg-files/5312"],
];

export function WorkoutsPage() {
  const { t, i18n } = useTranslation();
  const editor = localizedPath("/workouts/builder", i18n.resolvedLanguage ?? "ru");
  const [length, setLength] = useState("all");
  const [level, setLevel] = useState("all");
  const results = rides.filter(ride => {
    const minutes = duration(ride.steps) / 60;
    const group = minutes <= 30 ? "short" : minutes < 60 ? "medium" : "long";
    return (length === "all" || length === group) && (level === "all" || level === ride.level);
  });
  return (
    <main className={PAGE + " workout-shell"}>
      <header className="workout-hero">
        <h1>{t("workouts.heading")}</h1>
        <p className={BODY}>{t("workouts.intro")}</p>
        <p className={MUTED}>{t("workouts.guide")}</p>
        <a className={PRIMARY_BUTTON} href={editor}>{t("workouts.build")}</a>
      </header>
      <div className="workout-filters">
        <label className={LABEL + " grow"}>{t("workouts.filterTime")}
          <select className={INPUT + " mt-1"} value={length} onChange={e => setLength(e.target.value)}>
            {["all", "short", "medium", "long"].map(key =>
              <option key={key} value={key}>{t("workouts." + key)}</option>)}
          </select>
        </label>
        <label className={LABEL + " grow"}>{t("workouts.filterLevel")}
          <select className={INPUT + " mt-1"} value={level} onChange={e => setLevel(e.target.value)}>
            {["all", ...levels].map(key =>
              <option key={key} value={key}>{t("workouts." + key)}</option>)}
          </select>
        </label>
        <button className={SECONDARY_BUTTON} onClick={() => { setLength("all"); setLevel("all"); }}>
          {t("workouts.clear")}
        </button>
        <p className={BODY + " w-full"} role="status">
          {results.length ? t("workouts.results", { total: results.length }) : t("workouts.empty")}
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {results.map((ride) => {
          const { id, steps } = ride;
          const minutes = duration(steps) / 60;
          const title = t(`workouts.${id}.title`);
          const labels = steps.map(([minutes, percent]) => t("workouts.step", { minutes, percent }));
          return (
            <article id={id} key={id} className={CARD + " workout-card flex flex-col gap-3"}>
              <header className="flex flex-wrap items-center justify-between gap-2">
                <h3 className={SECTION_TITLE}>{title}</h3>
                <span className={BODY}>{t("workouts." + ride.level)}</span>
                <time className="font-mono text-sm" dateTime={`PT${minutes}M`}>
                  {t("workouts.duration", { minutes })}
                </time>
              </header>
              <p className={BODY + " grow"}>{t(`workouts.${id}.description`)}</p>
              <RideChart steps={steps} />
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
                <a className={SECONDARY_BUTTON} href={editor + "#" + id}>
                  {t("workouts.edit")}<span className="sr-only"> · {title}</span>
                </a>
              </div>
            </article>
          );
        })}
      </div>
      <section className={CARD + " workout-guide space-y-3"}>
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
