import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError, apiRequest, type CoachCase } from "../api";
import { readSessionUserId } from "../authSession";
import { PublicLayout } from "../components/PublicLayout";
import { BODY, INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON, SUBTLE_CARD } from "../styles";

const METRIC_LABELS = ["plan_adherence_pct", "challenge_completions", "training_hours_12w"] as const;
const ROLES = ["head", "swimming", "running", "cycling", "strength", "assistant"] as const;

export function CoachShowcasePage({ coachId }: { coachId: string }) {
  const { t } = useTranslation();
  const [cases, setCases] = useState<CoachCase[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [consentForm, setConsentForm] = useState({
    headline: "",
    metric_label: "plan_adherence_pct",
    anonymized: true,
    consent_showcase: true,
  });
  const [grantForm, setGrantForm] = useState({
    athlete_id: readSessionUserId() ?? "",
    role: "head",
    can_read_health: false,
  });

  useEffect(() => {
    const abort = new AbortController();
    void apiRequest<{ coach_id: string; cases: CoachCase[] }>(`/coaches/${coachId}/showcase`, {
      signal: abort.signal,
      auth: false,
    })
      .then((data) => setCases(data.cases))
      .catch(() => setError(t("showcase.notFound")));
    return () => abort.abort();
  }, [coachId, t]);

  async function saveCase(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/coaches/${coachId}/showcase-entries`, { body: consentForm });
      setNotice(t("showcase.published"));
      const data = await apiRequest<{ coach_id: string; cases: CoachCase[] }>(
        `/coaches/${coachId}/showcase`,
        { auth: false },
      );
      setCases(data.cases);
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status === 403
          ? t("errors.403")
          : t("errors.default"),
      );
    }
  }

  async function grant(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (!grantForm.athlete_id) {
      setError(t("showcase.needAthlete"));
      return;
    }
    try {
      await apiRequest(`/athletes/${grantForm.athlete_id}/coaches/${coachId}`, {
        method: "PUT",
        body: { role: grantForm.role, can_read_health: grantForm.can_read_health },
      });
      setNotice(t("showcase.granted"));
    } catch (caught) {
      setError(caught instanceof ApiError ? t(`errors.${caught.status}`, { defaultValue: t("errors.default") }) : t("errors.default"));
    }
  }

  async function revoke() {
    if (!grantForm.athlete_id) return;
    setError(null);
    try {
      await apiRequest<void>(`/athletes/${grantForm.athlete_id}/coaches/${coachId}`, {
        method: "DELETE",
      });
      setNotice(t("showcase.granted"));
    } catch {
      setError(t("errors.default"));
    }
  }

  return (
    <PublicLayout>
      <h1 className="text-2xl font-medium tracking-tight">{t("showcase.title")}</h1>
      <p className={`mt-2 ${BODY}`}>{t("showcase.subtitle")}</p>
      <p className="mt-1 text-xs text-[var(--eh-ink-3)]">
        {t("showcase.coach")}: {coachId.slice(0, 8)}
      </p>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-[var(--eh-error)]">
          {error}
        </p>
      ) : null}
      {notice ? <p className="mt-2 text-sm text-[var(--eh-ink-2)]">{notice}</p> : null}

      <section className="mt-6 space-y-2">
        {cases === null ? (
          <p className={MUTED}>{t("common.loading")}</p>
        ) : cases.length === 0 ? (
          <p className={MUTED}>{t("showcase.casesEmpty")}</p>
        ) : (
          cases.map((item) => (
            <article key={`${item.headline}-${item.metric_label}`} className={SUBTLE_CARD}>
              <p className="text-sm font-medium">{item.headline}</p>
              <p className="mt-1 text-sm">
                {t(`metricLabel.${item.metric_label}`)}: {item.metric_value} ({item.unit})
              </p>
              <p className="text-[11px] text-[var(--eh-ink-3)]">
                {item.verified ? t("showcase.verified") : ""}
                {item.anonymized ? ` · ${t("showcase.anonymized")}` : ""}
                {item.athlete ? ` · ${item.athlete}` : ""}
              </p>
            </article>
          ))
        )}
      </section>

      <section className="mt-8 border-t border-[var(--eh-border)] pt-6">
        <h2 className="text-lg font-medium tracking-tight">{t("showcase.consentTitle")}</h2>
        <form className="mt-3 grid gap-2" onSubmit={saveCase}>
          <label className="block space-y-1">
            <span className={LABEL}>{t("showcase.headline")}</span>
            <input
              className={INPUT}
              required
              maxLength={160}
              value={consentForm.headline}
              onChange={(event) => setConsentForm({ ...consentForm, headline: event.target.value })}
            />
          </label>
          <label className="block space-y-1">
            <span className={LABEL}>{t("showcase.metricLabel")}</span>
            <select
              className={INPUT}
              value={consentForm.metric_label}
              onChange={(event) =>
                setConsentForm({ ...consentForm, metric_label: event.target.value })
              }
            >
              {METRIC_LABELS.map((label) => (
                <option key={label} value={label}>
                  {t(`metricLabel.${label}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-[var(--eh-ink-2)]">
            <input
              type="checkbox"
              checked={consentForm.anonymized}
              onChange={(event) => setConsentForm({ ...consentForm, anonymized: event.target.checked })}
            />
            {t("showcase.anonymized")}
          </label>
          <label className="flex items-center gap-2 text-xs text-[var(--eh-ink-2)]">
            <input
              type="checkbox"
              checked={consentForm.consent_showcase}
              onChange={(event) =>
                setConsentForm({ ...consentForm, consent_showcase: event.target.checked })
              }
            />
            {t("showcase.consent")}
          </label>
          <button type="submit" className={PRIMARY_BUTTON}>
            {t("showcase.publish")}
          </button>
        </form>
      </section>

      <section className="mt-8 border-t border-[var(--eh-border)] pt-6">
        <h2 className="text-lg font-medium tracking-tight">{t("showcase.grant")}</h2>
        <form className="mt-3 grid gap-2 sm:grid-cols-3" onSubmit={grant}>
          <label className="block space-y-1">
            <span className={LABEL}>{t("showcase.athleteId")}</span>
            <input
              className={INPUT}
              value={grantForm.athlete_id}
              onChange={(event) => setGrantForm({ ...grantForm, athlete_id: event.target.value })}
            />
          </label>
          <label className="block space-y-1">
            <span className={LABEL}>{t("showcase.role")}</span>
            <select
              className={INPUT}
              value={grantForm.role}
              onChange={(event) => setGrantForm({ ...grantForm, role: event.target.value })}
            >
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {t(`showcase.roles${role[0].toUpperCase()}${role.slice(1)}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-end gap-2 text-xs text-[var(--eh-ink-2)]">
            <input
              type="checkbox"
              checked={grantForm.can_read_health}
              onChange={(event) =>
                setGrantForm({ ...grantForm, can_read_health: event.target.checked })
              }
            />
            {t("showcase.canReadHealth")}
          </label>
          <button type="submit" className={SECONDARY_BUTTON}>
            {t("showcase.grant")}
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => void revoke()}>
            {t("showcase.revoke")}
          </button>
        </form>
      </section>
    </PublicLayout>
  );
}
