/** Module-scoped AI coach chat store so in-flight requests survive page switches. */

import { ApiError, apiRequest, type AiCoachChatResponse, type Proposal } from "../api";

export type ChatTurn = {
  id: string;
  role: "user" | "assistant";
  content: string;
  proposals?: Proposal[];
};

export type CoachStoreSnapshot = {
  turns: ChatTurn[];
  loaded: boolean;
  sending: boolean;
  startedAt: number | null;
  error: string | null;
  limitReached: boolean;
};

type Listener = () => void;

const state: CoachStoreSnapshot = {
  turns: [],
  loaded: false,
  sending: false,
  startedAt: null,
  error: null,
  limitReached: false,
};

let activeAbort: AbortController | null = null;
let loadedForSession: string | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeCoachStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCoachStoreSnapshot(): CoachStoreSnapshot {
  return { ...state, turns: state.turns };
}

export function resetCoachStore(): void {
  activeAbort?.abort();
  activeAbort = null;
  loadedForSession = null;
  state.turns = [];
  state.loaded = false;
  state.sending = false;
  state.startedAt = null;
  state.error = null;
  state.limitReached = false;
  emit();
}

export async function loadCoachHistory(sessionKey: string): Promise<void> {
  if (loadedForSession === sessionKey && (state.loaded || state.sending)) return;
  loadedForSession = sessionKey;
  try {
    const data = await apiRequest<{ messages?: ChatTurn[] }>("/ai/coach/messages");
    if (loadedForSession !== sessionKey) return;
    if (Array.isArray(data?.messages) && !state.sending) {
      state.turns = data.messages;
    }
    state.loaded = true;
    emit();
  } catch {
    // Older API or test mocks without /ai/coach/messages stay empty gracefully.
    state.loaded = true;
    emit();
  }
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
  state.limitReached = false;
  const userTurn: ChatTurn = {
    id: `u-${Date.now()}`,
    role: "user",
    content: trimmed,
  };
  const nextTurns = [...state.turns, userTurn];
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
        messages: nextTurns.map((turn) => ({ role: turn.role, content: turn.content })),
        locale,
        week_context: weekContext ?? null,
      },
    });
    state.turns = [
      ...state.turns,
      {
        id: `a-${Date.now()}`,
        role: "assistant",
        content: response.reply,
        proposals: response.proposals,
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

export async function clearCoachHistory(): Promise<void> {
  cancelCoachMessage();
  state.turns = [];
  state.error = null;
  state.limitReached = false;
  emit();
  try {
    await apiRequest<void>("/ai/coach/messages", { method: "DELETE" });
  } catch {
    // Ignore if endpoint unavailable
  }
}
