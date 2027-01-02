import { WorkoutPurpose } from "../components/WorkoutPurpose";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { normalizeSport } from "../analyticsCards";
import {
  apiRequest,
  type Availability,
  type Methodology,
  type Navigator,
  type WorkoutTemplateItem,
} from "../api";
import { isDemoSession, readSessionToken } from "../authSession";
import { SportIcon } from "../components/StatsIcons";
import { ThresholdsGuide } from "../components/ThresholdsGuide";
import { WorkoutProfileBar } from "../components/WorkoutProfileBar";
import { formatDuration } from "../format";
import { onRovingTabKeyDown, rovingTabIndex } from "../lib/rovingTabs";
import { Link } from "../router";
import {
  BODY,
  CARD,
  INPUT,
  LABEL,
  MUTED,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  SECTION_TITLE,
} from "../styles";
import { LoadPicker } from "../components/LoadPicker";
import { templateLoad, type LoadFilter } from "../workoutTemplates";

const EXPERIENCES = ["beginner_lt_1y", "amateur_1_3y", "experienced_5y_plus"] as const;
const GOALS = ["endurance", "speed", "strength_power"] as const;

type LibraryTab = "templates" | "navigator" | "science";

const AXIS_LABEL_KEYS: Record<string, string> = {
  season_structure: "methodology.seasonStructure",
  intensity_distribution: "methodology.intensityDistribution",
  workout_focus: "methodology.workoutFocus",
};

function readInitialLibraryTab(): LibraryTab {
  if (typeof window === "undefined") return "templates";
  const tab = new URLSearchParams(window.location.search).get("tab");
  if (tab === "navigator" || tab === "science" || tab === "templates") return tab;
  return "templates";
}

export function MethodologyCatalogue({
  compact = false,
  onPrepare,
  initialExperience = "beginner_lt_1y",
  activeTab: controlledTab,
  onTabChange,
}: {
  compact?: boolean;
  onPrepare?: (recommendation: Navigator) => void;
  initialExperience?: string;
  activeTab?: LibraryTab;
  onTabChange?: (tab: LibraryTab) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en" : "ru";
  const [internalTab, setInternalTab] = useState<LibraryTab>(readInitialLibraryTab);
  const tab = controlledTab ?? internalTab;
  const setTab = onTabChange ?? setInternalTab;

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
  const [collectionSlug, setCollectionSlug] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [load, setLoad] = useState<LoadFilter>("all");
  const [showAllTemplates, setShowAllTemplates] = useState(false);
  const [openDslSlug, setOpenDslSlug] = useState<string | null>(null);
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

  const blocked = useMemo(() => {
    const result: string[] = [];
    if (!availability) return result;
    for (const [axis, options] of Object.entries(availability)) {
      for (const [code, allowed] of Object.entries(options)) {
        if (allowed) continue;
        const axisOptions = catalogue?.axes[axis as keyof Methodology["axes"]] ?? [];
        result.push(axisOptions.find((option) => option.code === code)?.title ?? code);
      }
    }
    return result;
  }, [availability, catalogue]);

  const templateTitleBySlug = useMemo(
    () => new Map((catalogue?.templates ?? []).map((item) => [item.slug, item.title])),
    [catalogue?.templates],
  );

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

  if (compact) {
    return (
      <div className="method-content">
        <section aria-label={t("methodology.navigator")}>
          <h3 className={SECTION_TITLE}>{t("methodology.navigator")}</h3>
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
            <div className="method-result mt-4" aria-live="polite">
              <h3>{t("methodology.recommended")}</h3>
              <p>{t(`methodology.guide.${experience}.${goal}`, { defaultValue: navigator.summary })}</p>
              {!(experience === "beginner_lt_1y" && goal === "endurance") &&
                navigator.cautions.map(caution => <p className={BODY} key={caution}>{caution}</p>)}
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
        </section>

        {error || catalogueError ? (
          <p role="alert" className={MUTED}>
            {t("common.error")}
          </p>
        ) : null}
      </div>
    );
  }

  const allTemplates = catalogue?.templates ?? [];
  const activeCollection = (catalogue?.collections ?? []).find((c) => c.slug === collectionSlug) ?? null;
  const collectionSet = activeCollection ? new Set(activeCollection.workouts) : null;
  const sportFiltered = allTemplates.filter(
    (item) =>
      (sportFilter === "all" ||
        item.sport === sportFilter ||
        Boolean(item.brick_sessions?.some((leg) => leg.sport === sportFilter))) &&
      (!collectionSet || collectionSet.has(item.slug)),
  );
  const categories = [...new Set(sportFiltered.map((item) => item.category))];
  const normalizedQuery = searchQuery.trim().toLowerCase().replace("₂", "2");
  const categoryFiltered = sportFiltered.filter((item) => {
    if (categoryFilter !== "all" && item.category !== categoryFilter) return false;
    if (!normalizedQuery) return true;
    return (
      t("templateCategory." + item.category).toLowerCase().includes(normalizedQuery) ||
      (item.category === "vo2" && ["vo2", "vo2max", "мпк"].includes(normalizedQuery)) ||
      item.title.toLowerCase().includes(normalizedQuery) ||
      item.summary.toLowerCase().includes(normalizedQuery) ||
      item.dsl.toLowerCase().includes(normalizedQuery)
    );
  });
  const visibleTemplates = categoryFiltered.filter(item => load === "all" || templateLoad(item) === load);
  const isFiltered = Boolean(load !== "all" || collectionSlug || normalizedQuery || sportFilter !== "all" || categoryFilter !== "all");
  const INITIAL_VISIBLE = 6;
  const displayedTemplates = showAllTemplates || isFiltered
    ? visibleTemplates
    : visibleTemplates.slice(0, INITIAL_VISIBLE);
  const hiddenCount = visibleTemplates.length - displayedTemplates.length;

  return (
    <div className="lib-content">
      {tab === "templates" && (
        <div className="lib-stack">
          {catalogue && catalogue.collections.length > 0 && (
            <section className="lib-section" aria-labelledby="lib-collections-title">
              <div className="lib-section-head">
                <div>
                  <h3 id="lib-collections-title">{t("methodology.collections")}</h3>
                  <p className="stats-card-sub">{t("methodology.collectionsSub")}</p>
                </div>
                {activeCollection && (
                  <button
                    type="button"
                    className="journal-link text-xs"
                    onClick={() => setCollectionSlug(null)}
                  >
                    {t("methodology.clearCollection")}
                  </button>
                )}
              </div>
              <div className="lib-collections-strip">
                {catalogue.collections.map((collection) => {
                  const selected = collectionSlug === collection.slug;
                  return (
                    <button
                      key={collection.slug}
                      type="button"
                      aria-pressed={selected}
                      className={`lib-collection-card${selected ? " is-active" : ""}`}
                      onClick={() => {
                        setCollectionSlug(selected ? null : collection.slug);
                        setSportFilter("all");
                        setCategoryFilter("all");
                        setLoad("all");
                        setSearchQuery("");
                      }}
                    >
                      <div className="lib-collection-top">
                        <strong>{collection.title}</strong>
                        <span className="settings-pill">
                          {t("stats.sessionsCount", { count: collection.workouts.length })}
                        </span>
                      </div>
                      <p className="lib-collection-desc">{collection.description}</p>
                      <span className="sr-only">
                        {collection.workouts
                          .map((slug) => templateTitleBySlug.get(slug) ?? slug)
                          .join(" · ")}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section className="lib-section" aria-labelledby="lib-templates-title">
            <div className="lib-section-head">
              <div>
                <h3 id="lib-templates-title">{t("methodology.templates")}</h3>
                <p className="stats-card-sub">
                  {activeCollection
                    ? t("methodology.filteredByCollection", { title: activeCollection.title })
                    : t("methodology.templatesSub")}
                </p>
              </div>
              <LoadPicker value={load} onChange={setLoad} />
            </div>

            <div className="lib-filter-bar">
              <div className="lib-sport-chips" role="group" aria-label={t("planner.allSports")}>
                {(["all", "running", "cycling", "swimming"] as const).map((code) => (
                  <button
                    key={code}
                    type="button"
                    aria-pressed={sportFilter === code}
                    className={`lib-sport-chip${sportFilter === code ? " is-active" : ""}`}
                    onClick={() => {
                      setSportFilter(code);
                      setCategoryFilter("all");
                    }}
                  >
                    {code !== "all" && <SportIcon sport={normalizeSport(code)} size={14} />}
                    <span>{code === "all" ? t("planner.allSports") : t(`sport.${code}`)}</span>
                  </button>
                ))}
              </div>

              <div className="lib-filter-inputs">
                <input
                  type="search"
                  className={`${INPUT} !min-h-[36px] !py-1 text-xs lib-search`}
                  placeholder={t("methodology.searchPlaceholder")}
                  aria-label={t("methodology.searchPlaceholder")}
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                />
                {categories.length > 1 ? (
                  <select
                    className={`${INPUT} !min-h-[36px] !w-auto !py-1 text-xs`}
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
              </div>
            </div>

            {saveError ? <p role="alert" className={`mt-2 text-xs ${MUTED}`}>{t("common.error")}</p> : null}

            {!catalogue && !catalogueError ? (
              <p role="status" className={MUTED}>{t("common.loading")}</p>
            ) : visibleTemplates.length === 0 ? (
              <div className="stats-card lib-empty-state">
                <p className="text-sm text-[var(--eh-ink-2)]">
                  {t("planner.noTemplatesInFilter")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {isFiltered && (
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      onClick={() => {
                        setLoad("all");
                        setCollectionSlug(null);
                        setSearchQuery("");
                        setSportFilter("all");
                        setCategoryFilter("all");
                      }}
                    >
                      {t("methodology.resetFilters")}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="lib-templates-grid">
                  {displayedTemplates.map((item) => {
                    const effort = templateLoad(item);
                    const sportGroup = normalizeSport(item.sport);
                    const dslOpen = openDslSlug === item.slug;
                    const durationText = item.duration_sec
                      ? formatDuration(item.duration_sec, t("common.noData"), t("unit.hour"), t("unit.minute"))
                      : item.distance_m
                        ? `${Math.round(item.distance_m)} ${t("planner.meters")}`
                        : null;
                    return (
                      <article key={item.slug} className="lib-template-card" data-sport={item.sport}>
                        <div className="lib-template-head">
                          <span className={`stats-sport-icon-box stats-sport-icon-sm${item.sport === "running" ? " is-accent" : ""}`}>
                            <SportIcon sport={sportGroup} size={15} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <h4 className="lib-template-title">{item.title}</h4>
                            <div className="lib-template-meta">
                              <span>
                                {item.brick_sessions && item.brick_sessions.length > 0
                                  ? [...new Set(item.brick_sessions.map((leg) => leg.sport))]
                                      .map((s) => t(`sport.${s}`))
                                      .join(" + ")
                                  : t(`sport.${item.sport}`)}
                              </span>
                              {durationText ? <span>· {durationText}</span> : null}
                              <span>· {t(`templateCategory.${item.category}`, { defaultValue: item.category })}</span>
                            </div>
                          </div>
                          <span className={`lib-level-pill${effort !== "base" ? " is-warn" : ""}`}>
                            {t("effort." + effort)}
                          </span>
                        </div>

                        <p className="lib-template-summary">{item.summary}</p>

                        {item.brick_sessions && item.brick_sessions.length > 0 ? (
                          <div className="space-y-1.5">
                            {item.brick_sessions.map((leg, idx) => (
                              <div key={idx} className="space-y-0.5">
                                <div className="text-[11px] font-medium text-[var(--eh-ink-2)]">
                                  {leg.title}
                                </div>
                                <WorkoutProfileBar dsl={leg.dsl} />
                              </div>
                            ))}
                          </div>
                        ) : (
                          <WorkoutProfileBar dsl={item.dsl} />
                        )}

                        {effort !== "base" ? (
                          <p className="lib-template-warn">
                            {t("effort." + effort + "Hint")}
                          </p>
                        ) : null}

                        <details className="text-sm">
                          <summary className="cursor-pointer font-semibold">{t("purpose.open")}</summary>
                          <WorkoutPurpose item={{ ...item, scienceIds: item.science_ids }} science={catalogue?.science} />
                        </details>
                        {dslOpen && (
                          item.brick_sessions && item.brick_sessions.length > 0 ? (
                            <div className="space-y-1.5">
                              {item.brick_sessions.map((leg, idx) => (
                                <div key={idx}>
                                  <div className="text-[11px] font-medium text-[var(--eh-ink-2)]">
                                    {leg.title}
                                  </div>
                                  <code className="lib-template-dsl">{leg.dsl}</code>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <code className="lib-template-dsl">{item.dsl}</code>
                          )
                        )}

                        <div className="lib-template-actions">
                          <Link
                            className={`${PRIMARY_BUTTON} !min-h-[34px] !px-3.5 !py-1 text-xs`}
                            to={`/calendar?template=${encodeURIComponent(item.slug)}`}
                          >
                            {t("methodology.scheduleTemplate")}
                          </Link>
                          {canSaveTemplate && !(item.brick_sessions && item.brick_sessions.length > 0) ? (
                            <button
                              type="button"
                              className={`${SECONDARY_BUTTON} !min-h-[34px] !px-3 !py-1 text-xs`}
                              onClick={() => void savePersonal(item)}
                            >
                              {savedSlug === item.slug
                                ? t("planner.saved")
                                : t("planner.saveTemplate")}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="lib-dsl-toggle"
                            aria-expanded={dslOpen}
                            onClick={() => setOpenDslSlug(dslOpen ? null : item.slug)}
                          >
                            {dslOpen ? t("methodology.hideSteps") : t("methodology.showSteps")}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
                {!isFiltered && visibleTemplates.length > INITIAL_VISIBLE && (
                  <div className="lib-more-row">
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      onClick={() => setShowAllTemplates((prev) => !prev)}
                    >
                      {showAllTemplates
                        ? t("settings.less")
                        : t("methodology.showMoreTemplates", { count: hiddenCount })}
                    </button>
                  </div>
                )}
              </>
            )}
          </section>

          <div className="stats-card lib-banner-cta">
            <div className="min-w-0">
              <h4>{t("methodology.seasonBannerTitle")}</h4>
              <p className="stats-card-sub">{t("methodology.subtitle")}</p>
            </div>
            <button
              type="button"
              className={SECONDARY_BUTTON}
              onClick={() => setTab("navigator")}
            >
              {t("methodology.tabNavigator")} →
            </button>
          </div>
        </div>
      )}

      {tab === "navigator" && (
        <div className="lib-stack">
          <section className="stats-card lib-picker-card" aria-label={t("methodology.navigator")}>
            <div className="stats-card-head">
              <div>
                <h3>{t("methodology.navigator")}</h3>
                <p className="stats-card-sub">{t("methodology.subtitle")}</p>
              </div>
            </div>

            <div className="lib-choice-groups">
              <div className="lib-choice-block">
                <span className={LABEL} id="lib-exp-label">{t("methodology.experience")}</span>
                <div className="lib-choice-grid" role="radiogroup" aria-labelledby="lib-exp-label">
                  {EXPERIENCES.map((item) => (
                    <button
                      key={item}
                      type="button"
                      role="radio"
                      aria-checked={experience === item}
                      className={`lib-choice-tile${experience === item ? " is-active" : ""}`}
                      onClick={() => setExperience(item)}
                    >
                      <strong>{t(`experience.${item}`)}</strong>
                    </button>
                  ))}
                </div>
              </div>

              <div className="lib-choice-block">
                <span className={LABEL} id="lib-goal-label">{t("methodology.goal")}</span>
                <div className="lib-choice-grid" role="radiogroup" aria-labelledby="lib-goal-label">
                  {GOALS.map((item) => (
                    <button
                      key={item}
                      type="button"
                      role="radio"
                      aria-checked={goal === item}
                      className={`lib-choice-tile${goal === item ? " is-active" : ""}`}
                      onClick={() => setGoal(item)}
                    >
                      <strong>{t(`goal.${item}`)}</strong>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {navigator ? (
              <div className="lib-rec-panel" aria-live="polite">
                <div className="lib-rec-head">
                  <div>
                    <span className="analytics-eyebrow">{t("methodology.recommended")}</span>
                    <p className="lib-rec-summary">
                      {t(`methodology.guide.${experience}.${goal}`, { defaultValue: navigator.summary })}
                    </p>
                  </div>
                </div>

                <dl className="lib-rec-kpis">
                  <div className="lib-rec-kpi">
                    <dt>{t("methodology.seasonStructure")}</dt>
                    <dd>{t(`season.${navigator.recommended.season_structure}`)}</dd>
                  </div>
                  <div className="lib-rec-kpi">
                    <dt>{t("methodology.intensityDistribution")}</dt>
                    <dd>{t(`distribution.${navigator.recommended.intensity_distribution}`)}</dd>
                  </div>
                  <div className="lib-rec-kpi">
                    <dt>{t("methodology.workoutFocus")}</dt>
                    <dd>{t(`focus.${navigator.recommended.workout_focus}`)}</dd>
                  </div>
                </dl>

                {navigator.cautions.length > 0 && (
                  <div className="lib-rec-cautions">
                    {navigator.cautions.map((caution) => (
                      <p key={caution}>{caution}</p>
                    ))}
                  </div>
                )}

                {blocked.length > 0 ? (
                  <p className="text-xs text-[var(--eh-error)]">
                    {t("methodology.blocked", { options: blocked.join(", ") })}
                  </p>
                ) : (
                  <p className="text-xs text-[var(--eh-ink-3)]">{t("methodology.available")}</p>
                )}

                <div className="lib-rec-actions">
                  {onPrepare && (
                    <button
                      type="button"
                      className="journal-action"
                      onClick={() => onPrepare({ ...navigator, experience, goal })}
                    >
                      {t("methodology.prepare")}
                    </button>
                  )}
                  <span className="text-xs text-[var(--eh-ink-2)]">
                    {t(onPrepare ? "methodology.draft" : "methodology.readOnly")}
                  </span>
                </div>
              </div>
            ) : !error && <p role="status">{t("common.loading")}</p>}

            <p className="mt-4 text-xs text-[var(--eh-ink-2)]">
              {t("methodology.existing")}{" "}
              <Link className="journal-link" to="/calendar">{t("morning.openCalendar")}</Link>
            </p>
          </section>

          {catalogue && Object.keys(catalogue.axes).length > 0 && (
            <section className="lib-section" aria-labelledby="lib-axes-title">
              <div className="lib-section-head">
                <div>
                  <h3 id="lib-axes-title">{t("methodology.axes")}</h3>
                  <p className="stats-card-sub">{t("methodology.axesSub")}</p>
                </div>
              </div>
              <div className="lib-axes-grid">
                {(Object.keys(catalogue.axes) as Array<keyof Methodology["axes"]>).map((axis) => (
                  <div key={axis} className="stats-card">
                    <p className="analytics-eyebrow mb-3">{t(AXIS_LABEL_KEYS[axis])}</p>
                    <ul className="space-y-3">
                      {catalogue.axes[axis].map((option) => {
                        const isRec = navigator?.recommended[axis] === option.code;
                        return (
                          <li key={option.code} className={`lib-axis-item${isRec ? " is-rec" : ""}`}>
                            <div className="flex items-center justify-between gap-2">
                              <strong className="text-sm text-[var(--eh-ink)]">{option.title}</strong>
                              {isRec && (
                                <span className="settings-pill settings-pill-ok">
                                  {t("methodology.recBadge")}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-[var(--eh-ink-2)]">
                              {option.description}
                            </p>
                            {option.caution ? (
                              <p className="mt-1 text-[11px] text-[var(--eh-warn)]">
                                {t("methodology.cautionLabel")}: {option.caution}
                              </p>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {tab === "science" && (
        <div className="lib-stack">
          <section className="lib-section" aria-labelledby="lib-science-title">
            <div className="lib-section-head">
              <div>
                <h3 id="lib-science-title">{t("methodology.science")}</h3>
                <p className="stats-card-sub">{t("methodology.scienceSub")}</p>
              </div>
            </div>
            {catalogue ? (
              catalogue.science.length > 0 ? (
                <div className="lib-science-grid">
                  {catalogue.science.map((card) => {
                    const level = card.evidence_level.toLowerCase();
                    const levelKey = `methodology.evidence${card.evidence_level[0].toUpperCase()}${card.evidence_level.slice(1)}`;
                    return (
                      <article key={card.id} className="stats-card lib-science-card">
                        <div className="lib-science-top">
                          <span className={`lib-evidence-pill is-${level}`}>
                            {t("methodology.evidence")}: {t(levelKey)}
                          </span>
                        </div>
                        <h4 className="lib-science-title">{card.title}</h4>
                        <p className={`lib-science-body ${BODY}`}>{card.summary}</p>
                        <div className="lib-science-sources">
                          <span className="analytics-eyebrow">{t("methodology.sources")}</span>
                          <div className="lib-source-chips">
                            {card.sources.map((src) => (
                              <span key={src} className="lib-source-chip">{src}</span>
                            ))}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <p className={MUTED}>{t("common.noData")}</p>
              )
            ) : !catalogueError ? (
              <p role="status" className={MUTED}>{t("common.loading")}</p>
            ) : null}
          </section>

          <ThresholdsGuide expanded showLink />
        </div>
      )}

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
  const [tab, setTab] = useState<LibraryTab>(readInitialLibraryTab);

  return (
    <main className="journal-page journal-guide">
      <div className="stats-page-head">
        <div>
          <h1>{t("methodology.pageTitle")}</h1>
          <p className="stats-page-sub">{t("methodology.pageSubtitle")}</p>
        </div>
        {!import.meta.env.SSR && <div className="stats-mode-tabs" role="tablist" aria-label={t("methodology.pageTitle")}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "templates"}
            tabIndex={rovingTabIndex(tab === "templates")}
            className={tab === "templates" ? "stats-tab active" : "stats-tab"}
            onClick={() => setTab("templates")}
            onKeyDown={onRovingTabKeyDown}
          >
            {t("methodology.tabTemplates")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "navigator"}
            tabIndex={rovingTabIndex(tab === "navigator")}
            className={tab === "navigator" ? "stats-tab active" : "stats-tab"}
            onClick={() => setTab("navigator")}
            onKeyDown={onRovingTabKeyDown}
          >
            {t("methodology.tabNavigator")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "science"}
            tabIndex={rovingTabIndex(tab === "science")}
            className={tab === "science" ? "stats-tab active" : "stats-tab"}
            onClick={() => setTab("science")}
            onKeyDown={onRovingTabKeyDown}
          >
            {t("methodology.tabScience")}
          </button>
        </div>}
      </div>

      {!import.meta.env.SSR && <MethodologyCatalogue
        onPrepare={onPrepare}
        activeTab={tab}
        onTabChange={setTab}
      />}
      <section className={CARD}>
        <h3>{t("publicPage.guide")}</h3>
        <p className={BODY}>{t("publicPage.libraryDescription")}</p>
        <ul className="mt-3 list-disc space-y-2 pl-5">
          {[0, 1, 2].map(i => <li key={i} className={BODY}>{t(`publicPage.goals.${i}`)}</li>)}
        </ul>
        {import.meta.env.SSR && <p className={MUTED}>{t("publicPage.js")}</p>}
      </section>
    </main>
  );
}
