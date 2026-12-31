export const sports = ["run", "bike", "swim"] as const;
export const kinds = ["week", "month", "year", "record", "plan", "race"] as const;
export type Kind = typeof kinds[number];
type Sport = typeof sports[number];
export type Row = { km: string; target: string; time: string };
export type Rows = Record<Sport, Row>;

export function emptyRows(): Rows {
  const blank = { km: "", target: "", time: "" };
  return { run: { ...blank }, bike: { ...blank }, swim: { ...blank } };
}

export function sportOrder(kind: Kind) {
  return kind === "race" ? (["swim", "bike", "run"] as const) : sports;
}

export function sampleRows(kind: Kind): Rows {
  if (kind === "race") return {
    swim: { km: "1.5", time: "0:30:00", target: "" },
    bike: { km: "40", time: "1:20:00", target: "" },
    run: { km: "10", time: "0:50:00", target: "" },
  };
  return {
    run: { km: "21.1", target: "20", time: "1:47:30" },
    bike: { km: "85", target: "100", time: "3:10:00" },
    swim: { km: "3", target: "3", time: "0:57:00" },
  };
}

type Metrics = { km: number | null; target: number | null; time: number | null };
export type Summary = Metrics & { items: (Metrics & { sport: Sport })[] };

function distance(text: string) {
  if (!/^\d+([.,]\d{1,3})?$/.test(text)) return null;
  const km = Number(text.replace(",", "."));
  return km <= 100000 ? km : null;
}

function duration(text: string) {
  if (!/^\d{1,4}(:[0-5]\d){2}$/.test(text)) return null;
  return text.split(":").reduce((sum, value) => sum * 60 + Number(value), 0) || null;
}

export function summarize(rows: Rows, kind: Kind): Summary | null {
  const items: Summary["items"] = [];
  const plan = kind === "plan";
  for (const sport of sportOrder(kind)) {
    const row = rows[sport];
    const km = distance(row.km);
    const time = plan ? null : duration(row.time);
    const target = plan ? distance(row.target) : null;
    if (!row.km && !(plan ? row.target : row.time)) continue;
    if (kind === "race" && !time) return null;
    if (plan ? !target || (row.km && km === null) : !km || (row.time && !time)) return null;
    items.push({ sport, km, time, target });
  }
  if (!items.length) return null;
  function total(metric: keyof Metrics) {
    let sum = 0;
    for (const item of items) {
      const value = item[metric];
      if (value === null) return null;
      sum += value;
    }
    return sum;
  }
  return { items, km: total("km"), time: total("time"), target: total("target") };
}
