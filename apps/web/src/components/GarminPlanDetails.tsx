import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError, apiRequest } from "../api";
import { formatDuration } from "../format";
import { Link } from "../router";
import { MUTED } from "../styles";

type PlanStep =
  | { kind: "repeat"; repeat: number; steps: PlanStep[] }
  | {
      kind: "step";
      step_type: string;
      duration_sec: number | null;
      distance_m: number | null;
      target: string | null;
      description: string | null;
    };

type PlanWorkout = {
  workout_id: number | string | null;
  workout_uuid: string | null;
  name: string;
  sport: string;
  duration_sec: number | null;
  distance_m: number | null;
  description: string | null;
  steps: PlanStep[];
};

type Response = { day: string; workouts: PlanWorkout[] };
type ErrorKind = "connect" | "failed" | null;

function normalize(value: string): string {
  return value.toLowerCase().replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
}

function pickWorkout(workouts: PlanWorkout[], title: string): PlanWorkout | undefined {
  const wanted = normalize(title);
  const exact = workouts.find(workout => normalize(workout.name) === wanted);
  if (exact) return exact;
  const partial = workouts.find(workout => {
    const name = normalize(workout.name);
    return name.length >= 3 && wanted.length >= 3 && (wanted.includes(name) || name.includes(wanted));
  });
  if (partial) return partial;
  return workouts.length === 1 ? workouts[0] : undefined;
}

export function GarminPlanDetails({ day, title }: { day: string; title: string }) {
  const { t } = useTranslation();
  const [workout, setWorkout] = useState<PlanWorkout | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ErrorKind>(null);

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    setError(null);
    setWorkout(null);
    void apiRequest<Response>(
      `/integrations/garmin/calendar/workouts?day=${encodeURIComponent(day)}`,
      { signal: abort.signal },
    ).then(data => {
      if (abort.signal.aborted) return;
      setWorkout(pickWorkout(data.workouts ?? [], title) ?? null);
    }).catch(caught => {
      if (abort.signal.aborted) return;
      setError(caught instanceof ApiError && caught.status === 409 ? "connect" : "failed");
    }).finally(() => {
      if (!abort.signal.aborted) setLoading(false);
    });
    return () => abort.abort();
  }, [day, title]);

  const duration = (seconds: number | null) =>
    formatDuration(seconds, t("common.noData"), t("unit.hour"), t("unit.minute"));

  function renderSteps(steps: PlanStep[], prefix: string) {
    return <ul className="mt-2 grid gap-1.5 pl-4 text-sm text-[var(--eh-ink-2)]">
      {steps.map((step, index) => {
        const key = `${prefix}-${index}`;
        if (step.kind === "repeat") {
          return <li key={key} className="list-disc">
            <strong>{t("garminPlan.repeat", { count: step.repeat })}</strong>
            {renderSteps(step.steps, key)}
          </li>;
        }
        const meta: string[] = [];
        if (step.duration_sec != null) meta.push(duration(step.duration_sec));
        if (step.distance_m != null) {
          meta.push(`${Math.round(step.distance_m)} ${t("garminPlan.meters")}`);
        }
        if (step.target) meta.push(step.target);
        return <li key={key} className="list-disc">
          <span>{t(`garminPlan.steps.${step.step_type}`, { defaultValue: step.step_type })}</span>
          {meta.length > 0 && <> · {meta.join(" · ")}</>}
          {step.description && <small className="block text-xs text-[var(--eh-ink-3)]">{step.description}</small>}
        </li>;
      })}
    </ul>;
  }

  if (loading) return <p className={MUTED} role="status">{t("garminPlan.loading")}</p>;
  if (error === "connect") {
    return <div className="grid gap-2 text-sm text-[var(--eh-ink-2)]">
      <p>{t("garminPlan.connectToOpen")}</p>
      <Link to="/settings#garmin" className="journal-link">
        {t("garminPlan.openSettings")}
      </Link>
    </div>;
  }
  if (error === "failed") return <p role="alert" className="text-sm text-[var(--eh-error)]">{t("garminPlan.failed")}</p>;
  if (!workout) return <p className={MUTED}>{t("garminPlan.notFound")}</p>;

  const meta = [
    workout.duration_sec != null ? duration(workout.duration_sec) : null,
    workout.distance_m != null ? `${Math.round(workout.distance_m)} ${t("garminPlan.meters")}` : null,
  ].filter(Boolean);
  return <div className="grid gap-1 text-sm text-[var(--eh-ink-2)]">
    {meta.length > 0 && <p className={MUTED}>{meta.join(" · ")}</p>}
    {workout.description && <p>{workout.description}</p>}
    {workout.steps.length > 0 ? renderSteps(workout.steps, "root") : <p className={MUTED}>{t("garminPlan.empty")}</p>}
  </div>;
}
