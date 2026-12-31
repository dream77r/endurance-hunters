import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  API_PREFIX,
  apiRequest,
  type AdminFeedbackListResponse,
  type FeedbackItem,
  type FeedbackKind,
  type FeedbackStatus,
} from "../api";
import { readSessionToken } from "../authSession";
import {
  CARD,
  INPUT,
  LABEL,
  MUTED,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  SUBTLE_CARD,
} from "../styles";

const STATUSES: FeedbackStatus[] = ["new", "in_progress", "resolved", "dismissed"];

function AdminFeedbackScreenshot({
  feedbackId,
  alt,
  onExpand,
}: {
  feedbackId: string;
  alt: string;
  onExpand: (url: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    const token = readSessionToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;

    fetch(`${API_PREFIX}/admin/feedback/${feedbackId}/screenshot`, { headers })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [feedbackId]);

  if (failed || !url) return null;

  return (
    <button
      type="button"
      className="group relative overflow-hidden rounded-xl border border-[var(--eh-border)] bg-black/5 text-left"
      onClick={() => onExpand(url)}
    >
      <img
        src={url}
        alt={alt}
        className="max-h-44 max-w-full object-contain transition group-hover:opacity-90"
      />
    </button>
  );
}

export function AdminFeedbackSection() {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en-US" : "ru-RU";
  const [data, setData] = useState<AdminFeedbackListResponse | null>(null);
  const [statusFilter, setStatusFilter] = useState<FeedbackStatus | "all">("all");
  const [kindFilter, setKindFilter] = useState<FeedbackKind | "all">("all");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [expandedImage, setExpandedImage] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (statusFilter !== "all") params.set("status", statusFilter);
        if (kindFilter !== "all") params.set("kind", kindFilter);
        const qs = params.toString();
        const res = await apiRequest<AdminFeedbackListResponse>(
          `/admin/feedback${qs ? `?${qs}` : ""}`,
          { signal },
        );
        if (signal?.aborted) return;
        if (!res || !Array.isArray(res.items)) {
          setData(null);
          return;
        }
        setData(res);
        setNoteDrafts((prev) => {
          const next = { ...prev };
          for (const item of res.items) {
            if (next[item.id] === undefined) {
              next[item.id] = item.admin_note ?? "";
            }
          }
          return next;
        });
      } catch {
        if (!signal?.aborted) setError(t("errors.default"));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [statusFilter, kindFilter, t],
  );

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    return () => abort.abort();
  }, [load]);

  async function updateItem(
    item: FeedbackItem,
    patch: { status?: FeedbackStatus; admin_note?: string | null },
  ) {
    setSavingId(item.id);
    setError(null);
    try {
      const updated = await apiRequest<FeedbackItem>(`/admin/feedback/${item.id}`, {
        method: "PATCH",
        body: patch,
      });
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          items: prev.items.map((row) => (row.id === updated.id ? updated : row)),
        };
      });
      void load();
    } catch {
      setError(t("errors.default"));
    } finally {
      setSavingId(null);
    }
  }

  function formatDateTime(iso: string): string {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    return parsed.toLocaleString(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  const counts = data?.counts;

  return (
    <section className={`${CARD} space-y-4`} aria-label={t("admin.feedbackTitle")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-[var(--eh-ink)]">
            {t("admin.feedbackTitle")}
          </h3>
          <p className={`mt-0.5 ${MUTED}`}>{t("admin.feedbackSubtitle")}</p>
        </div>
        <button
          type="button"
          className={SECONDARY_BUTTON}
          disabled={loading}
          onClick={() => void load()}
        >
          {t("admin.refresh")}
        </button>
      </div>

      {counts ? (
        <div className={`${SUBTLE_CARD} grid grid-cols-2 gap-3 sm:grid-cols-4`}>
          <div>
            <p className={LABEL}>{t("admin.feedbackCountTotal")}</p>
            <p className="mt-1 font-mono text-base font-bold text-[var(--eh-ink)]">
              {counts.total}
            </p>
          </div>
          <div>
            <p className={LABEL}>{t("admin.feedbackStatusNew")}</p>
            <p className="mt-1 font-mono text-base font-bold text-[var(--eh-salmon-deep)]">
              {counts.new}
            </p>
          </div>
          <div>
            <p className={LABEL}>{t("admin.feedbackStatusInProgress")}</p>
            <p className="mt-1 font-mono text-base font-bold text-[var(--eh-ink)]">
              {counts.in_progress}
            </p>
          </div>
          <div>
            <p className={LABEL}>{t("admin.feedbackStatusResolved")}</p>
            <p className="mt-1 font-mono text-base font-bold text-[var(--eh-ink)]">
              {counts.resolved}
            </p>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: "all", label: t("admin.feedbackFilterAll") },
            { id: "new", label: t("admin.feedbackStatusNew") },
            { id: "in_progress", label: t("admin.feedbackStatusInProgress") },
            { id: "resolved", label: t("admin.feedbackStatusResolved") },
            { id: "dismissed", label: t("admin.feedbackStatusDismissed") },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
              statusFilter === tab.id
                ? "bg-[var(--eh-salmon)] text-white"
                : "bg-[var(--eh-subtle)] text-[var(--eh-ink-2)] hover:text-[var(--eh-ink)]"
            }`}
            onClick={() => setStatusFilter(tab.id)}
          >
            {tab.label}
          </button>
        ))}

        <div className="ml-auto flex items-center gap-1.5">
          {(
            [
              { id: "all", label: t("admin.feedbackFilterAll") },
              { id: "bug", label: t("feedback.kindBug") },
              { id: "idea", label: t("feedback.kindIdea") },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`rounded-xl px-2.5 py-1.5 text-xs font-semibold transition ${
                kindFilter === tab.id
                  ? "bg-[var(--eh-ink)] text-[var(--eh-bg)]"
                  : "bg-[var(--eh-subtle)] text-[var(--eh-ink-2)]"
              }`}
              onClick={() => setKindFilter(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-xs font-medium text-[var(--eh-error)]">
          {error}
        </p>
      ) : null}

      {loading && !data ? (
        <p className={MUTED}>{t("common.loading")}</p>
      ) : data && data.items.length === 0 ? (
        <p className={MUTED}>{t("admin.feedbackEmpty")}</p>
      ) : data ? (
        <div className="space-y-3">
          {data.items.map((item) => {
            const reporter =
              item.user_email ??
              item.contact_email ??
              item.user_display_name ??
              t("admin.feedbackGuest");
            const draftNote = noteDrafts[item.id] ?? "";
            const isSaving = savingId === item.id;
            return (
              <article
                key={item.id}
                className="space-y-3 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        item.kind === "bug"
                          ? "bg-[var(--eh-blush)] text-[var(--eh-salmon-deep)]"
                          : "bg-[var(--eh-bg)] text-[var(--eh-ink)]"
                      }`}
                    >
                      {item.kind === "bug" ? t("feedback.kindBug") : t("feedback.kindIdea")}
                    </span>
                    <span className="text-xs font-medium text-[var(--eh-ink)]">{reporter}</span>
                    {item.page_url ? (
                      <span className="font-mono text-[11px] text-[var(--eh-ink-3)]">
                        {item.page_url}
                      </span>
                    ) : null}
                    {item.viewport ? (
                      <span className="font-mono text-[11px] text-[var(--eh-ink-3)]">
                        {item.viewport}
                      </span>
                    ) : null}
                  </div>
                  <span className="font-mono text-[11px] text-[var(--eh-ink-3)]">
                    {formatDateTime(item.created_at)}
                  </span>
                </div>

                <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--eh-ink)]">
                  {item.message}
                </p>

                {item.has_screenshot ? (
                  <AdminFeedbackScreenshot
                    feedbackId={item.id}
                    alt={t("feedback.screenshotPreviewAlt")}
                    onExpand={setExpandedImage}
                  />
                ) : null}

                <div className="flex flex-wrap items-end gap-2 pt-1">
                  <label className="grid gap-1">
                    <span className={LABEL}>{t("admin.feedbackStatusLabel")}</span>
                    <select
                      className={`${INPUT} min-w-[150px]`}
                      value={item.status}
                      disabled={isSaving}
                      onChange={(event) =>
                        void updateItem(item, {
                          status: event.target.value as FeedbackStatus,
                        })
                      }
                    >
                      {STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {t(
                            st === "new"
                              ? "admin.feedbackStatusNew"
                              : st === "in_progress"
                                ? "admin.feedbackStatusInProgress"
                                : st === "resolved"
                                  ? "admin.feedbackStatusResolved"
                                  : "admin.feedbackStatusDismissed",
                          )}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="grid min-w-[200px] flex-1 gap-1">
                    <span className={LABEL}>{t("admin.feedbackNoteLabel")}</span>
                    <input
                      type="text"
                      className={INPUT}
                      placeholder={t("admin.feedbackNotePlaceholder")}
                      value={draftNote}
                      onChange={(event) =>
                        setNoteDrafts((prev) => ({
                          ...prev,
                          [item.id]: event.target.value,
                        }))
                      }
                    />
                  </label>

                  <button
                    type="button"
                    className={PRIMARY_BUTTON}
                    disabled={isSaving}
                    onClick={() =>
                      void updateItem(item, {
                        admin_note: draftNote.trim() || null,
                      })
                    }
                  >
                    {t("admin.save")}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}

      {expandedImage ? (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setExpandedImage(null)}
        >
          <img
            src={expandedImage}
            alt={t("feedback.screenshotPreviewAlt")}
            className="max-h-[90dvh] max-w-[92vw] rounded-xl shadow-2xl"
          />
        </div>
      ) : null}
    </section>
  );
}
