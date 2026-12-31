import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BODY, CARD, INPUT, LABEL, PAGE, PRIMARY_BUTTON, SECONDARY_BUTTON, SUBTLE_CARD } from "../styles";
import { Link } from "../router";
import { buildPlan, planCSV } from "../tools/plan";
import { clock, positive, seconds } from "../tools/race";

const presets = [
  ["5", "25:00", "1", "0"], ["10", "50:00", "1", "0"], ["21.0975", "2:00:00", "5", "15"],
  ["42.195", "3:30:00", "5", "20"], ["50", "6:00:00", "5", "60"], ["100", "4:00:00", "20", "120"],
];

const courses = ["5k", "10k", "half", "marathon", "ultra", "bike"];

export function RacePlanPage() {
  const { t, i18n } = useTranslation();
  const [values, setValues] = useState(presets[3]);
  const [start, setStart] = useState("09:00");
  useEffect(() => {
    const apply = () => {
      const index = courses.indexOf(window.location.hash.slice(1));
      if (index !== -1) setValues(presets[index]);
    };
    apply();
    window.addEventListener("hashchange", apply);
    return () => window.removeEventListener("hashchange", apply);
  }, []);
  const [distance, goal, step, pause] = values;
  const plan = buildPlan(positive(distance) ?? 0, seconds(goal) ?? 0, Number(step),
    /^\d{1,3}$/.test(pause) ? Number(pause) : -1, start);
  const keys = ["tools.distance", "tools.time", "tools.step", "racePlan.pause"];
  const headings = ["km", "arrive", "leave", "local", "days"].map(key => t("racePlan." + key));
  return <main className={PAGE + " space-y-5 race-plan"}>
    <header className="max-w-3xl space-y-3">
      <h1 className="text-2xl font-bold">{t("racePlan.heading")}</h1>
      <p className={BODY + " print:hidden"}>{t("racePlan.intro")}</p>
    </header>
    <section className={CARD + " space-y-4 print:hidden"}>
      <h3 className="font-bold">{t("racePlan.course")}</h3>
      <div className="flex flex-wrap gap-2">{presets.map((example, i) =>
        <a className={SECONDARY_BUTTON} key={i} href={"#" + courses[i]}
          onClick={() => setValues(example)}>{t("racePlan.presets." + i)}</a>)}</div>
      <p className={BODY}>{t("racePlan.help")}</p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {keys.map((key, i) => <label key={key} className={LABEL + " grid min-w-0 content-end gap-2"}>{t(key)}
          <input value={values[i]} className={INPUT + " min-w-0"} maxLength={10}
            inputMode={i === 1 ? "text" : i === 0 ? "decimal" : "numeric"}
            onChange={e => setValues(values.map((v, j) => i === j ? e.target.value : v))} />
        </label>)}
        <label className={LABEL + " grid min-w-0 content-end gap-2"}>{t("racePlan.start")}
          <input type="time" className={INPUT + " min-w-0"} value={start} onChange={e => setStart(e.target.value)} /></label>
      </div>
    </section>
    {plan ? <>
      <dl role="status" className={SUBTLE_CARD + " grid gap-4 tabular-nums sm:grid-cols-3"}>
        {[[t("tools.pace"), clock(plan.pace)+" "+t("tools.perKm")],
          [t("racePlan.moving"), clock(plan.moving)], [t("racePlan.stops"), clock(plan.stops)]].map(([label,val]) =>
          <div key={label}><dt className={BODY}>{label}</dt><dd className="text-xl font-bold">{val}</dd></div>)}
      </dl>
      <div className="flex flex-wrap gap-3 print:hidden">
        <button type="button" className={PRIMARY_BUTTON} onClick={() => window.print()}>{t("racePlan.print")}</button>
        <a className={SECONDARY_BUTTON} href={"data:text/csv;charset=utf-8,"+encodeURIComponent("\uFEFF"+planCSV(plan, headings))}
          download="race-plan.csv">{t("racePlan.download")}</a>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs tabular-nums sm:text-sm">
          <caption className={BODY + " mb-3 text-left"}>{t("racePlan.table")} · {start}</caption>
          <thead><tr>{headings.slice(0,4).map(key => <th className="px-1 py-2" scope="col" key={key}>{key}</th>)}</tr></thead>
          <tbody>{plan.points.map(p => <tr key={p.km} className="border-t border-[var(--eh-border)] last:font-bold">
            <th className="px-1 py-2" scope="row">{p.km.toLocaleString(i18n.language,{maximumFractionDigits:5})}</th>
            <td className="px-1">{clock(p.arrive)}</td><td className="px-1">{clock(p.leave)}</td>
            <td className="px-1">{p.local}{p.day > 0 && " +"+p.day}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className={BODY}>{t("racePlan.note")}</p>
    </> : <p role="alert" className="text-sm text-[var(--eh-error)]">{t("racePlan.error")}</p>}
    <p className={BODY + " print:hidden"}>{t("racePlan.example")}</p>
    <nav className="flex flex-wrap gap-4 print:hidden">
      <Link className={SECONDARY_BUTTON} to="/tools/triathlon#half">{t("racePlan.half")}</Link>
      <Link className={SECONDARY_BUTTON} to="/guides/race-day">{t("racePlan.guide")}</Link>
      <Link className={SECONDARY_BUTTON} to="/">{t("discovery.start")}</Link>
    </nav>
  </main>;
}
