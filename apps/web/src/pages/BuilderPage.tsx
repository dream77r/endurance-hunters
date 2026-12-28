import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { localizedPath } from "../publicPages";
import { BODY, CARD, INPUT, LABEL, MUTED, PAGE, PRIMARY_BUTTON, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";
import { clock, RideChart } from "../workouts/RideChart";
import { calendarFile, duration, rideFiles, rides, type Step } from "../workouts/rides";

const fields = ["minutes", "seconds", "power"] as const;
const bounds = { minutes: [0, 180], seconds: [0, 59], power: [1, 300] };
const limit = 100;

function row(key: number, minutes: number, power: number) {
  return { key, minutes: String(minutes), seconds: "0", power: String(power) };
}

function whole(value: string, min: number, max: number) {
  return /^\d+$/.test(value) && +value >= min && +value <= max;
}

function validInterval(item: ReturnType<typeof row>) {
  return fields.every(field => {
    const [min, max] = bounds[field];
    return whole(item[field], min, max);
  }) && (+item.minutes > 0 || +item.seconds > 0);
}

function parseIntervals(text: string) {
  if (!text || text.length > 1200) return null;
  const blocks = text.split(",");
  if (blocks.length > limit) return null;
  const items: ReturnType<typeof row>[] = [];
  for (const block of blocks) {
    const match = /^(\d{1,5})@(\d{1,3})$/.exec(block.trim());
    if (!match) return null;
    const seconds = +match[1];
    const item = { ...row(items.length, Math.floor(seconds / 60), +match[2]), seconds: String(seconds % 60) };
    if (!validInterval(item)) return null;
    items.push(item);
  }
  return items;
}

// Reject clock times skipped during a local daylight-saving transition.
function parseStart(value: string) {
  const date = new Date(value);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) || !Number.isFinite(date.getTime())) return null;
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16) === value ? date : null;
}

export function BuilderPage() {
  const { t, i18n } = useTranslation();
  const [template, setTemplate] = useState("");
  const [rows, setRows] = useState(() => [row(0, 5, 50), row(1, 10, 75), row(2, 5, 50)]);
  const nextKey = useRef(limit);
  const [ftp, setFtp] = useState("");
  const [start, setStart] = useState("");
  const [uid, setUid] = useState("");
  const [pasted, setPasted] = useState("");
  const imported = parseIntervals(pasted);

  useEffect(() => {
    const ride = rides.find(ride => ride.id === window.location.hash.slice(1));
    if (ride) {
      setTemplate(ride.id);
      setRows(ride.steps.map(([minutes, power], i) => row(i, minutes, power)));
    }
  }, []);

  function move(index: number, offset: number) {
    const next = rows.slice();
    next.splice(index + offset, 0, ...next.splice(index, 1));
    setRows(next);
  }

  const valid = rows.every(validInterval);
  const steps: Step[] = valid ? rows.map(r => [+r.minutes + +r.seconds / 60, +r.power]) : [];
  const total = duration(steps);
  const average = valid ? Math.round(steps.reduce((sum, [m, p]) => sum + Math.round(m * 60) * p, 0) / total) : null;
  const date = parseStart(start);
  const watts = whole(ftp, 1, 2000) ? +ftp : undefined;
  const files = valid ? rideFiles({ id: "cycling", steps }, watts) : [];
  if (valid && date) files.push(calendarFile(steps, date, uid));

  return (
    <main className={PAGE + " space-y-6"}>
      <header className="max-w-2xl space-y-2">
        <h1>{t("builder.heading")}</h1>
        <p className={BODY}>{t("builder.intro")}</p>
        <p className={MUTED}>{t("builder.privacy")}</p>
        <a className={BODY + " inline-block font-semibold underline underline-offset-4"}
          href={localizedPath("/workouts", i18n.resolvedLanguage ?? "ru")}>{t("builder.library")}</a>
        <noscript>{t("builder.noScript")}</noscript>
      </header>
      <div className="grid items-start gap-5 lg:grid-rows-[max-content_1fr] lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section className={CARD + " min-w-0 space-y-3 lg:col-start-2 lg:row-start-1"}>
          <h3 className={SECTION_TITLE}>{template ? t(`workouts.${template}.title`) : t("builder.profile")}</h3>
          {valid ? <>
            <RideChart steps={steps} />
            <div role="status" className="flex flex-wrap items-baseline justify-between gap-2">
              <time className="text-xl font-bold" dateTime={`PT${total}S`}>{clock(total)}</time>
              <span className={BODY}>{t("builder.average", { value: average })}</span>
            </div>
          </> : <p role="alert" className={BODY}>{t("builder.invalid")}</p>}
        </section>
        <section className={CARD + " min-w-0 space-y-3 max-sm:px-2 lg:col-start-1 lg:row-span-2 lg:row-start-1"}>
          <h3 className={SECTION_TITLE}>{t("builder.intervals")} · {rows.length}</h3>
          <details className={BODY + " space-y-2"}>
            <summary className="cursor-pointer font-semibold underline underline-offset-4">{t("builder.fromChat")}</summary>
            <p>{t("builder.pasteHint")}</p>
            <label className={LABEL}>{t("builder.paste")}
              <textarea className={INPUT + " mt-1"} value={pasted} spellCheck={false}
                placeholder="600@50,2400@80,600@50" onChange={e => setPasted(e.target.value)} />
            </label>
            {pasted && !imported && <p role="alert">{t("builder.pasteError")}</p>}
            <button type="button" className={SECONDARY_BUTTON} disabled={!imported} onClick={() => {
              if (!imported) return;
              setRows(imported);
              setTemplate("");
              setPasted("");
            }}>{t("builder.apply")}</button>
          </details>
          <ol className="divide-y divide-[var(--eh-border)]">
            {rows.map((item, index) => {
              const number = index + 1;
              const invalid = !validInterval(item);
              return (
                <li key={item.key} className="space-y-2 py-3">
                  <div className="flex items-end gap-2">
                    <span className={MUTED + " pb-3"}>{number}</span>
                    {fields.map(field => (
                      <label key={field} className={LABEL + " min-w-0 flex-1"}>
                        {t("builder." + field)}
                        <input className={INPUT + " mt-1 max-sm:px-1 aria-invalid:border-[var(--eh-error)]"}
                          type="number" inputMode="numeric" min={bounds[field][0]} max={bounds[field][1]}
                          aria-invalid={invalid} aria-label={t("builder." + field) + " " + number}
                          value={item[field]} onChange={event => {
                            const value = event.target.value;
                            setRows(rows.map(r => r === item ? { ...r, [field]: value } : r));
                          }} />
                      </label>
                    ))}
                  </div>
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {(["up", "down", "repeat", "remove"] as const).map(action => {
                      const label = t("builder." + action);
                      const controls = {
                        up: { disabled: index === 0, click: () => move(index, -1), text: "↑" },
                        down: { disabled: number === rows.length, click: () => move(index, 1), text: "↓" },
                        repeat: { disabled: rows.length >= limit, click: () => {
                          const next = rows.slice();
                          next.splice(number, 0, { ...item, key: nextKey.current++ });
                          setRows(next);
                        }, text: label },
                        remove: { disabled: rows.length === 1, click: () => setRows(rows.filter(r => r !== item)), text: "×" },
                      }[action];
                      return (
                        <button key={action} className={SECONDARY_BUTTON + " min-w-[42px] max-sm:px-2"} title={label}
                          aria-label={label + " " + number} disabled={controls.disabled} onClick={controls.click}>
                          {controls.text}
                        </button>
                      );
                    })}
                  </div>
                </li>
              );
            })}
          </ol>
          <button className={SECONDARY_BUTTON + " w-full"} disabled={rows.length >= limit}
            onClick={() => setRows([...rows, row(nextKey.current++, 5, 65)])}>{t("builder.add")}</button>
          {rows.length >= limit && <p role="status" className={BODY}>{t("builder.limit")}</p>}
        </section>
        <section className={CARD + " min-w-0 space-y-4 lg:col-start-2 lg:row-start-2 lg:self-start"}>
          <h3 className={SECTION_TITLE}>{t("builder.export")}</h3>
          <p className={BODY}>{t("builder.relative")}</p>
          <div>
            <label className={LABEL}>{t("builder.ftp")}
              <input type="number" inputMode="numeric" className={INPUT + " mt-1"} min="1" max="2000"
                value={ftp} onChange={event => setFtp(event.target.value)} aria-invalid={!!ftp && !watts} />
            </label>
            <p className={BODY}>{t(ftp && !watts ? "builder.invalidFtp" : "builder.watts")}</p>
          </div>
          <div>
            <label className={LABEL}>{t("builder.start")}
              <input type="datetime-local" className={INPUT + " mt-1 min-w-0"} value={start}
                aria-invalid={!!start && !date} onChange={event => {
                  setStart(event.target.value);
                  setUid(crypto.getRandomValues(new Uint32Array(4)).join("-") + "@endurance-hunters");
                }} />
            </label>
            <p className={BODY}>{t(start && !date ? "builder.invalidStart" : "builder.calendar")}</p>
          </div>
          {valid ? <div className="flex flex-wrap gap-2">
            {files.map(({ format, filename, href }) => (
              <a key={format} className={format === "ZWO" ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                download={filename} href={href}>{t("workouts.download", { format })}</a>
            ))}
          </div> : <p className={BODY}>{t("builder.invalid")}</p>}
        </section>
      </div>
    </main>
  );
}
