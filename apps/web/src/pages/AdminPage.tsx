import { extensions } from "../extensions";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ApiError,
  apiRequest,
  type AiCoachAdminConfigResponse,
  type AiCoachAdminOverviewResponse,
  type AiCoachProvider,
} from "../api";
import { AdminFeedbackSection } from "../components/AdminFeedbackSection";
import { onRovingTabKeyDown, rovingTabIndex } from "../lib/rovingTabs";
import { Link } from "../router";
import {
  CARD,
  INPUT,
  LABEL,
  MUTED,
  PRIMARY_BUTTON,
  QUIET_PANEL,
  SECONDARY_BUTTON,
  SUBTLE_CARD,
} from "../styles";

export function AdminPage({
  hasSession,
  profileTimezone,
}: {
  hasSession: boolean;
  profileTimezone?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en-US" : "ru-RU";
  const hasCloudTabs = Boolean(extensions.Admin && extensions.AdminTabs);
  type AdminTab = "ai" | "telegram" | "users" | "feedback";
  const resolveTab = (hash: string): AdminTab => {
    if (hash === "#telegram" && hasCloudTabs) return "telegram";
    if (hash === "#users") return "users";
    if (hash === "#feedback") return "feedback";
    return "ai";
  };
  const [tab, setTab] = useState<AdminTab>(() => resolveTab(window.location.hash));
  const [data, setData] = useState<AiCoachAdminConfigResponse | null>(null);
  const [overview, setOverview] = useState<AiCoachAdminOverviewResponse | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(true);
  const [provider, setProvider] = useState("openrouter");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [dailyLimit, setDailyLimit] = useState("50000");

  useEffect(() => {
    const syncHash = () => setTab(resolveTab(window.location.hash));
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, [hasCloudTabs]);

  function openServerKey() {
    setTab("ai");
    window.setTimeout(() => {
      document.getElementById("server-ai-key")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }, 0);
  }

  function syncForm(next: AiCoachAdminConfigResponse) {
    setData(next);
    setEnabled(next.enabled);
    if (next.provider) {
      setProvider(next.provider);
      setModel(next.model ?? "");
      setBaseUrl(next.base_url ?? "");
    } else if (next.providers.length > 0) {
      const first = next.providers[0];
      setProvider(first.id);
      setModel(first.default_model);
      setBaseUrl("");
    }
    setDailyLimit(String(next.daily_token_limit ?? 50000));
  }

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    setLoading(true);
    setForbidden(false);
    setError(null);
    void Promise.all([
      apiRequest<AiCoachAdminConfigResponse>("/ai/coach/admin/config", { signal: abort.signal }),
      apiRequest<AiCoachAdminOverviewResponse>("/ai/coach/admin/overview", {
        signal: abort.signal,
      }).catch(() => null),
    ])
      .then(([res, ov]) => {
        if (abort.signal.aborted) return;
        syncForm(res);
        setOverview(ov);
      })
      .catch((caught) => {
        if (abort.signal.aborted) return;
        if (caught instanceof ApiError && caught.status === 403) {
          setForbidden(true);
        } else {
          setError(t("errors.default"));
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [hasSession, t]);

  async function refreshOverview() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const [res, ov] = await Promise.all([
        apiRequest<AiCoachAdminConfigResponse>("/ai/coach/admin/config"),
        apiRequest<AiCoachAdminOverviewResponse>("/ai/coach/admin/overview"),
      ]);
      syncForm(res);
      setOverview(ov);
    } catch {
      setError(t("errors.default"));
    } finally {
      setRefreshing(false);
    }
  }

  function formatNumber(value: number): string {
    return value.toLocaleString(locale);
  }

  function formatDate(iso: string | null): string {
    if (!iso) return "—";
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso.slice(0, 10);
    return parsed.toLocaleDateString(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }

  const providers: AiCoachProvider[] = data?.providers ?? [];
  const activePreset = providers.find((item) => item.id === provider);

  function selectProvider(nextId: string) {
    setProvider(nextId);
    const preset = providers.find((item) => item.id === nextId);
    if (preset) {
      setModel(preset.default_model);
      setBaseUrl("");
    }
    setNotice(null);
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const parsedLimit = Math.max(0, Number.parseInt(dailyLimit, 10) || 0);
      const updated = await apiRequest<AiCoachAdminConfigResponse>("/ai/coach/admin/config", {
        method: "PUT",
        body: {
          enabled,
          provider,
          model: model.trim(),
          base_url: baseUrl.trim() || null,
          api_key: apiKey.trim() || null,
          daily_token_limit: parsedLimit,
        },
      });
      syncForm(updated);
      setApiKey("");
      setNotice(t("admin.saved"));
    } catch (caught) {
      if (caught instanceof ApiError && typeof caught.detail === "string") {
        setError(caught.detail);
      } else {
        setError(t("errors.default"));
      }
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest<void>("/ai/coach/admin/config", { method: "DELETE" });
      const refreshed = await apiRequest<AiCoachAdminConfigResponse>("/ai/coach/admin/config");
      syncForm(refreshed);
      setApiKey("");
      setNotice(t("admin.deleted"));
    } catch {
      setError(t("errors.default"));
    } finally {
      setSaving(false);
    }
  }

  if (!hasSession) {
    return (
      <main className="journal-page max-w-3xl">
        <div className={CARD}>
          <p className={MUTED}>{t("settings.loginRequired")}</p>
        </div>
      </main>
    );
  }

  if (forbidden) {
    return (
      <main className="journal-page max-w-3xl">
        <div className={`${QUIET_PANEL} space-y-2`}>
          <h2 className="text-base font-bold text-[var(--eh-error)]">{t("admin.forbiddenTitle")}</h2>
          <p className="text-sm text-[var(--eh-error)]">{t("admin.forbiddenHint")}</p>
          <Link to="/" className={SECONDARY_BUTTON}>
            {t("publicChallenge.back")}
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="journal-page max-w-5xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2>{t("admin.title")}</h2>
          <p className={`mt-1 ${MUTED}`}>{t("admin.subtitle")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={refreshing || loading}
            onClick={() => void refreshOverview()}
          >
            {t("admin.refresh")}
          </button>
          <Link to="/coach" className={SECONDARY_BUTTON}>
            {t("settings.aiOpenChat")}
          </Link>
        </div>
      </header>

      {loading && !data ? (
        <div className={CARD}>
          <p className={MUTED}>{t("common.loading")}</p>
        </div>
      ) : null}

      {data ? (
        <>
          <section className={`${SUBTLE_CARD} grid gap-3 sm:grid-cols-2 lg:grid-cols-4`}>
            <div>
              <p className={LABEL}>{t("admin.statStatus")}</p>
              <p className="mt-1 text-sm font-semibold text-[var(--eh-ink)]">
                {data.source === "none"
                  ? t("admin.statusNone")
                  : data.enabled
                    ? t("admin.statusActive")
                    : t("admin.statusPaused")}
              </p>
            </div>
            <div>
              <p className={LABEL}>{t("admin.statUsersTotal")}</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[var(--eh-ink)] tabular-nums">
                {overview ? formatNumber(overview.summary.users_total) : "—"}
              </p>
            </div>
            <div>
              <p className={LABEL}>{t("admin.statTokensToday")}</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[var(--eh-ink)] tabular-nums">
                {formatNumber(overview?.summary.server_tokens_today ?? data.today_total_tokens)}
              </p>
            </div>
            <div>
              <p className={LABEL}>{t("admin.statTokensTotal")}</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[var(--eh-ink)] tabular-nums">
                {overview ? formatNumber(overview.summary.server_tokens_total) : "—"}
              </p>
            </div>
            <div>
              <p className={LABEL}>{t("admin.statDefaultLimit")}</p>
              <p className="mt-1 font-mono text-sm font-semibold text-[var(--eh-ink)] tabular-nums">
                {(overview?.summary.default_daily_limit ?? data.daily_token_limit) > 0
                  ? formatNumber(overview?.summary.default_daily_limit ?? data.daily_token_limit)
                  : t("admin.unlimited")}
              </p>
            </div>
            {overview && ([
              ["nearLimit", overview.summary.near_limit_today],
              ["limitReached", overview.summary.limit_reached_today],
              ["subscriptions", overview.summary.subscription_requests],
            ] as const).map(([key, count]) => (
              <div key={key}>
                <p className={LABEL}>{t(`admin.${key}`)}</p>
                <p className="mt-1 font-mono text-sm font-semibold text-[var(--eh-ink)] tabular-nums">
                  {count == null ? "—" : formatNumber(count)}
                </p>
              </div>
            ))}
          </section>

          <nav className="goal-tabs" role="tablist" aria-label={t("admin.tabsLabel")}>
            {(
              [
                ["ai", "admin.tabAi"],
                ...(hasCloudTabs ? ([["telegram", "admin.tabTelegram"]] as const) : []),
                ["users", "admin.tabUsers"],
                ["feedback", "admin.tabFeedback"],
              ] as const
            ).map(([key, labelKey]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                tabIndex={rovingTabIndex(tab === key)}
                className={tab === key ? "font-semibold !text-[var(--eh-ink)] border-b-2 border-[var(--eh-salmon)]" : ""}
                onClick={() => setTab(key)}
                onKeyDown={onRovingTabKeyDown}
              >
                {t(labelKey)}
              </button>
            ))}
          </nav>

          {tab === "ai" && (
            <div className="space-y-5">
              {overview && extensions.Admin && (
                <extensions.Admin
                  users={overview.users}
                  section={hasCloudTabs ? "ai" : undefined}
                  profileTimezone={profileTimezone}
                  onOpenServerKey={openServerKey}
                />
              )}

              <section id="server-ai-key" className={`${CARD} space-y-4 scroll-mt-20`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-bold text-[var(--eh-ink)]">{t("admin.serverKeyTitle")}</h3>
                  {data.source === "db" ? (
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      disabled={saving}
                      onClick={() => void remove()}
                    >
                      {t("settings.aiBuiltinDelete")}
                    </button>
                  ) : null}
                </div>

                <p className={MUTED}>{t("admin.privacyNote")}</p>

                {data.key_hint ? (
                  <p className="text-xs text-[var(--eh-ink-2)]">
                    {t("admin.currentKey", {
                      hint: data.key_hint,
                      source: data.source === "db" ? t("admin.sourceDb") : t("admin.sourceEnv"),
                    })}
                  </p>
                ) : null}

                {error ? (
                  <p role="alert" className="text-sm text-[var(--eh-error)]">
                    {error}
                  </p>
                ) : null}
                {notice ? (
                  <p role="status" className="text-sm font-semibold text-[var(--eh-ink)]">
                    {notice}
                  </p>
                ) : null}

                <form className="space-y-4" onSubmit={save}>
                  <label className="flex items-center gap-2 text-sm font-medium text-[var(--eh-ink)]">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(event) => setEnabled(event.target.checked)}
                    />
                    {t("admin.enabledLabel")}
                  </label>

                  <div className="space-y-1.5">
                    <span className={LABEL}>{t("settings.aiProviderLabel")}</span>
                    <div className="flex flex-wrap gap-1.5">
                      {providers.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={provider === item.id ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                          onClick={() => selectProvider(item.id)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="grid gap-1">
                      <span className={LABEL}>{t("settings.aiModelLabel")}</span>
                      <input
                        type="text"
                        className={INPUT}
                        required
                        value={model}
                        placeholder="deepseek/deepseek-chat-v3-0324"
                        onChange={(event) => setModel(event.target.value)}
                      />
                    </label>

                    <label className="grid gap-1">
                      <span className={LABEL}>{t("admin.dailyLimitLabel")}</span>
                      <input
                        type="number"
                        min={0}
                        max={10000000}
                        step={1000}
                        className={INPUT}
                        value={dailyLimit}
                        onChange={(event) => setDailyLimit(event.target.value)}
                      />
                    </label>
                  </div>

                  {activePreset && activePreset.example_models.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className={MUTED}>{t("settings.aiModelExamples")}:</span>
                      {activePreset.example_models.map((example) => (
                        <button
                          key={example}
                          type="button"
                          className="rounded-lg bg-[var(--eh-subtle)] px-2.5 py-1 font-mono text-[11px] text-[var(--eh-ink)] transition hover:bg-[var(--eh-subtle-hover)]"
                          onClick={() => setModel(example)}
                        >
                          {example}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  <label className="grid gap-1">
                    <span className={LABEL}>{t("admin.baseUrlOptionalLabel")}</span>
                    <input
                      type="url"
                      className={INPUT}
                      required={Boolean(activePreset?.requires_base_url)}
                      placeholder={activePreset?.default_base_url || "https://api.example.com/v1"}
                      value={baseUrl}
                      onChange={(event) => setBaseUrl(event.target.value)}
                    />
                  </label>

                  <label className="grid gap-1">
                    <span className={LABEL}>{t("settings.aiKeyLabel")}</span>
                    <input
                      type="password"
                      className={INPUT}
                      autoComplete="off"
                      required={data.source !== "db"}
                      placeholder={
                        data.source === "db"
                          ? t("settings.aiKeyKeepPlaceholder")
                          : t("settings.aiKeyPlaceholder")
                      }
                      value={apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                    />
                  </label>

                  <button
                    type="submit"
                    className={PRIMARY_BUTTON}
                    disabled={saving || !model.trim() || (data.source !== "db" && !apiKey.trim())}
                  >
                    {t("admin.save")}
                  </button>
                </form>
              </section>

              {overview ? (
                <section className={`${CARD} space-y-3`}>
                  <h3 className="text-base font-bold text-[var(--eh-ink)]">{t("admin.modelsTitle")}</h3>
                  {overview.models.length === 0 ? (
                    <p className={MUTED}>{t("admin.modelsEmpty")}</p>
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-[var(--eh-border)]">
                      <table className="w-full border-collapse text-left text-xs tabular-nums">
                        <thead className="bg-[var(--eh-subtle)] text-[var(--eh-ink-2)]">
                          <tr>
                            <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colModel")}</th>
                            <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colProvider")}</th>
                            <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colKeyMode")}</th>
                            <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colToday")}</th>
                            <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colTotal")}</th>
                            <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colRequests")}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--eh-border)] bg-[var(--eh-bg)]">
                          {overview.models.map((item) => (
                            <tr key={`${item.provider}:${item.model}:${item.using_server_key}`}>
                              <td className="px-3 py-2.5 font-semibold text-[var(--eh-ink)]">{item.model}</td>
                              <td className="px-3 py-2.5 text-[var(--eh-ink-2)]">{item.provider}</td>
                              <td className="px-3 py-2.5 text-[var(--eh-ink-2)]">
                                {t(item.using_server_key ? "admin.keyServer" : "admin.keyByok")}
                              </td>
                              <td className="px-3 py-2.5 text-[var(--eh-ink)]">{formatNumber(item.tokens_today)}</td>
                              <td className="px-3 py-2.5 font-semibold text-[var(--eh-ink)]">
                                {formatNumber(item.tokens_total)}
                              </td>
                              <td className="px-3 py-2.5 text-[var(--eh-ink-2)]">
                                {formatNumber(item.requests_today)} / {formatNumber(item.requests_total)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              ) : null}
            </div>
          )}

          {tab === "telegram" && hasCloudTabs && overview && extensions.Admin && (
            <extensions.Admin
              users={overview.users}
              section="telegram"
              profileTimezone={profileTimezone}
            />
          )}

          {tab === "users" && overview && (
            <div className="space-y-5">
              {hasCloudTabs && extensions.Admin && (
                <extensions.Admin
                  users={overview.users}
                  section="activity"
                  profileTimezone={profileTimezone}
                />
              )}
              <section className={`${CARD} space-y-3`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-bold text-[var(--eh-ink)]">{t("admin.usersTitle")}</h3>
                  <span className="text-xs text-[var(--eh-ink-3)] tabular-nums">
                    {t("admin.statRequestsTotal")}:{" "}
                    {formatNumber(overview.summary.server_requests_today)} /{" "}
                    {formatNumber(overview.summary.server_requests_total)}
                  </span>
                </div>
                {overview.users.length === 0 ? (
                  <p className={MUTED}>{t("admin.usersEmpty")}</p>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-[var(--eh-border)]">
                    <table className="w-full border-collapse text-left text-xs tabular-nums">
                      <thead className="bg-[var(--eh-subtle)] text-[var(--eh-ink-2)]">
                        <tr>
                          <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colUser")}</th>
                          <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colRegistered")}</th>
                          <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colLimit")}</th>
                          <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colToday")}</th>
                          <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colTotal")}</th>
                          <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colModels")}</th>
                          <th className="px-3 py-2.5 font-semibold whitespace-nowrap">{t("admin.colLastActive")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--eh-border)] bg-[var(--eh-bg)]">
                        {overview.users.map((row) => {
                          const pct =
                            row.daily_limit && row.daily_limit > 0
                              ? Math.min(100, Math.round((row.tokens_today / row.daily_limit) * 100))
                              : 0;
                          const authLabel =
                            row.auth_kind === "email"
                              ? t("admin.authEmail")
                              : row.auth_kind === "telegram"
                                ? t("admin.authTelegram")
                                : t("admin.authDemo");
                          return (
                            <tr key={row.id} className="align-top hover:bg-[var(--eh-subtle)]/50">
                              <td className="px-3 py-2.5">
                                <div className="font-semibold text-[var(--eh-ink)]">{row.contact}</div>
                                <div className="text-[11px] text-[var(--eh-ink-3)]">{authLabel}</div>
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap text-[var(--eh-ink-2)]">
                                {formatDate(row.registered_at)}
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                    row.key_mode === "byok"
                                      ? "bg-[var(--eh-subtle)] text-[var(--eh-ink)]"
                                      : "bg-[var(--eh-blush)] text-[var(--eh-salmon-deep)]"
                                  }`}
                                >
                                  {row.key_mode === "byok"
                                    ? t("admin.keyByok")
                                    : row.daily_limit && row.daily_limit > 0
                                      ? formatNumber(row.daily_limit)
                                      : t("admin.unlimited")}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 min-w-[8rem]">
                                <div className="font-semibold text-[var(--eh-ink)]">
                                  {formatNumber(row.tokens_today)}
                                  {row.requests_today > 0 ? (
                                    <span className="ml-1 font-normal text-[var(--eh-ink-3)]">
                                      ({formatNumber(row.requests_today)})
                                    </span>
                                  ) : null}
                                </div>
                                {row.daily_limit && row.daily_limit > 0 ? (
                                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--eh-border)]">
                                    <div
                                      className="h-full rounded-full bg-[var(--eh-salmon)]"
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                ) : null}
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap text-[var(--eh-ink)]">
                                {formatNumber(row.tokens_total)}
                                {row.requests_total > 0 ? (
                                  <span className="ml-1 text-[var(--eh-ink-3)]">
                                    ({formatNumber(row.requests_total)})
                                  </span>
                                ) : null}
                              </td>
                              <td className="px-3 py-2.5 text-[var(--eh-ink-2)]">
                                {row.model || "—"}
                                {row.models_used.some(model => model !== row.model) && (
                                  <div className={MUTED}>{t("admin.usedModels")} {row.models_used.join(", ")}</div>
                                )}
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap text-[var(--eh-ink-2)]">
                                {formatDate(row.last_active_date)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === "feedback" && <AdminFeedbackSection />}
        </>
      ) : null}
    </main>
  );
}
