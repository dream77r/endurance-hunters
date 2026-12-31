import type { TFunction } from "i18next";

export type AchievementText = { ru: string; en: string };

export type AchievementProgressValue = {
  current: number;
  target: number;
  unit: string;
};

export type AchievementCollectionItem = {
  key: string;
  visual_id: string | null;
  category: string;
  group: string;
  kind: "regular" | "one_time" | "seasonal" | "legacy";
  preserved_legacy: boolean;
  title: AchievementText;
  how_to: AchievementText;
  points: number;
  earned: boolean;
  awarded_on: string | null;
  awarded_dates: string[];
  occurrences: number;
  earned_points: number;
  can_share: boolean;
  progress: AchievementProgressValue | null;
};

export type AchievementClosest = {
  key: string;
  title: AchievementText;
  how_to: AchievementText;
  points: number;
  visual_id: string | null;
  group: string;
  progress: AchievementProgressValue;
  ratio: number;
};

export type AchievementNotificationMoment = {
  id: string;
  moment_key: string;
  payload: {
    awards: Array<{
      key: string;
      title: AchievementText;
      points: number;
      awarded_on: string;
      kind: string;
    }>;
    points: number;
  };
  created_at: string;
};

export type AchievementProgressData = {
  level: {
    number: number;
    points: number;
    level_floor: number;
    next_threshold: number | null;
    points_to_next: number | null;
    progress_points: number;
    level_span: number | null;
    thresholds: number[];
  };
  points_total: number;
  newest: {
    key: string;
    title: AchievementText;
    points: number;
    awarded_on: string;
    kind: string;
  } | null;
  closest: AchievementClosest[];
  closest_achievement: AchievementClosest | null;
  collection: AchievementCollectionItem[];
  regular: {
    week_start: string;
    week_end: string;
    points: number;
    cap: number;
    weekly_target_days: number;
    week_days: number;
    target_days: number;
  };
  settings: {
    weekly_target_days: number;
    telegram_opt_in: boolean;
    in_app_enabled: boolean;
  };
  unread_notifications: AchievementNotificationMoment[];
  counts: {
    total: number;
    priority: number;
    preserved_legacy: number;
    earned: number;
  };
  disclaimer: AchievementText;
};

export function achievementText(text: AchievementText | undefined, language: string) {
  if (!text) return "";
  return language.toLowerCase().startsWith("en") ? text.en : text.ru;
}

export function isAchievementProgress(value: unknown): value is AchievementProgressData {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AchievementProgressData>;
  return Boolean(
    candidate.level && typeof candidate.level === "object" &&
    Array.isArray(candidate.collection) && candidate.regular && candidate.settings,
  );
}

function number(value: number, language: string, digits = 2) {
  return value.toLocaleString(language, { maximumFractionDigits: digits });
}

export function formatAchievementAmount(
  value: number, unit: string, language: string, t: TFunction,
) {
  if (unit === "m") {
    if (Math.abs(value) < 1000) return number(value, language, 0) + " " + t("medal.m");
    return number(value / 1000, language, 2) + " " + t("unit.km");
  }
  const key = "achievements.unit." + unit;
  const label = t(key, { defaultValue: unit });
  return number(value, language, 0) + " " + label;
}

export function formatAchievementProgress(
  progress: AchievementProgressValue, language: string, t: TFunction,
) {
  return formatAchievementAmount(progress.current, progress.unit, language, t) + " / " +
    formatAchievementAmount(progress.target, progress.unit, language, t);
}
