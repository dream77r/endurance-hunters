import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AiCoachChat } from "../components/AiCoachChat";
import { STREAM_FINISH_IDLE_TIMEOUT_MS } from "../components/useVoiceInput";
import { resetCoachStore } from "../components/aiCoachStore";
import i18n from "../i18n";
import { AiCoachPage } from "../pages/AiCoachPage";

afterEach(async () => {
  cleanup();
  resetCoachStore();
  vi.unstubAllGlobals();
  localStorage.clear();
  await i18n.changeLanguage("ru");
});

type FakeSpeechResultEvent = {
  resultIndex?: number;
  results: Array<Array<{ transcript: string }>>;
};

class FakeSpeechRecognition {
  static instances: FakeSpeechRecognition[] = [];

  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onresult: ((event: FakeSpeechResultEvent) => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();

  constructor() {
    FakeSpeechRecognition.instances.push(this);
  }
}

function coachConfig(overrides: Record<string, unknown> = {}) {
  return {
    providers: [],
    configured: false,
    provider: null,
    base_url: null,
    model: null,
    key_hint: null,
    auth_mode: null,
    server_default_available: true,
    server_default_model: null,
    daily_token_limit: 50000,
    tokens_used_today: 0,
    tokens_remaining_today: 50000,
    ...overrides,
  };
}

function stubConfiguredCoachFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            configured: true,
            providers: [
              {
                id: "opencode_go",
                label: "OpenCode Go",
                transport: "openai",
                default_base_url: "https://opencode.ai/zen/go/v1",
                default_model: "deepseek-v3.2",
                example_models: ["deepseek-v3.2"],
                supports_oauth: false,
                requires_base_url: false,
              },
            ],
            provider: "opencode_go",
            model: "deepseek-1214",
            key_hint: "...9999",
            auth_mode: "api_key",
            server_default_available: false,
            tokens_remaining_today: null,
          }),
        );
      }
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      return Response.json({});
    }),
  );
}

it("chats with the built-in coach and applies a returned plan proposal", async () => {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options: RequestInit = {}) => {
      const method = options.method ?? "GET";
      calls.push({
        path,
        method,
        body: options.body ? JSON.parse(String(options.body)) : undefined,
      });
      if (path.endsWith("/ai/coach/config")) {
        return Response.json({
          providers: [
            {
              id: "opencode_go",
              label: "OpenCode Go",
              transport: "openai",
              default_base_url: "https://opencode.ai/zen/go/v1",
              default_model: "deepseek-v3.2",
              example_models: ["deepseek-v3.2"],
              supports_oauth: false,
              requires_base_url: false,
            },
          ],
          configured: true,
          provider: "opencode_go",
          base_url: null,
          model: "deepseek-1214",
          key_hint: "...9999",
          auth_mode: "api_key",
          server_default_available: false,
          server_default_model: null,
          daily_token_limit: null,
          tokens_used_today: 0,
          tokens_remaining_today: null,
        });
      }
      if (path.endsWith("/ai/coach/chat")) {
        return Response.json({
          reply: "Добавил лёгкий бег во вторник.",
          proposals: [
            {
              id: "prop-1",
              plan_id: "plan-1",
              operation: "add_workout",
              status: "pending",
              summary: "Лёгкий бег 40 мин Z2",
              diff_payload: {},
              guardrail_warnings: [],
              created_at: "2026-12-18T20:00:00Z",
            },
          ],
          model: "deepseek-1214",
          using_server_key: false,
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          tokens_remaining_today: null,
        });
      }
      if (path.endsWith("/ai/proposals/prop-1/apply")) {
        return Response.json({ id: "prop-1", status: "applied" });
      }
      return Response.json({});
    }),
  );

  render(<AiCoachChat hasSession />);
  expect(await screen.findByText(/OpenCode Go/)).toBeInTheDocument();
  expect(screen.getByText(/deepseek-1214/)).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText(i18n.t("aiChat.placeholder")), {
    target: { value: "Добавь лёгкий бег во вторник" },
  });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));

  expect(await screen.findByText("Добавил лёгкий бег во вторник.")).toBeInTheDocument();
  expect(screen.getByText("Лёгкий бег 40 мин Z2")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.applyProposal") }));
  expect(await screen.findByText(i18n.t("aiChat.proposalApplied"))).toBeInTheDocument();
  await waitFor(() =>
    expect(calls.some((c) => c.path.endsWith("/ai/proposals/prop-1/apply"))).toBe(true),
  );
});

it("shows a calm trial indicator and 3-way fork on 429, and submits a subscription waitlist request", async () => {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options: RequestInit = {}) => {
      const method = options.method ?? "GET";
      calls.push({
        path,
        method,
        body: options.body ? JSON.parse(String(options.body)) : undefined,
      });
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            daily_token_limit: 50000,
            tokens_used_today: 48800,
            tokens_remaining_today: 1200,
          }),
        );
      }
      if (path.endsWith("/ai/coach/chat")) {
        return Response.json(
          { detail: { code: "daily_token_limit_reached", limit: 50000, used: 50000 } },
          { status: 429 },
        );
      }
      if (path.endsWith("/waitlist")) {
        return Response.json({ joined: true, role: "athlete" }, { status: 201 });
      }
      return Response.json({});
    }),
  );

  render(<AiCoachChat hasSession />);
  expect(await screen.findByText(i18n.t("aiChat.serverDefaultLabel"))).toBeInTheDocument();
  expect(screen.getByText(i18n.t("aiChat.trialRemaining", { count: 1200 }))).toBeInTheDocument();
  expect(screen.queryByText(/deepseek|opencode/i)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.quickWeek") }));
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));
  expect(await screen.findByText(i18n.t("aiChat.limitReached"))).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(
    screen.queryByText(i18n.t("aiChat.trialRemaining", { count: 1200 })),
  ).not.toBeInTheDocument();
  expect(screen.getByText(i18n.t("aiChat.trialRemaining", { count: 0 }))).toBeInTheDocument();

  expect(screen.getByText(i18n.t("aiChat.limitSubscribeTitle"))).toBeInTheDocument();
  expect(screen.getByText(i18n.t("aiChat.limitSubscribeBody"))).toBeInTheDocument();
  expect(screen.getByText(i18n.t("aiChat.limitOwnTitle"))).toBeInTheDocument();
  expect(screen.getByText(i18n.t("aiChat.limitOwnBody"))).toBeInTheDocument();
  expect(screen.getByText(i18n.t("aiChat.limitLiveCoachTitle"))).toBeInTheDocument();
  expect(screen.getByText(i18n.t("aiChat.limitLiveCoachBody"))).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: i18n.t("settings.aiOpenRouterBtn") }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: i18n.t("aiChat.addKeyLink") })).toHaveAttribute(
    "href",
    "/settings#ai-coach",
  );
  expect(screen.getByRole("link", { name: i18n.t("aiChat.liveCoachCta") })).toHaveAttribute(
    "href",
    "/clubs?view=coach",
  );

  fireEvent.change(screen.getByLabelText(i18n.t("aiChat.waitlistEmail")), {
    target: { value: "runner@example.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.waitlistSubmit") }));
  expect(await screen.findByText(i18n.t("aiChat.waitlistSuccess"))).toBeInTheDocument();

  const waitlistCall = calls.find((call) => call.path.endsWith("/waitlist"));
  expect(waitlistCall?.method).toBe("POST");
  expect(waitlistCall?.body).toEqual({
    email: "runner@example.com",
    role: "athlete",
    locale: "ru",
    note: null,
  });
});

it("shows the provider error instead of the trial fork when a configured own key hits 429", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            configured: true,
            providers: [
              {
                id: "opencode_go",
                label: "OpenCode Go",
                transport: "openai",
                default_base_url: "https://opencode.ai/zen/go/v1",
                default_model: "deepseek-v3.2",
                example_models: ["deepseek-v3.2"],
                supports_oauth: false,
                requires_base_url: false,
              },
            ],
            provider: "opencode_go",
            model: "deepseek-1214",
            key_hint: "...9999",
            auth_mode: "api_key",
            server_default_available: false,
            daily_token_limit: null,
            tokens_remaining_today: null,
          }),
        );
      }
      if (path.endsWith("/ai/coach/chat")) {
        return Response.json({ detail: "AI provider rate limit exceeded" }, { status: 429 });
      }
      return Response.json({});
    }),
  );

  render(<AiCoachChat hasSession />);
  await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.quickWeek") }));
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "AI provider rate limit exceeded",
  );
  expect(screen.queryByText(i18n.t("aiChat.limitReached"))).not.toBeInTheDocument();
  expect(screen.queryByLabelText(i18n.t("aiChat.waitlistEmail"))).not.toBeInTheDocument();
});

it("shows the 3-way fork right away when the trial balance is already zero", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            daily_token_limit: 50000,
            tokens_used_today: 50000,
            tokens_remaining_today: 0,
          }),
        );
      }
      return Response.json({});
    }),
  );

  render(<AiCoachChat hasSession />);
  expect(await screen.findByText(i18n.t("aiChat.limitReached"))).toBeInTheDocument();
  expect(screen.getByLabelText(i18n.t("aiChat.waitlistEmail"))).toBeInTheDocument();
  expect(screen.queryByText(/deepseek|opencode/i)).not.toBeInTheDocument();
});

it("dictates into the coach draft with the Web Speech API in the current locale", async () => {
  FakeSpeechRecognition.instances = [];
  vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
  stubConfiguredCoachFetch();

  render(<AiCoachChat hasSession />);
  const input = await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  const mic = screen.getByRole("button", { name: i18n.t("aiChat.voiceInput") });
  expect(mic).toHaveAttribute("aria-pressed", "false");
  expect(screen.queryByText(i18n.t("aiChat.listening"))).not.toBeInTheDocument();

  fireEvent.click(mic);

  expect(FakeSpeechRecognition.instances).toHaveLength(1);
  const recognition = FakeSpeechRecognition.instances[0];
  expect(recognition.lang).toBe("ru-RU");
  expect(recognition.start).toHaveBeenCalledTimes(1);
  expect(mic).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText(i18n.t("aiChat.voiceStreaming"))).toBeInTheDocument();

  act(() => {
    recognition.onresult?.({
      resultIndex: 0,
      results: [[{ transcript: "Болит колено после вчерашней пробежки" }]],
    });
  });
  expect(input).toHaveValue("Болит колено после вчерашней пробежки");

  fireEvent.click(mic);
  expect(recognition.stop).toHaveBeenCalledTimes(1);
  expect(mic).toHaveAttribute("aria-pressed", "false");
  expect(screen.queryByText(i18n.t("aiChat.voiceStreaming"))).not.toBeInTheDocument();
});

it("hides the microphone when SpeechRecognition is unavailable and uses en-US in English", async () => {
  stubConfiguredCoachFetch();
  const first = render(<AiCoachChat hasSession />);
  await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  expect(
    screen.queryByRole("button", { name: i18n.t("aiChat.voiceInput") }),
  ).not.toBeInTheDocument();
  first.unmount();

  await i18n.changeLanguage("en");
  FakeSpeechRecognition.instances = [];
  vi.stubGlobal("webkitSpeechRecognition", FakeSpeechRecognition);
  render(<AiCoachChat hasSession />);
  const input = await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  const mic = screen.getByRole("button", { name: i18n.t("aiChat.voiceInput") });
  fireEvent.click(mic);
  expect(FakeSpeechRecognition.instances[0]?.lang).toBe("en-US");
  expect(mic).toHaveAttribute("aria-pressed", "true");
  act(() => {
    FakeSpeechRecognition.instances[0]?.onresult?.({
      results: [[{ transcript: "My knee hurts" }]],
    });
  });
  expect(input).toHaveValue("My knee hurts");
});

it("ignores stale onerror/onend from an old dictation and aborted events", async () => {
  FakeSpeechRecognition.instances = [];
  vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
  stubConfiguredCoachFetch();

  render(<AiCoachChat hasSession />);
  await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  const mic = screen.getByRole("button", { name: i18n.t("aiChat.voiceInput") });

  fireEvent.click(mic);
  const first = FakeSpeechRecognition.instances[0];
  const lateError = first.onerror;
  const lateEnd = first.onend;
  fireEvent.click(mic);
  expect(mic).toHaveAttribute("aria-pressed", "false");
  act(() => {
    lateError?.({ error: "no-speech" });
    lateError?.({ error: "aborted" });
    lateEnd?.();
  });
  expect(screen.queryByText(i18n.t("aiChat.voiceError"))).not.toBeInTheDocument();
  expect(screen.queryByText(i18n.t("aiChat.voicePermissionDenied"))).not.toBeInTheDocument();
  expect(mic).toHaveAttribute("aria-pressed", "false");

  fireEvent.click(mic);
  const second = FakeSpeechRecognition.instances[1];
  const secondError = second.onerror;
  const secondEnd = second.onend;
  fireEvent.click(mic);
  fireEvent.click(mic);
  expect(FakeSpeechRecognition.instances).toHaveLength(3);
  expect(mic).toHaveAttribute("aria-pressed", "true");
  act(() => {
    secondError?.({ error: "no-speech" });
    secondEnd?.();
  });
  expect(mic).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText(i18n.t("aiChat.voiceStreaming"))).toBeInTheDocument();
  expect(screen.queryByText(i18n.t("aiChat.voiceError"))).not.toBeInTheDocument();

  const third = FakeSpeechRecognition.instances[2];
  act(() => {
    third.onerror?.({ error: "aborted" });
  });
  expect(screen.queryByText(i18n.t("aiChat.voiceError"))).not.toBeInTheDocument();
  act(() => {
    third.onend?.();
  });
  expect(mic).toHaveAttribute("aria-pressed", "false");
});

it("stops dictation when sending and ignores a late transcript", async () => {
  FakeSpeechRecognition.instances = [];
  vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            configured: true,
            providers: [],
            provider: "opencode_go",
            model: "deepseek-1214",
            key_hint: "...9999",
            auth_mode: "api_key",
            server_default_available: false,
            daily_token_limit: null,
            tokens_remaining_today: null,
          }),
        );
      }
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      if (path.endsWith("/ai/coach/chat")) {
        return Response.json({
          reply: "Ответ",
          proposals: [],
          model: "deepseek-1214",
          using_server_key: false,
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          tokens_remaining_today: null,
        });
      }
      return Response.json({});
    }),
  );

  render(<AiCoachChat hasSession />);
  const input = await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  const mic = screen.getByRole("button", { name: i18n.t("aiChat.voiceInput") });
  fireEvent.click(mic);
  const recognition = FakeSpeechRecognition.instances[0];
  const lateResult = recognition.onresult;
  fireEvent.change(input, { target: { value: "Голосовое сообщение" } });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));

  expect(recognition.stop).toHaveBeenCalledTimes(1);
  expect(mic).toHaveAttribute("aria-pressed", "false");
  expect(screen.queryByText(i18n.t("aiChat.listening"))).not.toBeInTheDocument();
  act(() => {
    lateResult?.({ results: [[{ transcript: "хвост" }]] });
  });
  expect(await screen.findByText("Ответ")).toBeInTheDocument();
  expect(input).toHaveValue("");
});

it("shows a calm hint when microphone access is denied without crashing the chat", async () => {
  FakeSpeechRecognition.instances = [];
  vi.stubGlobal("SpeechRecognition", FakeSpeechRecognition);
  stubConfiguredCoachFetch();

  render(<AiCoachChat hasSession />);
  const input = await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  const mic = screen.getByRole("button", { name: i18n.t("aiChat.voiceInput") });
  fireEvent.click(mic);
  act(() => {
    FakeSpeechRecognition.instances[0]?.onerror?.({ error: "not-allowed" });
  });

  expect(screen.getByText(i18n.t("aiChat.voicePermissionDenied"))).toBeInTheDocument();
  expect(mic).toHaveAttribute("aria-pressed", "false");
  expect(input).toBeInTheDocument();
  expect(screen.getByRole("button", { name: i18n.t("aiChat.send") })).toBeInTheDocument();
});

it("waits for live voice transcription to finish before sending so trailing words are not cut off", async () => {
  localStorage.setItem("eh_access_token", "test-token");
  const sentMessages: string[] = [];

  class MockAudioContext {
    state: AudioContextState = "running";
    sampleRate = 16000;
    destination = {};
    resume = vi.fn(async () => undefined);
    close = vi.fn(async () => undefined);
    createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
    createScriptProcessor = vi.fn(() => ({
      onaudioprocess: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
  }

  class MockWebSocket {
    static instances: MockWebSocket[] = [];
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    readyState = MockWebSocket.CONNECTING;
    binaryType = "";
    sent: Array<string | ArrayBuffer | Uint8Array> = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(public url: string) {
      MockWebSocket.instances.push(this);
    }
    send = vi.fn((data: string | ArrayBuffer | Uint8Array) => {
      this.sent.push(data);
    });
    close = vi.fn(() => {
      this.readyState = MockWebSocket.CLOSED;
    });
  }

  vi.stubGlobal("AudioContext", MockAudioContext);
  vi.stubGlobal("WebSocket", MockWebSocket);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options: RequestInit = {}) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            configured: true,
            providers: [],
            provider: "opencode_go",
            model: "deepseek-1214",
            key_hint: "...9999",
            auth_mode: "api_key",
            server_default_available: false,
            server_voice_available: true,
            server_voice_stream_available: true,
            daily_token_limit: null,
            tokens_remaining_today: null,
          }),
        );
      }
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      if (path.endsWith("/ai/coach/chat")) {
        const body = JSON.parse(String(options.body ?? "{}")) as {
          messages?: Array<{ role: string; content: string }>;
        };
        sentMessages.push(body.messages?.[body.messages.length - 1]?.content ?? "");
        return Response.json({
          reply: "Принял полный текст",
          proposals: [],
          model: "deepseek-1214",
          using_server_key: false,
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          tokens_remaining_today: null,
        });
      }
      return Response.json({});
    }),
  );

  render(<AiCoachChat hasSession />);
  const input = await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  const mic = screen.getByRole("button", { name: i18n.t("aiChat.voiceInput") });
  fireEvent.click(mic);

  await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
  const socket = MockWebSocket.instances[0];
  act(() => {
    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.();
    socket.onmessage?.({ data: JSON.stringify({ type: "commit", text: "Хочу план на" }) });
  });
  expect(input).toHaveValue("Хочу план на");

  // User clicks Send before the recognizer finishes the tail of the utterance.
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));

  // Must NOT send truncated text yet; must flush EOF to the stream and wait.
  expect(sentMessages).toEqual([]);
  expect(socket.sent[socket.sent.length - 1]).toBeInstanceOf(Uint8Array);
  expect(screen.getByText(i18n.t("aiChat.voiceTranscribing"))).toBeInTheDocument();
  expect(screen.getByRole("button", { name: i18n.t("aiChat.voiceWaitingSend") })).toBeDisabled();

  // Trailing words arrive, followed by stream completion.
  act(() => {
    socket.onmessage?.({ data: JSON.stringify({ type: "commit", text: "неделю до марафона" }) });
    socket.onmessage?.({ data: JSON.stringify({ type: "done" }) });
  });

  await waitFor(() => {
    expect(sentMessages).toEqual(["Хочу план на неделю до марафона"]);
  });
  expect(await screen.findByText("Принял полный текст")).toBeInTheDocument();
  expect(input).toHaveValue("");
  delete (navigator as unknown as Record<string, unknown>).mediaDevices;
  localStorage.clear();
});

it("disables Send while voice transcription is finishing after clicking stop", async () => {
  localStorage.setItem("eh_access_token", "test-token");

  class MockAudioContext {
    state: AudioContextState = "running";
    sampleRate = 16000;
    destination = {};
    resume = vi.fn(async () => undefined);
    close = vi.fn(async () => undefined);
    createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
    createScriptProcessor = vi.fn(() => ({
      onaudioprocess: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
  }

  class MockWebSocket {
    static instances: MockWebSocket[] = [];
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    readyState = MockWebSocket.CONNECTING;
    binaryType = "";
    sent: Array<string | ArrayBuffer | Uint8Array> = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(public url: string) {
      MockWebSocket.instances.push(this);
    }
    send = vi.fn((data: string | ArrayBuffer | Uint8Array) => {
      this.sent.push(data);
    });
    close = vi.fn(() => {
      this.readyState = MockWebSocket.CLOSED;
    });
  }

  vi.stubGlobal("AudioContext", MockAudioContext);
  vi.stubGlobal("WebSocket", MockWebSocket);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            configured: true,
            providers: [],
            provider: "opencode_go",
            model: "deepseek-1214",
            key_hint: "...9999",
            auth_mode: "api_key",
            server_default_available: false,
            server_voice_available: true,
            server_voice_stream_available: true,
            daily_token_limit: null,
            tokens_remaining_today: null,
          }),
        );
      }
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      return Response.json({});
    }),
  );

  render(<AiCoachChat hasSession />);
  const input = await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  const mic = screen.getByRole("button", { name: i18n.t("aiChat.voiceInput") });
  fireEvent.click(mic);

  await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
  const socket = MockWebSocket.instances[0];
  act(() => {
    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.();
    socket.onmessage?.({ data: JSON.stringify({ type: "commit", text: "Первая часть" }) });
  });

  // User clicks Stop: stream drains and Send must be disabled until done.
  fireEvent.click(mic);
  expect(screen.getByText(i18n.t("aiChat.voiceTranscribing"))).toBeInTheDocument();
  expect(screen.getByRole("button", { name: i18n.t("aiChat.voiceWaitingSend") })).toBeDisabled();

  act(() => {
    socket.onmessage?.({ data: JSON.stringify({ type: "commit", text: "вторая часть" }) });
    socket.onmessage?.({ data: JSON.stringify({ type: "done" }) });
  });

  expect(input).toHaveValue("Первая часть вторая часть");
  expect(screen.getByRole("button", { name: i18n.t("aiChat.send") })).toBeEnabled();
  delete (navigator as unknown as Record<string, unknown>).mediaDevices;
  localStorage.clear();
});

const streamFailures = ["error", "timeout", "close", "closed", "send failure"];
it.each(streamFailures)("keeps the draft on voice stream %s before done", async (failure) => {
  localStorage.setItem("eh_access_token", "test-token");
  const sentMessages: string[] = [];

  class MockAudioContext {
    state: AudioContextState = "running";
    sampleRate = 16000;
    destination = {};
    resume = vi.fn(async () => undefined);
    close = vi.fn(async () => undefined);
    createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
    createScriptProcessor = vi.fn(() => ({
      onaudioprocess: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
  }

  class MockWebSocket {
    static instances: MockWebSocket[] = [];
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    readyState = MockWebSocket.CONNECTING;
    binaryType = "";
    sent: Array<string | ArrayBuffer | Uint8Array> = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(public url: string) {
      MockWebSocket.instances.push(this);
    }
    send = vi.fn((data: string | ArrayBuffer | Uint8Array) => {
      this.sent.push(data);
    });
    close = vi.fn(() => {
      this.readyState = MockWebSocket.CLOSED;
    });
  }

  vi.stubGlobal("AudioContext", MockAudioContext);
  vi.stubGlobal("WebSocket", MockWebSocket);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options: RequestInit = {}) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            configured: true,
            providers: [],
            provider: "opencode_go",
            model: "deepseek-1214",
            key_hint: "...9999",
            auth_mode: "api_key",
            server_default_available: false,
            server_voice_available: true,
            server_voice_stream_available: true,
            daily_token_limit: null,
            tokens_remaining_today: null,
          }),
        );
      }
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      if (path.endsWith("/ai/coach/chat")) {
        const body = JSON.parse(String(options.body ?? "{}")) as {
          messages?: Array<{ role: string; content: string }>;
        };
        sentMessages.push(body.messages?.[body.messages.length - 1]?.content ?? "");
        return Response.json({ reply: "Unexpected send", proposals: [] });
      }
      return Response.json({});
    }),
  );

  render(<AiCoachChat hasSession />);
  const input = await screen.findByLabelText(i18n.t("aiChat.placeholder"));
  const mic = screen.getByRole("button", { name: i18n.t("aiChat.voiceInput") });
  fireEvent.click(mic);

  await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
  const socket = MockWebSocket.instances[0];
  act(() => {
    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.();
    socket.onmessage?.({ data: JSON.stringify({ type: "commit", text: "Обрезанный текст" }) });
  });

  if (failure === "closed") socket.readyState = MockWebSocket.CLOSED;
  if (failure === "send failure") {
    socket.send.mockImplementationOnce(() => {
      throw new Error("EOF failed");
    });
  }
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));
    act(() => {
      if (failure === "timeout") vi.advanceTimersByTime(STREAM_FINISH_IDLE_TIMEOUT_MS);
      if (failure === "close") socket.onclose?.();
      if (failure === "error") {
        socket.onmessage?.({ data: JSON.stringify({ type: "error", error: "failed" }) });
      }
    });
  } finally {
    vi.useRealTimers();
  }

  expect(sentMessages).toEqual([]);
  expect(input).toHaveValue("Обрезанный текст");
  expect(screen.getByRole("button", { name: i18n.t("aiChat.send") })).toBeEnabled();
  expect(screen.getByText(i18n.t("aiChat.voiceError"))).toBeInTheDocument();
  delete (navigator as unknown as Record<string, unknown>).mediaDevices;
  localStorage.clear();
});

it("shows onboarding welcome and sport chips on /coach?onboarding=1 and sends a chip message", async () => {
  const calls: Array<{ path: string; body?: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options: RequestInit = {}) => {
      calls.push({
        path,
        body: options.body ? JSON.parse(String(options.body)) : undefined,
      });
      if (path.endsWith("/ai/coach/config")) {
        return Response.json({
          providers: [],
          configured: true,
          provider: "opencode_go",
          base_url: null,
          model: "deepseek-1214",
          key_hint: "...9999",
          auth_mode: "api_key",
          server_default_available: false,
          server_default_model: null,
          daily_token_limit: null,
          tokens_used_today: 0,
          tokens_remaining_today: null,
        });
      }
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      if (path.endsWith("/ai/coach/chat")) {
        return Response.json({
          reply: "Отлично, начнём с бега.",
          proposals: [],
          model: "deepseek-1214",
          using_server_key: false,
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          tokens_remaining_today: null,
        });
      }
      return Response.json({});
    }),
  );
  window.history.replaceState(null, "", "/coach?onboarding=1");
  try {
    render(<AiCoachPage hasSession />);
    expect(await screen.findByText(i18n.t("aiChat.onboardingWelcome"))).toBeInTheDocument();
    const chip = screen.getByRole("button", { name: i18n.t("aiChat.onboardingRunning") });
    fireEvent.click(chip);
    expect(screen.getByLabelText(i18n.t("aiChat.placeholder"))).toHaveValue(i18n.t("aiChat.onboardingRunning"));
    expect(calls.some(call => call.path.endsWith("/ai/coach/chat"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));
    expect(await screen.findByText("Отлично, начнём с бега.")).toBeInTheDocument();
    const chatCall = calls.find((call) => call.path.endsWith("/ai/coach/chat"));
    expect(chatCall?.body).toMatchObject({
      messages: [{ role: "user", content: i18n.t("aiChat.onboardingRunning") }],
    });
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

it("enables onboarding mode when the athlete has no active plan", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json({
          providers: [],
          configured: true,
          provider: "opencode_go",
          base_url: null,
          model: "deepseek-1214",
          key_hint: "...9999",
          auth_mode: "api_key",
          server_default_available: false,
          server_default_model: null,
          daily_token_limit: null,
          tokens_used_today: 0,
          tokens_remaining_today: null,
        });
      }
      if (path.endsWith("/plans")) {
        return Response.json({
          plans: [{ start_date: "2020-01-01", end_date: "2020-03-01" }],
        });
      }
      return Response.json({});
    }),
  );
  render(<AiCoachChat hasSession />);
  expect(await screen.findByText(i18n.t("aiChat.onboardingWelcome"))).toBeInTheDocument();
  expect(screen.getByRole("button", { name: i18n.t("aiChat.onboardingCycling") })).toBeVisible();
});

it("shows a clear timeout error instead of the generic fallback on 504", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            configured: true,
            provider: "opencode_go",
            model: "deepseek-1214",
            key_hint: "...9999",
            auth_mode: "api_key",
            server_default_available: false,
            tokens_remaining_today: null,
          }),
        );
      }
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      if (path.endsWith("/ai/coach/chat")) {
        return new Response("<html>Gateway Timeout</html>", {
          status: 504,
          headers: { "Content-Type": "text/html" },
        });
      }
      return Response.json({});
    }),
  );
  render(<AiCoachChat hasSession />);
  const input = await screen.findByPlaceholderText(i18n.t("aiChat.placeholder"));
  fireEvent.change(input, { target: { value: "Собери неделю" } });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));
  expect(await screen.findByText(i18n.t("aiChat.timeoutError"))).toBeInTheDocument();
});

it("renders assistant markdown nicely while keeping user messages plain text", async () => {
  const assistantMarkdown = [
    "## Целевая неделя",
    "",
    "**Что вижу по факту:**",
    "- Последние 2 недели: **~4 ч**",
    "- Предел роста — 12%",
    "",
    "| День | Работа | Время |",
    "|---|---|---|",
    "| Вт | `90m Z2` (ровно) | 1:30 |",
    "| Сб | `180m Z2` | 3:00 |",
    "",
    "> Если тяжело, держим неделю без роста.",
    "",
    "Смотри [методику](https://example.com/method) и [небезопасно](javascript:alert(1)).",
  ].join("\n");

  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/ai/coach/config")) {
        return Response.json(
          coachConfig({
            configured: true,
            provider: "opencode_go",
            model: "deepseek-1214",
            key_hint: "...9999",
            auth_mode: "api_key",
            server_default_available: false,
            tokens_remaining_today: null,
          }),
        );
      }
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      if (path.endsWith("/ai/coach/chat")) {
        return Response.json({
          reply: assistantMarkdown,
          proposals: [],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
          model: "deepseek-1214",
          using_server_key: false,
          tokens_remaining_today: null,
        });
      }
      return Response.json({});
    }),
  );

  render(<AiCoachChat hasSession />);
  const input = await screen.findByPlaceholderText(i18n.t("aiChat.placeholder"));
  fireEvent.change(input, { target: { value: "**Сырой** запрос пользователя" } });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));

  // Heading, bold, list, table, inline code, blockquote, and safe link are rendered as HTML
  expect(await screen.findByRole("heading", { level: 2, name: "Целевая неделя" })).toBeInTheDocument();
  expect(screen.getByText("Что вижу по факту:").tagName).toBe("STRONG");
  expect(screen.getByRole("list")).toBeInTheDocument();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: "День" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "1:30" })).toBeInTheDocument();
  expect(screen.getByText("90m Z2").tagName).toBe("CODE");
  expect(screen.getByText("Если тяжело, держим неделю без роста.").closest("blockquote")).not.toBeNull();

  const safeLink = screen.getByRole("link", { name: "методику" });
  expect(safeLink).toHaveAttribute("href", "https://example.com/method");
  expect(safeLink).toHaveAttribute("target", "_blank");
  expect(safeLink).toHaveAttribute("rel", "noopener noreferrer");

  // javascript: link is neutralized (no anchor with javascript: href)
  expect(document.querySelector('a[href^="javascript:"]')).toBeNull();

  // Raw markdown markers are not shown to the user in assistant reply
  expect(screen.queryByText("## Целевая неделя")).not.toBeInTheDocument();
  expect(screen.queryByText("|---|---|---|")).not.toBeInTheDocument();

  // User message stays plain text (not parsed as markdown)
  expect(screen.getByText("**Сырой** запрос пользователя")).toBeInTheDocument();
});

it("shows workout details instead of bare operation name in proposal cards", async () => {
  stubConfiguredCoachFetch();
  const baseFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/ai/coach/messages")) {
        return Response.json({
          messages: [
            {
              id: "m-1",
              role: "assistant",
              content: "Готово — подготовил черновики для плана.",
              proposals: [
                {
                  id: "p-1",
                  plan_id: "plan-1",
                  operation: "add_workout",
                  summary: "add_workout",
                  status: "pending",
                  guardrail_warnings: [],
                  diff_payload: {
                    preview: {
                      after: {
                        scheduled_date: "2026-12-22",
                        name: "Вело: ровная аэробная",
                        sport: "cycling",
                        duration_sec: 4500,
                        workout_dsl: "75m Z2",
                      },
                    },
                  },
                },
              ],
            },
          ],
        });
      }
      return baseFetch(path, init);
    }),
  );

  render(<AiCoachChat hasSession />);
  expect(await screen.findByText("Вело: ровная аэробная")).toBeInTheDocument();
  expect(screen.queryByText("add_workout")).not.toBeInTheDocument();
  expect(screen.getByText("75m Z2")).toBeInTheDocument();
});

it("lets athlete select specific days from a plan_week proposal and sends selected_dates", async () => {
  stubConfiguredCoachFetch();
  const baseFetch = globalThis.fetch;
  const applyBodies: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/ai/coach/messages")) {
        return Response.json({
          messages: [
            {
              id: "m-2",
              role: "assistant",
              content: "Собрал неделю.",
              proposals: [
                {
                  id: "pw-1",
                  plan_id: "plan-1",
                  operation: "plan_week",
                  summary: "Неделя 1",
                  status: "pending",
                  guardrail_warnings: [],
                  diff_payload: {
                    preview: {
                      after_items: [
                        {
                          scheduled_date: "2026-12-21",
                          name: "Плавание",
                          sport: "swimming",
                          duration_sec: 2700,
                          workout_dsl: "45m Z1",
                        },
                        {
                          scheduled_date: "2026-12-22",
                          name: "Вело",
                          sport: "cycling",
                          duration_sec: 4500,
                          workout_dsl: "75m Z2",
                        },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        });
      }
      if (path.endsWith("/ai/proposals/pw-1/apply")) {
        applyBodies.push(init?.body ? JSON.parse(String(init.body)) : null);
        return Response.json({ id: "pw-1", status: "applied" });
      }
      return baseFetch(path, init);
    }),
  );

  render(<AiCoachChat hasSession />);
  const checkboxes = await screen.findAllByRole("checkbox");
  expect(checkboxes).toHaveLength(2);
  fireEvent.click(checkboxes[1]);
  fireEvent.click(screen.getByRole("button", { name: "Применить выбранные (1)" }));
  await waitFor(() => expect(applyBodies).toEqual([{ selected_dates: ["2026-12-21"] }]));
  expect(await screen.findByText(i18n.t("aiChat.proposalApplied"))).toBeInTheDocument();
});

it("keeps old threads when starting a new chat, switches between them, and archives with confirmation", async () => {
  stubConfiguredCoachFetch();
  const baseFetch = globalThis.fetch;
  const calls: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
  let deletedMessages = false;
  const t1 = {
    id: "thread-1",
    title: "План на весну",
    created_at: "2026-12-20T10:00:00Z",
    updated_at: "2026-12-21T10:00:00Z",
    message_count: 2,
    last_message_preview: "Начнём с базы",
  };
  const t2 = {
    id: "thread-2",
    title: "Разбор сна",
    created_at: "2026-12-18T10:00:00Z",
    updated_at: "2026-12-19T10:00:00Z",
    message_count: 2,
    last_message_preview: "HRV немного упал",
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ path, method, body });
      if (path.endsWith("/ai/coach/threads") && method === "GET") {
        return Response.json({ threads: [t1, t2] });
      }
      if (path.endsWith("/ai/coach/messages") && method === "DELETE") {
        deletedMessages = true;
        return new Response(null, { status: 204 });
      }
      if (path.includes("/ai/coach/messages?thread_id=thread-2")) {
        return Response.json({
          thread_id: "thread-2",
          has_more: false,
          messages: [
            { id: "m2-1", thread_id: "thread-2", role: "user", content: "Почему упал сон?" },
            { id: "m2-2", thread_id: "thread-2", role: "assistant", content: "HRV немного упал" },
          ],
        });
      }
      if (path.endsWith("/ai/coach/messages") && method === "GET") {
        return Response.json({
          thread_id: "thread-1",
          has_more: false,
          messages: [
            { id: "m1-1", thread_id: "thread-1", role: "user", content: "План на весну" },
            { id: "m1-2", thread_id: "thread-1", role: "assistant", content: "Начнём с базы" },
          ],
        });
      }
      if (path.endsWith("/ai/coach/chat") && method === "POST") {
        return Response.json({
          thread_id: "thread-3",
          thread_title: "Новый вопрос",
          reply: "Принял, разбираю.",
          proposals: [],
          model: "Endurance Hunters",
          using_server_key: true,
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          tokens_remaining_today: 49985,
        });
      }
      if (path.endsWith("/ai/coach/threads/thread-2") && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return baseFetch(path, init);
    }),
  );

  render(<AiCoachChat hasSession />);
  expect(await screen.findByText("Начнём с базы")).toBeInTheDocument();

  // Switch to thread-2 from the history panel.
  fireEvent.click(screen.getByRole("button", { name: "Диалоги (2)" }));
  fireEvent.click(screen.getByRole("button", { name: /Разбор сна/ }));
  expect(await screen.findByText("HRV немного упал")).toBeInTheDocument();

  // Starting a new chat must NOT call DELETE /ai/coach/messages.
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.newChat") }));
  expect(deletedMessages).toBe(false);
  fireEvent.change(screen.getByLabelText(i18n.t("aiChat.placeholder")), {
    target: { value: "Новый вопрос" },
  });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));
  expect(await screen.findByText("Принял, разбираю.")).toBeInTheDocument();
  const chatCall = calls.find((c) => c.path.endsWith("/ai/coach/chat"));
  expect(chatCall?.body?.thread_id).toBeUndefined();

  // Inline confirmation before soft-archiving thread-2.
  fireEvent.click(screen.getByRole("button", { name: "Диалоги (3)" }));
  const thread2Item = screen.getByRole("button", { name: /Разбор сна/ }).closest("li");
  expect(thread2Item).not.toBeNull();
  const hideBtn = thread2Item!.querySelectorAll("button")[1];
  fireEvent.click(hideBtn);
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.archiveThreadConfirm") }));
  await waitFor(() =>
    expect(
      calls.some(
        (c) => c.path.endsWith("/ai/coach/threads/thread-2") && c.method === "DELETE",
      ),
    ).toBe(true),
  );
  expect(screen.getByRole("button", { name: "Диалоги (2)" })).toBeInTheDocument();
});

it("shows a retryable error instead of pretending chat history is empty on fetch failure", async () => {
  stubConfiguredCoachFetch();
  const baseFetch = globalThis.fetch;
  let shouldFail = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/ai/coach/threads")) {
        return Response.json({ threads: [] });
      }
      if (path.endsWith("/ai/coach/messages")) {
        if (shouldFail) {
          return Response.json({ detail: "Temporary DB error" }, { status: 500 });
        }
        return Response.json({
          thread_id: "t-recovered",
          has_more: false,
          messages: [
            { id: "m-rec", role: "assistant", content: "История восстановилась!" },
          ],
        });
      }
      return baseFetch(path, init);
    }),
  );

  render(<AiCoachChat hasSession />);
  expect(await screen.findByText(i18n.t("aiChat.loadHistoryError"))).toBeInTheDocument();

  shouldFail = false;
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.retryLoadHistory") }));
  expect(await screen.findByText("История восстановилась!")).toBeInTheDocument();
});

it("caps outbound LLM context at the last 30 messages while keeping full history visible", async () => {
  stubConfiguredCoachFetch();
  const baseFetch = globalThis.fetch;
  let sentCount = 0;
  const many = Array.from({ length: 34 }, (_, idx) => ({
    id: `m-${idx}`,
    thread_id: "t-long",
    role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content: `Сообщение #${idx + 1}`,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      if (path.endsWith("/ai/coach/threads")) {
        return Response.json({
          threads: [
            {
              id: "t-long",
              title: "Длинный диалог",
              created_at: "2026-12-20T10:00:00Z",
              updated_at: "2026-12-21T10:00:00Z",
              message_count: many.length,
              last_message_preview: "Сообщение #34",
            },
          ],
        });
      }
      if (path.endsWith("/ai/coach/messages")) {
        return Response.json({ thread_id: "t-long", has_more: false, messages: many });
      }
      if (path.endsWith("/ai/coach/chat")) {
        const body = JSON.parse(String(init.body)) as {
          messages: Array<{ role: string; content: string }>;
          thread_id?: string;
        };
        sentCount = body.messages.length;
        expect(body.thread_id).toBe("t-long");
        return Response.json({
          thread_id: "t-long",
          thread_title: "Длинный диалог",
          reply: "Принято.",
          proposals: [],
          model: "Endurance Hunters",
          using_server_key: true,
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          tokens_remaining_today: 49985,
        });
      }
      return baseFetch(path, init);
    }),
  );

  render(<AiCoachChat hasSession />);
  expect(await screen.findByText("Сообщение #1")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(i18n.t("aiChat.placeholder")), {
    target: { value: "Финальный вопрос" },
  });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("aiChat.send") }));
  expect(await screen.findByText("Принято.")).toBeInTheDocument();
  expect(sentCount).toBe(30);
  expect(screen.getByText("Сообщение #1")).toBeInTheDocument();
});
