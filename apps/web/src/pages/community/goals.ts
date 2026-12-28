import { useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { apiRequest, type Challenge } from "../../api";
import { readSessionUserId } from "../../authSession";
import type { Dashboard } from "./Challenges";
import type { Status } from "./shared";

export type Score = "individual" | "team";
export type Summary = Pick<Challenge, "id" | "name" | "mode" | "sport_filter" | "target_value" | "starts_on" | "ends_on"> & {
  scope: "personal" | "group" | "club" | "network";
  scoring: Score;
  timezone: string;
  joined: boolean;
  progress_value: number | null;
  participant_count: number;
  rank: number | null;
  daily_target?: number | null;
  today_value?: number | null;
  club?: string;
};
export type Goal = Summary & Omit<Challenge, "club_id"> & {
  club_id: string | null;
  owner: boolean;
  my_value: number | null;
  marked_today: boolean;
};

export function goalPath(item: Summary) {
  return "/community?" + (item.scope === "network" ? "challenge" : "goal") + "=" + encodeURIComponent(item.id);
}

export function dayIn(timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone }).format(new Date());
}
export function phase(item: Summary) {
  const day = dayIn(item.timezone);
  return item.ends_on < day ? "past" : item.starts_on > day ? "future" : "active";
}

export function networkSummary(c: Dashboard["challenges"][number]): Summary {
  const me = c.leaderboard.find(row => row.me);
  return {
    ...c, scope: "network", scoring: "individual", mode: "mono_sport_distance",
    sport_filter: c.sport, target_value: c.target_m, progress_value: c.my_m,
    participant_count: c.leaderboard.length,
    rank: me ? 1 + c.leaderboard.filter(row => row.distance_m > me.distance_m).length : null,
  };
}

// The network is optional. A missing hub or a slow connection must not block the diary.
export function useGoals() {
  const [diary, setDiary] = useState<Goal[]>();
  const [network, setNetwork] = useState<Summary[]>([]);
  const [status, setStatus] = useState<Status>();
  const [failed, setFailed] = useState(false);
  const [offline, setOffline] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    setOffline(false);
    setNetwork([]);
    apiRequest<Goal[]>("/challenges", { signal }).then(list => {
      if (!Array.isArray(list)) throw new Error();
      if (!signal.aborted) setDiary(list);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    apiRequest<Status>("/community/status", { signal }).then(async state => {
      if (signal.aborted) return;
      setStatus(state);
      if (!state.connected) return;
      const board = await apiRequest<Dashboard>("/community/dashboard", { signal });
      if (!signal.aborted) setNetwork(board.challenges.map(networkSummary));
    }).catch(() => { if (!signal.aborted) setOffline(true); });
    return () => controller.abort();
  }, [revision]);
  const items = [...(diary ?? []), ...network].sort((a, b) => a.ends_on.localeCompare(b.ends_on));
  return { items, loading: !diary && !failed, failed, offline, status, retry: () => setRevision(n => n + 1) };
}

export const divisors: Record<string, number> = { moving_time: 60, mono_sport_distance: 1000 };
export function suggestedGoalName(
  mode: string, sport: string | null | undefined, value: number, lang: string, t: TFunction,
) {
  const number = value.toLocaleString(lang);
  if (mode === "step_days" || mode === "sleep") return t("goals.name." + mode, { value: number });
  const label = sport ? t("sport." + sport) : t("mode." + mode);
  return label + " · " + number + " " + unit(mode, t);
}
export function amount(value: number, mode: string, lang: string) {
  return (value / (divisors[mode] ?? 1)).toLocaleString(lang, { maximumFractionDigits: 3 });
}
export function unit(mode: string, t: TFunction) {
  return t("goals.units." + mode);
}
// A daily step goal has two scales. Lists show today's steps, details also show days earned.
export function overview(item: Summary, own = false): Summary {
  if (item.mode !== "step_days" || !item.daily_target || (!own && item.scoring === "team")
    || !item.joined || phase(item) !== "active") return item;
  return { ...item, mode: "steps", target_value: item.daily_target, progress_value: item.today_value ?? null };
}

export function percent(item: Summary) {
  const value = item.progress_value;
  if (value == null) return null;
  return Math.min(100, Math.floor(100 * value / item.target_value));
}

function pinKey() {
  const user = readSessionUserId();
  return user && "eh.challengePins." + user;
}

function readPins(key: string | null) {
  try {
    const saved = key && JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved.filter((p): p is string => typeof p === "string").slice(0, 3) : [];
  } catch { return []; }
}

export function removeGoalPin(path: string) {
  const key = pinKey();
  const saved = readPins(key);
  if (!key || !saved.includes(path)) return;
  try { localStorage.setItem(key, JSON.stringify(saved.filter(pin => pin !== path))); }
  catch { /* Storage can be disabled even after the server has deleted the goal. */ }
}

export function usePins() {
  const key = pinKey();
  const [pins, setPins] = useState(() => readPins(key));
  const [error, setError] = useState(false);
  function toggle(path: string) {
    const next = pins.includes(path) ? pins.filter(p => p !== path) : [path, ...pins].slice(0, 3);
    try {
      if (!key) throw new Error();
      localStorage.setItem(key, JSON.stringify(next));
      setPins(next);
      setError(false);
    } catch { setError(true); }
  }
  return { pins, toggle, error };
}
