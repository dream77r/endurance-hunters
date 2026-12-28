import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { BODY, CARD, INPUT, LABEL, PAGE, PRIMARY_BUTTON, SECTION_TITLE } from "../styles";
import { Link } from "../router";
import { coreToolSlugs, fileToolSlugs, type CoreToolSlug } from "../resources";
import { labSlugs, labGroups } from "../tools/lab/catalog";
import { tcxToGpx } from "../tools/gpx";
import { clock, positive, running, seconds, triathlon } from "../tools/race";

const sections = ["run", "power", "tri", "convert"] as const;
const fields = "grid gap-3 sm:grid-cols-3";
const answer = "rounded-xl bg-[var(--eh-blush)] p-4 font-semibold tabular-nums";
const warning = "text-sm text-[var(--eh-error)]";

function Panel({ id, children }: { id: typeof sections[number]; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <section id={id} className={CARD + " scroll-mt-24 space-y-4"}>
      <h3 className={SECTION_TITLE}>{t(`tools.${id}`)}</h3>
      <p className={BODY}>{t(`tools.${id}Help`)}</p>
      {children}
    </section>
  );
}

function Field({ name, value, set, time }: {
  name: string; value: string; set: (value: string) => void; time?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <label className={LABEL + " flex min-w-0 flex-col justify-end gap-2"}>
      {t(`tools.${name}`)}
      <input className={INPUT} inputMode={time ? "text" : "decimal"} value={value}
        maxLength={10} onChange={event => set(event.target.value)} />
    </label>
  );
}

function Running() {
  const { t, i18n } = useTranslation();
  const [distance, setDistance] = useState("10");
  const [time, setTime] = useState("0:50:00");
  const [step, setStep] = useState(1);
  const km = positive(distance);
  const duration = seconds(time);
  const result = km && km <= 500 && duration ? running(km, duration, step) : null;
  return (
    <Panel id="run">
      <div className={fields}>
        <Field name="distance" value={distance} set={setDistance} />
        <Field name="time" value={time} set={setTime} time />
        <label className={LABEL + " flex flex-col justify-end gap-2"}>
          {t("tools.step")}
          <select className={INPUT} value={step} onChange={event => setStep(Number(event.target.value))}>
            {[1, 2, 5, 10].map(n => <option key={n}>{n}</option>)}
          </select>
        </label>
      </div>
      {result ? <>
        <div role="status" className={answer + " flex flex-wrap gap-x-8 gap-y-2"}>
          <span>{t("tools.pace")} {clock(result.pace)} {t("tools.perKm")}</span>
          <span>{t("tools.speed")} {result.speed.toLocaleString(i18n.language, { maximumFractionDigits: 2 })} {t("tools.kph")}</span>
        </div>
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="sticky top-0 bg-[var(--eh-bg)]">
              <tr><th className="py-2">{t("tools.distance")}</th><th className="text-right">{t("tools.elapsed")}</th></tr>
            </thead>
            <tbody>{result.splits.map(split => (
              <tr key={split.km} className="border-t border-[var(--eh-border)] last:font-bold">
                <td className="py-1.5">{split.km.toLocaleString(i18n.language, { maximumFractionDigits: 8 })}</td>
                <td className="text-right">{clock(split.elapsed)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </> : <p role="status" className={warning}>{t("tools.runError")}</p>}
    </Panel>
  );
}

function Power() {
  const { t, i18n } = useTranslation();
  const [power, setPower] = useState("240");
  const [weight, setWeight] = useState("75");
  const watts = /^0+(?:[.,]0+)?$/.test(power.trim()) ? 0 : positive(power);
  const kg = positive(weight);
  return (
    <Panel id="power">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name="watts" value={power} set={setPower} />
        <Field name="weight" value={weight} set={setWeight} />
      </div>
      {watts !== null && kg ? <div role="status" className={answer}>
        {(watts / kg).toLocaleString(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {t("tools.ratio")}
      </div> : <p role="status" className={warning}>{t("tools.powerError")}</p>}
    </Panel>
  );
}

const courses = [[750, 20, 5], [1500, 40, 10], [1900, 90, 21.1], [3800, 180, 42.2]] as const;

function Triathlon() {
  const { t, i18n } = useTranslation();
  const [course, setCourse] = useState(1);
  const [swimLength, setSwimLength] = useState("500");
  const [bikeLength, setBikeLength] = useState("22");
  const [runLength, setRunLength] = useState("5");
  const [swim, setSwim] = useState("2:00");
  const [bike, setBike] = useState("30");
  const [run, setRun] = useState("5:00");
  const [first, setFirst] = useState("3:00");
  const [second, setSecond] = useState("2:00");
  useEffect(() => {
    function applyExample() {
      if (window.location.hash !== "#half") return;
      setCourse(2);
      setSwim("2:00");
      setBike("36");
      setRun("5:00");
      setFirst("3:30");
      setSecond("3:00");
    }
    applyExample();
    window.addEventListener("hashchange", applyExample);
    return () => window.removeEventListener("hashchange", applyExample);
  }, []);
  const swimPace = seconds(swim);
  const speed = positive(bike);
  const runPace = seconds(run);
  const t1 = seconds(first);
  const t2 = seconds(second);
  const custom = course === courses.length;
  const metres = positive(swimLength);
  const bikeKm = positive(bikeLength);
  const runKm = positive(runLength);
  const distances = custom
    ? (metres && bikeKm && runKm ? [metres, bikeKm, runKm] as const : null)
    : courses[course];
  const result = distances && swimPace && speed && runPace && t1 !== null && t2 !== null
    ? triathlon(distances, swimPace, speed, runPace, t1, t2) : null;
  return (
    <Panel id="tri">
      <label className={LABEL + " grid gap-2"}>
        {t("tools.course")}
        <select className={INPUT + " min-w-0"} value={course} onChange={e => setCourse(Number(e.target.value))}>
          {courses.map(([m, cycle, km], index) => (
            <option key={m} value={index}>{m} {t("tools.m")} / {cycle} {t("tools.km")} / {km.toLocaleString(i18n.language)} {t("tools.km")}</option>
          ))}
          <option value={courses.length}>{t("tools.customCourse")}</option>
        </select>
      </label>
      {custom && <div className={fields}>
        <Field name="swimMeters" value={swimLength} set={setSwimLength} />
        <Field name="bikeKm" value={bikeLength} set={setBikeLength} />
        <Field name="runKm" value={runLength} set={setRunLength} />
      </div>}
      <div className={fields}>
        <Field name="swimPace" value={swim} set={setSwim} time />
        <Field name="bikeSpeed" value={bike} set={setBike} />
        <Field name="runPace" value={run} set={setRun} time />
        <Field name="t1" value={first} set={setFirst} time />
        <Field name="t2" value={second} set={setSecond} time />
      </div>
      {result ? <dl role="status" className={answer + " grid gap-3 sm:grid-cols-4"}>
        {["swim", "bike", "running", "finish"].map((key, i) => (
          <div key={key} className="flex flex-wrap justify-between gap-1 sm:block">
            <dt className={BODY}>{t(`tools.${key}`)}</dt>
            <dd>{clock(result[i])}</dd>
          </div>
        ))}
      </dl> : <p role="status" className={warning}>{t(distances ? "tools.triError" : "tools.courseError")}</p>}
    </Panel>
  );
}

function Converter() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [track, setTrack] = useState<Blob | null>(null);
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!track) return;
    const link = URL.createObjectURL(track);
    setUrl(link);
    return () => URL.revokeObjectURL(link);
  }, [track]);

  async function convert(file: File) {
    setTrack(null);
    setUrl("");
    setError(false);
    setBusy(true);
    try {
      if (file.size > 5_000_000) throw new Error("TCX");
      const gpx = tcxToGpx(await file.text());
      setTrack(new Blob([gpx], { type: "application/gpx+xml" }));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel id="convert">
      <label className={LABEL + " grid gap-2"}>
        {t("tools.choose")}
        <input className={INPUT + " min-w-0 file:mr-3 file:cursor-pointer file:font-semibold"}
          type="file" accept=".tcx" disabled={busy} onChange={event => {
            const file = event.target.files?.[0];
            if (file) void convert(file);
          }} />
      </label>
      {busy && <p role="status">{t("tools.busy")}</p>}
      {error && <p role="alert" className={warning}>{t("tools.fileError")}</p>}
      {url && <a className={PRIMARY_BUTTON} href={url} download="track.gpx">{t("tools.download")}</a>}
    </Panel>
  );
}

export function CoreCalculator({ slug }: { slug: CoreToolSlug }) {
  const Component = { pace: Running, "watts-per-kg": Power, triathlon: Triathlon, "tcx-to-gpx": Converter }[slug];
  return <Component />;
}

const groups = ["run", "bike", "swim", "multi", "files"] as const;
const extraTools = {
  run: ["pace", "race-plan"],
  bike: ["watts-per-kg"],
  swim: [],
  multi: ["triathlon"],
  files: ["fit-converter", "gps-privacy", "workout-converter", "track-merge", "tcx-to-gpx", "summary"],
};

function ToolDirectory() {
  const { t } = useTranslation();
  return <section className="space-y-4">
    <h3 className={SECTION_TITLE}>{t("discovery.catalog")}</h3>
    <div className="grid gap-3 md:grid-cols-2">
      {groups.map(group => <section key={group} className="rounded-2xl bg-[var(--eh-subtle)] p-5">
        <h4 className={SECTION_TITLE}>{t("discovery." + group)}</h4>
        <ul className={BODY + " mt-3 space-y-2"}>
          {[...extraTools[group], ...labSlugs.filter(id => labGroups[id] === group)].map(id => {
            const key = id === "race-plan" ? "racePlan" : id === "summary" ? "summaryCard" :
              coreToolSlugs.some(slug => slug === id) ? "discovery." + id :
              fileToolSlugs.some(slug => slug === id) ? "fileTools." + id : "lab." + id;
            return <li key={id}><Link className="block underline underline-offset-4" to={"/tools/" + id}>{t(key + ".heading")}</Link></li>;
          })}
        </ul>
      </section>)}
      <section className="space-y-3 rounded-2xl bg-[var(--eh-blush)] p-5">
        <h4 className={SECTION_TITLE}>{t("hub.partners")}</h4>
        <p className={BODY}>{t("hub.partnersBody")}</p>
        <Link className="block text-sm font-semibold underline" to="/widgets">{t("widgets.heading")}</Link>
        <Link className="block text-sm font-semibold underline" to="/workouts/builder">{t("builder.heading")}</Link>
      </section>
    </div>
  </section>;
}

export function ToolsPage() {
  const { t } = useTranslation();
  return (
    <main className={PAGE + " space-y-5"}>
      <h1 className="text-2xl font-bold tracking-tight">{t("tools.heading")}</h1>
      <p className={BODY}>{t("tools.intro")}</p>
      <nav aria-label={t("discovery.quick")} className={BODY + " flex flex-wrap gap-x-6 gap-y-3 underline underline-offset-4"}>
        {sections.map(id => <a key={id} href={`#${id}`}>{t(`tools.${id}`)}</a>)}
      </nav>
      <ToolDirectory />
      <Running />
      <Power />
      <Triathlon />
      <Converter />
    </main>
  );
}
