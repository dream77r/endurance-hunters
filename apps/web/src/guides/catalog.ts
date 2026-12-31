export const guideSlugs = [
  "trainingpeaks-alternative",
  "intervals-icu-alternative",
  "strava-archive",
  "fit-gpx-tcx",
  "docker-self-host",
  "mcp-weekly-review",
  "chatgpt-claude-ai-coach",
  "10k-pacing",
  "marathon-pacing-330",
  "half-ironman-5h",
  "zwift-zwo",
  "compare-training-diaries",
  "race-day",
] as const;

export type GuideSlug = typeof guideSlugs[number];

export const guideUpdated: Partial<Record<GuideSlug, string>> = {
  "compare-training-diaries": "2026-12-31",
  "trainingpeaks-alternative": "2026-12-31",
  "docker-self-host": "2026-12-31",
  "intervals-icu-alternative": "2026-12-31",
  "chatgpt-claude-ai-coach": "2026-12-31",
  "mcp-weekly-review": "2026-12-31",
};
