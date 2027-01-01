import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest, type Methodology, type WorkoutTemplateItem } from "./api";

function libraryItem(item: WorkoutTemplateItem) {
  return {
    id: item.slug, slug: item.slug, name: item.title, sport: item.sport,
    alternateName: item.alternate_title,
    dsl: item.dsl, summary: item.summary, category: item.category,
    scienceIds: item.science_ids, durationSec: item.duration_sec,
    distanceM: item.distance_m, brickSessions: item.brick_sessions,
  };
}

export function useWorkoutLibrary(enabled = true) {
  const { i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? i18n.language ?? "ru").startsWith("en") ? "en" : "ru";
  const [catalog, setCatalog] = useState<{ locale: string; curated: ReturnType<typeof libraryItem>[]; science: Methodology["science"] }>();
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    void apiRequest<Methodology>(`/methodology?locale=${locale}`, { signal: abort.signal, auth: false })
      .then(data => {
        if (abort.signal.aborted || !Array.isArray(data?.templates)) return;
        setCatalog({ locale, curated: data.templates.map(libraryItem), science: data.science ?? [] });
      })
      .catch(() => { /* The session is still readable without the catalog. */ });
    return () => abort.abort();
  }, [locale, enabled]);
  return catalog?.locale === locale ? catalog : { curated: [], science: [] };
}
