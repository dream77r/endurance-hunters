import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { API_PREFIX, apiRequest } from "../api";
import { readSessionToken } from "../authSession";
import { INPUT, MUTED, SECONDARY_BUTTON } from "../styles";

type Discussion = {
  own: boolean; has_photo: boolean; reacted: boolean; reactions: number;
  comments: Array<{ id: string; author: string; text: string; created_at: string }>;
};

export function CardDiscussion({ id }: { id: string }) {
  const { t } = useTranslation();
  const path = "/social/cards/" + id;
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [detail, setDetail] = useState<Discussion | null>(null);
  const [photo, setPhoto] = useState("");
  const [draft, setDraft] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    let url: string | undefined;
    setFailed(false);
    setPhoto("");
    async function load() {
      const state = await apiRequest<Discussion>(path + "/discussion", { signal: abort.signal });
      if (abort.signal.aborted) return;
      setDetail(state);
      if (!state.has_photo) return;
      const token = readSessionToken();
      if (!token) return;
      const image = await fetch(API_PREFIX + path + "/photo", {
        headers: { Authorization: "Bearer " + token }, signal: abort.signal, cache: "no-store",
      });
      if (!image.ok) throw new Error("Photo unavailable");
      const blob = await image.blob();
      if (!abort.signal.aborted) {
        url = URL.createObjectURL(blob);
        setPhoto(url);
      }
    }
    void load().catch(() => {
      if (!abort.signal.aborted) { setFailed(true); setDetail(null); }
    });
    return () => { abort.abort(); if (url) URL.revokeObjectURL(url); };
  }, [open, path, revision]);

  async function save(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try { await action(); setRevision(n => n + 1); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return <div className="mt-2">
    <button type="button" aria-expanded={open} className={SECONDARY_BUTTON}
      onClick={() => { setDetail(null); setOpen(v => !v); }}>{t("social.discussCard")}</button>
    {open && <div className="mt-2 grid gap-2">
      {failed && <p role="alert" className={MUTED}>{t("common.error")}</p>}
      {detail && <>
        {photo && <img src={photo} alt={t("social.cardPhoto")} className="max-h-80 max-w-full rounded-lg" />}
        <button type="button" disabled={busy} aria-pressed={detail.reacted} className={SECONDARY_BUTTON}
          onClick={() => void save(() => apiRequest(path + "/reaction", { method: detail.reacted ? "DELETE" : "PUT" }))}>
          {t(detail.reacted ? "social.unreact" : "social.react")} · {detail.reactions}
        </button>
        <ul className="grid gap-1 text-sm">{detail.comments.map(c => <li key={c.author + c.id}>
          <span className={MUTED}>{c.author}</span> <span className="break-words">{c.text}</span>
        </li>)}</ul>
        <form className="grid gap-1" onSubmit={e => {
          e.preventDefault();
          void save(async () => {
            await apiRequest(path + "/comments", { body: { id: crypto.randomUUID(), text: draft.trim() } });
            setDraft("");
          });
        }}>
          <label>{t("social.cardComment")}<textarea maxLength={500} className={INPUT} value={draft}
            onChange={e => setDraft(e.target.value)} /></label>
          <button disabled={!draft.trim() || busy} className={SECONDARY_BUTTON}>{t("social.sendComment")}</button>
        </form>
        {detail.own && <form className="grid gap-1" onSubmit={e => {
          e.preventDefault();
          if (!file) return;
          const form = new FormData();
          form.append("file", file);
          const element = e.currentTarget;
          void save(async () => {
            await apiRequest(path + "/photo", { method: "PUT", form });
            setFile(null);
            element.reset();
          });
        }}>
          <label>{t("social.cardPhoto")}<input type="file" accept="image/jpeg,image/png"
            className={INPUT + " min-w-0 max-w-full"} onChange={e => setFile(e.target.files?.[0] ?? null)} /></label>
          <button disabled={!file || busy} className={SECONDARY_BUTTON}>{t("social.savePhoto")}</button>
        </form>}
      </>}
    </div>}
  </div>;
}
