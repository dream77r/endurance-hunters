export type TemplateChannel = "auto" | "pace" | "cp" | "ftp" | "css" | "hr";

// The load describes the session. Years of training are only used by season planning.
export const loads = ["all", "base", "build", "hard", "test"] as const;
export type LoadFilter = typeof loads[number];

export function templateLoad(item: { category?: string; slug?: string }) {
  if (item.category === "test") return "test";
  if (
    item.category === "vo2" ||
    item.slug === "bike_over_unders" ||
    item.slug === "bike_sprint_starts" ||
    item.slug === "hill_sprints_8x20" ||
    item.slug === "brick_race_sim" ||
    item.slug === "brick_im_long" ||
    item.slug === "bike_durability_210" ||
    item.slug === "run_long_fast_finish_150"
  ) return "hard";
  if (item.category === "recovery") return "base";
  if (item.category === "endurance") {
    return ["easy_run", "run_easy_45", "steady_ride", "swim_easy"].includes(item.slug ?? "") ? "base" : "build";
  }
  // Includes threshold, tempo, brick and short accelerations.
  return "build";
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
