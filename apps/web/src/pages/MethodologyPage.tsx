import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  apiRequest,
  type Availability,
  type Methodology,
  type Navigator,
  type WorkoutTemplateItem,
} from "../api";
import { isDemoSession, readSessionToken } from "../authSession";
import { ThresholdsGuide } from "../components/ThresholdsGuide";
import { formatDuration } from "../format";
import { Link } from "../router";
import {
  BODY,
  CARD,
  INPUT,
  LABEL,
  MUTED,
  SECONDARY_BUTTON,
  SECTION_TITLE,
  SUBTLE_CARD,
} from "../styles";
import { exceedsExperience } from "../workoutTemplates";

const EXPERIENCES = ["beginner_lt_1y", "amateur_1_3y", "experienced_5y_plus"] as const;
const GOALS = ["endurance", "speed", "strength_power"] as const;

const AXIS_LABEL_KEYS: Record<string, string> = {
  season_structure: "methodology.seasonStructure",
  intensity_distribution: "methodology.intensityDistribution",
  workout_focus: "methodology.workoutFocus",
};

export function MethodologyCatalogue({
  compact = false,
  onPrepare,
  initialExperience = "beginner_lt_1y",
}: {
  compact?: boolean;
  onPrepare?: (recommendation: Navigator) => void;
  initialExperience?: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en" : "ru";
  const [catalogue, setCatalogue] = useState<Methodology | null>(null);
  const [experience, setExperience] = useState(initialExperience);
  useEffect(() => {
    setExperience(initialExperience);
  }, [initialExperience]);
  const [goal, setGoal] = useState<string>("endurance");
  const [navigator, setNavigator] = useState<Navigator | null>(null);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [error, setError] = useState(false);
  const [catalogueError, setCatalogueError] = useState(false);
  const [sportFilter, setSportFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [showAllLevels, setShowAllLevels] = useState(false);
  const [savedSlug, setSavedSlug] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);
  const canSaveTemplate = !!readSessionToken() && !isDemoSession();

  useEffect(() => {
    const abort = new AbortController();
    setCatalogueError(false);
    setCatalogue(null);
    void apiRequest<Methodology>(`/methodology?locale=${locale}`, { signal: abort.signal, auth: false })
      .then((data) => { if (!abort.signal.aborted) setCatalogue(data); })
      .catch(() => { if (!abort.signal.aborted) setCatalogueError(true); });
    return () => abort.abort();
  }, [locale]);

  useEffect(() => {
    const abort = new AbortController();
    setNavigator(null);
    setAvailability(null);
    setError(false);
    const options = { signal: abort.signal, auth: false };
    void Promise.all([
      apiRequest<Navigator>(
        `/methodology/navigator?experience=${experience}&goal=${goal}&locale=${locale}`,
        options,
      ),
      apiRequest<{ availability: Availability }>(
        `/methodology/availability?experience=${experience}`,
        options,
      ),
    ])
      .then(([recommendation, rules]) => {
        if (abort.signal.aborted) return;
        setNavigator(recommendation);
        setAvailability(rules.availability);
      })
      .catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [experience, goal, locale]);

  const blocked: string[] = [];
  if (availability) {
    for (const [axis, options] of Object.entries(availability)) {
      for (const [code, allowed] of Object.entries(options)) {
        if (allowed) continue;
        const axisOptions = catalogue?.axes[axis as keyof Methodology["axes"]] ?? [];
        blocked.push(axisOptions.find((option) => option.code === code)?.title ?? code);
      }
    }
  }

  return (
    <div className="method-content">
      <section aria-label={t("methodology.navigator")}>
        {compact && <h3 className={SECTION_TITLE}>{t("methodology.navigator")}</h3>}
        <p className={`mt-1 ${BODY}`}>{t("methodology.subtitle")}</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className={LABEL}>{t("methodology.experience")}</span>
            <select
              className={INPUT}
              value={experience}
              onChange={(event) => setExperience(event.target.value)}
            >
              {EXPERIENCES.map((item) => (
                <option key={item} value={item}>
                  {t(`experience.${item}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className={LABEL}>{t("methodology.goal")}</span>
            <select className={INPUT} value={goal} onChange={(event) => setGoal(event.target.value)}>
              {GOALS.map((item) => (
                <option key={item} value={item}>
                  {t(`goal.${item}`)}
                </option>
              ))}
            </select>
          </label>
        </div>

        {navigator ? (
          <div className="method-result" aria-live="polite">
            <h3>{t("methodology.recommended")}</h3>
            <p>{t(`methodology.guide.${experience}.${goal}`, { defaultValue: navigator.summary })}</p>
            {!(experience === "beginner_lt_1y" && goal === "endurance") &&
              navigator.cautions.map(caution => <p className={BODY} key={caution}>{caution}</p>)}
            {!compact && <>
              {onPrepare && <button className="journal-action" onClick={() => onPrepare({ ...navigator, experience, goal })}>
                {t("methodology.prepare")}
              </button>}
              <p className="text-sm">{t(onPrepare ? "methodology.draft" : "methodology.readOnly")}</p>
            </>}
            <details className="journal-fold">
              <summary>{t("methodology.params")}</summary>
              <p>{navigator.summary}</p>
              {experience === "beginner_lt_1y" && goal === "endurance" &&
                navigator.cautions.map(caution => <p className={BODY} key={caution}>{caution}</p>)}
              <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-xs text-[var(--eh-ink-3)]">{t("methodology.seasonStructure")}</dt>
                  <dd>{t(`season.${navigator.recommended.season_structure}`)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--eh-ink-3)]">{t("methodology.intensityDistribution")}</dt>
                  <dd>{t(`distribution.${navigator.recommended.intensity_distribution}`)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--eh-ink-3)]">{t("methodology.workoutFocus")}</dt>
                  <dd>{t(`focus.${navigator.recommended.workout_focus}`)}</dd>
                </div>
              </dl>
              {blocked.length > 0 ? (
                <p className="mt-3 text-xs text-[var(--eh-error)]">
                  {t("methodology.blocked", { options: blocked.join(", ") })}
                </p>
              ) : (
                <p className="mt-3 text-xs text-[var(--eh-ink-2)]">{t("methodology.available")}</p>
              )}
            </details>
          </div>
        ) : !error && <p role="status">{t("common.loading")}</p>}
        {!compact && <p>{t("methodology.existing")} <Link className="journal-link" to="/calendar">{t("morning.openCalendar")}</Link></p>}
      </section>

      {catalogue ? (
        <>
          <details className="journal-fold">
            <summary>{t("methodology.axes")}</summary>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              {(Object.keys(catalogue.axes) as Array<keyof Methodology["axes"]>).map((axis) => (
                <div key={axis} className={compact ? SUBTLE_CARD : CARD}>
                  <p className={LABEL}>{t(AXIS_LABEL_KEYS[axis])}</p>
                  <ul className="mt-2 space-y-3">
                    {catalogue.axes[axis].map((option) => (
                      <li key={option.code}>
                        <p className="text-sm text-[var(--eh-ink)]">{option.title}</p>
                        <p className="text-xs leading-snug text-[var(--eh-ink-3)]">{option.description}</p>
                        {option.caution ? (
                          <p className="mt-1 text-[11px] text-[var(--eh-warn)]">
                            {t("methodology.cautionLabel")}: {option.caution}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </details>

          <details className="journal-fold">
            <summary>{t("methodology.science")}</summary>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {catalogue.science.map((card) => (
                <article key={card.id} className={CARD}>
                  <p className="text-sm font-medium">{card.title}</p>
                  <p className={`mt-1 ${BODY}`}>{card.summary}</p>
                  <p className="mt-2 text-[11px] uppercase tracking-[0.12em] text-[var(--eh-ink-3)]">
                    {t("methodology.evidence")}: {t(`methodology.evidence${card.evidence_level[0].toUpperCase()}${card.evidence_level.slice(1)}`)}
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--eh-ink-3)]">
                    {t("methodology.sources")}: {card.sources.join(" · ")}
                  </p>
                </article>
              ))}
            </div>
          </details>

          {catalogue.templates && catalogue.templates.length > 0 ? (() => {
            const sportFiltered = catalogue.templates.filter(
              (item) => sportFilter === "all" || item.sport === sportFilter,
            );
            const categories = [...new Set(sportFiltered.map((item) => item.category))];
            const categoryFiltered = sportFiltered.filter(
              (item) => categoryFilter === "all" || item.category === categoryFilter,
            );
            const hasAdvanced = categoryFiltered.some((item) => exceedsExperience(item.min_level, experience));
            const visibleTemplates = showAllLevels
              ? categoryFiltered
              : categoryFiltered.filter((item) => !exceedsExperience(item.min_level, experience));
            const savePersonal = async (item: WorkoutTemplateItem) => {
              setSaveError(false);
              try {
                await apiRequest("/calendar/templates", {
                  body: { name: item.title, sport: item.sport, dsl: item.dsl },
                });
                setSavedSlug(item.slug);
              } catch {
                setSaveError(true);
              }
            };
            return (
              <details className="journal-fold" open={!compact}>
                <summary>{t("methodology.templates")}</summary>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {(["all", "running", "cycling", "swimming"] as const).map((code) => (
                    <button
                      key={code}
                      type="button"
                      aria-pressed={sportFilter === code}
                      className={
                        sportFilter === code
                          ? "journal-action !w-auto !px-3 !py-1.5 text-xs"
                          : `${SECONDARY_BUTTON} !px-3 !py-1.5 text-xs`
                      }
                      onClick={() => { setSportFilter(code); setCategoryFilter("all"); }}
                    >
                      {code === "all" ? t("planner.allSports") : t(`sport.${code}`)}
                    </button>
                  ))}
                  {categories.length > 1 ? (
                    <select
                      className={`${INPUT} !min-h-[34px] !w-auto !py-1 text-xs`}
                      aria-label={t("planner.templateCategoryLabel")}
                      value={categoryFilter}
                      onChange={(event) => setCategoryFilter(event.target.value)}
                    >
                      <option value="all">{t("templateCategory.all")}</option>
                      {categories.map((cat) => (
                        <option key={cat} value={cat}>
                          {t(`templateCategory.${cat}`)}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  {hasAdvanced ? (
                    <label className="ml-auto flex items-center gap-1.5 text-xs text-[var(--eh-ink-2)]">
                      <input
                        type="checkbox"
                        checked={showAllLevels}
                        onChange={(event) => setShowAllLevels(event.target.checked)}
                      />
                      {t("planner.showAllLevels")}
                    </label>
                  ) : null}
                </div>
                {saveError ? <p role="alert" className={`mt-2 text-xs ${MUTED}`}>{t("common.error")}</p> : null}
                {visibleTemplates.length === 0 ? (
                  <div className="mt-3 space-y-2 rounded-xl bg-[var(--eh-subtle)] p-3 text-xs">
                    <p className="text-[var(--eh-ink-2)]">
                      {t(hasAdvanced ? "planner.advancedOnlyCategory" : "planner.noTemplatesInFilter")}
                    </p>
                    {hasAdvanced && !showAllLevels ? (
                      <button
                        type="button"
                        className={`${SECONDARY_BUTTON} !px-3 !py-1.5 text-xs`}
                        onClick={() => setShowAllLevels(true)}
                      >
                        {t("planner.showAllLevels")}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    {visibleTemplates.map((item) => {
                      const aboveLevel = exceedsExperience(item.min_level, experience);
                      const durationText = item.duration_sec
                        ? formatDuration(item.duration_sec, t("common.noData"), t("unit.hour"), t("unit.minute"))
                        : item.distance_m
                          ? `${Math.round(item.distance_m)} ${t("planner.meters")}`
                          : null;
                      return (
                        <article key={item.slug} className={compact ? SUBTLE_CARD : CARD}>
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-medium">{item.title}</p>
                            <span className="text-[11px] text-[var(--eh-ink-3)]">
                              {t(`sport.${item.sport}`)}
                              {durationText ? ` · ${durationText}` : ""}
                            </span>
                          </div>
                          <p className={`mt-1 text-xs ${BODY}`}>{item.summary}</p>
                          {aboveLevel ? (
                            <p className="mt-1.5 text-[11px] text-[var(--eh-warn)]">
                              {t("planner.levelWarning", { level: t(`experience.${item.min_level}`) })}
                            </p>
                          ) : null}
                          <p className="mt-2 rounded-lg bg-[var(--eh-subtle)] px-2 py-1 text-[11px] text-[var(--eh-ink-2)] whitespace-pre-line">
                            {item.dsl}
                          </p>
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            <Link
                              className={`${SECONDARY_BUTTON} !px-3 !py-1.5 text-xs`}
                              to={`/calendar?template=${encodeURIComponent(item.slug)}`}
                            >
                              {t("methodology.scheduleTemplate")}
                            </Link>
                            {canSaveTemplate ? (
                              <button
                                type="button"
                                className={`${SECONDARY_BUTTON} !px-3 !py-1.5 text-xs`}
                                onClick={() => void savePersonal(item)}
                              >
                                {savedSlug === item.slug
                                  ? t("planner.saved")
                                  : t("planner.saveTemplate")}
                              </button>
                            ) : null}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
                {!compact ? <ThresholdsGuide showLink /> : null}
              </details>
            );
          })() : (!compact ? <ThresholdsGuide showLink /> : null)}

          <details className="journal-fold">
            <summary>{t("methodology.collections")}</summary>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {catalogue.collections.map((collection) => {
                const bySlug = new Map((catalogue.templates ?? []).map((item) => [item.slug, item.title]));
                return (
                  <article key={collection.slug} className={SUBTLE_CARD}>
                    <p className="text-sm font-medium">{collection.title}</p>
                    <p className="mt-1 text-xs leading-snug text-[var(--eh-ink-2)]">{collection.description}</p>
                    <p className="mt-2 text-[11px] text-[var(--eh-ink-3)]">
                      {t("methodology.workouts")}: {collection.workouts.map((slug) => bySlug.get(slug) ?? slug).join(" · ")}
                    </p>
                  </article>
                );
              })}
            </div>
          </details>
        </>
      ) : null}

      {error || catalogueError ? (
        <p role="alert" className={MUTED}>
          {t("common.error")}
        </p>
      ) : null}
    </div>
  );
}

export function MethodologyPage({ onPrepare }: { onPrepare?: (recommendation: Navigator) => void }) {
  const { t } = useTranslation();
  return (
    <main className="journal-page journal-guide">
      <h2 className="text-2xl font-medium tracking-tight">{t("methodology.title")}</h2>
      <div className="mt-2">
        <MethodologyCatalogue onPrepare={onPrepare} />
      </div>
    </main>
  );
}
