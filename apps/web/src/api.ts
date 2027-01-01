/**
 * One typed client for the FastAPI surface.
 *
 * The bearer session lives in ``eh_access_token`` (localStorage). A 401 clears
 * the expired session exactly once and surfaces a structured error, so pages
 * never render stale private data. Error details keep the server shape:
 * ``409`` carries guardrail violations or watch warnings, ``422`` is already
 * anonymized by the API.
 */

import { expireSession, readSessionToken } from "./authSession";

export const API_PREFIX = "/api/v1";

export type PublicStatus = {
  demo_enabled: boolean;
  email_registration_enabled: boolean;
  telegram_enabled: boolean;
  passkey_enabled: boolean;
};

export type TargetPreferences = {
  running: "auto" | "pace" | "cp" | "hr";
  cycling: "auto" | "cp" | "ftp" | "hr";
  swimming: "auto" | "css" | "hr";
};

export type UserProfile = {
  id: string;
  auth_method: "email" | "telegram";
  email: string | null;
  telegram_subject: string | null;
  telegram_username: string | null;
  display_name: string | null;
  timezone?: string | null;
  target_preferences?: TargetPreferences;
};

export function isUserProfile(value: unknown): value is UserProfile {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<UserProfile>;
  return (
    typeof candidate.id === "string" &&
    (candidate.auth_method === "email" || candidate.auth_method === "telegram")
  );
}

export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;

  constructor(status: number, detail: unknown, message?: string) {
    super(message ?? `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

type RequestOptions = {
  method?: string;
  body?: unknown;
  form?: FormData;
  signal?: AbortSignal;
  auth?: boolean;
};

function isJsonResponse(response: Response): boolean {
  return (response.headers.get("content-type") ?? "").includes("application/json");
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = readSessionToken();
  if (token !== null && options.auth !== false) {
    headers.Authorization = `Bearer ${token}`;
  }
  let body: BodyInit | undefined;
  if (options.form !== undefined) {
    body = options.form;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(API_PREFIX + path, {
    method: options.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body,
    signal: options.signal,
  });
  if (response.status === 204) {
    return undefined as T;
  }
  let payload: unknown = null;
  if (isJsonResponse(response)) {
    payload = await response.json().catch(() => null);
  }
  if (!response.ok) {
    if (response.status === 401 && options.auth !== false && token !== null) {
      expireSession();
    }
    const detail =
      payload !== null && typeof payload === "object" && "detail" in payload
        ? payload.detail
        : payload;
    throw new ApiError(response.status, detail);
  }
  return payload as T;
}

export function detailMessage(detail: unknown): string | null {
  if (typeof detail === "string") return detail;
  if (detail !== null && typeof detail === "object" && "message" in detail) {
    return typeof detail.message === "string" ? detail.message : null;
  }
  return null;
}

export function guardrailViolations(detail: unknown): Array<Record<string, unknown>> {
  if (detail === null || typeof detail !== "object" || !("violations" in detail)) return [];
  const violations = detail.violations;
  if (!Array.isArray(violations)) return [];
  return violations.filter(
    (item): item is Record<string, unknown> => item !== null && typeof item === "object",
  );
}

export type Warning = {
  code: string;
  severity: "warning" | "error";
  message: string;
  step: string | null;
};

export type Compatibility = {
  device: string;
  compatible: boolean;
  warnings: Warning[];
};

export type IntervalRpe = {
  label?: string | null;
  offset_sec?: number | null;
  rpe: number;
};

export type Activity = {
  id: string;
  owner_id: string;
  sport: string;
  name: string | null;
  start_at: string | null;
  duration_sec: number | null;
  distance_m: number | null;
  tags: string[];
  rpe: number | null;
  interval_rpe: IntervalRpe[] | null;
  auto_share_blocked: boolean;
  auto_share_reason: string | null;
  exclude_from_analytics?: boolean;
  analytics_threshold_date?: string | null;
  has_relative_stream: boolean;
  merged_into_id: string | null;
  merged_activity_ids: string[];
  created_at: string;
};

export type ActivityList = { items: Activity[] };

export type WeekSport = {
  sport: string;
  activity_count: number;
  duration_sec: number | null;
  distance_m: number | null;
};

export type Week = {
  week_start: string;
  activity_count: number;
  duration_sec: number | null;
  distance_m: number | null;
  by_sport: WeekSport[];
};

export type Weekly = { start: string; end: string; weeks: Week[] };

export type Metric = {
  value: number;
  unit: string;
  provider: string;
  source_app: string | null;
  device: string | null;
  device_id: string | null;
  origin: string;
  recorded_at: string | null;
};

export type Baseline = {
  metric: string;
  provider: string;
  mean: number;
  stdev: number;
  samples: number;
  z_score: number | null;
};

export type Checkin = {
  id: string;
  date: string;
  fatigue: number;
  sleep_quality: number | null;
  note: string | null;
  tags: string[];
};

export type Load = {
  planned_seconds: number | null;
  actual_seconds: number | null;
  ratio: number | null;
  status: string;
};

export type MorningSource = { local_date: string; provider: string; recorded_at: string | null };

export type StateWindow = {
  garmin_events?: string[];
  freshness?: Record<"sleep" | "hrv" | "rhr", MorningSource | null> | null;
  date: string;
  zone_offset: string;
  verdict: {
    code: string;
    intensity: string;
    reasons: string[];
    score: number;
    signals_used: number;
  };
  metrics: Record<string, Metric | null>;
  baselines: Record<string, Baseline | null>;
  personal_ranges?: Record<string, { samples: number; low: number | null; high: number | null }>;
  range_days?: number;
  range_min_days?: number;
  checkin: Checkin | null;
  load: { day: Load; week: Load };
  missing: string[];
};

export type PeriodRecoveryDay = {
  date: string;
  sleep_minutes: number | null;
  hrv_ms: number | null;
  resting_hr: number | null;
  stress: number | null;
};

export type PeriodRecoverySummary = {
  start: string;
  end: string;
  days_total: number;
  sleep_minutes_avg: number | null;
  sleep_minutes_median?: number | null;
  sleep_minutes_min?: number | null;
  sleep_minutes_max?: number | null;
  sleep_days: number;
  hrv_ms_avg: number | null;
  hrv_ms_median?: number | null;
  hrv_ms_min?: number | null;
  hrv_ms_max?: number | null;
  hrv_metric: string | null;
  hrv_days: number;
  resting_hr_avg: number | null;
  resting_hr_median?: number | null;
  resting_hr_min?: number | null;
  resting_hr_max?: number | null;
  resting_hr_days: number;
  stress_avg: number | null;
  stress_median?: number | null;
  stress_min?: number | null;
  stress_max?: number | null;
  stress_days: number;
  sleep_score_avg: number | null;
  sleep_score_days: number;
  body_battery_avg: number | null;
  body_battery_days: number;
  planned_duration_sec?: number | null;
  planned_distance_m?: number | null;
  planned_sessions?: number;
  completed_planned_sessions?: number;
  days?: PeriodRecoveryDay[];
};

export type Plan = {
  id: string;
  name: string;
  goal: string;
  experience: string;
  season_structure: string;
  intensity_distribution: string;
  workout_focus: string;
  start_date: string;
  end_date: string;
  created_at: string;
  updated_at: string;
};

export type Workout = {
  id: string;
  plan_id: string;
  meso_block_id: string | null;
  scheduled_date: string;
  sport: string;
  name: string;
  workout_dsl: string;
  duration_sec: number | null;
  distance_m: number | null;
  target_power_watts: number | null;
  target_pace_sec_km: number | null;
  target_hr_bpm: number | null;
  status?: string;
};

export type ThresholdVersion = {
  id: string;
  metric: string;
  value: number;
  effective_from: string;
  source?: string | null;
  basis?: string | null;
  created_at: string;
  recalculated_workouts?: number;
};

export type ParsedTarget = {
  zone: string | null;
  power_watts: number | null;
  power_range_watts?: [number, number] | null;
  power_fraction_ftp: number | null;
  power_fraction_cp: number | null;
  pace_sec_km: number | null;
  pace_sec_100m: number | null;
  hr_bpm: number | null;
  hr_zone: string | null;
  css_offset_sec: number | null;
};

export type ParsedSummary = {
  duration_sec: number | null;
  distance_m: number | null;
  primary: ParsedTarget;
  steps: Array<{
    kind: string;
    seconds: number | null;
    meters: number | null;
    count: number | null;
    target: ParsedTarget;
  }>;
};

export type PreviewDevice = {
  device: string;
  compatibility: Compatibility;
  plan: ParsedSummary;
};

export type PowerPeaks = {
  days: number;
  windows_sec: number[];
  power_watts: Array<number | null>;
  extended_windows_sec?: number[];
  extended_power_watts?: Array<number | null>;
  peak_activity_ids?: Array<string | null>;
  weight_kg?: number | null;
  activities: number;
  samples: number;
};

export type WeeklyZoneRow = {
  week_start: string;
  power_zones_sec: number[] | null;
  hr_zones_sec: number[] | null;
  activities: number;
};

export type WeeklyZonesSummary = {
  days: number;
  end: string;
  activities: number;
  power_zones_sec: number[] | null;
  hr_zones_sec: number[] | null;
  weeks: WeeklyZoneRow[];
};

export type EfTrendPoint = {
  activity_id: string;
  date: string;
  name: string | null;
  ef: number;
  np_watts: number;
  average_hr_bpm: number;
  duration_sec: number | null;
};

export type EfTrendSummary = {
  days: number;
  end: string;
  is_estimate: boolean;
  assumptions: string[];
  points: EfTrendPoint[];
  window_4w_median: number | null;
  window_12w_median: number | null;
  band_low: number | null;
  band_high: number | null;
  delta_pct: number | null;
  sample_count_4w: number;
  sample_count_12w: number;
  verdict: "rising" | "flat" | "falling" | "insufficient_data";
};

export type FtpTteSummary = {
  days: number;
  end: string;
  is_estimate: boolean;
  assumptions: string[];
  confirmed_ftp_watts: number | null;
  confirmed_ftp_effective_from: string | null;
  confirmed_ftp_source: string | null;
  confirmed_ftp_basis: string | null;
  confirmed_tte_sec: number | null;
  confirmed_tte_effective_from: string | null;
  estimated_ftp_watts: number | null;
  estimated_tte_sec: number | null;
  basis: "peak20m" | "peak60m" | "cp_model" | "manual_only" | "none";
  basis_window_sec: number | null;
  basis_peak_watts: number | null;
  basis_activity_id: string | null;
  basis_activity_name: string | null;
  basis_activity_date: string | null;
  weight_kg: number | null;
  ftp_history: ThresholdVersion[];
  tte_history: ThresholdVersion[];
};

export type AxisOption = {
  code: string;
  title: string;
  description: string;
  caution: string | null;
};

export type ScienceCard = {
  id: string;
  title: string;
  summary: string;
  evidence_level: "high" | "moderate" | "emerging";
  sources: string[];
  related_axes: string[];
};

export type Collection = {
  slug: string;
  title: string;
  description: string;
  workouts: string[];
  related_axes: string[];
};

export type BrickLeg = {
  sport: "running" | "cycling" | "swimming" | "strength";
  title: string;
  dsl: string;
  duration_sec: number | null;
  distance_m: number | null;
};

export type WorkoutTemplateItem = {
  slug: string;
  sport: "running" | "cycling" | "swimming" | "strength";
  category: "recovery" | "endurance" | "tempo" | "threshold" | "vo2" | "sprint" | "test" | "brick";
  min_level: "beginner_lt_1y" | "amateur_1_3y" | "experienced_5y_plus";
  title: string;
  alternate_title?: string;
  summary: string;
  dsl: string;
  duration_sec: number | null;
  distance_m: number | null;
  science_ids: string[];
  threshold_hint: string[];
  brick_sessions?: BrickLeg[];
};

export type Methodology = {
  locale: string;
  axes: {
    season_structure: AxisOption[];
    intensity_distribution: AxisOption[];
    workout_focus: AxisOption[];
  };
  science: ScienceCard[];
  collections: Collection[];
  templates?: WorkoutTemplateItem[];
};

export type Availability = Record<string, Record<string, boolean>>;

export type Navigator = {
  experience: string;
  goal: string;
  recommended: {
    season_structure: string;
    intensity_distribution: string;
    workout_focus: string;
  };
  summary: string;
  cautions: string[];
  availability: Availability;
  science_cards: Array<{
    id: string;
    title: string;
    evidence_level: string;
    sources: string[];
  }>;
  collections: Array<{ slug: string; title: string; description: string }>;
};

export type ProposalWorkout = {
  scheduled_date: string | null;
  name: string | null;
  sport: string | null;
  workout_dsl: string | null;
  duration_sec: number | null;
  distance_m?: number | null;
  target_power_watts?: number | null;
  target_pace_sec_km?: number | null;
  target_hr_bpm?: number | null;
};

export type Proposal = {
  id: string;
  plan_id: string;
  operation: string;
  summary: string;
  status: string;
  diff_payload: {
    request?: Record<string, unknown> & { override_reason?: string | null };
    preview?: {
      changes?: Array<{
        workout_id: string;
        name?: string;
        from_date: string;
        to_date: string;
      }>;
      before?: ProposalWorkout | null;
      after?: ProposalWorkout | null;
      before_items?: ProposalWorkout[];
      after_items?: ProposalWorkout[];
      replaced_count?: number;
      added_count?: number;
      total_duration_sec?: number;
      count?: number;
      [key: string]: unknown;
    };
  };
  guardrail_warnings: string[];
  applied_snapshot_id: string | null;
  created_at: string;
  decided_at: string | null;
};

export type PublicCard = {
  id: string;
  activity_id: string;
  caption: string | null;
  sport: string;
  start_at: string | null;
  duration_sec: number | null;
  distance_m: number | null;
  clipped_track: Array<{
    timestamp_offset_sec: number | null;
    lat: number | null;
    lon: number | null;
    altitude_m: number | null;
  }>;
  published_at: string;
};

export type PrivacyZone = {
  id: string;
  label: string;
  lat: number;
  lon: number;
  radius_m: number;
};

export type Club = {
  owner?: boolean;
  id: string;
  slug: string;
  name: string;
  timezone: string;
  description: string | null;
  members: number;
};

export type ChallengeMode = string;

export type ChallengeLevel = {
  days: number;
  awarded?: boolean;
  awarded_at?: string | null;
};

export type Challenge = {
  progress_value?: number | null;
  id: string;
  club_id: string;
  slug: string;
  name: string;
  description: string | null;
  mode: ChallengeMode;
  sport_filter: string | null;
  indoor_allowed: boolean;
  target_value: number;
  require_device_file: boolean;
  reward_type: string | null;
  draw_date: string | null;
  starts_on: string;
  ends_on: string;
  levels?: ChallengeLevel[];
  pilot_key?: string | null;
};

export type ChallengeEntry = {
  challenge_id: string;
  athlete_id: string;
  mode: string;
  progress_value: number;
  target_value: number;
  completed: boolean;
  sponsor_consent: boolean;
  unlocked_promo_code: string | null;
  unlocked_certificate_id: string | null;
  awards?: number[];
};

export type LeaderboardRow = {
  athlete: string;
  progress_value: number;
  completed: boolean;
  place?: number;
  level?: number | null;
};

export type ChallengeDetail = {
  challenge: Challenge;
  entry: ChallengeEntry | null;
  participant_count: number;
  leaderboard: LeaderboardRow[];
};

export type PublicChallenge = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  mode: string;
  sport_filter: string | null;
  indoor_allowed: boolean;
  target_value: number;
  require_device_file: boolean;
  reward_type: string | null;
  draw_date: string | null;
  draw_in_seconds: number | null;
  starts_on: string;
  ends_on: string;
  club: { name: string; timezone: string } | null;
  participant_count: number;
  leaderboard: LeaderboardRow[];
  levels?: ChallengeLevel[];
  pilot_key?: string | null;
};

export type AchievementCatalogItem = {
  key: string;
  category: string;
  title: { ru: string; en: string };
  earned: boolean;
  can_share: boolean;
};

export type EarnedAchievement = {
  achievement_key: string;
  category: string;
  awarded_on: string;
  details: Record<string, unknown>;
};

export type Survey = {
  activity_id: string;
  rpe: number;
  feel: number;
  pain_flag: boolean;
  note: string | null;
  updated_at: string;
};

export type FeedbackMessage = {
  id: string;
  activity_id: string;
  sender_id: string;
  body: string;
  created_at: string;
};

export type CoachCase = {
  headline: string;
  metric_label: string;
  metric_value: number;
  unit: string;
  anonymized: boolean;
  athlete: string;
  verified: boolean;
};

export type AthleteFact = {
  id: string;
  category: string;
  content: string;
  active: boolean;
  created_at: string;
  updated_at: string;
};

export type TokenInfo = {
  id: string;
  subject_athlete_id: string | null;
  name: string;
  token_prefix: string;
  scopes: string[];
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
  access_token?: string;
};

export type StarterKit = {
  locale: string;
  remote_mcp_url: string;
  profile: Record<string, unknown>;
  system_prompt: string;
  skill_markdown: string;
  client_configs: Record<string, Record<string, unknown>>;
  mcpServers: Record<string, unknown>;
  verification_command: string;
};

export type AiCoachProvider = {
  id: string;
  label: string;
  transport: "openai" | "anthropic";
  default_base_url: string;
  default_model: string;
  example_models: string[];
  supports_oauth: boolean;
  requires_base_url: boolean;
};

export type AiCoachConfigResponse = {
  providers: AiCoachProvider[];
  is_admin?: boolean;
  configured: boolean;
  provider: string | null;
  base_url: string | null;
  model: string | null;
  key_hint: string | null;
  auth_mode: string | null;
  server_default_available: boolean;
  server_default_model: string | null;
  server_voice_available?: boolean;
  server_voice_stream_available?: boolean;
  daily_token_limit: number | null;
  tokens_used_today: number;
  tokens_remaining_today: number | null;
};

export type AiCoachAdminConfigResponse = {
  providers: AiCoachProvider[];
  source: "db" | "env" | "none";
  enabled: boolean;
  provider: string | null;
  base_url: string | null;
  model: string | null;
  key_hint: string | null;
  daily_token_limit: number;
  today_total_tokens: number;
  today_active_users: number;
};

export type AiCoachAdminModelRow = {
  provider: string;
  model: string;
  using_server_key: boolean;
  tokens_today: number;
  tokens_total: number;
  requests_today: number;
  requests_total: number;
};

export type AiCoachAdminUserRow = {
  id: string;
  contact: string;
  auth_kind: "email" | "telegram" | "demo";
  is_demo: boolean;
  registered_at: string | null;
  key_mode: "byok" | "server";
  provider: string | null;
  model: string | null;
  daily_limit: number | null;
  tokens_today: number;
  requests_today: number;
  tokens_total: number;
  requests_total: number;
  last_active_date: string | null;
  models_used: string[];
};

export type AiCoachAdminOverviewResponse = {
  today: string;
  summary: {
    users_total: number;
    users_active_today: number;
    server_tokens_today: number;
    server_tokens_total: number;
    server_requests_today: number;
    server_requests_total: number;
    near_limit_today: number;
    limit_reached_today: number;
    subscription_requests: number;
    default_daily_limit: number;
  };
  models: AiCoachAdminModelRow[];
  users: AiCoachAdminUserRow[];
};

export type AiCoachThread = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  last_message_preview: string;
};

export type AiCoachChatResponse = {
  thread_id?: string | null;
  thread_title?: string | null;
  reply: string;
  proposals: Proposal[];
  model: string;
  using_server_key: boolean;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  tokens_remaining_today: number | null;
};

export type PodDayStatus =
  | "completed_plan"
  | "rest_day"
  | "planned_pending"
  | "missed"
  | "extra_session";

export type TrainingPod = {
  id: string;
  invite_code: string;
  name: string;
  goal_label: string;
  target_race_date: string | null;
  timezone: string;
  max_members: number;
  members_count: number;
  role: string;
};

export type PodMemberStatus = {
  member_id: string;
  display_name: string;
  role: string;
  is_self: boolean;
  today_status: PodDayStatus;
  today_planned_count: number;
  today_completed_count: number;
  adherence_7d_pct: number | null;
  week_days: Array<{ date: string; status: PodDayStatus }>;
};

export type PodNote = {
  id: string;
  author_id: string;
  display_name: string;
  local_date: string;
  body: string;
  created_at: string;
};

export type PodBoard = {
  pod: TrainingPod;
  date: string;
  members: PodMemberStatus[];
  notes: PodNote[];
};

export type AvailabilitySelection = {
  date: string; timezone: string; plan_id: string; today_id: string; tomorrow_id: string | null;
  available_minutes: number; tomorrow_minutes: number | null;
};
type Slot = { id: string; name: string; duration_sec: number | null; status: string };
type LoadSummary = { minutes: number; intense: number | null };
export type AvailabilityPreview = {
  action: "keep" | "swap" | "move" | "skip" | "replace";
  reason: string; revision: string;
  days: { date: string; before: Slot | null; after: Slot | null; version: string | null; source_id: string | null }[];
  week: { before: LoadSummary; after: LoadSummary; delta_minutes: number };
};
export type AvailabilityConfirmation = AvailabilitySelection & Pick<AvailabilityPreview, "action" | "revision"> & {
  request_id: string; confirmed: true;
};
export type AvailabilityReceipt = { request_id: string; preview: AvailabilityPreview; undone: boolean };

export type FeedbackKind = "bug" | "idea";
export type FeedbackStatus = "new" | "in_progress" | "resolved" | "dismissed";

export type FeedbackCreatedResponse = {
  id: string;
  kind: FeedbackKind;
  status: FeedbackStatus;
  has_screenshot: boolean;
  created_at: string;
};

export type FeedbackItem = {
  id: string;
  kind: FeedbackKind;
  status: FeedbackStatus;
  message: string;
  page_url: string;
  user_agent: string;
  viewport: string;
  locale: string;
  contact_email: string | null;
  user_id: string | null;
  user_email: string | null;
  user_display_name: string | null;
  has_screenshot: boolean;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
};

export type FeedbackCounts = {
  total: number;
  new: number;
  in_progress: number;
  resolved: number;
  dismissed: number;
};

export type AdminFeedbackListResponse = {
  items: FeedbackItem[];
  counts: FeedbackCounts;
};
