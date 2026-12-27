import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  apiRequest,
  type AiCoachConfigResponse,
  type AiCoachProvider,
  type StarterKit,
} from "../api";
import { Link } from "../router";
import { INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON, SUBTLE_CARD } from "../styles";
import { consumeOpenRouterCallback, startOpenRouterOAuth } from "./openrouterAuth";

type AppTab = "claude" | "chatgpt" | "cursor" | "plain_chat";

const APP_TABS: ReadonlyArray<{ id: AppTab; key: string }> = [
  { id: "claude", key: "settings.aiTabClaude" },
  { id: "chatgpt", key: "settings.aiTabChatGpt" },
  { id: "cursor", key: "settings.aiTabCursor" },
  { id: "plain_chat", key: "settings.aiTabPlainChat" },
];

const DEV_TABS = [
  { id: "claude_desktop", key: "settings.starterTabClaude" },
  { id: "cursor", key: "settings.starterTabCursor" },
  { id: "codex", key: "settings.starterTabCodex" },
  { id: "opencode", key: "settings.starterTabOpenCode" },
] as const;

const FALLBACK_PROVIDERS: AiCoachProvider[] = [
  {
    id: "opencode_go",
    label: "OpenCode Go",
    transport: "openai",
    default_base_url: "https://opencode.ai/zen/go/v1",
    default_model: "deepseek-v4.1-flash",
    example_models: ["deepseek-v4.1-flash", "deepseek-v4-pro", "glm-5.4", "kimi-k3.1-pro", "grok-4.7"],
    supports_oauth: false,
    requires_base_url: false,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    transport: "openai",
    default_base_url: "https://openrouter.ai/api/v1",
    default_model: "deepseek/deepseek-v4.1-flash-1214",
    example_models: [
      "deepseek/deepseek-v4.1-flash-1214",
      "anthropic/claude-sonnet-5.5",
      "openai/gpt-6.2-sol",
      "google/gemini-4-neon",
      "x-ai/grok-4.7",
    ],
    supports_oauth: true,
    requires_base_url: false,
  },
  {
    id: "openai",
    label: "OpenAI (API)",
    transport: "openai",
    default_base_url: "https://api.openai.com/v1",
    default_model: "gpt-6.2-sol",
    example_models: ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6-luna"],
    supports_oauth: false,
    requires_base_url: false,
  },
  {
    id: "anthropic",
    label: "Claude (API)",
    transport: "anthropic",
    default_base_url: "https://api.anthropic.com",
    default_model: "claude-sonnet-5-5",
    example_models: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"],
    supports_oauth: false,
    requires_base_url: false,
  },
  {
    id: "xai",
    label: "Grok (xAI)",
    transport: "openai",
    default_base_url: "https://api.x.ai/v1",
    default_model: "grok-4.7",
    example_models: ["grok-4.7", "grok-4.6", "grok-4.20-reasoning"],
    supports_oauth: false,
    requires_base_url: false,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    transport: "openai",
    default_base_url: "https://api.deepseek.com/v1",
    default_model: "deepseek-chat",
    example_models: ["deepseek-chat", "deepseek-reasoner"],
    supports_oauth: false,
    requires_base_url: false,
  },
  {
    id: "gemini",
    label: "Gemini (Google)",
    transport: "openai",
    default_base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    default_model: "gemini-4-hydrogen",
    example_models: ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-3.8-flash"],
    supports_oauth: false,
    requires_base_url: false,
  },
  {
    id: "custom",
    label: "Custom (OpenAI-compatible)",
    transport: "openai",
    default_base_url: "",
    default_model: "",
    example_models: [],
    supports_oauth: false,
    requires_base_url: true,
  },
];

const PROVIDER_KEY_LINKS: Record<string, { url: string; host: string }> = {
  opencode_go: { url: "https://opencode.ai/auth", host: "opencode.ai/auth" },
  openrouter: { url: "https://openrouter.ai/keys", host: "openrouter.ai/keys" },
  openai: { url: "https://platform.openai.com/api-keys", host: "platform.openai.com/api-keys" },
  anthropic: { url: "https://console.anthropic.com/settings/keys", host: "console.anthropic.com" },
  xai: { url: "https://console.x.ai", host: "console.x.ai" },
  deepseek: { url: "https://platform.deepseek.com/api_keys", host: "platform.deepseek.com" },
  gemini: { url: "https://aistudio.google.com/apikey", host: "aistudio.google.com/apikey" },
};

function buildCursorDeepLink(url: string): string {
  const payload = JSON.stringify({ url });
  const encoded = typeof window !== "undefined" && typeof window.btoa === "function"
    ? window.btoa(payload)
    : "";
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=endurance&config=${encodeURIComponent(encoded)}`;
}

export function AiCoachSetup({
  hasSession,
  locale,
  copied,
  onCopy,
  onError,
  mode = "both",
  onSwitchToExternal,
}: {
  hasSession: boolean;
  locale: "ru" | "en";
  copied: string | null;
  onCopy: (text: string, tag: string) => Promise<void>;
  onError: (caught: unknown) => void;
  mode?: "builtin" | "external" | "both";
  onSwitchToExternal?: () => void;
}) {
  const { t } = useTranslation();
  const [kit, setKit] = useState<StarterKit | null>(null);
  const [coachCfg, setCoachCfg] = useState<AiCoachConfigResponse | null>(null);
  const [provider, setProvider] = useState("opencode_go");
  const [model, setModel] = useState("deepseek-v4.1-flash");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [appTab, setAppTab] = useState<AppTab>("claude");
  const [devOpen, setDevOpen] = useState(false);
  const [devTab, setDevTab] = useState<string>("claude_desktop");

  function syncForm(data: AiCoachConfigResponse) {
    setCoachCfg(data);
    if (data.configured && data.provider) {
      setProvider(data.provider);
      setModel(data.model ?? "");
      setBaseUrl(data.base_url ?? "");
    }
  }

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    void apiRequest<StarterKit>(`/ai/starter-kit?locale=${locale}`, { signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted) setKit(data);
      })
      .catch((caught) => {
        if (!abort.signal.aborted) onError(caught);
      });

    const pendingOAuth = consumeOpenRouterCallback();
    const cfgReq = pendingOAuth
      ? apiRequest<AiCoachConfigResponse>("/ai/coach/openrouter/exchange", {
          body: { code: pendingOAuth.code, code_verifier: pendingOAuth.verifier },
          signal: abort.signal,
        })
      : apiRequest<AiCoachConfigResponse>("/ai/coach/config", { signal: abort.signal });
    void cfgReq
      .then((data) => {
        if (!abort.signal.aborted) {
          syncForm(data);
          if (pendingOAuth) setSavedNotice(t("settings.aiBuiltinSaved"));
        }
      })
      .catch(() => {
        // Older API or mock fetch without /ai/coach/config keeps fallback providers
      });
    return () => abort.abort();
  }, [hasSession, locale, onError, t]);

  const providers = coachCfg?.providers?.length ? coachCfg.providers : FALLBACK_PROVIDERS;
  const activePreset = providers.find((item) => item.id === provider) ?? providers[0];

  function selectProvider(nextId: string) {
    setProvider(nextId);
    const preset = providers.find((item) => item.id === nextId);
    if (preset) {
      setModel(preset.default_model);
      setBaseUrl("");
    }
    setSavedNotice(null);
  }

  async function saveBuiltinConfig(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasSession || saving) return;
    setSaving(true);
    setSavedNotice(null);
    try {
      const updated = await apiRequest<AiCoachConfigResponse>("/ai/coach/config", {
        method: "PUT",
        body: {
          provider,
          model: model.trim(),
          base_url: baseUrl.trim() || null,
          api_key: apiKey.trim() || null,
        },
      });
      syncForm(updated);
      setApiKey("");
      setSavedNotice(t("settings.aiBuiltinSaved"));
    } catch (caught) {
      onError(caught);
    } finally {
      setSaving(false);
    }
  }

  async function removeBuiltinConfig() {
    if (!hasSession || saving) return;
    setSaving(true);
    setSavedNotice(null);
    try {
      await apiRequest<void>("/ai/coach/config", { method: "DELETE" });
      const refreshed = await apiRequest<AiCoachConfigResponse>("/ai/coach/config");
      syncForm(refreshed);
      setApiKey("");
      setSavedNotice(t("settings.aiBuiltinDeleted"));
    } catch (caught) {
      onError(caught);
    } finally {
      setSaving(false);
    }
  }

  const fallbackOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const remoteUrl = kit?.remote_mcp_url || (fallbackOrigin ? `${fallbackOrigin}/api/mcp` : "/api/mcp");
  const cursorDeepLink = buildCursorDeepLink(remoteUrl);
  const claudeCliCommand = `claude mcp add --transport http endurance ${remoteUrl}`;
  const codexCliCommand = `codex mcp add endurance --url ${remoteUrl}`;

  const aiConnected = Boolean(coachCfg?.configured || coachCfg?.server_default_available);
  const showBuiltin = mode === "both" || mode === "builtin";
  const showExternal = mode === "both" || mode === "external";

  return (
    <section id="ai-coach" className="settings-card" aria-labelledby="ai-coach-section-title">
      <div className="settings-card-head">
        <div className="min-w-0">
          <h3 id="ai-coach-section-title" className="settings-card-title">
            {mode === "external" ? t("settings.aiExternalTitle") : t("settings.starterTitle")}
          </h3>
          <p className={`mt-1 ${MUTED}`}>
            {mode === "external" ? t("settings.aiIntro") : t("settings.aiBuiltinHint")}
          </p>
        </div>
        {showBuiltin && hasSession && coachCfg ? (
          <span className={aiConnected ? "settings-pill settings-pill-ok" : "settings-pill"}>
            {aiConnected ? t("settings.statusReady") : t("settings.statusNotConnected")}
          </span>
        ) : null}
      </div>

      <div className="mt-4 space-y-4">
        {showBuiltin && (
          <section className="space-y-3.5" aria-labelledby="ai-builtin-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {coachCfg?.configured ? (
                <div className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--eh-subtle)] px-3.5 py-2.5 text-sm">
                  <span>
                    <strong>
                      {providers.find((p) => p.id === coachCfg.provider)?.label ?? coachCfg.provider}
                    </strong>
                    {coachCfg.model ? ` · ${coachCfg.model}` : ""}
                    {coachCfg.key_hint ? ` (${coachCfg.key_hint})` : ""}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link to="/coach" className={`${PRIMARY_BUTTON} !min-h-[34px] !px-3.5 text-xs`}>
                      {t("settings.aiOpenChat")}
                    </Link>
                    <button
                      type="button"
                      className={`${SECONDARY_BUTTON} !min-h-[34px] !border !border-[var(--eh-border)] !bg-[var(--eh-bg)] !px-3 text-xs`}
                      disabled={saving}
                      onClick={() => void removeBuiltinConfig()}
                    >
                      {t("settings.aiBuiltinDelete")}
                    </button>
                  </div>
                </div>
              ) : coachCfg?.server_default_available ? (
                <div className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--eh-subtle)] px-3.5 py-2.5 text-xs text-[var(--eh-ink-2)]">
                  <span>
                    {t("settings.aiServerDefaultStatus", {
                      model: coachCfg.server_default_model ?? "",
                      remaining: coachCfg.tokens_remaining_today ?? 0,
                    })}
                  </span>
                  <Link to="/coach" className={`${PRIMARY_BUTTON} !min-h-[34px] !px-3.5 text-xs`}>
                    {t("settings.aiOpenChat")}
                  </Link>
                </div>
              ) : null}
              {coachCfg?.is_admin ? (
                <Link to="/dream" className={`${SECONDARY_BUTTON} !min-h-[34px] !px-3 text-xs`}>
                  {t("admin.openLink")}
                </Link>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={`${SECONDARY_BUTTON} !min-h-[36px] text-xs`}
                disabled={!hasSession}
                onClick={() => void startOpenRouterOAuth("/settings")}
              >
                {t("settings.aiOpenRouterBtn")}
              </button>
              <span className={MUTED}>{t("settings.aiOpenRouterHint")}</span>
              {onSwitchToExternal && (
                <button
                  type="button"
                  className="journal-link ml-auto text-xs"
                  onClick={onSwitchToExternal}
                >
                  {t("settings.aiSubExternalLink")}
                </button>
              )}
            </div>

            <form className="space-y-3 border-t border-[var(--eh-border)] pt-3" onSubmit={saveBuiltinConfig}>
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="grid gap-1">
                  <span className={LABEL}>{t("settings.aiProviderLabel")}</span>
                  <select
                    className={INPUT}
                    value={provider}
                    onChange={(event) => selectProvider(event.target.value)}
                  >
                    {providers.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grid gap-1">
                  <span className={LABEL}>{t("settings.aiModelLabel")}</span>
                  <input
                    type="text"
                    className={INPUT}
                    value={model}
                    required
                    placeholder="deepseek-v4.1-flash"
                    onChange={(event) => setModel(event.target.value)}
                  />
                </label>
                <label className="grid gap-1">
                  <span className={LABEL}>{t("settings.aiKeyLabel")}</span>
                  <input
                    type="password"
                    className={INPUT}
                    value={apiKey}
                    autoComplete="off"
                    required={!coachCfg?.configured}
                    placeholder={
                      coachCfg?.configured
                        ? t("settings.aiKeyKeepPlaceholder")
                        : t("settings.aiKeyPlaceholder")
                    }
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--eh-ink-2)]">
                <span>
                  {t(`settings.aiProviderNote.${provider}`, { defaultValue: t("settings.aiProviderNote.custom") })}
                  {PROVIDER_KEY_LINKS[provider] ? (
                    <>
                      {" "}
                      <a
                        href={PROVIDER_KEY_LINKS[provider].url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-[var(--eh-salmon-deep)] underline underline-offset-4"
                      >
                        {PROVIDER_KEY_LINKS[provider].host} ↗
                      </a>
                    </>
                  ) : null}
                </span>
              </div>

              {activePreset.example_models.length > 0 ? (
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

              {activePreset.requires_base_url ? (
                <label className="grid gap-1">
                  <span className={LABEL}>{t("settings.aiBaseUrlLabel")}</span>
                  <input
                    type="url"
                    className={INPUT}
                    required
                    placeholder="https://api.example.com/v1"
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                  />
                </label>
              ) : null}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  className={PRIMARY_BUTTON}
                  disabled={!hasSession || saving || !model.trim() || (!coachCfg?.configured && !apiKey.trim())}
                >
                  {t("settings.aiBuiltinSave")}
                </button>
                {savedNotice ? (
                  <span role="status" className="text-xs font-semibold text-[var(--eh-ink)]">
                    {savedNotice}
                  </span>
                ) : null}
              </div>
            </form>
          </section>
        )}

        {showExternal && (
        <section className="space-y-4" aria-labelledby="ai-external-title">
          {mode === "both" && (
            <div>
              <h4 id="ai-external-title" className="text-sm font-bold text-[var(--eh-ink)]">
                {t("settings.aiExternalTitle")}
              </h4>
              <p className={`mt-1 ${MUTED}`}>{t("settings.aiIntro")}</p>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-sm font-semibold text-[var(--eh-ink)]">{t("settings.aiStep1Title")}</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="text"
                readOnly
                value={remoteUrl}
                aria-label={t("settings.aiStep1Label")}
                onFocus={(event) => event.currentTarget.select()}
                className={`${INPUT} font-mono text-xs sm:flex-1`}
              />
              <button
                type="button"
                className={PRIMARY_BUTTON}
                onClick={() => void onCopy(remoteUrl, "ai-url")}
              >
                {copied === "ai-url" ? t("common.copied") : t("settings.aiCopyLink")}
              </button>
            </div>
            <p className={MUTED}>{t("settings.aiStep1Hint")}</p>
          </div>

          <div className="space-y-2">
            <p className="text-sm font-semibold text-[var(--eh-ink)]">{t("settings.aiStep2Title")}</p>
            <div className="settings-provider-chips">
              {APP_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={appTab === tab.id}
                  className={`lib-sport-chip${appTab === tab.id ? " is-active" : ""}`}
                  onClick={() => setAppTab(tab.id)}
                >
                  {t(tab.key)}
                </button>
              ))}
            </div>

            <div className={`${SUBTLE_CARD} space-y-3`}>
              {appTab === "claude" ? (
                <>
                  <ol className="list-decimal space-y-1.5 pl-5 text-sm text-[var(--eh-ink)]">
                    <li>{t("settings.aiClaudeStep1")}</li>
                    <li>{t("settings.aiClaudeStep2")}</li>
                    <li>{t("settings.aiClaudeStep3")}</li>
                  </ol>
                  <p className={MUTED}>{t("settings.aiFirstMessageHint")}</p>
                </>
              ) : null}

              {appTab === "chatgpt" ? (
                <>
                  <ol className="list-decimal space-y-1.5 pl-5 text-sm text-[var(--eh-ink)]">
                    <li>{t("settings.aiChatGptStep1")}</li>
                    <li>{t("settings.aiChatGptStep2")}</li>
                    <li>{t("settings.aiChatGptStep3")}</li>
                  </ol>
                  <p className={MUTED}>{t("settings.aiChatGptNote")}</p>
                </>
              ) : null}

              {appTab === "cursor" ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <a href={cursorDeepLink} className={PRIMARY_BUTTON}>
                      {t("settings.aiCursorOpen")}
                    </a>
                  </div>
                  <ol className="list-decimal space-y-1.5 pl-5 text-sm text-[var(--eh-ink)]">
                    <li>{t("settings.aiCursorStep1")}</li>
                    <li>{t("settings.aiCursorStep2")}</li>
                    <li>{t("settings.aiCursorStep3")}</li>
                  </ol>
                </>
              ) : null}

              {appTab === "plain_chat" ? (
                <>
                  <p className="text-sm text-[var(--eh-ink)]">{t("settings.aiPlainChatIntro")}</p>
                  <ol className="list-decimal space-y-1.5 pl-5 text-sm text-[var(--eh-ink)]">
                    <li>{t("settings.aiPlainChatStep1")}</li>
                    <li>{t("settings.aiPlainChatStep2")}</li>
                    <li>{t("settings.aiPlainChatStep3")}</li>
                  </ol>
                  <div className="flex flex-wrap gap-2">
                    <Link to="/calendar" className={PRIMARY_BUTTON}>
                      {t("settings.aiPlainChatOpen")}
                    </Link>
                    {kit ? (
                      <button
                        type="button"
                        className={SECONDARY_BUTTON}
                        onClick={() => void onCopy(kit.system_prompt, "prompt")}
                      >
                        {copied === "prompt" ? t("common.copied") : t("settings.starterPrompt")}
                      </button>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>
          </div>

          <details
            className="rounded-xl border border-[var(--eh-border)] px-4 py-3"
            open={devOpen}
            onToggle={(event) => setDevOpen(event.currentTarget.open)}
          >
            <summary className="cursor-pointer text-xs font-semibold text-[var(--eh-ink-2)]">
              {t("settings.aiDevTitle")}
            </summary>
            {devOpen ? (
              <div className="mt-3 space-y-3">
                <p className={MUTED}>{t("settings.aiDevHint")}</p>

                <div className="space-y-2">
                  <p className={LABEL}>Claude Code</p>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <pre className={`${SUBTLE_CARD} overflow-auto py-2 text-[11px] sm:flex-1`}>
                      {claudeCliCommand}
                    </pre>
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      onClick={() => void onCopy(claudeCliCommand, "cli-claude")}
                    >
                      {copied === "cli-claude" ? t("common.copied") : t("settings.starterCopy")}
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <p className={LABEL}>Codex CLI</p>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <pre className={`${SUBTLE_CARD} overflow-auto py-2 text-[11px] sm:flex-1`}>
                      {codexCliCommand}
                    </pre>
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      onClick={() => void onCopy(codexCliCommand, "cli-codex")}
                    >
                      {copied === "cli-codex" ? t("common.copied") : t("settings.starterCopy")}
                    </button>
                  </div>
                </div>

                {kit ? (
                  <>
                    <p className="text-xs text-[var(--eh-ink-3)]">{t("settings.starterNoSecrets")}</p>
                    <div className="flex flex-wrap gap-2">
                      {DEV_TABS.map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          className={devTab === tab.id ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                          onClick={() => setDevTab(tab.id)}
                        >
                          {t(tab.key)}
                        </button>
                      ))}
                    </div>
                    {(() => {
                      const config = kit.client_configs[devTab] ?? {};
                      const transports = Object.entries(config).filter(
                        (entry): entry is [string, string] => typeof entry[1] === "string",
                      );
                      const isTransportConfig =
                        transports.length > 0 && transports.length === Object.keys(config).length;
                      if (!isTransportConfig) {
                        const json = JSON.stringify(config, null, 2);
                        return (
                          <div className="space-y-2">
                            <pre className={`${SUBTLE_CARD} overflow-auto text-[11px]`}>{json}</pre>
                            <button
                              type="button"
                              className={SECONDARY_BUTTON}
                              onClick={() => void onCopy(json, "config")}
                            >
                              {copied === "config" ? t("common.copied") : t("settings.starterCopy")}
                            </button>
                          </div>
                        );
                      }
                      return (
                        <div className="space-y-2">
                          {transports.map(([transport, snippet]) => (
                            <div key={transport} className="space-y-1">
                              <p className={LABEL}>
                                {transport === "http"
                                  ? t("settings.starterTransportHttp")
                                  : t("settings.starterTransportStdio")}
                              </p>
                              <pre className={`${SUBTLE_CARD} overflow-auto text-[11px]`}>{snippet}</pre>
                              <button
                                type="button"
                                className={SECONDARY_BUTTON}
                                onClick={() => void onCopy(snippet, `config-${transport}`)}
                              >
                                {copied === `config-${transport}`
                                  ? t("common.copied")
                                  : t("settings.starterCopyTransport")}
                              </button>
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={SECONDARY_BUTTON}
                        onClick={() => void onCopy(kit.system_prompt, "prompt")}
                      >
                        {copied === "prompt" ? t("common.copied") : t("settings.starterPrompt")}
                      </button>
                      <button
                        type="button"
                        className={SECONDARY_BUTTON}
                        onClick={() => void onCopy(kit.verification_command, "command")}
                      >
                        {copied === "command" ? t("common.copied") : t("settings.starterCommand")}
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
          </details>
        </section>
        )}
      </div>
    </section>
  );
}
