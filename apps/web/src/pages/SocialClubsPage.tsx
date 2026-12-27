import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ApiError,
  apiRequest,
  type AchievementCatalogItem,
  type Activity,
  type Challenge,
  type ChallengeDetail,
  type Club,
  type EarnedAchievement,
  type FeedbackMessage,
  type PrivacyZone,
  type PublicCard,
  type Survey,
} from "../api";
import { formatDistance, formatDuration, journalDate } from "../format";
import { CardDiscussion } from "../components/CardDiscussion";
import { TrainingPodsPanel } from "../components/TrainingPodsPanel";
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
  SUBTLE_CARD,
} from "../styles";

const MODES = ["moving_time", "normalized_load", "plan_adherence", "mono_sport_distance", "mono_sport_elevation"] as const;
const CHALLENGE_SPORTS = ["running", "cycling", "swimming"] as const;

export function SocialClubsPage({ hasSession }: { hasSession: boolean }) {
  const { t, i18n } = useTranslation();
  const noData = t("common.noData");
  const tabs = ["feed", "group", "club", "share", "coach"] as const;
  const [tab, setTab] = useState<typeof tabs[number]>(() =>
    new URLSearchParams(window.location.search).get("pod") ? "group" : "feed");
  const [publishing, setPublishing] = useState(false);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [cards, setCards] = useState<PublicCard[]>([]);
  const [clubs, setClubs] = useState<Club[]>([]);
  const [zones, setZones] = useState<PrivacyZone[]>([]);
  const [achievements, setAchievements] = useState<{
    catalog: AchievementCatalogItem[];
    earned: EarnedAchievement[];
  }>({ catalog: [], earned: [] });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [zoneForm, setZoneForm] = useState({ label: "", lat: "", lon: "", radius_m: "" });
  const [publishForm, setPublishForm] = useState({ activity_id: "", caption: "", club_id: "" });
  const [clubForm, setClubForm] = useState({ name: "", timezone: "Europe/Moscow", description: "" });
  const [joining, setJoining] = useState(false);
  const [joinClubId, setJoinClubId] = useState("");

  const [challengeForm, setChallengeForm] = useState({
    club_id: "",
    name: "",
    mode: "moving_time",
    sport_filter: "",
    target_value: "60",
    starts_on: new Date().toISOString().slice(0, 10),
    ends_on: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
    reward_type: "",
    reward_code_template: "",
    draw_date: "",
    indoor_allowed: true,
    require_device_file: false,
  });
  const [currentEvents, setCurrentEvents] = useState<Challenge[]>([]);
  const [manualId, setManualId] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [challengeDetail, setChallengeDetail] = useState<ChallengeDetail | null>(null);
  const [consent, setConsent] = useState(false);

  const [surveyActivity, setSurveyActivity] = useState("");
  const [surveyForm, setSurveyForm] = useState({ rpe: 5, feel: 3, pain_flag: false, note: "" });
  const [surveyState, setSurveyState] = useState<Survey | null>(null);
  const [feedbackActivity, setFeedbackActivity] = useState("");
  const [messages, setMessages] = useState<FeedbackMessage[]>([]);
  const [messageBody, setMessageBody] = useState("");

  function fail(caught: unknown) {
    const status = caught instanceof ApiError ? caught.status : 0;
    setError(t(`errors.${status}`, { defaultValue: t("errors.default") }));
  }

  const reload = useCallback(async () => {
    if (!hasSession) return;
    const [activityList, cardList, clubList, zoneList, achievementList, eventList] = await Promise.allSettled([
      apiRequest<{ items: Activity[] }>("/activities?limit=50"),
      apiRequest<PublicCard[]>("/social/cards"),
      apiRequest<Club[]>("/clubs"),
      apiRequest<PrivacyZone[]>("/privacy-zones"),
      apiRequest<{ catalog: AchievementCatalogItem[]; earned: EarnedAchievement[] }>(
        "/achievements",
      ),
      apiRequest<Challenge[]>("/clubs/current-challenges"),
    ]);
    if (activityList.status === "fulfilled") {
      setActivities(Array.isArray(activityList.value?.items) ? activityList.value.items : []);
    }
    if (cardList.status === "fulfilled") {
      setCards(Array.isArray(cardList.value) ? cardList.value : []);
    }
    if (clubList.status === "fulfilled") {
      setClubs(Array.isArray(clubList.value) ? clubList.value : []);
    }
    if (zoneList.status === "fulfilled") {
      setZones(Array.isArray(zoneList.value) ? zoneList.value : []);
    }
    if (achievementList.status === "fulfilled") {
      const val = achievementList.value;
      setAchievements({
        catalog: Array.isArray(val?.catalog) ? val.catalog : [],
        earned: Array.isArray(val?.earned) ? val.earned : [],
      });
    }
    if (eventList.status === "fulfilled") {
      const list = Array.isArray(eventList.value) ? eventList.value : [];
      setCurrentEvents(list);
      setChallengeId(previous => previous || list[0]?.id || "");
    }
    const failure = [activityList, cardList, clubList, zoneList, achievementList, eventList].find(
      (result) => result.status === "rejected",
    );
    if (failure?.status === "rejected") fail(failure.reason);
  }, [hasSession, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    setChallengeDetail(null);
    if (!challengeId) return;
    const abort = new AbortController();
    void apiRequest<ChallengeDetail>(`/challenges/${challengeId}`, { signal: abort.signal })
      .then(detail => { if (!abort.signal.aborted) setChallengeDetail(detail); })
      .catch(caught => { if (!abort.signal.aborted) fail(caught); });
    return () => abort.abort();
  }, [challengeId, t]);

  async function addZone(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    try {
      const zone = await apiRequest<PrivacyZone>("/privacy-zones", {
        body: {
          label: zoneForm.label,
          lat: Number(zoneForm.lat),
          lon: Number(zoneForm.lon),
          radius_m: Number(zoneForm.radius_m),
        },
      });
      setZones((current) => [...current, zone]);
      setZoneForm({ label: "", lat: "", lon: "", radius_m: "" });
    } catch (caught) {
      fail(caught);
    }
  }

  async function deleteZone(id: string) {
    setError(null);
    try {
      await apiRequest<void>(`/privacy-zones/${id}`, { method: "DELETE" });
      setZones((current) => current.filter((zone) => zone.id !== id));
    } catch (caught) {
      fail(caught);
    }
  }

  const eligible = activities.filter(a => !a.auto_share_blocked && !cards.some(c => c.activity_id === a.id));
  const audience = clubs.find(c => c.id === publishForm.club_id);
  const canPublish = hasSession && !publishing && eligible.some(a => a.id === publishForm.activity_id)
    && (!publishForm.club_id || !!audience);

  async function publishCard(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!canPublish) return;
    setPublishing(true);
    setNotice(null);
    try {
      const card = await apiRequest<PublicCard>(
        `/social/activities/${publishForm.activity_id}/publish`,
        {
          body: {
            caption: publishForm.caption || null,
            club_id: publishForm.club_id || null,
          },
        },
      );
      setCards((current) => [card, ...current]);
      setPublishForm({ activity_id: "", caption: "", club_id: "" });
      setNotice(t("social.publishSuccess"));
      setTab("feed");
    } catch (caught) {
      fail(caught);
    } finally {
      setPublishing(false);
    }
  }

  async function createClub(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const club = await apiRequest<Club>("/clubs", {
        body: {
          name: clubForm.name,
          timezone: clubForm.timezone,
          description: clubForm.description || null,
        },
      });
      setClubs((current) => [...current, club]);
      setNotice(t("social.createdClub", { name: club.name }));
      setClubForm({ name: "", timezone: clubForm.timezone, description: "" });
    } catch (caught) {
      fail(caught);
    }
  }

  async function joinClub() {
    if (!joinClubId.trim() || joining) return;
    setJoining(true);
    setError(null);
    setNotice(null);
    try {
      const club = await apiRequest<Club>(`/clubs/${encodeURIComponent(joinClubId.trim())}/join`, { method: "POST" });
      setClubs((current) => [...current.filter((item) => item.id !== club.id), club]);
      setJoinClubId("");
      setTab("feed");
      setNotice(t("social.joined", { name: club.name }));
      await reload();
    } catch (caught) {
      fail(caught);
    } finally {
      setJoining(false);
    }
  }

  async function createChallenge(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challengeForm.club_id) return;
    try {
      const challenge = await apiRequest<Challenge>(
        `/clubs/${challengeForm.club_id}/challenges`,
        {
          body: {
            name: challengeForm.name,
            mode: challengeForm.mode,
            sport_filter: challengeForm.sport_filter || null,
            target_value: Number(challengeForm.target_value),
            starts_on: challengeForm.starts_on,
            ends_on: challengeForm.ends_on,
            reward_type: challengeForm.reward_type || null,
            reward_code_template: challengeForm.reward_code_template || null,
            draw_date: challengeForm.draw_date
              ? new Date(challengeForm.draw_date).toISOString()
              : null,
            indoor_allowed: challengeForm.indoor_allowed,
            require_device_file: challengeForm.require_device_file,
          },
        },
      );
      setChallengeId(challenge.id);
      setTab("feed");
      await reload();
    } catch (caught) {
      fail(caught);
    }
  }

  async function joinChallenge() {
    if (!challengeId) return;
    try {
      const result = await apiRequest<{ created: boolean; entry: ChallengeDetail["entry"] }>(
        `/challenges/${challengeId}/join`,
        { body: { sponsor_consent: consent } },
      );
      setChallengeDetail((current) =>
        current && result.entry ? { ...current, entry: result.entry } : current,
      );
    } catch (caught) {
      fail(caught);
    }
  }

  async function recomputeChallenge() {
    if (!challengeId) return;
    try {
      const entry = await apiRequest<ChallengeDetail["entry"]>(
        `/challenges/${challengeId}/recompute`,
        { method: "POST" },
      );
      setChallengeDetail((current) => (current ? { ...current, entry } : current));
    } catch (caught) {
      fail(caught);
    }
  }

  async function evaluateAchievements() {
    try {
      await apiRequest<{ awarded: Array<Record<string, unknown>> }>("/achievements/evaluate", {
        method: "POST",
      });
      await reload();
    } catch (caught) {
      fail(caught);
    }
  }

  async function loadSurvey(activityId: string) {
    setSurveyActivity(activityId);
    setSurveyState(null);
    if (!activityId) return;
    try {
      setSurveyState(await apiRequest<Survey>(`/activities/${activityId}/survey`));
    } catch (caught) {
      if (!(caught instanceof ApiError && caught.status === 404)) fail(caught);
    }
  }

  async function saveSurvey(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!surveyActivity) return;
    try {
      const survey = await apiRequest<Survey>(`/activities/${surveyActivity}/survey`, {
        body: surveyForm,
      });
      setSurveyState(survey);
      setNotice(t("social.surveySaved"));
    } catch (caught) {
      fail(caught);
    }
  }

  async function loadFeedback(activityId: string) {
    setFeedbackActivity(activityId);
    setMessages([]);
    if (!activityId) return;
    try {
      const data = await apiRequest<{ messages: FeedbackMessage[] }>(
        `/activities/${activityId}/feedback`,
      );
      setMessages(data.messages);
    } catch (caught) {
      fail(caught);
    }
  }

  async function sendFeedback(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!feedbackActivity || !messageBody.trim()) return;
    try {
      const message = await apiRequest<FeedbackMessage>(
        `/activities/${feedbackActivity}/feedback`,
        { body: { body: messageBody } },
      );
      setMessages((current) => [...current, message]);
      setMessageBody("");
    } catch (caught) {
      fail(caught);
    }
  }

  const activityLabel = (activity: Activity) =>
    `${journalDate(activity.start_at, i18n.language)} · ${t(`sport.${activity.sport}`, {
      defaultValue: activity.sport,
    })}${activity.duration_sec == null ? "" : " · " + formatDuration(activity.duration_sec, noData, t("unit.hour"), t("unit.minute"))}`;

  return (
    <main className="journal-page community">
      <header className="max-w-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-2xl font-medium tracking-tight">{t("social.title")}</h2>
          {hasSession && <nav aria-label={t("nav.community")} className="flex flex-wrap gap-x-4 text-sm">
            <Link className="journal-link" to="/community">{t("nav.community")} →</Link>
            <Link className="journal-link" to="/community?view=clubs">{t("groups.directory")} →</Link>
            <Link className="journal-link" to="/community?view=segments">{t("community.views.segments")} →</Link>
          </nav>}
        </div>
        <nav aria-label={t("social.title")} className="community-tabs">
          {tabs.map(id => <button type="button" key={id} aria-pressed={tab === id}
            onClick={() => { setTab(id); setNotice(null); }}>
            {t(id === "club" && clubs.length ? "social.tab_clubHelp" : "social.tab_" + id)}
          </button>)}
        </nav>
        <p className={BODY}>{t("social.help_" + tab)}</p>
        {!hasSession ? <p className={`mt-2 ${MUTED}`}>{t("common.loginRequired")}</p> : null}
      </header>

      {error ? (
        <p role="alert" className="mt-4 text-sm text-[var(--eh-error)]">
          {error}
        </p>
      ) : null}
      {notice ? <p role="status" className="mt-2 text-sm text-[var(--eh-ink-2)]">{notice}</p> : null}

      <div hidden={tab !== "group"}><TrainingPodsPanel hasSession={hasSession} /></div>

      <div hidden={tab !== "feed"}>
        <section className={`mt-6 ${CARD}`}>
          <h3 className={SECTION_TITLE}>{t("social.challengesTitle")}</h3>
          {currentEvents.length > 0 && <label className="mt-2 grid gap-1">
            <span className={LABEL}>{t("social.currentChallenge")}</span>
            <select className={INPUT} value={challengeId} onChange={e => setChallengeId(e.target.value)}>
              {!currentEvents.some(c => c.id === challengeId) && <option value={challengeId}>{challengeDetail?.challenge.name || challengeId}</option>}
              {currentEvents.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>}
          {challengeDetail ? (
            <div className={`mt-4 ${SUBTLE_CARD}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-medium">{challengeDetail.challenge.name}</p>
                <Link
                  to={`/c/${challengeDetail.challenge.slug}`}
                  className="text-xs underline decoration-[var(--eh-border-strong)] underline-offset-4"
                >
                  {t("social.challengesPublicLink")}
                </Link>
              </div>
              <p className="text-xs text-[var(--eh-ink-3)]">
                {t(`mode.${challengeDetail.challenge.mode}`)} ·{" "}
                {t("social.challengesParticipants", { count: challengeDetail.participant_count })} ·{" "}
                {t("social.challengesTarget")}: {challengeDetail.challenge.target_value}
              </p>
              {challengeDetail.entry ? (
                <div className="mt-2 text-xs text-[var(--eh-ink-2)]">
                  <p>
                    {t("social.challengesProgress", {
                      value: challengeDetail.entry.progress_value,
                      target: challengeDetail.entry.target_value,
                    })}
                    {challengeDetail.entry.completed ? ` · ${t("social.challengesCompleted")}` : ""}
                  </p>
                  {challengeDetail.entry.unlocked_promo_code ? (
                    <p>{t("social.challengesPromo", { code: challengeDetail.entry.unlocked_promo_code })}</p>
                  ) : null}
                  {challengeDetail.entry.unlocked_certificate_id ? (
                    <p>
                      {t("social.challengesCertificate", {
                        id: challengeDetail.entry.unlocked_certificate_id,
                      })}
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className="mt-2 space-y-2">
                  <label className="flex items-center gap-2 text-xs text-[var(--eh-ink-2)]">
                    <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
                    {t("social.challengesConsent")}
                  </label>
                  <button type="button" className={PRIMARY_BUTTON} onClick={() => void joinChallenge()}>
                    {t("social.challengesJoin")}
                  </button>
                </div>
              )}
              <button type="button" className={`mt-2 ${SECONDARY_BUTTON}`} onClick={() => void recomputeChallenge()}>
                {t("social.challengesRecompute")}
              </button>
              <p className="mt-2 text-[11px] uppercase tracking-[0.12em] text-[var(--eh-ink-3)]">
                {t("social.challengesLeaderboard")}
              </p>
              {challengeDetail.leaderboard.length === 0 ? (
                <p className={MUTED}>{t("social.challengesEmpty")}</p>
              ) : (
                <ol className="mt-1 space-y-1 text-xs">
                  {challengeDetail.leaderboard.map((row) => (
                    <li key={row.athlete} className="flex justify-between">
                      <span>{row.athlete}</span>
                      <span>
                        {row.progress_value}
                        {row.completed ? ` · ${t("social.challengesCompleted")}` : ""}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ) : (
            <button className="journal-link" onClick={() => setTab("club")}>{t("social.findClub")}</button>
          )}
        </section>

        <section className={`mt-6 ${CARD}`}>
          <h3 className={SECTION_TITLE}>{t("social.cardsTitle")}</h3>
          {cards.length === 0 ? (
            <button className="journal-link" onClick={() => setTab("share")}>{t("social.firstCard")}</button>
          ) : (
            <ul className="mt-3 space-y-2">
              {cards.map((card) => (
                <li key={card.id} className={SUBTLE_CARD}>
                  <p className="text-sm">
                    {card.caption || t(`sport.${card.sport}`, { defaultValue: card.sport })} ·{" "}
                    {formatDuration(card.duration_sec, noData, t("unit.hour"), t("unit.minute"))} ·{" "}
                    {formatDistance(card.distance_m, noData, t("unit.km"), t("unit.m"))}
                  </p>
                  <p className="text-[11px] text-[var(--eh-ink-3)]">
                    {card.start_at?.slice(0, 10) ?? noData} · {card.clipped_track.length} GPS
                  </p>
                  <CardDiscussion id={card.id} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div hidden={tab !== "share"}>
        <section className={`mt-6 ${CARD}`}>
          <h3 className={SECTION_TITLE}>{t("social.publishTitle")}</h3>
          <p className={MUTED}>{t("social.eligible")}</p>
          {!eligible.length && <p>{t("social.noEligible")} <Link className="journal-link" to="/settings">{t("today.import")}</Link></p>}
          <form className="mt-3 grid gap-3" onSubmit={publishCard}>
            <label>{t("social.publishActivity")}
            <select
              className={INPUT}
              aria-label={t("social.publishActivity")}
              required
              value={publishForm.activity_id}
              onChange={(event) => setPublishForm({ ...publishForm, activity_id: event.target.value })}
            >
              <option value="">{t("common.select")}</option>
              {eligible.map((activity) => (
                <option key={activity.id} value={activity.id}>
                  {activityLabel(activity)}
                </option>
              ))}
            </select></label>
            <input
              className={INPUT}
              aria-label={t("social.publishCaption")}
              placeholder={t("social.publishCaption")}
              maxLength={280}
              value={publishForm.caption}
              onChange={(event) => setPublishForm({ ...publishForm, caption: event.target.value })}
            />
            <label>{t("social.audience")}
            <select
              className={INPUT}
              aria-label={t("social.audience")}
              value={publishForm.club_id}
              onChange={(event) => setPublishForm({ ...publishForm, club_id: event.target.value })}
            >
              <option value="">{t("social.mine")}</option>
              {clubs.map((club) => (
                <option key={club.id} value={club.id}>
                  {club.name}
                </option>
              ))}
            </select></label>
            <div className="sharing-preview" aria-live="polite">
              <p>{audience ? t("social.clubSees", { name: audience.name }) : t("social.onlyMe")}</p>
              <p>{t("social.gpsCheck", { count: zones.length })}</p>
              <button className="journal-link" type="button" onClick={() => {
                const privacy = document.querySelector<HTMLDetailsElement>("#gps-zones");
                if (privacy) { privacy.open = true; privacy.querySelector("summary")?.focus(); }
              }}>{t("social.reviewZones")}</button>
            </div>
            <button type="submit" className="journal-action" disabled={!canPublish}>
              {t(audience ? "social.publishSubmit" : "social.saveCard")}
            </button>
          </form>
        </section>
      </div>

      <div hidden={tab !== "club"}>
        <section className={`mt-6 ${CARD}`}>
          <h3 className={SECTION_TITLE}>{t("social.clubsTitle")}</h3>
          {clubs.length === 0 ? (
            <p className={`mt-2 ${MUTED}`}>{t("social.clubsEmpty")}</p>
          ) : (
            <ul className="mt-3 space-y-1 text-sm">
              {clubs.map((club) => (
                <li key={club.id} className="flex justify-between gap-2">
                  <span>{club.name}</span>
                  <span className="text-[var(--eh-ink-3)]">
                    {t("social.clubsMembers", { count: club.members })}
                    <label className="block">{t("social.inviteId")}
                      <input readOnly className={INPUT} onFocus={e => e.currentTarget.select()} value={club.id} />
                    </label>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex gap-2">
            <input
              className={INPUT}
              aria-label={t("social.clubsJoinId")}
              placeholder={t("social.clubsJoinId")}
              disabled={joining}
              value={joinClubId}
              onChange={(event) => setJoinClubId(event.target.value)}
            />
            <button type="button" className={SECONDARY_BUTTON} disabled={!hasSession || joining || !joinClubId.trim()} onClick={() => void joinClub()}>
              {t("social.clubsJoin")}
            </button>
          </div>
          <form className="mt-4 grid gap-2 sm:grid-cols-4" onSubmit={createClub}>
            <input
              className={INPUT}
              aria-label={t("social.clubsName")}
              placeholder={t("social.clubsName")}
              required
              value={clubForm.name}
              onChange={(event) => setClubForm({ ...clubForm, name: event.target.value })}
            />
            <input
              className={INPUT}
              aria-label={t("social.clubsTimezone")}
              placeholder={t("social.clubsTimezone")}
              required
              value={clubForm.timezone}
              onChange={(event) => setClubForm({ ...clubForm, timezone: event.target.value })}
            />
            <input
              className={INPUT}
              aria-label={t("social.clubsDescription")}
              placeholder={t("social.clubsDescription")}
              value={clubForm.description}
              onChange={(event) => setClubForm({ ...clubForm, description: event.target.value })}
            />
            <button type="submit" className={SECONDARY_BUTTON} disabled={!hasSession}>
              {t("social.clubsCreate")}
            </button>
          </form>
        </section>

        <details className={`mt-6 ${CARD}`}>
          <summary className={SECTION_TITLE}>{t("social.challengesManage")}</summary>
          <form className="mt-3 grid gap-2 sm:grid-cols-3" onSubmit={createChallenge}>
            <select
              className={INPUT}
              aria-label={t("social.publishClub")}
              required
              value={challengeForm.club_id}
              onChange={(event) => setChallengeForm({ ...challengeForm, club_id: event.target.value })}
            >
              <option value="">{t("common.select")}</option>
              {clubs.map((club) => (
                <option key={club.id} value={club.id}>
                  {club.name}
                </option>
              ))}
            </select>
            <input
              className={INPUT}
              aria-label={t("social.challengesName")}
              placeholder={t("social.challengesName")}
              required
              value={challengeForm.name}
              onChange={(event) => setChallengeForm({ ...challengeForm, name: event.target.value })}
            />
            <select
              className={INPUT}
              aria-label={t("social.challengesMode")}
              value={challengeForm.mode}
              onChange={(event) => setChallengeForm({ ...challengeForm, mode: event.target.value })}
            >
              {MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {t(`mode.${mode}`)}
                </option>
              ))}
            </select>
            <select
              className={INPUT}
              aria-label={t("social.challengesSport")}
              value={challengeForm.sport_filter}
              onChange={(event) =>
                setChallengeForm({ ...challengeForm, sport_filter: event.target.value })
              }
            >
              <option value="">{t("common.none")}</option>
              {CHALLENGE_SPORTS.map((sport) => (
                <option key={sport} value={sport}>
                  {t(`sport.${sport}`)}
                </option>
              ))}
            </select>
            <input
              className={INPUT}
              aria-label={t("social.challengesTarget")}
              type="number"
              min="1"
              required
              value={challengeForm.target_value}
              onChange={(event) =>
                setChallengeForm({ ...challengeForm, target_value: event.target.value })
              }
            />
            <select
              className={INPUT}
              aria-label={t("social.challengesReward")}
              value={challengeForm.reward_type}
              onChange={(event) =>
                setChallengeForm({ ...challengeForm, reward_type: event.target.value })
              }
            >
              <option value="">{t("social.challengesRewardNone")}</option>
              <option value="promo_code">{t("social.challengesRewardPromo")}</option>
              <option value="certificate">{t("social.challengesRewardCertificate")}</option>
            </select>
            <input
              className={INPUT}
              type="date"
              aria-label={t("social.challengesStart")}
              value={challengeForm.starts_on}
              onChange={(event) =>
                setChallengeForm({ ...challengeForm, starts_on: event.target.value })
              }
            />
            <input
              className={INPUT}
              type="date"
              aria-label={t("social.challengesEnd")}
              value={challengeForm.ends_on}
              onChange={(event) => setChallengeForm({ ...challengeForm, ends_on: event.target.value })}
            />
            <input
              className={INPUT}
              type="datetime-local"
              aria-label={t("social.challengesDraw")}
              value={challengeForm.draw_date}
              onChange={(event) =>
                setChallengeForm({ ...challengeForm, draw_date: event.target.value })
              }
            />
            {challengeForm.reward_type === "promo_code" ? (
              <input
                className={INPUT}
                aria-label={t("social.challengesCode")}
                placeholder={t("social.challengesCode")}
                value={challengeForm.reward_code_template}
                onChange={(event) =>
                  setChallengeForm({ ...challengeForm, reward_code_template: event.target.value })
                }
              />
            ) : null}
            <label className="flex items-center gap-2 text-xs text-[var(--eh-ink-2)]">
              <input
                type="checkbox"
                checked={challengeForm.indoor_allowed}
                onChange={(event) =>
                  setChallengeForm({ ...challengeForm, indoor_allowed: event.target.checked })
                }
              />
              {t("social.challengesIndoor")}
            </label>
            <label className="flex items-center gap-2 text-xs text-[var(--eh-ink-2)]">
              <input
                type="checkbox"
                checked={challengeForm.require_device_file}
                onChange={(event) =>
                  setChallengeForm({ ...challengeForm, require_device_file: event.target.checked })
                }
              />
              {t("social.challengesDeviceFile")}
            </label>
            <button type="submit" className={PRIMARY_BUTTON} disabled={!hasSession}>
              {t("social.challengesCreate")}
            </button>
          </form>

          <div className="mt-4 flex flex-wrap items-end gap-2">
            <label className="block space-y-1">
              <span className={LABEL}>{t("social.challengesId")}</span>
              <input
                className={`${INPUT} w-full max-w-xs`}
                value={manualId}
                onChange={(event) => setManualId(event.target.value)}
              />
            </label>
            <button
              type="button"
              className={SECONDARY_BUTTON}
              onClick={() => { setChallengeId(manualId.trim()); setTab("feed"); }}
              disabled={!manualId.trim()}
            >
              {t("social.challengesOpen")}
            </button>
          </div>

        </details>
      </div>
      <details hidden={tab !== "share"} id="gps-zones" className={`mt-4 ${CARD}`}>
        <summary className={SECTION_TITLE}>{t("social.privacyTitle")}</summary>
        <p className={`mt-1 text-xs ${MUTED}`}>{t("social.privacyHint")}</p>
        {zones.length === 0 ? (
          <p className={`mt-2 ${MUTED}`}>{t("social.privacyEmpty")}</p>
        ) : (
          <ul className="mt-3 space-y-1 text-sm">
            {zones.map((zone) => (
              <li key={zone.id} className="flex items-center justify-between gap-2">
                <span>
                  {zone.label} · {zone.lat.toFixed(4)}, {zone.lon.toFixed(4)} · {zone.radius_m} {t("unit.m")}
                </span>
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  onClick={() => void deleteZone(zone.id)}
                >
                  {t("common.delete")}
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="mt-4 grid gap-2 sm:grid-cols-5" onSubmit={addZone}>
          <input
            className={INPUT}
            aria-label={t("social.privacyLabel")}
            placeholder={t("social.privacyLabel")}
            required
            value={zoneForm.label}
            onChange={(event) => setZoneForm({ ...zoneForm, label: event.target.value })}
          />
          <input
            className={INPUT}
            aria-label={t("social.privacyLat")}
            placeholder={t("social.privacyLat")}
            type="number"
            step="any"
            required
            value={zoneForm.lat}
            onChange={(event) => setZoneForm({ ...zoneForm, lat: event.target.value })}
          />
          <input
            className={INPUT}
            aria-label={t("social.privacyLon")}
            placeholder={t("social.privacyLon")}
            type="number"
            step="any"
            required
            value={zoneForm.lon}
            onChange={(event) => setZoneForm({ ...zoneForm, lon: event.target.value })}
          />
          <input
            className={INPUT}
            aria-label={t("social.privacyRadius")}
            placeholder={t("social.privacyRadius")}
            type="number"
            min="1"
            required
            value={zoneForm.radius_m}
            onChange={(event) => setZoneForm({ ...zoneForm, radius_m: event.target.value })}
          />
          <button type="submit" className={SECONDARY_BUTTON} disabled={!hasSession}>
            {t("social.privacyAdd")}
          </button>
        </form>
      </details>

      <section hidden={tab !== "feed"} className={`mt-6 ${CARD}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={SECTION_TITLE}>{t("social.achievementsTitle")}</h3>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => void evaluateAchievements()}>
            {t("social.achievementsEvaluate")}
          </button>
        </div>
        <ul className="mt-3 grid gap-2 sm:grid-cols-2">
          {achievements.catalog.map((item) => (
            <li key={item.key} className={SUBTLE_CARD}>
              <p className="text-sm">
                {i18n.resolvedLanguage?.startsWith("en") ? item.title.en : item.title.ru}
              </p>
              <p className="text-[11px] text-[var(--eh-ink-3)]">
                {t(`category.${item.category}`)} ·{" "}
                {item.earned ? t("social.achievementsEarned") : t("social.achievementsLocked")}
              </p>
            </li>
          ))}
        </ul>
        {achievements.earned.length === 0 ? (
          <p className={`mt-2 ${MUTED}`}>{t("social.achievementsEmpty")}</p>
        ) : null}
      </section>

      <div hidden={tab !== "coach"}>
        <section className={`mt-6 ${CARD}`}>
          <h3 className={SECTION_TITLE}>{t("social.surveyTitle")}</h3>
          <label className="mt-3 block space-y-1">
            <span className={LABEL}>{t("social.surveyActivity")}</span>
            <select
              className={INPUT}
              value={surveyActivity}
              onChange={(event) => void loadSurvey(event.target.value)}
            >
              <option value="">{t("common.select")}</option>
              {activities.map((activity) => (
                <option key={activity.id} value={activity.id}>
                  {activityLabel(activity)}
                </option>
              ))}
            </select>
          </label>
          <form className="mt-2 grid gap-2 sm:grid-cols-4" onSubmit={saveSurvey}>
            <label className="block space-y-1">
              <span className={LABEL}>{t("social.surveyRpe")}</span>
              <input
                className={INPUT}
                type="number"
                min={1}
                max={10}
                value={surveyForm.rpe}
                onChange={(event) => setSurveyForm({ ...surveyForm, rpe: Number(event.target.value) })}
              />
            </label>
            <label className="block space-y-1">
              <span className={LABEL}>{t("social.surveyFeel")}</span>
              <input
                className={INPUT}
                type="number"
                min={1}
                max={5}
                value={surveyForm.feel}
                onChange={(event) => setSurveyForm({ ...surveyForm, feel: Number(event.target.value) })}
              />
            </label>
            <label className="flex items-end gap-2 text-xs text-[var(--eh-ink-2)]">
              <input
                type="checkbox"
                checked={surveyForm.pain_flag}
                onChange={(event) => setSurveyForm({ ...surveyForm, pain_flag: event.target.checked })}
              />
              {t("social.surveyPain")}
            </label>
            <button type="submit" className={SECONDARY_BUTTON} disabled={!surveyActivity}>
              {t("social.surveySave")}
            </button>
            <input
              className={`${INPUT} sm:col-span-4`}
              aria-label={t("social.surveyNote")}
              placeholder={t("social.surveyNote")}
              value={surveyForm.note}
              onChange={(event) => setSurveyForm({ ...surveyForm, note: event.target.value })}
            />
          </form>
          {surveyState ? (
            <p className="mt-2 text-xs text-[var(--eh-ink-3)]">
              RPE {surveyState.rpe} · {t("social.surveyFeel")} {surveyState.feel}
            </p>
          ) : null}
        </section>

        <section className={`mt-6 ${CARD}`}>
          <h3 className={SECTION_TITLE}>{t("social.feedbackTitle")}</h3>
          <label className="mt-3 block space-y-1">
            <span className={LABEL}>{t("social.feedbackActivity")}</span>
            <select
              className={INPUT}
              value={feedbackActivity}
              onChange={(event) => void loadFeedback(event.target.value)}
            >
              <option value="">{t("common.select")}</option>
              {activities.map((activity) => (
                <option key={activity.id} value={activity.id}>
                  {activityLabel(activity)}
                </option>
              ))}
            </select>
          </label>
          {messages.length === 0 ? (
            <p className={`mt-2 ${MUTED}`}>{t("social.feedbackEmpty")}</p>
          ) : (
            <ul className="mt-2 space-y-1 text-sm">
              {messages.map((message) => (
                <li key={message.id} className={SUBTLE_CARD}>
                  <p className="text-xs text-[var(--eh-ink-3)]">{message.sender_id.slice(0, 8)}</p>
                  <p>{message.body}</p>
                </li>
              ))}
            </ul>
          )}
          <form className="mt-2 flex gap-2" onSubmit={sendFeedback}>
            <input
              className={INPUT}
              aria-label={t("social.feedbackMessage")}
              placeholder={t("social.feedbackMessage")}
              value={messageBody}
              onChange={(event) => setMessageBody(event.target.value)}
            />
            <button type="submit" className={SECONDARY_BUTTON} disabled={!feedbackActivity}>
              {t("social.feedbackSend")}
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
