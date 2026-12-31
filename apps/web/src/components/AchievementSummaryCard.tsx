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
import { CARD } from "../styles";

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
    <div className="flex items-center justify-between gap-2">
      <h3 className="today-section-kicker">{t("achievements.title")}</h3>
      <Link to="/stats" className="today-card-link">{t("achievements.open")}</Link>
    </div>
    <div className="grid gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <strong>{t("achievements.level", { number: level.number })}</strong>
        <span className="text-xs text-[var(--eh-ink-2)]">
          {t("achievements.pointsTotal", { points: level.points })}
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
          : t("achievements.toNext", { points: level.points_to_next ?? 0 })}
      </span>
    </div>
    {newest ? <div className="rounded-xl bg-[var(--eh-subtle)] p-3 text-sm">
      <span className="block text-xs text-[var(--eh-ink-2)]">{t("achievements.newest")}</span>
      <strong>{achievementText(newest.title, language)}</strong>
      <span className="block text-xs text-[var(--eh-ink-2)]">
        {t("achievements.earnedOn", { date: newest.awarded_on })}
        {newest.points > 0 ? " · " + t("achievements.pointsShort", { points: newest.points }) : ""}
      </span>
    </div> : closest ? <div className="rounded-xl bg-[var(--eh-subtle)] p-3 text-sm">
      <span className="block text-xs text-[var(--eh-ink-2)]">{t("achievements.closest")}</span>
      <strong>{achievementText(closest.title, language)}</strong>
      <span className="block text-xs text-[var(--eh-ink-2)]">
        {formatAchievementProgress(closest.progress, language, t)}
        {closest.points > 0 ? " · " + t("achievements.pointsShort", { points: closest.points }) : ""}
      </span>
    </div> : <p className="text-xs text-[var(--eh-ink-2)]">{t("achievements.quiet")}</p>}
    {notification && <div className="rounded-xl border border-[var(--eh-blush-border)] bg-[var(--eh-blush)] p-3 text-sm" role="status">
      <strong>{t("achievements.notificationTitle", {
        count: notification.payload.awards.length,
      })}</strong>
      <p className="text-xs text-[var(--eh-ink-2)]">
        {notification.payload.awards.slice(0, 3).map(award =>
          achievementText(award.title, language)).join(" · ")}
        {notification.payload.points > 0
          ? " · " + t("achievements.pointsShort", { points: notification.payload.points }) : ""}
      </p>
      <button type="button" className="journal-link mt-1 text-xs" disabled={dismissing}
        onClick={() => void dismiss()}>{t("achievements.dismiss")}</button>
    </div>}
    <span className="text-xs text-[var(--eh-ink-2)]">
      {achievementText(data.disclaimer, language)}
    </span>
    <span className="sr-only">{formatAchievementAmount(level.points, "points", language, t)}</span>
  </section>;
}
