import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../api";
import { INPUT, SECONDARY_BUTTON } from "../styles";

type Message = { id: string; role: "coach" | "athlete"; body: string; created_at: string };

type FeedbackProps = { path: string; athlete: boolean; readOnly?: boolean };

function Conversation({ path, athlete, readOnly }: FeedbackProps) {
  const { t, i18n } = useTranslation();
  const [messages, setMessages] = useState<Message[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const [draft, setDraft] = useState("");
  const request = useRef({ id: "", body: "" });
  useEffect(() => {
    const abort = new AbortController();
    setLoading(true); setFailed(false);
    void apiRequest<{ messages: Message[] }>(path, { signal: abort.signal })
      .then(result => { if (!abort.signal.aborted) setMessages(result.messages); })
      .catch(() => { if (!abort.signal.aborted) { setMessages([]); setFailed(true); } })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [path, revision]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!body || sending) return;
    if (request.current.body !== body) request.current = { id: crypto.randomUUID(), body };
    setSending(true); setFailed(false);
    try {
      await apiRequest(path, { body: request.current });
      request.current = { id: "", body: "" }; setDraft(""); setRevision(n => n+1);
    } catch { setFailed(true); }
    finally { setSending(false); }
  }
  return <div className="mt-2 grid gap-2">
    {messages.map(m => <div className="border-l-2 border-[var(--eh-border-strong)] pl-2" key={m.created_at+m.id}>
      <small>{t("planner.author_"+m.role)} · {new Date(m.created_at).toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" })}</small>
      <p className="whitespace-pre-wrap break-words">{m.body}</p>
    </div>)}
    {loading && <small role="status">{t("common.loading")}</small>}
    {failed && <p role="alert">{t("common.error")}</p>}
    <form onSubmit={submit}>
      {!readOnly && <label>{t(athlete ? "planner.athleteReply" : "planner.coachReply")}
        <textarea rows={2} className={INPUT} maxLength={2000} disabled={sending} value={draft} onChange={e=>setDraft(e.target.value)} />
      </label>}
      <div className="wk-actions">
        {!readOnly && <button className="wk-primary" disabled={sending || !draft.trim()}>{t("social.feedbackSend")}</button>}
        <button type="button" className={SECONDARY_BUTTON} disabled={loading || sending} onClick={()=>setRevision(n=>n+1)}>{t("planner.refreshDiscussion")}</button>
      </div>
    </form>
  </div>;
}

export function SessionFeedback(props: FeedbackProps) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  return <div className="mt-3">
    <button
      type="button"
      className="journal-link"
      aria-expanded={opened}
      onClick={() => setOpened(open => !open)}
    >
      {t("planner.discussion")}
    </button>
    {opened && <Conversation {...props} />}
  </div>;
}
