import { AwardTile } from "../components/AwardShare";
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
import { amount, unit } from "./community/goals";
import { TrainingPodsPanel } from "../components/TrainingPodsPanel";
import { Link, navigate } from "../router";
import { CommunityLayout, localPath, localViews, useCommunitySearch } from "./community/CommunityLayout";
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

export function SocialClubsPage({ hasSession }: { hasSession: boolean }) {
  const { t, i18n } = useTranslation();
  const noData = t("common.noData");
  const params = new URLSearchParams(useCommunitySearch());
  const invite = params.get("pod");
  const tab = invite ? "group" : localViews.find(view => params.get("view") === view) ?? "feed";
  const groupOnly = tab === "group";
  function setTab(view: typeof localViews[number]) {
    navigate(localPath(view));
  }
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

  const [currentEvents, setCurrentEvents] = useState<Challenge[]>([]);
  const [challengeId, setChallengeId] = useState("");
  const [challengeDetail, setChallengeDetail] = useState<ChallengeDetail | null>(null);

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
    if (!groupOnly) void reload();
  }, [reload, groupOnly]);

  useEffect(() => {
    setChallengeDetail(null);
    if (!challengeId || groupOnly) return;
    const abort = new AbortController();
    void apiRequest<ChallengeDetail>(`/challenges/${challengeId}`, { signal: abort.signal })
      .then(detail => { if (!abort.signal.aborted) setChallengeDetail(detail); })
      .catch(caught => { if (!abort.signal.aborted) fail(caught); });
    return () => abort.abort();
  }, [challengeId, groupOnly, t]);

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
      setClubs((current) => [...current, { ...club, owner: true }]);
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
    <CommunityLayout active={tab} hasSession={hasSession}>
      <div className="community">
      <p className={BODY + " mt-2"}>{t("social.help_" + tab)}</p>

      {!groupOnly && error ? (
        <p role="alert" className="mt-4 text-sm text-[var(--eh-error)]">
          {error}
        </p>
      ) : null}
      {!groupOnly && notice ? <p role="status" className="mt-2 text-sm text-[var(--eh-ink-2)]">{notice}</p> : null}

      {groupOnly && <TrainingPodsPanel key={invite} hasSession={hasSession} />}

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
          {challengeDetail && challengeDetail.challenge.id === challengeId && challengeDetail.entry && (
            <p className={BODY + " mt-2"}>{t("social.challengesProgress", {
              value: amount(challengeDetail.challenge.progress_value ?? challengeDetail.entry.progress_value,
                challengeDetail.challenge.mode, i18n.language),
              target: amount(challengeDetail.entry.target_value, challengeDetail.challenge.mode, i18n.language)
                + " " + unit(challengeDetail.challenge.mode, t),
            })}</p>
          )}
          {challengeId && <Link className="journal-link mt-2 block" to={"/community?goal=" + encodeURIComponent(challengeId)}>
            {t("social.challengesOpen")} →
          </Link>}
          <Link className="journal-link mt-2 block" to="/community">{t("goals.back")} →</Link>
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
          {!eligible.length && <p>{t("social.noEligible")} <Link className="journal-link" to="/settings#device-files">{t("find.files")}</Link></p>}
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
                  <div className="min-w-0 break-words">{club.name}
                    {club.owner && <Link className="journal-link mt-2 block text-sm"
                      to={"/community?create=club&club=" + encodeURIComponent(club.id)}>
                      {t("social.challengesCreate")}
                    </Link>}
                  </div>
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
            <button type="button" className={SECONDARY_BUTTON + " shrink-0"} disabled={!hasSession || joining || !joinClubId.trim()} onClick={() => void joinClub()}>
              {t("social.clubsJoin")}
            </button>
          </div>
          <details className="journal-fold mt-4">
            <summary>{t("social.clubsCreate")}</summary>
          <form className="mt-4 grid gap-2 sm:grid-cols-2" onSubmit={createClub}>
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
          </details>
        </section>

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
        <ul className="mt-3 grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 md:grid-cols-4">
          {achievements.catalog.map(item => {
            const first = achievements.earned.filter(a => a.achievement_key === item.key)
              .map(a => a.awarded_on).sort()[0];
            const date = first && new Date(first).toLocaleDateString(i18n.language, {
              timeZone: "UTC", dateStyle: "long",
            });
            return <AwardTile key={item.key} code={item.key} earned={item.earned}
            shareable={item.can_share === true} title={i18n.resolvedLanguage?.startsWith("en") ? item.title.en : item.title.ru}
            detail={[t(`category.${item.category}`), date].filter(Boolean).join(" · ")}
            status={item.earned ? t("social.achievementsEarned") : t("social.achievementsLocked")} />;
          })}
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
      </div>
    </CommunityLayout>
  );
}
