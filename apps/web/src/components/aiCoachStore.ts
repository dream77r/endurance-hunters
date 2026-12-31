/** Module-scoped AI coach chat store so in-flight requests survive page switches. */

import {
  ApiError,
  apiRequest,
  type AiCoachChatResponse,
  type AiCoachThread,
  type Proposal,
} from "../api";

export type ChatTurn = {
  id: string;
  thread_id?: string;
  role: "user" | "assistant";
  content: string;
  proposals?: Proposal[];
  created_at?: string;
};

export type CoachStoreSnapshot = {
  threads: AiCoachThread[];
  threadsLoaded: boolean;
  activeThreadId: string | null;
  turns: ChatTurn[];
  hasMore: boolean;
  loaded: boolean;
  loadingHistory: boolean;
  loadingMore: boolean;
  loadError: boolean;
  sending: boolean;
  startedAt: number | null;
  error: string | null;
  limitReached: boolean;
};

type Listener = () => void;

const MAX_CONTEXT_MESSAGES = 30;

const state: CoachStoreSnapshot = {
  threads: [],
  threadsLoaded: false,
  activeThreadId: null,
  turns: [],
  hasMore: false,
  loaded: false,
  loadingHistory: false,
  loadingMore: false,
  loadError: false,
  sending: false,
  startedAt: null,
  error: null,
  limitReached: false,
};

let activeAbort: AbortController | null = null;
let loadedForSession: string | null = null;
let historyRequestSeq = 0;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeCoachStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCoachStoreSnapshot(): CoachStoreSnapshot {
  return { ...state, turns: state.turns, threads: state.threads };
}

export function resetCoachStore(): void {
  activeAbort?.abort();
  activeAbort = null;
  loadedForSession = null;
  historyRequestSeq += 1;
  state.threads = [];
  state.threadsLoaded = false;
  state.activeThreadId = null;
  state.turns = [];
  state.hasMore = false;
  state.loaded = false;
  state.loadingHistory = false;
  state.loadingMore = false;
  state.loadError = false;
  state.sending = false;
  state.startedAt = null;
  state.error = null;
  state.limitReached = false;
  emit();
}

function summarizeThreadTitle(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= 120) return collapsed;
  return `${collapsed.slice(0, 119).trimEnd()}…`;
}

function upsertThreadSummary(
  threads: AiCoachThread[],
  threadId: string,
  title: string,
  preview: string,
  addedMessages: number,
  timestampIso: string,
): AiCoachThread[] {
  const existing = threads.find((item) => item.id === threadId);
  const updated: AiCoachThread = existing
    ? {
        ...existing,
        title: existing.title || title,
        updated_at: timestampIso,
        message_count: existing.message_count + addedMessages,
        last_message_preview: summarizeThreadTitle(preview),
      }
    : {
        id: threadId,
        title: title || summarizeThreadTitle(preview),
        created_at: timestampIso,
        updated_at: timestampIso,
        message_count: addedMessages,
        last_message_preview: summarizeThreadTitle(preview),
      };
  return [updated, ...threads.filter((item) => item.id !== threadId)];
}

export async function loadCoachThreads(sessionKey?: string): Promise<void> {
  const activeKey = sessionKey ?? loadedForSession;
  try {
    const data = await apiRequest<{ threads?: AiCoachThread[] }>("/ai/coach/threads");
    if (sessionKey && loadedForSession !== activeKey) return;
    if (Array.isArray(data?.threads)) {
      state.threads = data.threads;
    }
    state.threadsLoaded = true;
    emit();
  } catch {
    state.threadsLoaded = true;
    emit();
  }
}

export async function loadCoachHistory(sessionKey: string, force = false): Promise<void> {
  if (!force && loadedForSession === sessionKey && (state.loaded || state.sending)) return;
  loadedForSession = sessionKey;
  const seq = ++historyRequestSeq;
  state.loadingHistory = true;
  state.loadError = false;
  emit();

  const threadsPromise = apiRequest<{ threads?: AiCoachThread[] }>("/ai/coach/threads")
    .then((data) => {
      if (loadedForSession !== sessionKey || seq !== historyRequestSeq) return;
      if (Array.isArray(data?.threads)) {
        state.threads = data.threads;
      }
      state.threadsLoaded = true;
    })
    .catch(() => {
      if (loadedForSession !== sessionKey || seq !== historyRequestSeq) return;
      state.threadsLoaded = true;
    });

  try {
    const data = await apiRequest<{
      thread_id?: string | null;
      messages?: ChatTurn[];
      has_more?: boolean;
    }>("/ai/coach/messages");
    await threadsPromise;
    if (loadedForSession !== sessionKey || seq !== historyRequestSeq) return;
    if (!state.sending) {
      if (Array.isArray(data?.messages)) {
        state.turns = data.messages;
        state.activeThreadId = data.thread_id ?? null;
        state.hasMore = Boolean(data.has_more);
      } else if (data?.thread_id === null) {
        state.turns = [];
        state.activeThreadId = null;
        state.hasMore = false;
      }
    }
    state.loaded = true;
    state.loadError = false;
  } catch {
    await threadsPromise;
    if (loadedForSession !== sessionKey || seq !== historyRequestSeq) return;
    state.loaded = true;
    state.loadError = true;
  } finally {
    if (loadedForSession === sessionKey && seq === historyRequestSeq) {
      state.loadingHistory = false;
      emit();
    }
  }
}

export async function selectCoachThread(threadId: string): Promise<void> {
  if (state.sending || threadId === state.activeThreadId) return;
  const seq = ++historyRequestSeq;
  state.loadingHistory = true;
  state.loadError = false;
  state.error = null;
  state.limitReached = false;
  emit();
  try {
    const query = new URLSearchParams({ thread_id: threadId });
    const data = await apiRequest<{
      thread_id?: string | null;
      messages?: ChatTurn[];
      has_more?: boolean;
    }>(`/ai/coach/messages?${query.toString()}`);
    if (seq !== historyRequestSeq) return;
    state.activeThreadId = data?.thread_id ?? threadId;
    state.turns = Array.isArray(data?.messages) ? data.messages : [];
    state.hasMore = Boolean(data?.has_more);
    state.loadError = false;
    state.loaded = true;
  } catch {
    if (seq !== historyRequestSeq) return;
    state.loadError = true;
  } finally {
    if (seq === historyRequestSeq) {
      state.loadingHistory = false;
      emit();
    }
  }
}

export async function loadOlderCoachMessages(): Promise<void> {
  if (!state.activeThreadId || !state.hasMore || state.loadingMore || state.turns.length === 0) {
    return;
  }
  const threadId = state.activeThreadId;
  const oldestId = state.turns[0]?.id;
  if (!oldestId) return;
  const seq = historyRequestSeq;
  state.loadingMore = true;
  emit();
  try {
    const query = new URLSearchParams({
      thread_id: threadId,
      before_id: oldestId,
    });
    const data = await apiRequest<{
      messages?: ChatTurn[];
      has_more?: boolean;
    }>(`/ai/coach/messages?${query.toString()}`);
    if (seq !== historyRequestSeq || state.activeThreadId !== threadId) return;
    if (Array.isArray(data?.messages) && data.messages.length > 0) {
      const existingIds = new Set(state.turns.map((turn) => turn.id));
      const older = data.messages.filter((turn) => !existingIds.has(turn.id));
      state.turns = [...older, ...state.turns];
    }
    state.hasMore = Boolean(data?.has_more);
  } catch {
    if (seq !== historyRequestSeq) return;
    state.loadError = true;
  } finally {
    if (seq === historyRequestSeq) {
      state.loadingMore = false;
      emit();
    }
  }
}

export function startNewCoachThread(): void {
  cancelCoachMessage();
  historyRequestSeq += 1;
  state.activeThreadId = null;
  state.turns = [];
  state.hasMore = false;
  state.loadingHistory = false;
  state.loadingMore = false;
  state.loadError = false;
  state.error = null;
  state.limitReached = false;
  emit();
}

export async function archiveCoachThread(threadId: string): Promise<boolean> {
  try {
    await apiRequest<void>(`/ai/coach/threads/${encodeURIComponent(threadId)}`, {
      method: "DELETE",
    });
  } catch {
    return false;
  }
  const remaining = state.threads.filter((item) => item.id !== threadId);
  state.threads = remaining;
  if (state.activeThreadId === threadId) {
    startNewCoachThread();
    const nextThread = remaining[0];
    if (nextThread) {
      void selectCoachThread(nextThread.id);
    }
  } else {
    emit();
  }
  return true;
}

export async function sendCoachMessage({
  text,
  locale,
  weekContext,
  isUserConfigured,
  onSuccess,
  defaultError,
  rateLimitError,
  timeoutError,
}: {
  text: string;
  locale: "ru" | "en";
  weekContext?: string;
  isUserConfigured: boolean;
  onSuccess: (response: AiCoachChatResponse) => void;
  defaultError: string;
  rateLimitError: string;
  timeoutError?: string;
}): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed || state.sending) return;

  state.error = null;
  state.loadError = false;
  state.limitReached = false;
  const userTurn: ChatTurn = {
    id: `u-${Date.now()}`,
    role: "user",
    content: trimmed,
  };
  const nextTurns = [...state.turns, userTurn];
  const targetThreadId = state.activeThreadId;
  state.turns = nextTurns;
  state.sending = true;
  state.startedAt = Date.now();
  const abort = new AbortController();
  activeAbort = abort;
  let timedOut = false;
  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, 90_000);
  emit();

  try {
    const response = await apiRequest<AiCoachChatResponse>("/ai/coach/chat", {
      signal: abort.signal,
      body: {
        messages: nextTurns
          .slice(-MAX_CONTEXT_MESSAGES)
          .map((turn) => ({ role: turn.role, content: turn.content })),
        locale,
        week_context: weekContext ?? null,
        ...(targetThreadId ? { thread_id: targetThreadId } : {}),
      },
    });
    const nowIso = new Date().toISOString();
    const resolvedThreadId = response.thread_id ?? targetThreadId;
    if (resolvedThreadId) {
      state.activeThreadId = resolvedThreadId;
      state.threads = upsertThreadSummary(
        state.threads,
        resolvedThreadId,
        response.thread_title ?? summarizeThreadTitle(trimmed),
        response.reply,
        2,
        nowIso,
      );
    }
    state.turns = [
      ...state.turns,
      {
        id: `a-${Date.now()}`,
        ...(resolvedThreadId ? { thread_id: resolvedThreadId } : {}),
        role: "assistant",
        content: response.reply,
        proposals: response.proposals,
        created_at: nowIso,
      },
    ];
    onSuccess(response);
  } catch (caught) {
    if (abort.signal.aborted && !timedOut) return;
    const isDailyLimit =
      caught instanceof ApiError &&
      caught.status === 429 &&
      (!isUserConfigured ||
        (typeof caught.detail === "object" &&
          caught.detail !== null &&
          (caught.detail as Record<string, unknown>).code === "daily_token_limit_reached"));
    const isTimeout =
      timedOut ||
      (caught instanceof ApiError &&
        (caught.status === 504 ||
          (caught.status === 502 &&
            typeof caught.detail === "string" &&
            /timed?\s*out/i.test(caught.detail))));
    if (isDailyLimit) {
      state.limitReached = true;
    } else if (isTimeout) {
      state.error = timeoutError ?? defaultError;
    } else if (caught instanceof ApiError && typeof caught.detail === "string") {
      state.error = caught.detail;
    } else if (caught instanceof ApiError && caught.status === 429) {
      state.error = rateLimitError;
    } else {
      state.error = defaultError;
    }
  } finally {
    clearTimeout(timeoutHandle);
    if (activeAbort === abort) {
      activeAbort = null;
      state.sending = false;
      state.startedAt = null;
    }
    emit();
  }
}

export function cancelCoachMessage(): void {
  activeAbort?.abort();
  activeAbort = null;
  state.sending = false;
  state.startedAt = null;
  emit();
}

export function updateProposalStatusInStore(proposalId: string, status: string): void {
  state.turns = state.turns.map((turn) =>
    turn.proposals
      ? {
          ...turn,
          proposals: turn.proposals.map((item) =>
            item.id === proposalId ? { ...item, status } : item,
          ),
        }
      : turn,
  );
  emit();
}

/** Kept for compatibility: starts a new thread without deleting server history. */
export async function clearCoachHistory(): Promise<void> {
  startNewCoachThread();
}
