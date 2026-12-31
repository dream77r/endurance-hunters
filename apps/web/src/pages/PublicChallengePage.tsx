import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError, apiRequest, type ChallengeEntry, type PublicChallenge } from "../api";
import { readSessionToken } from "../authSession";
import { PublicLayout } from "../components/PublicLayout";
import { formatClock } from "../format";
import {
  formatChallengeDates,
  isPilotShape,
  levelDays,
  levelName,
  levelThreshold,
  rhythmBadgeUrl,
} from "../rhythm";
import { BODY, LABEL, MUTED, PRIMARY_BUTTON, SUBTLE_CARD } from "../styles";

export function PublicChallengePage({ slug }: { slug: string }) {
  const { t, i18n } = useTranslation();
  const [challenge, setChallenge] = useState<PublicChallenge | null>(null);
  const [missing, setMissing] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [consent, setConsent] = useState(false);
  const [entry, setEntry] = useState<ChallengeEntry | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const hasSession = readSessionToken() !== null;

  useEffect(() => {
    const abort = new AbortController();
    void apiRequest<PublicChallenge>(`/c/${encodeURIComponent(slug)}`, {
      signal: abort.signal,
      auth: false,
    })
      .then((data) => {
        setChallenge(data);
        setRemaining(data.draw_in_seconds);
      })
      .catch(() => { if (!abort.signal.aborted) setMissing(true); });
    return () => abort.abort();
  }, [slug]);

  const timerRunning = remaining !== null;
  useEffect(() => {
    if (!timerRunning) return;
    const timer = window.setInterval(() => {
      setRemaining((value) => (value === null ? null : Math.max(0, value - 1)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [timerRunning]);

  async function claim() {
    if (!challenge) return;
    setJoining(true);
    setJoinError(null);
    try {
      const result = await apiRequest<{ created: boolean; entry: ChallengeEntry }>(
        `/challenges/${challenge.id}/join`,
        { body: { sponsor_consent: consent } },
      );
      setEntry(result.entry);
    } catch (caught) {
      setJoinError(
        caught instanceof ApiError
          ? t(`errors.${caught.status}`, { defaultValue: t("errors.default") })
          : t("errors.default"),
      );
    } finally {
      setJoining(false);
    }
  }

  const reward = consent && entry?.sponsor_consent && entry.completed ? entry : null;

  if (missing) {
    return (
      <PublicLayout>
        <p className="text-sm text-[var(--eh-ink-3)]">{t("publicChallenge.notFound")}</p>
      </PublicLayout>
    );
  }
  if (!challenge) {
    return (
      <PublicLayout>
        <p className="text-sm text-[var(--eh-ink-3)]">{t("common.loading")}</p>
      </PublicLayout>
    );
  }

  const levels = levelDays(challenge);
  const leveled = challenge.mode === "active_days" && levels.length > 0;
  const language = i18n.language.startsWith("en") ? "en" : "ru";
  const title = isPilotShape(challenge) ? t("rhythm.title") : challenge.name;
  const dates = formatChallengeDates(challenge.starts_on, challenge.ends_on, language);

  return (
    <PublicLayout>
      <p className={LABEL}>{leveled ? t("rhythm.kicker") : t("publicChallenge.goal")}</p>
      <h1 className={(leveled ? "rhythm-title " : "") + "mt-1 text-2xl font-medium tracking-tight"}>{title}</h1>
      {leveled && <div className="mt-3 grid gap-2">
        <p className={BODY}>{dates} · {challenge.club?.timezone}</p>
        <p className="text-base font-semibold">{t("rhythm.headline")}</p>
        <p className={BODY}>{t("rhythm.rule")}</p>
        <ol className="rhythm-levels rhythm-levels-compact" aria-label={t("rhythm.levels")}>
          {levels.map(day => <li key={day} className="rhythm-level">
            <img src={rhythmBadgeUrl(day)} alt="" width={44} height={44} />
            <div>
              <strong>{levelName(t, day)}</strong>
              <span className={BODY}>{levelThreshold(t, day, language)} · {t("rhythm.reward", { name: levelName(t, day) })}</span>
            </div>
          </li>)}
        </ol>
      </div>}
      {challenge.description ? <p className={`mt-2 ${BODY}`}>{challenge.description}</p> : null}

      {!leveled && <dl className="mt-5 grid gap-3 sm:grid-cols-3">
        <div className={SUBTLE_CARD}>
          <dt className={LABEL}>{t("publicChallenge.goal")}</dt>
          <dd className="mt-1 text-lg">{challenge.target_value}</dd>
          <dd className="text-xs text-[var(--eh-ink-3)]">{t(`mode.${challenge.mode}`)}</dd>
        </div>
        <div className={SUBTLE_CARD}>
          <dt className={LABEL}>{t("publicChallenge.timer")}</dt>
          <dd className="mt-1 text-lg">
            {remaining === null ? t("common.noData") : formatClock(remaining, t("common.noData"))}
          </dd>
        </div>
        <div className={SUBTLE_CARD}>
          <dt className={LABEL}>{t("publicChallenge.participants", { count: challenge.participant_count })}</dt>
          <dd className="mt-1 text-sm">
            {t("publicChallenge.ends")}: {challenge.ends_on}
          </dd>
        </div>
      </dl>}
      {leveled && <p className={`mt-3 ${MUTED}`}>
        {t("publicChallenge.participants", { count: challenge.participant_count })} · {t("publicChallenge.ends")}: {challenge.ends_on}
      </p>}

      {challenge.reward_type ? (
        <p className="mt-4 text-sm text-[var(--eh-ink-2)]">
          {t("publicChallenge.reward")}:{" "}
          {challenge.reward_type === "promo_code"
            ? t("social.challengesRewardPromo")
            : t("social.challengesRewardCertificate")}
        </p>
      ) : null}
      {(!leveled || challenge.reward_type) && <p className={`mt-2 ${MUTED}`}>{t("publicChallenge.consentNote")}</p>}

      {challenge.reward_type ? (
        hasSession ? (
          <div className="mt-3 space-y-2">
            <label className="flex items-center gap-2 text-xs text-[var(--eh-ink-2)]">
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
              />
              {t("publicChallenge.consentAgree")}
            </label>
            <button
              type="button"
              className={PRIMARY_BUTTON}
              disabled={joining}
              onClick={() => void claim()}
            >
              {t("publicChallenge.claim")}
            </button>
            {joinError ? (
              <p role="alert" className="text-sm text-[var(--eh-error)]">
                {joinError}
              </p>
            ) : null}
            {reward?.unlocked_promo_code ? (
              <p className="text-sm text-[var(--eh-ink-2)]">
                {t("social.challengesPromo", { code: reward.unlocked_promo_code })}
              </p>
            ) : null}
            {reward?.unlocked_certificate_id ? (
              <p className="text-sm text-[var(--eh-ink-2)]">
                {t("social.challengesCertificate", { id: reward.unlocked_certificate_id })}
              </p>
            ) : null}
            {entry && !reward?.unlocked_promo_code && !reward?.unlocked_certificate_id ? (
              <p className={MUTED}>{t("publicChallenge.rewardPending")}</p>
            ) : null}
          </div>
        ) : (
          <p className={`mt-3 ${MUTED}`}>{t("publicChallenge.loginToClaim")}</p>
        )
      ) : null}

      {leveled && !challenge.reward_type ? (
        hasSession ? (
          entry ? <p className="mt-4 text-sm text-[var(--eh-ink-2)]" role="status">{t("rhythm.joinedNote")}</p> : <div className="mt-4">
            <button type="button" className={PRIMARY_BUTTON} disabled={joining} onClick={() => void claim()}>
              {t("rhythm.joinCta")}
            </button>
            {joinError ? <p role="alert" className="mt-2 text-sm text-[var(--eh-error)]">{joinError}</p> : null}
          </div>
        ) : <p className={`mt-4 ${MUTED}`}>{t("rhythm.loginToJoin")}</p>
      ) : null}

      <section className="mt-6">
        <h2 className="text-lg font-medium tracking-tight">{t("publicChallenge.leaderboard")}</h2>
        {challenge.leaderboard.length === 0 ? (
          <p className={`mt-2 ${MUTED}`}>{t("publicChallenge.leaderboardEmpty")}</p>
        ) : (
          <ol className="mt-2 space-y-1 text-sm">
            {challenge.leaderboard.map((row, index) => (
              <li key={row.athlete} className="flex justify-between gap-3">
                <span>
                  {row.place ?? index + 1}. {row.athlete}
                </span>
                <span className="text-right">
                  {row.progress_value}
                  {leveled && row.level ? ` · ${levelName(t, row.level)}` : ""}
                  {row.completed ? ` · ${t("social.challengesCompleted")}` : ""}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </PublicLayout>
  );
}
