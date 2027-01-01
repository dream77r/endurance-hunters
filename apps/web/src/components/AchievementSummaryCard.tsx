import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../api";
import {
  achievementText,
  formatAchievementAmount,
  formatAchievementProgress,
  isAchievementProgress,
  type AchievementProgressData,
} from "../achievements";
import { Link } from "../router";
import { milestones } from "../year";
import { patchUrl } from "./awardArt";
import { newSceneFor, sceneOf } from "./awardScene";
import { CARD } from "../styles";

function AwardDetails({ awards, collection, fresh, language }: {
  awards: NonNullable<AchievementProgressData["newest"]>[];
  collection: AchievementProgressData["collection"];
  fresh: boolean;
  language: string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const count = awards.length;
  const visuals = expanded ? milestones([]) : [];
  return <>
    <span className="block text-xs text-[var(--eh-ink-2)]">
      {!fresh ? t("achievements.latest") : count === 1
        ? t("achievements.newest") : t("achievements.notificationTitle", { count })}
    </span>
    {(expanded ? awards : awards.slice(0, 1)).map(award => {
      const item = collection.find(entry => entry.key === award.key);
      const visual = visuals.find(entry => entry.id === item?.visual_id);
      const date = new Date(award.awarded_on).toLocaleDateString(language, {
        dateStyle: "medium", timeZone: "UTC",
      });
      return <div key={award.key + award.awarded_on} className="flex items-center gap-3 py-1">
        {expanded && item && <img width="80" height="80" alt="" className="shrink-0"
          src={visual ? patchUrl(sceneOf(visual), visual.level)
            : patchUrl(newSceneFor(item), Math.min(8, item.points))}/>}
        <div>
          <strong>{achievementText(award.title, language)}</strong>
          {expanded && item && <p className="my-1">{achievementText(item.how_to, language)}</p>}
          <span className="block text-xs text-[var(--eh-ink-2)]">
            {t("achievements.earnedOn", { date })}
            {award.points > 0 && " · +" + t("achievements.score", { count: award.points })}
          </span>
        </div>
      </div>;
    })}
    <button type="button" className="mt-2 min-h-10 rounded-lg border border-[var(--eh-border-strong)] bg-[var(--eh-bg)] px-3 text-xs font-semibold hover:border-[var(--eh-salmon)]" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>
      {expanded ? t("achievements.collapse") : t("achievements.view", { count })}
    </button>
  </>;
}

export function AchievementSummaryCard() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language ?? "ru";
  const [data, setData] = useState<AchievementProgressData | null>(null);
  const [dismissing, setDismissing] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    apiRequest<unknown>("/achievements/progress?timezone=" + encodeURIComponent(zone), {
      signal: controller.signal,
    }).then(value => {
      if (!controller.signal.aborted && isAchievementProgress(value)) setData(value);
    }).catch(() => {
      /* Quiet: the daily diary still works if progression is unavailable. */
    });
    return () => controller.abort();
  }, []);

  if (!data) return null;
  const { level, newest, closest_achievement: closest, unread_notifications: unread } = data;
  const span = level.level_span ?? 1;
  const percent = level.next_threshold == null
    ? 100
    : Math.min(100, Math.max(0, level.progress_points / span * 100));
  const notification = unread[0];

  async function dismiss() {
    if (!notification || dismissing) return;
    setDismissing(true);
    try {
      await apiRequest(`/achievements/notifications/${notification.id}/read`, {
        method: "POST",
      });
      setData(current => current ? {
        ...current, unread_notifications: current.unread_notifications.filter(
          item => item.id !== notification.id,
        ),
      } : current);
    } catch {
      /* Keep the notification visible; retry is safe. */
    } finally {
      setDismissing(false);
    }
  }

  return <section className={CARD + " today-achievement-card grid gap-3"} aria-label={t("achievements.title")}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="today-section-kicker">{t("achievements.title")}</h3>
      <Link to="/stats" className="today-card-link">{t("achievements.open")}</Link>
    </div>
    <div className="grid gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <strong>{t("achievements.level", { number: level.number })}</strong>
        <span className="text-xs text-[var(--eh-ink-2)]">
          {t("achievements.score", { count: level.points })}
        </span>
      </div>
      <div role="progressbar" aria-label={t("achievements.level", { number: level.number })}
        aria-valuemin={0} aria-valuemax={span} aria-valuenow={level.progress_points}
        className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--eh-border-strong)]">
        <div className="h-full rounded-full bg-[var(--eh-salmon)]" style={{ width: percent + "%" }}/>
      </div>
      <span className="text-xs text-[var(--eh-ink-2)]">
        {level.next_threshold == null
          ? t("achievements.maxLevel")
          : t("achievements.remaining", { score: t("achievements.score", { count: level.points_to_next ?? 0 }) })}
      </span>
    </div>
    {notification ? <div className="rounded-xl border border-[var(--eh-blush-border)] bg-[var(--eh-blush)] p-3 text-sm">
      <AwardDetails key={notification.id} awards={notification.payload.awards}
        collection={data.collection} fresh language={language}/>
      <button type="button" className="ml-3 min-h-10 text-xs text-[var(--eh-ink-2)] hover:underline"
        disabled={dismissing} onClick={() => void dismiss()}>{t("achievements.dismiss")}</button>
    </div> : newest ? <div className="rounded-xl bg-[var(--eh-subtle)] p-3 text-sm">
      <AwardDetails key="latest" awards={[newest]} collection={data.collection} fresh={false} language={language}/>
    </div> : closest ? <div className="rounded-xl bg-[var(--eh-subtle)] p-3 text-sm">
      <span className="block text-xs text-[var(--eh-ink-2)]">{t("achievements.closest")}</span>
      <strong>{achievementText(closest.title, language)}</strong>
      <span className="block text-xs text-[var(--eh-ink-2)]">
        {formatAchievementProgress(closest.progress, language, t)}
        {closest.points > 0 ? " · " + t("achievements.pointsShort", { points: closest.points }) : ""}
      </span>
    </div> : <p className="text-xs text-[var(--eh-ink-2)]">{t("achievements.quiet")}</p>}
    <span className="text-xs text-[var(--eh-ink-2)]">
      {achievementText(data.disclaimer, language)}
    </span>
    <span className="sr-only">{formatAchievementAmount(level.points, "points", language, t)}</span>
  </section>;
}
