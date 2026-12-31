import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../api";
import {
  achievementText,
  formatAchievementProgress,
  type AchievementCollectionItem,
  type AchievementProgressData,
} from "../achievements";
import { AwardShare } from "./AwardShare";
import { patchUrl, type Scene } from "./awardArt";

const GROUP_ORDER = ["regular", "seasonal", "milestones", "legacy"] as const;
type GroupKey = typeof GROUP_ORDER[number];

function sceneFor(item: AchievementCollectionItem): Scene {
  if (item.key === "challenge_finish" || item.key === "season_challenge_collection" ||
      item.key === "challenge_finisher") return "finish";
  if (item.group === "multisport") return "crew";
  if (item.group === "days" || item.group === "regular") return "week";
  return "finish";
}

function groupFor(item: AchievementCollectionItem): GroupKey {
  if (item.kind === "regular") return "regular";
  if (item.kind === "seasonal") return "seasonal";
  if (item.kind === "one_time") return "milestones";
  return "legacy";
}

export function AchievementProgressPanel({ progress }: { progress: AchievementProgressData }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language ?? "ru";
  const [data, setData] = useState(progress);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{ text: string; note: string } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => setData(progress), [progress]);

  const grouped = useMemo(() => {
    const map: Record<GroupKey, AchievementCollectionItem[]> = {
      regular: [], seasonal: [], milestones: [], legacy: [],
    };
    for (const item of data.collection) {
      if (item.visual_id) continue; // existing personal album renders these in its own sections
      map[groupFor(item)].push(item);
    }
    return map;
  }, [data.collection]);

  async function saveSettings(patch: Partial<AchievementProgressData["settings"]>) {
    setSaving(true);
    setError("");
    try {
      const updated = await apiRequest<AchievementProgressData["settings"]>(
        "/achievements/settings", { method: "PUT", body: patch },
      );
      setData(current => ({ ...current, settings: updated }));
    } catch {
      setError(t("common.error"));
    } finally {
      setSaving(false);
    }
  }

  async function previewTelegram(test: boolean) {
    setError("");
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    try {
      const result = await apiRequest<{ preview: string; note: { ru: string; en: string } }>(
        "/achievements/telegram-" + (test ? "test" : "preview") +
          "?timezone=" + encodeURIComponent(zone),
        test ? { method: "POST" } : undefined,
      );
      setPreview({ text: result.preview, note: achievementText(result.note, language) });
    } catch {
      setError(t("common.error"));
    }
  }

  async function dismiss(id: string) {
    try {
      await apiRequest(`/achievements/notifications/${id}/read`, { method: "POST" });
      setData(current => ({
        ...current,
        unread_notifications: current.unread_notifications.filter(item => item.id !== id),
      }));
    } catch {
      setError(t("common.error"));
    }
  }

  const level = data.level;
  const span = level.level_span ?? 1;
  const percent = level.next_threshold == null
    ? 100
    : Math.min(100, Math.max(0, level.progress_points / span * 100));
  const regularPercent = data.regular.cap > 0
    ? Math.min(100, data.regular.points / data.regular.cap * 100) : 0;

  return <section className="mb-4 grid gap-4 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-4"
    aria-label={t("achievements.title")}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 grow">
        <span className="text-xs uppercase tracking-wide text-[var(--eh-ink-2)]">
          {t("achievements.progression")}
        </span>
        <h3 className="mt-1 text-lg font-bold">
          {t("achievements.level", { number: level.number })}
          <span className="ml-2 text-sm font-normal text-[var(--eh-ink-2)]">
            {t("achievements.pointsTotal", { points: level.points })}
          </span>
        </h3>
        <div role="progressbar" aria-label={t("achievements.level", { number: level.number })}
          aria-valuemin={0} aria-valuemax={span} aria-valuenow={level.progress_points}
          className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--eh-border-strong)]">
          <div className="h-full rounded-full bg-[var(--eh-salmon)]" style={{ width: percent + "%" }}/>
        </div>
        <p className="mt-1 text-xs text-[var(--eh-ink-2)]">
          {level.next_threshold == null
            ? t("achievements.maxLevel")
            : t("achievements.toNext", { points: level.points_to_next ?? 0 })}
          {" · "}{t("achievements.levelThresholds", {
            current: level.level_floor, next: level.next_threshold ?? "∞",
          })}
        </p>
      </div>
      <div className="min-w-[12rem] grow rounded-xl bg-[var(--eh-bg)] p-3 text-sm sm:max-w-xs">
        <strong>{t("achievements.weekTitle")}</strong>
        <p className="text-xs text-[var(--eh-ink-2)]">
          {t("achievements.weekPoints", {
            points: data.regular.points, cap: data.regular.cap,
          })}
        </p>
        <div role="progressbar" aria-label={t("achievements.weekTitle")}
          aria-valuemin={0} aria-valuemax={data.regular.cap}
          aria-valuenow={data.regular.points}
          className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--eh-border-strong)]">
          <div className="h-full rounded-full bg-[var(--eh-teal, var(--eh-salmon))]" style={{ width: regularPercent + "%" }}/>
        </div>
        <p className="mt-1 text-xs text-[var(--eh-ink-2)]">
          {t("achievements.weekDates", {
            start: data.regular.week_start, end: data.regular.week_end,
          })}
        </p>
      </div>
    </div>

    <div className="grid gap-2 sm:grid-cols-2">
      <div className="rounded-xl bg-[var(--eh-bg)] p-3 text-sm">
        <span className="block text-xs text-[var(--eh-ink-2)]">{t("achievements.newest")}</span>
        {data.newest ? <>
          <strong>{achievementText(data.newest.title, language)}</strong>
          <span className="block text-xs text-[var(--eh-ink-2)]">
            {t("achievements.earnedOn", { date: data.newest.awarded_on })}
            {data.newest.points > 0
              ? " · " + t("achievements.pointsShort", { points: data.newest.points }) : ""}
          </span>
        </> : <p className="text-xs text-[var(--eh-ink-2)]">{t("achievements.quiet")}</p>}
      </div>
      <div className="rounded-xl bg-[var(--eh-bg)] p-3 text-sm">
        <span className="block text-xs text-[var(--eh-ink-2)]">{t("achievements.closest")}</span>
        {data.closest_achievement ? <>
          <strong>{achievementText(data.closest_achievement.title, language)}</strong>
          <span className="block text-xs text-[var(--eh-ink-2)]">
            {formatAchievementProgress(data.closest_achievement.progress, language, t)}
            {data.closest_achievement.points > 0
              ? " · " + t("achievements.pointsShort", {
                points: data.closest_achievement.points,
              }) : ""}
          </span>
          <span className="mt-1 block text-xs text-[var(--eh-ink-2)]">
            {achievementText(data.closest_achievement.how_to, language)}
          </span>
        </> : <p className="text-xs text-[var(--eh-ink-2)]">{t("achievements.quiet")}</p>}
      </div>
    </div>

    {data.unread_notifications.length > 0 && <div className="grid gap-2 rounded-xl border border-[var(--eh-blush-border)] bg-[var(--eh-blush)] p-3 text-sm" role="status">
      {data.unread_notifications.map(item => <div key={item.id} className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <strong>{t("achievements.notificationTitle", { count: item.payload.awards.length })}</strong>
          <p className="text-xs text-[var(--eh-ink-2)]">
            {item.payload.awards.map(award => achievementText(award.title, language)).join(" · ")}
            {item.payload.points > 0
              ? " · " + t("achievements.pointsShort", { points: item.payload.points }) : ""}
          </p>
        </div>
        <button type="button" className="journal-link text-xs"
          onClick={() => void dismiss(item.id)}>{t("achievements.dismiss")}</button>
      </div>)}
    </div>}

    <div className="grid gap-3 rounded-xl bg-[var(--eh-bg)] p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{t("achievements.settingsTitle")}</strong>
        <span className="text-xs text-[var(--eh-ink-2)]">{t("achievements.settingsHint")}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-xs">
          {t("achievements.weeklyTarget")}
          <select className="rounded-lg border border-[var(--eh-border)] bg-[var(--eh-bg)] p-2 text-sm"
            value={data.settings.weekly_target_days} disabled={saving}
            onChange={event => void saveSettings({
              weekly_target_days: Number(event.target.value),
            })}>
            {[2, 3, 4, 5].map(days => <option key={days} value={days}>{days}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 self-end text-xs">
          <input type="checkbox" checked={data.settings.telegram_opt_in} disabled={saving}
            onChange={event => void saveSettings({ telegram_opt_in: event.target.checked })}/>
          {t("achievements.telegramOptIn")}
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="journal-link text-xs"
          onClick={() => void previewTelegram(false)}>{t("achievements.telegramPreview")}</button>
        <button type="button" className="journal-link text-xs" disabled={!data.settings.telegram_opt_in}
          onClick={() => void previewTelegram(true)}>{t("achievements.telegramTest")}</button>
        <span className="text-xs text-[var(--eh-ink-2)]">{t("achievements.telegramDisabled")}</span>
      </div>
      {preview && <div className="rounded-lg bg-[var(--eh-subtle)] p-2 text-xs whitespace-pre-line">
        {preview.text}
        <span className="mt-1 block text-[var(--eh-ink-2)]">{preview.note}</span>
      </div>}
      {error && <p role="alert" className="text-xs text-[var(--eh-error)]">{error}</p>}
    </div>

    <div className="grid gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold">{t("achievements.collectionTitle")}</h3>
        <span className="text-xs text-[var(--eh-ink-2)]">
          {t("achievements.collectionCount", {
            earned: data.collection.filter(item => item.earned).length,
            total: data.collection.length,
          })}
        </span>
      </div>
      <p className="text-xs text-[var(--eh-ink-2)]">{achievementText(data.disclaimer, language)}</p>
      {GROUP_ORDER.map(group => {
        const items = grouped[group];
        if (!items.length) return null;
        return <details key={group} open className="rounded-xl border border-[var(--eh-border)] p-3">
          <summary className="cursor-pointer text-sm font-semibold">
            {t("achievements.group." + group)} · {items.filter(item => item.earned).length} / {items.length}
          </summary>
          <p className="my-2 text-xs text-[var(--eh-ink-2)]">
            {t("achievements.groupHint." + group)}
          </p>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {items.map(item => <li key={item.key}
              className={"flex min-w-0 flex-col items-center gap-1 rounded-xl p-2 text-center text-sm " +
                (item.earned ? "bg-[var(--eh-blush)]" : "bg-[var(--eh-bg)]")}>
              <img width="72" height="72" alt="" src={patchUrl(sceneFor(item), Math.min(8, item.points))}
                className={item.earned ? "" : "opacity-40 grayscale"}/>
              <strong>{achievementText(item.title, language)}</strong>
              <span className="text-xs">
                {item.earned
                  ? (item.occurrences > 1 && item.kind === "regular"
                    ? t("achievements.renewal", { count: item.occurrences })
                    : t("achievements.earned"))
                  : t("achievements.available")}
                {item.points > 0
                  ? " · " + t("achievements.pointsShort", { points: item.points }) : ""}
              </span>
              {item.awarded_on && <span className="text-xs">{item.awarded_on}</span>}
              <span className="text-xs text-[var(--eh-ink-2)]">
                {achievementText(item.how_to, language)}
              </span>
              {!item.earned && item.progress && <span className="text-xs">
                {formatAchievementProgress(item.progress, language, t)}
              </span>}
              {item.earned && <AwardShare date={item.awarded_on ?? undefined}
                level={Math.min(8, item.points)} scene={sceneFor(item)}
                title={achievementText(item.title, language)} localOnly={!item.can_share}
                headline={achievementText(item.title, language)}
                caption={t("achievements.shareCaption", { points: item.points })}/>}
            </li>)}
          </ul>
        </details>;
      })}
    </div>
  </section>;
}
