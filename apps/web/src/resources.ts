import { guideSlugs } from "./guides/catalog";
import { labSlugs } from "./tools/lab/catalog";

// The server, client, HTML exporter and sitemap share this finite list. No IDs from the diary.
export const coreToolSlugs = ["pace", "watts-per-kg", "triathlon", "tcx-to-gpx"] as const;
export type CoreToolSlug = typeof coreToolSlugs[number];

export const resourceSections = new Map<string, string>([
  ["/guides", "guides"],
  ["/widgets", "widgets"],
  ["/integrations", "hub"],
  ["/workouts/builder", "builder"],
  ["/tools/race-plan", "racePlan"],
  ["/tools/summary", "summaryCard"],
  ...coreToolSlugs.map(slug => ["/tools/" + slug, "discovery." + slug] as const),
  ...labSlugs.map(slug => ["/tools/" + slug, "lab." + slug] as const),
  ...guideSlugs.map(slug => ["/guides/" + slug, "guides." + slug] as const),
]);
