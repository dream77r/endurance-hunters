import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ApiError,
  apiRequest,
  type AiCoachConfigResponse,
  type Proposal,
} from "../api";
import { readSessionToken } from "../authSession";
import { formatDuration, journalDate, todayIso } from "../format";
import { Link } from "../router";
import {
  CARD,
  INPUT,
  MUTED,
  PRIMARY_BUTTON,
  QUIET_PANEL,
  SECONDARY_BUTTON,
  SUBTLE_CARD,
} from "../styles";
import {
  archiveCoachThread,
  cancelCoachMessage,
  getCoachStoreSnapshot,
  loadCoachHistory,
  loadOlderCoachMessages,
  selectCoachThread,
  sendCoachMessage,
  startNewCoachThread,
  subscribeCoachStore,
  updateProposalStatusInStore,
} from "./aiCoachStore";
import { CoachMarkdown, stripLeakedToolMarkup } from "./CoachMarkdown";
import { HelpTip } from "./HelpTip";
import { consumeOpenRouterCallback, startOpenRouterOAuth } from "./openrouterAuth";
import { useVoiceInput } from "./useVoiceInput";

const QUICK_PROMPTS = [
  "aiChat.quickWeek",
  "aiChat.quickPlan",
  "aiChat.quickRecovery",
] as const;

const ONBOARDING_PROMPTS = [
  "aiChat.onboardingRunning",
  "aiChat.onboardingCycling",
  "aiChat.onboardingSwimming",
  "aiChat.onboardingTriathlon",
  "aiChat.onboardingWellness",
] as const;

function MicIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3" />
      <path d="M8 21h8" />
    </svg>
  );
}

export function AiCoachChat({
  hasSession,
  onboarding = false,
  weekContext,
  compact = false,
  onProposalApplied,
}: {
  hasSession: boolean;
  onboarding?: boolean;
  weekContext?: string;
  compact?: boolean;
  onProposalApplied?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en" : "ru";
  const [config, setConfig] = useState<AiCoachConfigResponse | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [store, setStore] = useState(() => getCoachStoreSnapshot());
  const [draft, setDraft] = useState("");
  const [pendingSend, setPendingSend] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [selectedDatesByProposal, setSelectedDatesByProposal] = useState<Record<string, string[]>>({});
  const [noActivePlan, setNoActivePlan] = useState(false);
  const [waitlistEmail, setWaitlistEmail] = useState("");
  const [waitlistBusy, setWaitlistBusy] = useState(false);
  const [waitlistDone, setWaitlistDone] = useState(false);
  const [waitlistError, setWaitlistError] = useState<string | null>(null);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [archivingId, setArchivingId] = useState<string | null>(null);

  const turns = store.turns;
  const threads = store.threads;
  const sending = store.sending;
  const error = localError ?? store.error;
  const limitReached = store.limitReached;

  useEffect(() => subscribeCoachStore(() => setStore(getCoachStoreSnapshot())), []);

  useEffect(() => {
    if (!hasSession) return;
    const sessionKey = readSessionToken() ?? "session";
    void loadCoachHistory(sessionKey);
  }, [hasSession]);

  const composer = useRef<HTMLTextAreaElement>(null);
  const draftRef = useRef(draft);
  const voiceBaseDraftRef = useRef<string | null>(null);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const appendTranscript = useCallback((text: string) => {
    voiceBaseDraftRef.current = null;
    setDraft((current) => {
      const base = current.trimEnd();
      const next = (base ? `${base} ${text}` : text).slice(0, 4000);
      draftRef.current = next;
      return next;
    });
  }, []);
  const handlePartialTranscript = useCallback((text: string) => {
    if (voiceBaseDraftRef.current === null) {
      voiceBaseDraftRef.current = draftRef.current.trimEnd();
    }
    const base = voiceBaseDraftRef.current;
    const next = (base ? `${base} ${text}` : text).slice(0, 4000);
    draftRef.current = next;
    setDraft(next);
  }, []);
  const voice = useVoiceInput({
    locale,
    onTranscript: appendTranscript,
    onPartialTranscript: handlePartialTranscript,
    serverVoiceAvailable: Boolean(config?.server_voice_available),
    serverVoiceStreamAvailable: Boolean(config?.server_voice_stream_available),
  });

  useEffect(() => {
    if (!voice.listening && !voice.connecting && !voice.transcribing) {
      voiceBaseDraftRef.current = null;
    }
  }, [voice.connecting, voice.listening, voice.transcribing]);

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    void apiRequest<{ plans: Array<{ start_date: string; end_date: string }> }>("/plans", {
      signal: abort.signal,
    })
      .then((data) => {
        if (abort.signal.aborted || !Array.isArray(data?.plans)) return;
        const today = todayIso();
        setNoActivePlan(
          !data.plans.some((plan) => plan.start_date <= today && plan.end_date >= today),
        );
      })
      .catch(() => {
        /* Onboarding still works explicitly via /coach?onboarding=1. */
      });
    return () => abort.abort();
  }, [hasSession]);

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    setLoadingConfig(true);
    const pendingOAuth = consumeOpenRouterCallback();
    const request = pendingOAuth
      ? apiRequest<AiCoachConfigResponse>("/ai/coach/openrouter/exchange", {
          body: { code: pendingOAuth.code, code_verifier: pendingOAuth.verifier },
          signal: abort.signal,
        })
      : apiRequest<AiCoachConfigResponse>("/ai/coach/config", { signal: abort.signal });
    void request
      .then((data) => {
        if (!abort.signal.aborted) setConfig(data);
      })
      .catch(() => {
        if (!abort.signal.aborted) setLocalError(t("errors.default"));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoadingConfig(false);
      });
    return () => abort.abort();
  }, [hasSession, t]);

  const ready = Boolean(config && (config.configured || config.server_default_available));
  const voiceBusy = voice.connecting || voice.transcribing || pendingSend;

  const dispatchCoachMessage = useCallback(
    async (trimmed: string) => {
      if (!trimmed || sending || !hasSession) return;
      setLocalError(null);
      draftRef.current = "";
      setDraft("");
      await sendCoachMessage({
        text: trimmed,
        locale,
        weekContext,
        isUserConfigured: Boolean(config?.configured),
        defaultError: t("errors.default"),
        rateLimitError: t("errors.429"),
        timeoutError: t("aiChat.timeoutError"),
        onSuccess: (response) => {
          if (response.using_server_key) {
            setConfig((current) =>
              current
                ? {
                    ...current,
                    tokens_remaining_today: response.tokens_remaining_today,
                    tokens_used_today: current.tokens_used_today + response.usage.total_tokens,
                  }
                : current,
            );
          }
        },
      });
    },
    [config?.configured, hasSession, locale, sending, t, weekContext],
  );

  function sendText(text: string) {
    const trimmed = text.trim();
    if (!trimmed || sending || !hasSession) return;
    if (voice.connecting || voice.transcribing) {
      setPendingSend(true);
      return;
    }
    if (voice.stop()) {
      setPendingSend(true);
      return;
    }
    void dispatchCoachMessage(trimmed);
  }

  useEffect(() => {
    if (!pendingSend || voice.connecting || voice.listening || voice.transcribing) return;
    setPendingSend(false);
    if (voice.error) return;
    const finalText = draftRef.current.trim();
    if (finalText) void dispatchCoachMessage(finalText);
  }, [
    dispatchCoachMessage,
    pendingSend,
    voice.connecting,
    voice.error,
    voice.listening,
    voice.transcribing,
  ]);

  useEffect(() => {
    if (!sending || !store.startedAt) {
      setElapsedSec(0);
      return;
    }
    const update = () =>
      setElapsedSec(Math.max(0, Math.floor((Date.now() - (store.startedAt ?? Date.now())) / 1000)));
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [sending, store.startedAt]);

  async function submitCoachWaitlist(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (waitlistBusy || waitlistDone) return;
    const email = waitlistEmail.trim();
    if (!email) return;
    setWaitlistBusy(true);
    setWaitlistError(null);
    try {
      await apiRequest<{ joined: boolean; role: string }>("/waitlist", {
        auth: false,
        body: { email, role: "athlete", locale, note: null },
      });
      setWaitlistDone(true);
      setWaitlistEmail("");
    } catch (caught) {
      const code = caught instanceof ApiError ? caught.status : 0;
      setWaitlistError(t(`errors.${code}`, { defaultValue: t("errors.default") }));
    } finally {
      setWaitlistBusy(false);
    }
  }

  async function decideProposal(
    proposalId: string,
    action: "apply" | "reject",
    selectedDates?: string[],
  ) {
    if (decidingId) return;
    setDecidingId(proposalId);
    setLocalError(null);
    try {
      const body =
        action === "apply" && selectedDates ? { selected_dates: selectedDates } : undefined;
      const updated = await apiRequest<Proposal>(`/ai/proposals/${proposalId}/${action}`, {
        method: "POST",
        ...(body ? { body } : {}),
      });
      updateProposalStatusInStore(proposalId, updated.status);
      if (action === "apply") onProposalApplied?.();
    } catch {
      setLocalError(t("errors.default"));
    } finally {
      setDecidingId(null);
    }
  }

  if (!hasSession) {
    return (
      <div className={CARD}>
        <p className={MUTED}>{t("settings.loginRequired")}</p>
      </div>
    );
  }

  if (loadingConfig && !config) {
    return (
      <div className={CARD}>
        <p className={MUTED}>{t("common.loading")}</p>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className={`${CARD} space-y-3`}>
        <h3 className="text-base font-bold text-[var(--eh-ink)]">{t("aiChat.setupTitle")}</h3>
        <p className={MUTED}>{t("aiChat.setupHint")}</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={PRIMARY_BUTTON}
            onClick={() => void startOpenRouterOAuth("/coach")}
          >
            {t("settings.aiOpenRouterBtn")}
          </button>
          <Link to="/settings#ai-coach" className={SECONDARY_BUTTON}>
            {t("aiChat.addKeyLink")}
          </Link>
        </div>
      </div>
    );
  }

  const onboardingMode = onboarding || noActivePlan;
  const activeProviderLabel = config?.configured
    ? (config.providers.find((p) => p.id === config.provider)?.label ?? config.provider)
    : t("aiChat.serverDefaultLabel");
  const activeModel = config?.configured ? config.model : null;
  const trialRemaining = limitReached ? 0 : config?.tokens_remaining_today;
  const trialCaption =
    trialRemaining !== null && trialRemaining !== undefined
      ? t("aiChat.trialRemaining", { count: trialRemaining })
      : t("aiChat.trialActive");
  const quotaExhausted =
    limitReached || Boolean(config && !config.configured && config.tokens_remaining_today === 0);

  return (
    <div className={compact ? "space-y-3" : `${CARD} space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--eh-border)] pb-3 text-xs text-[var(--eh-ink-2)]">
        <span className="flex flex-wrap items-center gap-2">
          <strong className="font-medium text-[var(--eh-ink)]">{activeProviderLabel}</strong>
          {activeModel ? <span className="text-[var(--eh-ink-3)]">· {activeModel}</span> : null}
          {!config?.configured && config?.server_default_available ? (
            <span className="inline-flex items-center rounded-full border border-[var(--eh-blush-border)] bg-[var(--eh-blush)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--eh-salmon-deep)]">
              {trialCaption}
            </span>
          ) : null}
          <HelpTip text={t("helpTip.coach")} />
        </span>
        <span className="flex flex-wrap items-center gap-3 text-[var(--eh-ink-3)]">
          {threads.length > 0 ? (
            <button
              type="button"
              className="underline underline-offset-4 hover:text-[var(--eh-ink)]"
              aria-expanded={threadsOpen}
              onClick={() => {
                setConfirmArchiveId(null);
                setThreadsOpen((open) => !open);
              }}
            >
              {t("aiChat.threadsButton", { count: threads.length })}
            </button>
          ) : null}
          {turns.length > 0 ? (
            <button
              type="button"
              className="underline underline-offset-4 hover:text-[var(--eh-ink)]"
              onClick={() => {
                setLocalError(null);
                setThreadsOpen(false);
                setConfirmArchiveId(null);
                startNewCoachThread();
              }}
            >
              {t("aiChat.newChat")}
            </button>
          ) : null}
          <Link to="/settings#ai-coach" className="underline underline-offset-4 hover:text-[var(--eh-ink)]">
            {t("aiChat.changeKey")}
          </Link>
        </span>
      </div>

      {threadsOpen ? (
        <section
          aria-label={t("aiChat.threadsTitle")}
          className={`${SUBTLE_CARD} space-y-2 text-xs`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-[var(--eh-ink)]">{t("aiChat.threadsTitle")}</strong>
            <span className="text-[var(--eh-ink-3)]">{t("aiChat.threadsHint")}</span>
          </div>
          {threads.length === 0 ? (
            <p className={MUTED}>{t("aiChat.threadsEmpty")}</p>
          ) : (
            <ul className="max-h-60 space-y-1.5 overflow-y-auto">
              {threads.map((thread) => {
                const isActive = thread.id === store.activeThreadId;
                const isConfirming = confirmArchiveId === thread.id;
                const label = thread.title || thread.last_message_preview || t("aiChat.threadsUntitled");
                const updatedDate = thread.updated_at ? thread.updated_at.slice(0, 10) : "";
                return (
                  <li
                    key={thread.id}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 ${
                      isActive
                        ? "border-[var(--eh-blush-border)] bg-[var(--eh-blush)]"
                        : "border-[var(--eh-border)] bg-[var(--eh-bg)]"
                    }`}
                  >
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      aria-current={isActive ? "true" : undefined}
                      disabled={sending}
                      onClick={() => {
                        setLocalError(null);
                        setConfirmArchiveId(null);
                        setThreadsOpen(false);
                        void selectCoachThread(thread.id);
                      }}
                    >
                      <span className="block truncate font-semibold text-[var(--eh-ink)]">
                        {label}
                      </span>
                      <span className="block text-[11px] text-[var(--eh-ink-3)]">
                        {updatedDate ? journalDate(updatedDate, locale) : t("common.noData")}
                        {" · "}
                        {t("aiChat.threadsCount", { count: thread.message_count })}
                      </span>
                    </button>
                    {isConfirming ? (
                      <span className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          className="font-semibold text-[var(--eh-error)] underline"
                          disabled={archivingId === thread.id}
                          onClick={() => {
                            setArchivingId(thread.id);
                            setLocalError(null);
                            void archiveCoachThread(thread.id)
                              .then((ok) => {
                                if (!ok) setLocalError(t("aiChat.archiveThreadError"));
                              })
                              .finally(() => {
                                setArchivingId(null);
                                setConfirmArchiveId(null);
                              });
                          }}
                        >
                          {t("aiChat.archiveThreadConfirm")}
                        </button>
                        <button
                          type="button"
                          className="text-[var(--eh-ink-2)] underline"
                          onClick={() => setConfirmArchiveId(null)}
                        >
                          {t("aiChat.archiveThreadCancel")}
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="shrink-0 text-[var(--eh-ink-3)] underline hover:text-[var(--eh-ink)]"
                        disabled={sending || archivingId === thread.id}
                        onClick={() => setConfirmArchiveId(thread.id)}
                      >
                        {t("aiChat.archiveThread")}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {store.loadError ? (
        <div
          role="alert"
          className={`${QUIET_PANEL} flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--eh-error)]`}
        >
          <p>{t("aiChat.loadHistoryError")}</p>
          <button
            type="button"
            className={SECONDARY_BUTTON}
            onClick={() => {
              const sessionKey = readSessionToken() ?? "session";
              void loadCoachHistory(sessionKey, true);
            }}
          >
            {t("aiChat.retryLoadHistory")}
          </button>
        </div>
      ) : null}

      {turns.length === 0 ? (
        <div className={`${SUBTLE_CARD} space-y-2`}>
          <p className="text-sm text-[var(--eh-ink)]">
            {t(onboardingMode ? "aiChat.onboardingWelcome" : "aiChat.welcome")}
          </p>
          <p className="text-xs text-[var(--eh-ink-2)]">{t("aiChat.draftHint")}</p>
          <div className="flex flex-wrap gap-2">
            {(onboardingMode ? ONBOARDING_PROMPTS : QUICK_PROMPTS).map((key) => (
              <button
                key={key}
                type="button"
                className={SECONDARY_BUTTON}
                disabled={sending || voiceBusy || voice.listening || !!draft.trim()}
                onClick={() => {
                  draftRef.current = t(key);
                  setDraft(draftRef.current);
                  composer.current?.focus();
                }}
              >
                {t(key)}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {store.hasMore ? (
            <div className="flex justify-center">
              <button
                type="button"
                className={SECONDARY_BUTTON}
                disabled={store.loadingMore}
                onClick={() => void loadOlderCoachMessages()}
              >
                {t("aiChat.loadOlderMessages")}
              </button>
            </div>
          ) : null}
          {turns.map((turn) => {
            const visibleContent =
              turn.role === "assistant" ? stripLeakedToolMarkup(turn.content) : turn.content;
            if (
              turn.role === "assistant" &&
              !visibleContent.trim() &&
              (!turn.proposals || turn.proposals.length === 0)
            ) {
              return null;
            }
            return (
            <div
              key={turn.id}
              className={
                turn.role === "user"
                  ? "ml-auto max-w-[85%] rounded-[14px] bg-[var(--eh-ink)] px-4 py-3 text-sm text-[var(--eh-bg)]"
                  : `${SUBTLE_CARD} max-w-[95%] space-y-3 text-sm text-[var(--eh-ink)]`
              }
            >
              {turn.role === "user" ? (
                <div className="whitespace-pre-wrap leading-relaxed text-[var(--eh-bg)]">
                  {turn.content}
                </div>
              ) : (
                visibleContent.trim() ? <CoachMarkdown content={visibleContent} /> : null
              )}
              {turn.proposals && turn.proposals.length > 0 ? (
                <div className="space-y-2 border-t border-[var(--eh-border)] pt-2">
                  {turn.proposals.map((proposal) => {
                    const previewData = proposal.diff_payload?.preview;
                    const after = previewData?.after ?? null;
                    const afterItems = previewData?.after_items ?? [];
                    const changes = previewData?.changes ?? [];
                    const rawSummary = proposal.summary?.trim() || "";
                    const isRawOp =
                      rawSummary === "" || rawSummary === proposal.operation;
                    const title =
                      isRawOp && after?.name ? after.name : rawSummary || proposal.operation;
                    const noData = t("common.noData");
                    const allItemDates = Array.from(
                      new Set(
                        afterItems
                          .map((item) => item.scheduled_date)
                          .filter((d): d is string => Boolean(d)),
                      ),
                    );
                    const isSelectableWeek =
                      proposal.status === "pending" &&
                      proposal.operation === "plan_week" &&
                      allItemDates.length > 1;
                    const selectedDates = isSelectableWeek
                      ? (selectedDatesByProposal[proposal.id] ?? allItemDates)
                      : allItemDates;
                    const isPartialWeek =
                      isSelectableWeek && selectedDates.length < allItemDates.length;
                    const toggleDate = (isoDate: string) => {
                      setSelectedDatesByProposal((current) => {
                        const prev = current[proposal.id] ?? allItemDates;
                        const next = prev.includes(isoDate)
                          ? prev.filter((d) => d !== isoDate)
                          : [...prev, isoDate];
                        return { ...current, [proposal.id]: next };
                      });
                    };
                    return (
                    <div key={proposal.id} className="rounded-xl bg-[var(--eh-bg)] p-3 space-y-2">
                      <p className="font-semibold text-[var(--eh-ink)]">{title}</p>
                      {after ? (
                        <div className="space-y-1 text-xs text-[var(--eh-ink-2)]">
                          <p>
                            {after.scheduled_date ? journalDate(after.scheduled_date, locale) : noData}
                            {after.sport
                              ? ` · ${t(`sport.${after.sport}`, { defaultValue: after.sport })}`
                              : ""}
                            {after.duration_sec != null
                              ? ` · ${formatDuration(after.duration_sec, noData, t("unit.hour"), t("unit.minute"))}`
                              : ""}
                          </p>
                          {after.workout_dsl ? (
                            <p className="whitespace-pre-wrap font-mono text-[11px] text-[var(--eh-ink-2)]">
                              {after.workout_dsl}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {afterItems.length > 0 ? (
                        <ul className="space-y-1.5 text-xs text-[var(--eh-ink-2)]">
                          {afterItems.map((item, idx) => {
                            const itemDate = item.scheduled_date;
                            const checked = !itemDate || selectedDates.includes(itemDate);
                            return (
                              <li key={idx} className="flex items-start gap-2 border-l-2 border-[var(--eh-salmon)] pl-2">
                                {isSelectableWeek && itemDate ? (
                                  <input
                                    type="checkbox"
                                    className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--eh-salmon)]"
                                    aria-label={`${journalDate(itemDate, locale)} ${item.name ?? ""}`.trim()}
                                    checked={checked}
                                    onChange={() => toggleDate(itemDate)}
                                  />
                                ) : null}
                                <div className="min-w-0">
                                  <span className="font-semibold text-[var(--eh-ink)]">
                                    {itemDate ? journalDate(itemDate, locale) : noData}
                                    {item.name ? ` · ${item.name}` : ""}
                                  </span>
                                  <p>
                                    {item.sport
                                      ? t(`sport.${item.sport}`, { defaultValue: item.sport })
                                      : noData}
                                    {item.duration_sec != null
                                      ? ` · ${formatDuration(item.duration_sec, noData, t("unit.hour"), t("unit.minute"))}`
                                      : ""}
                                  </p>
                                  {item.workout_dsl ? (
                                    <p className="whitespace-pre-wrap font-mono text-[11px]">
                                      {item.workout_dsl}
                                    </p>
                                  ) : null}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                      {changes.length > 0 ? (
                        <ul className="space-y-1 text-xs text-[var(--eh-ink-2)]">
                          {changes.map((change) => (
                            <li key={change.workout_id}>
                              {change.name ? `${change.name}: ` : ""}
                              {change.from_date} → {change.to_date}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {proposal.guardrail_warnings.length > 0 ? (
                        <ul className="list-disc pl-5 text-xs text-[var(--eh-error)]">
                          {proposal.guardrail_warnings.map((warning, idx) => (
                            <li key={idx}>{warning}</li>
                          ))}
                        </ul>
                      ) : null}
                      {proposal.status === "pending" ? (
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className={PRIMARY_BUTTON}
                            disabled={
                              decidingId === proposal.id ||
                              (isSelectableWeek && selectedDates.length === 0)
                            }
                            onClick={() =>
                              void decideProposal(
                                proposal.id,
                                "apply",
                                isPartialWeek ? selectedDates : undefined,
                              )
                            }
                          >
                            {isPartialWeek
                              ? t("aiChat.applySelected", { count: selectedDates.length })
                              : t("aiChat.applyProposal")}
                          </button>
                          <button
                            type="button"
                            className={SECONDARY_BUTTON}
                            disabled={decidingId === proposal.id}
                            onClick={() => void decideProposal(proposal.id, "reject")}
                          >
                            {t("aiChat.rejectProposal")}
                          </button>
                        </div>
                      ) : (
                        <p className="text-xs font-semibold text-[var(--eh-ink-2)]">
                          {proposal.status === "applied" || proposal.status === "approved"
                            ? t("aiChat.proposalApplied")
                            : t("aiChat.proposalRejected")}
                        </p>
                      )}
                    </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
            );
          })}
          {sending ? (
            <div
              role="status"
              aria-live="polite"
              className={`${SUBTLE_CARD} flex max-w-[95%] flex-wrap items-center justify-between gap-3 text-sm text-[var(--eh-ink-2)]`}
            >
              <span className="inline-flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--eh-salmon)]"
                />
                <span>
                  {t("aiChat.workingHint")}
                  {elapsedSec > 0 ? ` (${elapsedSec} ${t("unit.sec")})` : ""}
                </span>
              </span>
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() => cancelCoachMessage()}
              >
                {t("aiChat.cancel")}
              </button>
            </div>
          ) : null}
        </div>
      )}

      {quotaExhausted ? (
        <section
          aria-labelledby="ai-coach-limit-title"
          className={`${QUIET_PANEL} space-y-4 text-sm text-[var(--eh-ink)]`}
        >
          <div className="space-y-1">
            <h3 id="ai-coach-limit-title" className="text-base font-bold text-[var(--eh-ink)]">
              {t("aiChat.limitReached")}
            </h3>
            <p className="text-xs leading-relaxed text-[var(--eh-ink-2)]">{t("aiChat.limitCardHint")}</p>
          </div>
          <div className="grid gap-3 lg:grid-cols-3">
            <div className="flex flex-col gap-2 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-4">
              <strong className="text-sm font-bold text-[var(--eh-ink)]">
                {t("aiChat.limitSubscribeTitle")}
              </strong>
              <p className="text-xs leading-relaxed text-[var(--eh-ink-2)]">
                {t("aiChat.limitSubscribeBody")}
              </p>
              {waitlistDone ? (
                <p role="status" className="mt-auto text-xs font-semibold leading-relaxed text-[var(--eh-salmon-deep)]">
                  {t("aiChat.waitlistSuccess")}
                </p>
              ) : (
                <form className="mt-auto space-y-2" onSubmit={(event) => void submitCoachWaitlist(event)}>
                  <input
                    type="email"
                    required
                    className={INPUT}
                    placeholder="you@example.com"
                    aria-label={t("aiChat.waitlistEmail")}
                    value={waitlistEmail}
                    onChange={(event) => setWaitlistEmail(event.target.value)}
                  />
                  <button type="submit" className={`${PRIMARY_BUTTON} w-full`} disabled={waitlistBusy}>
                    {t(waitlistBusy ? "aiChat.waitlistSubmitting" : "aiChat.waitlistSubmit")}
                  </button>
                  {waitlistError ? (
                    <p role="alert" className="text-xs leading-relaxed text-[var(--eh-error)]">
                      {waitlistError}
                    </p>
                  ) : null}
                </form>
              )}
            </div>
            <div className="flex flex-col gap-2 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-4">
              <strong className="text-sm font-bold text-[var(--eh-ink)]">
                {t("aiChat.limitOwnTitle")}
              </strong>
              <p className="text-xs leading-relaxed text-[var(--eh-ink-2)]">{t("aiChat.limitOwnBody")}</p>
              <div className="mt-auto flex flex-wrap gap-2">
                <button
                  type="button"
                  className={PRIMARY_BUTTON}
                  onClick={() => void startOpenRouterOAuth("/coach")}
                >
                  {t("settings.aiOpenRouterBtn")}
                </button>
                <Link to="/settings#ai-coach" className={SECONDARY_BUTTON}>
                  {t("aiChat.addKeyLink")}
                </Link>
              </div>
            </div>
            <div className="flex flex-col gap-2 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-4">
              <strong className="text-sm font-bold text-[var(--eh-ink)]">
                {t("aiChat.limitLiveCoachTitle")}
              </strong>
              <p className="text-xs leading-relaxed text-[var(--eh-ink-2)]">
                {t("aiChat.limitLiveCoachBody")}
              </p>
              <div className="mt-auto">
                <Link to="/clubs?view=coach" className={SECONDARY_BUTTON}>
                  {t("aiChat.liveCoachCta")}
                </Link>
              </div>
            </div>
          </div>
        </section>
      ) : error ? (
        <div role="alert" className={`${QUIET_PANEL} space-y-2 text-sm text-[var(--eh-error)]`}>
          <p>{error}</p>
        </div>
      ) : null}

      {voice.connecting || voice.listening || voice.transcribing || voice.error ? (
        <div className="space-y-1.5">
          {voice.connecting ? (
            <p role="status" className="flex items-center gap-2 text-xs font-semibold text-[var(--eh-ink-2)]">
              <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--eh-salmon)]" aria-hidden="true" />
              {t("aiChat.voiceConnecting")}
            </p>
          ) : voice.listening ? (
            <p role="status" className="flex items-center gap-2 text-xs font-semibold text-[var(--eh-salmon-deep)]">
              <span
                className="inline-flex h-4 items-center gap-0.5"
                aria-hidden="true"
              >
                {[0.55, 0.9, 1.0, 0.75, 0.5].map((weight, idx) => {
                  const pct = Math.round(25 + Math.min(1, voice.level * weight) * 75);
                  return (
                    <span
                      key={idx}
                      className={`w-1 rounded-full bg-[var(--eh-salmon)] transition-all duration-100 ${
                        voice.level < 0.05 ? "animate-pulse" : ""
                      }`}
                      style={{ height: `${pct}%` }}
                    />
                  );
                })}
              </span>
              {t(voice.streaming ? "aiChat.voiceStreaming" : "aiChat.listening")}
            </p>
          ) : voice.transcribing ? (
            <p role="status" className="flex items-center gap-2 text-xs font-semibold text-[var(--eh-ink-2)]">
              <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--eh-salmon)]" aria-hidden="true" />
              {t("aiChat.voiceTranscribing")}
            </p>
          ) : null}
          {voice.error ? (
            <p
              role="alert"
              className="rounded-xl border border-[var(--eh-blush-border)] bg-[var(--eh-blush)] px-3 py-2 text-xs leading-relaxed text-[var(--eh-error)]"
            >
              {t(voice.error)}
            </p>
          ) : null}
        </div>
      ) : null}

      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          void sendText(draft);
        }}
      >
        <div className="flex min-w-0 flex-1 items-end gap-2">
          <textarea ref={composer}
            className={`${INPUT} min-w-0 flex-1`}
            rows={2}
            maxLength={4000}
            placeholder={t("aiChat.placeholder")}
            aria-label={t("aiChat.placeholder")}
            value={draft}
            disabled={sending}
            onChange={(event) => {
              draftRef.current = event.target.value;
              setDraft(event.target.value);
              if (voice.error) voice.clearError();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void sendText(draft);
              }
            }}
          />
          {voice.supported ? (
            <button
              type="button"
              aria-label={t("aiChat.voiceInput")}
              aria-pressed={voice.listening}
              title={t(voice.listening ? "aiChat.voiceStop" : "aiChat.voiceInput")}
              className={`inline-flex h-[42px] w-11 shrink-0 items-center justify-center rounded-xl border transition ${
                voice.listening || voice.connecting
                  ? "border-[var(--eh-blush-border)] bg-[var(--eh-blush)] text-[var(--eh-salmon)] shadow-[0_0_0_3px_var(--eh-blush)]"
                  : voice.transcribing
                    ? "border-[var(--eh-border-strong)] bg-[var(--eh-subtle)] text-[var(--eh-salmon)] animate-pulse"
                    : "border-[var(--eh-border-strong)] bg-[var(--eh-subtle)] text-[var(--eh-ink)] hover:bg-[var(--eh-subtle-hover)]"
              }`}
              disabled={sending}
              onClick={voice.toggle}
            >
              <MicIcon />
            </button>
          ) : null}
        </div>
        <button
          type="submit"
          className={PRIMARY_BUTTON}
          disabled={sending || voiceBusy || !draft.trim()}
        >
          {sending
            ? t("aiChat.thinking")
            : pendingSend || voice.transcribing
              ? t("aiChat.voiceWaitingSend")
              : t("aiChat.send")}
        </button>
      </form>
    </div>
  );
}
