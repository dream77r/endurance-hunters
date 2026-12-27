import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { BODY, CARD, INPUT, LABEL, PAGE, PRIMARY_BUTTON, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";
import { cardText, drawCard } from "../tools/summary/card";
import { emptyRows, kinds, sampleRows, sportOrder, summarize, type Kind, type Row, type Rows } from "../tools/summary/model";

export function SummaryPage() {
  const { t, i18n } = useTranslation();
  const label = (key: string) => t("summaryCard." + key);
  const [kind, setKind] = useState<Kind>("week");
  const [dates, setDates] = useState<Partial<Record<Kind, string>>>({});
  const date = dates[kind] ?? "";
  const setDate = (value: string) => setDates({ ...dates, [kind]: value });
  const race = kind === "race";
  const sports = sportOrder(kind);
  const [entries, setEntries] = useState<Partial<Record<Kind, Rows>>>({});
  const [error, setError] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const rows = entries[kind] ?? emptyRows();
  const setRows = (next: Rows) => {
    setError(false);
    setEntries({ ...entries, [kind]: next });
  };
  const fields: (keyof Row)[] = kind === "plan" ? ["target", "km"] : ["km", "time"];
  const summary = summarize(rows, kind);
  const filled = sports.some(sport => fields.some(field => rows[sport][field]));
  const card = summary && cardText(summary, label(kind), date, i18n.language, label, race);
  useEffect(() => {
    if (!card || !canvas.current) return;
    const element = canvas.current;
    if (!drawCard(element, card)) {
      setError(true);
      return;
    }
    let active = true;
    void document.fonts?.ready.then(() => {
      if (active) drawCard(element, card);
    });
    return () => { active = false; };
  }, [card]);

  function download() {
    if (!card || !canvas.current) return;
    try {
      const link = document.createElement("a");
      link.download = "endurance-hunters-" + kind + ".png";
      link.href = canvas.current.toDataURL("image/png");
      link.click();
    } catch {
      setError(true);
    }
  }

  return (
    <main className={PAGE + " space-y-5"}>
      <header className="max-w-3xl space-y-2">
        <h1 className="text-2xl font-bold">{label("heading")}</h1>
        <p className={BODY}>{label("intro")}</p>
      </header>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <section className={CARD + " min-w-0 space-y-4"}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={LABEL + " grid min-w-0 gap-2"}>{label("kind")}
              <select className={INPUT} value={kind} onChange={e => {
                setKind(e.target.value as Kind);
                setError(false);
              }}>
                {kinds.map(name => <option value={name} key={name}>{label(name)}</option>)}
              </select>
            </label>
            <label className={LABEL + " grid min-w-0 gap-2"}>{label(race ? "raceDate" : "date")}
              <input className={INPUT + " min-w-0"} type="date" value={date} onChange={e => setDate(e.target.value)} />
            </label>
          </div>
          <p className={BODY}>{label(race ? "raceHint" : kind === "plan" ? "planHint" : "hint")}</p>
          {sports.map(sport => (
            <fieldset className="min-w-0 space-y-2" key={sport}>
              <legend className={SECTION_TITLE}>{label(sport)}</legend>
              <div className="grid grid-cols-2 gap-3">
                {fields.map(field => (
                  <label className={LABEL + " grid min-w-0 gap-2"} key={field}>
                    {label(race ? (field === "km" ? "raceDistance" : "raceTime")
                      : field !== "km" ? field : kind === "plan" ? "actual" : "distance")}
                    <input className={INPUT} inputMode={field === "time" ? "text" : "decimal"} maxLength={10}
                      value={rows[sport][field]} onChange={e => setRows({
                        ...rows, [sport]: { ...rows[sport], [field]: e.target.value },
                      })} />
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={SECONDARY_BUTTON} onClick={() => setRows(sampleRows(kind))}>{label("example")}</button>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => { setRows(emptyRows()); setDate(""); }}>{label("clear")}</button>
          </div>
        </section>
        <section className="min-w-0 space-y-4">
          <h2 className={SECTION_TITLE}>{label("preview")}</h2>
          {card ? <canvas className="block aspect-square w-full rounded-2xl" ref={canvas}
            width={1080} height={1080} role="img" aria-label={[
              card.title, card.date, card.hero, card.description,
              ...card.lines.map(line => [line.name, line.distance, line.detail].join(" ")),
            ].join(" ")} /> : (
            <p role="status" className={CARD + " " + BODY + (filled ? " text-[var(--eh-error)]" : "")}>
              {label(!filled ? "empty" : race ? "raceInvalid" : "invalid")}
            </p>
          )}
          {error && <p role="alert" className="text-sm text-[var(--eh-error)]">{label("error")}</p>}
          <button type="button" className={PRIMARY_BUTTON} disabled={!card || error} onClick={download}>{label("download")}</button>
          <p className={BODY}>{label("privacy")}</p>
        </section>
      </div>
    </main>
  );
}
