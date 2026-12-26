export type TemplateChannel = "auto" | "pace" | "cp" | "ftp" | "css" | "hr";

export const EXPERIENCE_RANK: Record<string, number> = {
  beginner_lt_1y: 0,
  amateur_1_3y: 1,
  experienced_5y_plus: 2,
};

export function exceedsExperience(
  minLevel: string | undefined,
  athleteExperience: string | undefined,
): boolean {
  if (!minLevel) return false;
  const required = EXPERIENCE_RANK[minLevel] ?? 0;
  const current = EXPERIENCE_RANK[athleteExperience ?? "beginner_lt_1y"] ?? 0;
  return required > current;
}

const CYCLING_PCT: Record<string, number> = {
  Z1: 50,
  Z2: 70,
  Z3: 82,
  Z4: 97,
  Z5: 112,
};

const RUNNING_PCT: Record<string, number> = {
  Z1: 70,
  Z2: 84,
  Z3: 92,
  Z4: 98,
  Z5: 110,
};

export function targetChannelsForSport(sport: string): TemplateChannel[] {
  if (sport === "cycling") return ["auto", "cp", "ftp", "hr"];
  if (sport === "running") return ["auto", "pace", "cp", "hr"];
  if (sport === "swimming") return ["auto", "css", "hr"];
  return ["auto", "hr"];
}

/**
 * Rewrite generic Z1-Z5 tokens in a curated template DSL when the athlete picks
 * an explicit target channel in the workout configurator. "auto" leaves the
 * canonical DSL untouched so the API resolves it via saved preferences & thresholds.
 */
export function applyTemplateChannel(
  dsl: string,
  sport: string,
  channel: TemplateChannel,
): string {
  if (channel === "auto") return dsl;
  const pctTable = sport === "running" ? RUNNING_PCT : CYCLING_PCT;
  if (channel === "hr") {
    return dsl.replace(/(?<!HR\s)\b(?:Pace\s+)?(Z[1-5])\b/g, "HR $1");
  }
  if (channel === "pace" && sport === "running") {
    return dsl.replace(/(?<!HR\s)(?<!Pace\s)\b(Z[1-5])\b/g, "Pace $1");
  }
  if (channel === "cp" && (sport === "cycling" || sport === "running")) {
    return dsl.replace(/(?<!HR\s)(?<!Pace\s)\b(Z[1-5])\b/g, (_, z: string) => `${pctTable[z]}% CP`);
  }
  if (channel === "ftp" && sport === "cycling") {
    return dsl.replace(/(?<!HR\s)(?<!Pace\s)\b(Z[1-5])\b/g, (_, z: string) => `${pctTable[z]}% FTP`);
  }
  if (channel === "css" && sport === "swimming") {
    return dsl.replace(/\b(?:HR\s+)?(?<!Pace\s)(Z[1-5])\b/g, "Pace $1");
  }
  return dsl;
}
