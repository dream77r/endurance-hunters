import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ApiError,
  apiRequest,
  type PodBoard,
  type PodDayStatus,
  type TrainingPod,
} from "../api";
import {
  BODY,
  CARD,
  INPUT,
  LABEL,
  MUTED,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  SECTION_TITLE,
  SUBTLE_CARD,
} from "../styles";

const STATUS_STYLE: Record<PodDayStatus, string> = {
  completed_plan: "bg-[var(--eh-blush)] text-[var(--eh-salmon-deep)]",
  rest_day: "bg-[var(--eh-subtle)] text-[var(--eh-ink-2)]",
  planned_pending: "bg-[var(--eh-subtle)] text-[var(--eh-ink-2)]",
  missed: "bg-[var(--eh-error-soft)] text-[var(--eh-error)]",
  extra_session: "bg-[var(--eh-subtle-hover)] text-[var(--eh-ink)]",
};

const DOT_STYLE: Record<PodDayStatus, string> = {
  completed_plan: "bg-[var(--eh-salmon)]",
  rest_day: "bg-[var(--eh-ink-3)]",
  planned_pending: "bg-[var(--eh-border-strong)]",
  missed: "bg-[var(--eh-error)]",
  extra_session: "bg-[var(--eh-ink)]",
};

function initialInviteFromUrl(): string {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get("pod")?.trim().toUpperCase() ?? "";
}

export function TrainingPodsPanel({ hasSession }: { hasSession: boolean }) {
  const { t } = useTranslation();
  const [pods, setPods] = useState<TrainingPod[]>([]);
  const [activePodId, setActivePodId] = useState("");
  const [board, setBoard] = useState<PodBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [createForm, setCreateForm] = useState({
    name: "",
    goal_label: "",
    target_race_date: "",
    timezone: "Europe/Moscow",
    max_members: 4,
    display_name: "",
  });
  const [joinForm, setJoinForm] = useState(() => ({
    invite_code: initialInviteFromUrl(),
    display_name: "",
  }));
  const [creating, setCreating] = useState(false);
  const [noteBody, setNoteBody] = useState("");

  const fail = useCallback(
    (caught: unknown) => {
      const status = caught instanceof ApiError ? caught.status : 0;
      setError(t(`errors.${status}`, { defaultValue: t("errors.default") }));
    },
    [t],
  );

  const loadPods = useCallback(async () => {
    if (!hasSession) {
      setPods([]);
      setActivePodId("");
      setBoard(null);
      return;
    }
    try {
      const list = await apiRequest<TrainingPod[]>("/pods");
      setPods(list);
      setActivePodId((current) =>
        current && list.some((p) => p.id === current) ? current : (list[0]?.id ?? ""),
      );
    } catch (caught) {
      fail(caught);
    }
  }, [hasSession, fail]);

  useEffect(() => {
    void loadPods();
  }, [loadPods]);

  useEffect(() => {
    setBoard(null);
    setNoteBody("");
    setNotice(null);
    if (!hasSession || !activePodId) {
      return;
    }
    const abort = new AbortController();
    void apiRequest<PodBoard>(`/pods/${activePodId}/board`, { signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted) setBoard(data);
      })
      .catch((caught) => {
        if (!abort.signal.aborted) fail(caught);
      });
    return () => abort.abort();
  }, [activePodId, hasSession, fail]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const created = await apiRequest<TrainingPod>("/pods", {
        body: {
          name: createForm.name,
          goal_label: createForm.goal_label,
          target_race_date: createForm.target_race_date || null,
          timezone: createForm.timezone,
          max_members: Number(createForm.max_members),
          display_name: createForm.display_name,
        },
      });
      setPods((current) => [created, ...current]);
      setActivePodId(created.id);
      setCreateForm({
        name: "",
        goal_label: "",
        target_race_date: "",
        timezone: createForm.timezone,
        max_members: 4,
        display_name: "",
      });
    } catch (caught) {
      fail(caught);
    }
  }

  async function handleJoin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const joined = await apiRequest<TrainingPod>("/pods/join", {
        body: {
          invite_code: joinForm.invite_code,
          display_name: joinForm.display_name,
        },
      });
      setPods((current) => [joined, ...current.filter((p) => p.id !== joined.id)]);
      setActivePodId(joined.id);
      setJoinForm({ invite_code: "", display_name: "" });
      if (initialInviteFromUrl() === joinForm.invite_code) history.replaceState(null, "", "/clubs?view=group");
    } catch (caught) {
      fail(caught);
    }
  }

  async function handleLeave() {
    if (!activePodId) return;
    setError(null);
    try {
      await apiRequest<void>(`/pods/${activePodId}/leave`, { method: "DELETE" });
      await loadPods();
    } catch (caught) {
      fail(caught);
    }
  }

  async function handleAddNote(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!board || !noteBody.trim()) return;
    setError(null);
    try {
      const saved = await apiRequest<PodBoard["notes"][number]>(`/pods/${board.pod.id}/notes`, {
        body: { local_date: board.date, body: noteBody },
      });
      setBoard((current) => (current?.pod.id === board.pod.id ? { ...current, notes: [...current.notes, saved] } : current));
      setNoteBody("");
    } catch (caught) {
      fail(caught);
    }
  }

  async function copyInvite(code: string) {
    const url = `${window.location.origin}/clubs?pod=${encodeURIComponent(code)}`;
    try {
      await navigator.clipboard.writeText(url);
      setNotice(t("pods.inviteCopied"));
    } catch {
      setNotice(url);
    }
  }

  return (
    <section className={`mt-6 ${CARD}`} aria-label={t("pods.title")}>
      <h3 className={SECTION_TITLE}>{t("pods.title")}</h3>
      <p className={`mt-1 ${BODY}`}>{t("pods.subtitle")}</p>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-[var(--eh-error)]">
          {error}
        </p>
      ) : null}
      {notice ? <p className="mt-2 text-sm text-[var(--eh-ink-2)]">{notice}</p> : null}

      {hasSession && pods.length > 0 ? (
        <div className="mt-4 space-y-4">
          {pods.length > 1 ? (
            <label className="grid gap-1">
              <span className={LABEL}>{t("pods.select")}</span>
              <select
                className={INPUT}
                value={activePodId}
                onChange={(event) => setActivePodId(event.target.value)}
              >
                {pods.map((pod) => (
                  <option key={pod.id} value={pod.id}>
                    {pod.name} ({pod.members_count}/{pod.max_members})
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {board ? (
            <div className={SUBTLE_CARD}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <p className="text-base font-medium">{board.pod.name}</p>
                  <p className="text-xs text-[var(--eh-ink-2)]">
                    {board.pod.goal_label} ·{" "}
                    {t("pods.membersCount", {
                      count: board.pod.members_count,
                      max: board.pod.max_members,
                    })}
                    {board.pod.target_race_date
                      ? ` · ${t("pods.raceDate", { date: board.pod.target_race_date })}`
                      : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-[var(--eh-ink-2)]">
                    {t("pods.inviteCode", { code: board.pod.invite_code })}
                  </span>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    onClick={() => void copyInvite(board.pod.invite_code)}
                  >
                    {t("pods.copyInvite")}
                  </button>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    onClick={() => void handleLeave()}
                  >
                    {t("pods.leave")}
                  </button>
                </div>
              </div>

              <ul className="mt-4 divide-y divide-[var(--eh-border)]">
                {board.members.map((member) => (
                  <li
                    key={member.member_id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div>
                      <p className="text-sm font-medium">{member.display_name}</p>
                      <p className="text-xs text-[var(--eh-ink-3)]">
                        {member.adherence_7d_pct !== null
                          ? t("pods.adherence7d", { value: member.adherence_7d_pct })
                          : t("pods.adherenceNoPlan")}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex items-center gap-1" aria-label="7d">
                        {member.week_days.map((day) => (
                          <span
                            key={day.date}
                            title={`${day.date}: ${t(`pods.status.${day.status}`)}`}
                            className={`inline-block h-2.5 w-2.5 rounded-full ${DOT_STYLE[day.status]}`}
                          />
                        ))}
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-1 text-xs font-medium ${STATUS_STYLE[member.today_status]}`}
                      >
                        {t(`pods.status.${member.today_status}`)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="mt-4 border-t border-[var(--eh-border)] pt-3">
                <p className="text-[11px] uppercase tracking-[0.12em] text-[var(--eh-ink-3)]">
                  {t("pods.notesTitle")} · {board.date}
                </p>
                {board.notes.length === 0 ? (
                  <p className={`mt-1 ${MUTED}`}>{t("pods.notesEmpty")}</p>
                ) : (
                  <ul className="mt-2 space-y-1.5 text-xs">
                    {board.notes.map((note) => (
                      <li key={note.id}>
                        <span className="font-semibold text-[var(--eh-ink)]">{note.display_name}:</span>{" "}
                        <span className="text-[var(--eh-ink-2)]">{note.body}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => void handleAddNote(e)}>
                  <input
                    className={`min-w-0 flex-1 ${INPUT}`}
                    placeholder={t("pods.notePlaceholder")}
                    maxLength={280}
                    value={noteBody}
                    onChange={(event) => setNoteBody(event.target.value)}
                  />
                  <button type="submit" className={PRIMARY_BUTTON}>
                    {t("pods.noteSubmit")}
                  </button>
                </form>
              </div>
            </div>
          ) : null}
        </div>
      ) : hasSession ? (
        <p className={`mt-3 ${MUTED}`}>{t("pods.empty")}</p>
      ) : null}

      {hasSession ? (
        <details className="mt-4 journal-fold" open={pods.length === 0 || Boolean(joinForm.invite_code)}>
          <summary className="cursor-pointer">
            {t("pods.createToggle")}
          </summary>
          <div className="mt-3 max-w-xl">
            <div className="community-tabs">
              <button type="button" aria-pressed={!creating} onClick={() => setCreating(false)}>{t("pods.joinTitle")}</button>
              <button type="button" aria-pressed={creating} onClick={() => setCreating(true)}>{t("pods.createTitle")}</button>
            </div>
            {!creating ? <form className={`space-y-2 ${SUBTLE_CARD}`} onSubmit={(e) => void handleJoin(e)}>
              <label className="grid gap-1">
                <span className={LABEL}>{t("pods.codeField")}</span>
                <input
                  required
                  className={`font-mono uppercase ${INPUT}`}
                  value={joinForm.invite_code}
                  onChange={(e) => setJoinForm({ ...joinForm, invite_code: e.target.value })}
                />
              </label>
              <label className="grid gap-1">
                <span className={LABEL}>{t("pods.displayName")}</span>
                <input
                  required
                  className={INPUT}
                  value={joinForm.display_name}
                  onChange={(e) => setJoinForm({ ...joinForm, display_name: e.target.value })}
                />
              </label>
              <button type="submit" className={PRIMARY_BUTTON}>
                {t("pods.joinSubmit")}
              </button>
            </form> : <form className={`space-y-2 ${SUBTLE_CARD}`} onSubmit={(e) => void handleCreate(e)}>
              <label className="grid gap-1">
                <span className={LABEL}>{t("pods.name")}</span>
                <input
                  required
                  className={INPUT}
                  value={createForm.name}
                  onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                />
              </label>
              <label className="grid gap-1">
                <span className={LABEL}>{t("pods.goalLabel")}</span>
                <input
                  required
                  className={INPUT}
                  value={createForm.goal_label}
                  onChange={(e) => setCreateForm({ ...createForm, goal_label: e.target.value })}
                />
              </label>
              <label className="grid gap-1">
                <span className={LABEL}>{t("pods.displayName")}</span>
                <input
                  required
                  className={INPUT}
                  value={createForm.display_name}
                  onChange={(e) => setCreateForm({ ...createForm, display_name: e.target.value })}
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="grid gap-1">
                  <span className={LABEL}>{t("pods.maxMembers")}</span>
                  <input
                    type="number"
                    min={2}
                    max={6}
                    className={INPUT}
                    value={createForm.max_members}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, max_members: Number(e.target.value) })
                    }
                  />
                </label>
                <label className="grid gap-1">
                  <span className={LABEL}>{t("pods.raceDateField")}</span>
                  <input
                    type="date"
                    className={INPUT}
                    value={createForm.target_race_date}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, target_race_date: e.target.value })
                    }
                  />
                </label>
              </div>
              <label className="grid gap-1">
                <span className={LABEL}>{t("pods.timezone")}</span>
                <input
                  required
                  className={INPUT}
                  value={createForm.timezone}
                  onChange={(e) => setCreateForm({ ...createForm, timezone: e.target.value })}
                />
              </label>
              <button type="submit" className={PRIMARY_BUTTON}>
                {t("pods.createSubmit")}
              </button>
            </form>}
          </div>
        </details>
      ) : null}
    </section>
  );
}
