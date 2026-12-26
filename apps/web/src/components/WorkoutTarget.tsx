import { useTranslation } from "react-i18next";
import { INPUT, SECONDARY_BUTTON } from "../styles";

function readTarget(text: string) {
  const parts = text.split(" + HR ");
  if (parts.length > 2) return null;
  const [main, pulse] = parts;
  if (pulse !== undefined && !/^\d*$/.test(pulse)) return null;
  if (/^open$/i.test(main)) return { mode: "open", value: "", pulse };
  if (/^Z[1-5]$/.test(main)) return { mode: main, value: "", pulse };
  const hrZone = /^HR\s*Z([1-5])$/i.exec(main);
  if (hrZone) return { mode: "hrZone", value: "Z" + hrZone[1], pulse };
  const paceZone = /^Pace\s*Z([1-5])$/i.exec(main);
  if (paceZone) return { mode: "paceZone", value: "Z" + paceZone[1], pulse };
  const power = /^([\d.]*)% (FTP|CP)$/.exec(main);
  if (power) return { mode: power[2], value: power[1], pulse };
  const wattsRange = /^([\d.]+)[-–—]([\d.]+)W$/.exec(main);
  if (wattsRange) return {
    mode: "wattsRange", value: wattsRange[1] + "-" + wattsRange[2], pulse,
  };
  const watts = /^([\d.]*)W$/.exec(main);
  if (watts) return { mode: "watts", value: watts[1], pulse };
  const paceRange = /^Pace ([^/\-–—]*)[-–—]([^/]*)\/(km|100m)$/.exec(main);
  if (paceRange) return {
    mode: paceRange[3] === "100m" ? "paceRange100m" : "paceRangeKm",
    value: paceRange[1] + "-" + paceRange[2],
    pulse,
  };
  const pace = /^Pace ([^/]*)\/(km|100m)$/.exec(main);
  if (pace) return { mode: pace[2], value: pace[1], pulse };
  const hrRange = /^(?:HR (\d*(?:\.\d+)?)[-–—](\d*(?:\.\d+)?)|(\d*(?:\.\d+)?)[-–—](\d*(?:\.\d+)?)\s*bpm)$/i.exec(main);
  if (hrRange) return {
    mode: "hrRange",
    value: (hrRange[1] ?? hrRange[3] ?? "") + "-" + (hrRange[2] ?? hrRange[4] ?? ""),
    pulse,
  };
  if (/^HR \d*$/.test(main)) return { mode: "hr", value: main.slice(3), pulse };
  if (/^CSS(?:[+-]\d+s)?$/i.test(main)) return { mode: main, value: "", pulse };
  return null;
}

export function WorkoutTarget({ text, label, sport, change }: {
  text: string; label: string; sport?: string; change: (target: string) => void;
}) {
  const { t } = useTranslation();
  const target = readTarget(text);
  if (!target) return <label>{label}<input className={INPUT} value={text} onChange={e => change(e.target.value)} /></label>;
  const { mode, value, pulse } = target;
  const zones = ["Z1", "Z2", "Z3", "Z4", "Z5"];
  const common = [...zones, "open"];
  const modes = sport === "swimming"
    ? ["100m", "paceRange100m", "paceZone", "CSS", "hr", "hrRange", "hrZone"]
    : sport === "cycling"
      ? ["watts", "wattsRange", "FTP", "CP", "hr", "hrRange", "hrZone"]
      : sport === "running"
        ? ["km", "paceRangeKm", "paceZone", "hr", "hrRange", "hrZone", "watts", "wattsRange", "FTP", "CP"]
        : ["hr", "hrRange", "hrZone", "FTP"];
  const options = [...new Set([...modes, ...common, mode])];
  function name(key: string): string {
    if (key === "open") return t("planner.openTarget");
    if (key === "FTP" || key === "CP") return t(key === "FTP" ? "planner.percentOfFtp" : "planner.percentOfCp");
    if (key === "wattsRange") return t("planner.wattsRange");
    if (key === "hrRange") return t("planner.hrRange");
    if (key === "hrZone") return t("planner.hrZone");
    if (key === "paceZone") return t("planner.paceZone");
    if (key === "paceRangeKm") return t("planner.paceRangeKm");
    if (key === "paceRange100m") return t("planner.paceRange100m");
    return ["km","100m","watts","hr"].includes(key) ? t("planner.unit_"+key) : key;
  }
  function update(kind: string, val: string, hr: string | undefined) {
    let main = kind;
    if (kind === "km" || kind === "100m") main = "Pace "+val+"/"+kind;
    if (kind === "paceRangeKm") main = "Pace "+val+"/km";
    if (kind === "paceRange100m") main = "Pace "+val+"/100m";
    if (kind === "paceZone") main = "Pace "+(val || "Z2");
    if (kind === "FTP" || kind === "CP") main = val+"% "+kind;
    if (kind === "watts" || kind === "wattsRange") main = val+"W";
    if (kind === "hr" || kind === "hrRange") main = "HR "+val;
    if (kind === "hrZone") main = "HR "+(val || "Z2");
    const isHr = kind === "hr" || kind === "hrRange" || kind === "hrZone";
    const isOpen = kind === "open";
    change(hr === undefined || isHr || isOpen ? main : main+" + HR "+hr);
  }
  const pace = mode === "km" || mode === "100m";
  const paceRange = mode === "paceRangeKm" || mode === "paceRange100m";
  const isZone = mode === "hrZone" || mode === "paceZone";
  const isHrMode = mode === "hr" || mode === "hrRange" || mode === "hrZone";
  const isOpenMode = mode === "open";
  const pulseField = (val: string, onChange: (v: string) => void) => <label className="text-xs">{name("hr")}
    <input type="number" className={INPUT+" max-w-24"} min={1} required value={val} onChange={e=>onChange(e.target.value)} />
  </label>;
  return <>
    <label className="text-xs">{label}
      <select className={INPUT} value={mode} onChange={e => {
        const next = e.target.value;
        const preservePercent = ["FTP", "CP"].includes(next) && ["FTP", "CP"].includes(mode);
        const defaultVal = preservePercent
          ? value
          : next === "hr"
            ? pulse ?? ""
            : next === "hrZone" || next === "paceZone"
              ? "Z2"
              : next === "hrRange"
                ? "135-150"
                : next === "paceRangeKm"
                  ? "4:30-4:50"
                  : next === "paceRange100m"
                    ? "1:40-1:50"
                    : next === "wattsRange"
                      ? "150-170"
                      : "";
        update(next, defaultVal, pulse);
      }}>{options.map(k => <option key={k} value={k}>{name(k)}</option>)}</select>
    </label>
    {pace && <label className="text-xs">{name(mode)}
      <input className={INPUT+" max-w-24"} required pattern="[0-9]+:[0-5][0-9]" placeholder={mode==="km"?"5:30":"1:45"}
        value={value} onChange={e=>update(mode,e.target.value,pulse)} />
    </label>}
    {paceRange && <label className="text-xs">{name(mode)}
      <input className={INPUT+" max-w-32"} required
        pattern="[0-9]+:[0-5][0-9]-[0-9]+:[0-5][0-9]"
        placeholder={mode==="paceRangeKm"?"4:30-4:50":"1:40-1:50"}
        title={mode==="paceRangeKm"?"4:30-4:50":"1:40-1:50"}
        value={value} onChange={e=>update(mode,e.target.value,pulse)} />
    </label>}
    {isZone && <label className="text-xs">{t("planner.zone")}
      <select className={INPUT} value={value || "Z2"} onChange={e=>update(mode,e.target.value,pulse)}>
        {zones.map(z => <option key={z} value={z}>{t("planner."+z)} · {z}</option>)}
      </select>
    </label>}
    {["FTP","CP","watts"].includes(mode) && <label className="text-xs">{name(mode)}
      <input className={INPUT+" max-w-24"} type="number" inputMode="decimal" min={0} step="any" required
        value={value} onChange={e=>update(mode,e.target.value,pulse)} />
    </label>}
    {mode === "wattsRange" && <label className="text-xs">{name(mode)}
      <input className={INPUT+" max-w-28"} type="text" inputMode="numeric" required
        placeholder="150-170" title="150-170" value={value}
        onChange={e=>update(mode,e.target.value,pulse)} />
    </label>}
    {mode === "hrRange" && <label className="text-xs">{name(mode)}
      <input className={INPUT+" max-w-28"} type="text" inputMode="numeric" required
        pattern="[0-9]+(\\.[0-9]+)?-[0-9]+(\\.[0-9]+)?"
        placeholder="135-150" title="135-150" value={value}
        onChange={e=>update(mode,e.target.value,pulse)} />
    </label>}
    {mode === "hr" && pulseField(value, val=>update(mode,val,undefined))}
    {pulse !== undefined && !isHrMode && !isOpenMode && <>
      {pulseField(pulse,val=>update(mode,value,val))}
      <button type="button" className={SECONDARY_BUTTON} onClick={()=>update(mode,value,undefined)}>{t("planner.removeHr")}</button>
    </>}
    {pulse === undefined && !isHrMode && !isOpenMode && (sport === "running" || sport === "cycling") &&
      <button type="button" className={SECONDARY_BUTTON} onClick={()=>update(mode,value,"")}>{t("planner.addHr")}</button>}
  </>;
}
