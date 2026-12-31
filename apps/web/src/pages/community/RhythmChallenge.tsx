import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest, type ChallengeEntry } from "../../api";
import {
  challengeInviteLink,
  daysWord,
  formatChallengeDates,
  isPilotShape,
  levelDays,
  levelName,
  levelThreshold,
  rhythmBadgeUrl,
} from "../../rhythm";
import { renderRhythmPoster, type RhythmPosterData } from "../../rhythmArt";
import { BODY, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import { phase, type Goal } from "./goals";
import { caption, row } from "./shared";

type Translate = (key: string, options?: Record<string, unknown>) => string;
type Update = (action: string, body: object) => Promise<void>;

type InvitePreview = {
  locale: string;
  in_app: {
    kicker: string;
    title: string;
    dates: { label: string };
    headline: string;
    rule: string;
    levels: { days: number; name: string; threshold: string; reward: string }[];
    cta: { label: string; url: string };
    privacy: string;
    footer: string;
  };
  email: { subject: string; html: string; text: string };
  telegram: { text: string; parse_mode: string; disable_web_page_preview: boolean };
};

function posterData(
  item: Goal, t: Translate, language: string, link: { url: string; local: boolean },
): RhythmPosterData {
  const dates = formatChallengeDates(item.starts_on, item.ends_on, language);
  const levels = levelDays(item).map(day => ({
    days: day,
    name: levelName(t, day),
    threshold: levelThreshold(t, day, language),
    reward: t("rhythm.reward", { name: levelName(t, day) }),
  }));
  return {
    locale: language,
    kicker: t("rhythm.kicker"),
    title: isPilotShape(item) ? t("rhythm.title") : item.name,
    dates,
    headline: t("rhythm.headline"),
    rule: t("rhythm.rule"),
    levels,
    cta: t("rhythm.joinCta"),
    url: link.url,
    localLabel: link.local ? t("rhythm.localLink") : "",
    privacy: t("rhythm.privacy"),
    footer: t("rhythm.footer", { dates }),
  };
}

function canSend(file: File) {
  try {
    return !!navigator.share && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

function RhythmPosterButton({ item, link }: { item: Goal; link: { url: string; local: boolean } }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [output, setOutput] = useState<{ url: string; file: File }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const language = i18n.language.startsWith("en") ? "en" : "ru";
  const data = posterData(item, t, language, link);
  const key = JSON.stringify([language, data.title, data.dates, data.levels, data.url]);

  useEffect(() => {
    if (!open) return;
    const modal = dialog.current;
    if (!modal) return;
    if (modal.showModal) modal.showModal();
    else modal.open = true;
    return () => modal.close?.();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let url: string | undefined;
    setOutput(undefined);
    setError("");
    void renderRhythmPoster(data).then(blob => {
      if (cancelled) return;
      const file = new File([blob], "endurance-hunters-ritm.png", { type: "image/png" });
      url = URL.createObjectURL(file);
      setOutput({ url, file });
    }).catch(() => {
      if (!cancelled) setError("rhythm.posterError");
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
    // Poster data is represented by the stable key below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key]);

  async function share(file: File) {
    setBusy(true);
    setError("");
    try {
      await navigator.share({ files: [file] });
    } catch (caught) {
      if (!(caught instanceof DOMException && caught.name === "AbortError")) {
        setError("rhythm.shareError");
      }
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className={SECONDARY_BUTTON + " rhythm-poster-open"} onClick={() => setOpen(true)}>
      {t("rhythm.sharePoster")}
    </button>
    {open && <dialog ref={dialog} aria-label={t("rhythm.sharePoster")} onCancel={() => setOpen(false)}
      className="m-auto max-h-[94dvh] w-[min(94vw,30rem)] overflow-auto rounded-2xl bg-[var(--eh-bg)] p-4 text-left text-[var(--eh-ink)] backdrop:bg-black/65">
      <div className={row}>
        <strong>{t("rhythm.sharePoster")}</strong>
        <button type="button" className="h-10 w-10 shrink-0 text-2xl" aria-label={t("common.close")}
          onClick={() => setOpen(false)}>×</button>
      </div>
      <div className="my-3 grid min-h-48 place-items-center">
        {output ? <img className="rhythm-poster-preview" alt={t("rhythm.posterAlt")} src={output.url} /> :
          !error && <p role="status">{t("common.loading")}</p>}
      </div>
      <p className={MUTED}>{t("rhythm.posterPrivacy")}</p>
      {error && <p role="alert" className="my-2 text-sm text-[var(--eh-error)]">{t(error)}</p>}
      {output && <div className="mt-3 flex flex-wrap gap-2">
        {canSend(output.file) && <button type="button" disabled={busy} className={PRIMARY_BUTTON}
          onClick={() => void share(output.file)}>{t("rhythm.share")}</button>}
        <a href={output.url} download={output.file.name} className={SECONDARY_BUTTON}>{t("rhythm.downloadPoster")}</a>
      </div>}
    </dialog>}
  </>;
}

function RhythmInvitePreview({ item, link }: { item: Goal; link: { url: string; local: boolean } }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState<"in_app" | "email" | "telegram">("in_app");
  const [preview, setPreview] = useState<InvitePreview>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const language = i18n.language.startsWith("en") ? "en" : "ru";

  function load() {
    setLoading(true);
    setFailed(false);
    const query = new URLSearchParams({ locale: language, url: link.url });
    apiRequest<InvitePreview>(`/challenges/${encodeURIComponent(item.id)}/invite-preview?` + query)
      .then(result => {
        if (!result?.in_app?.levels?.length || !result.email?.html || !result.telegram?.text) throw new Error();
        setPreview(result);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !preview) load();
  }

  return <section className="rhythm-invite">
    <button type="button" className="journal-link min-h-10 text-sm" aria-expanded={open} onClick={toggle}>
      {t("rhythm.invitePreview")} {open ? "−" : "+"}
    </button>
    {open && <div className="mt-2 grid gap-2">
      <p className={MUTED}>{t("rhythm.previewNote")}</p>
      {link.local && <p className={MUTED}>{t("rhythm.localLink")}</p>}
      <div className="goal-tabs" role="group" aria-label={t("rhythm.invitePreview")}>
        {(["in_app", "email", "telegram"] as const).map(key => <button type="button" key={key}
          aria-pressed={channel === key} onClick={() => setChannel(key)}>{t("rhythm.channel." + key)}</button>)}
        <button type="button" className="journal-link ml-auto text-xs" onClick={load}>{t("goals.refresh")}</button>
      </div>
      {loading && <p role="status">{t("common.loading")}</p>}
      {failed && <p role="alert" className="text-sm text-[var(--eh-error)]">{t("goals.actionError")}</p>}
      {preview && channel === "in_app" && <article className="rhythm-invite-card">
        <p className={caption}>{preview.in_app.kicker}</p>
        <h4 className="rhythm-invite-title">{preview.in_app.title}</h4>
        <p className={MUTED}>{preview.in_app.dates.label}</p>
        <p className="text-sm font-semibold">{preview.in_app.headline}</p>
        <p className={BODY}>{preview.in_app.rule}</p>
        <ol className="rhythm-levels rhythm-levels-compact">
          {preview.in_app.levels.map(level => <li key={level.days} className="rhythm-level">
            <img src={rhythmBadgeUrl(level.days)} alt="" width={40} height={40} />
            <div>
              <strong>{level.name}</strong>
              <span className={caption}>{level.threshold} · {level.reward}</span>
            </div>
          </li>)}
        </ol>
        <a className="journal-link text-sm" href={preview.in_app.cta.url}>{preview.in_app.cta.label} →</a>
        <p className={MUTED}>{preview.in_app.privacy}</p>
      </article>}
      {preview && channel === "email" && <div className="grid gap-2">
        <p className={caption}>{preview.email.subject}</p>
        <iframe className="rhythm-invite-frame" title={preview.email.subject} sandbox="" srcDoc={preview.email.html} />
        <details className="journal-fold">
          <summary>{t("rhythm.channel.email_text")}</summary>
          <pre className="rhythm-invite-text">{preview.email.text}</pre>
        </details>
      </div>}
      {preview && channel === "telegram" && <div className="rhythm-invite-card">
        <p className="rhythm-telegram" dangerouslySetInnerHTML={{ __html: preview.telegram.text.replace(/\n/g, "<br />") }} />
      </div>}
    </div>}
  </section>;
}

export function RhythmHero({
  item, entry, management, update, consent, busy,
}: {
  item: Goal;
  entry: ChallengeEntry | null;
  management: ReactNode;
  update: Update;
  consent: boolean;
  busy: boolean;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language.startsWith("en") ? "en" : "ru";
  const days = levelDays(item);
  const pilot = isPilotShape(item);
  const state = phase(item);
  const done = Math.max(0, Math.round(item.progress_value ?? 0));
  const target = item.target_value;
  const percent = Math.min(100, Math.round(100 * done / Math.max(1, target)));
  const next = days.find(day => day > done);
  const title = pilot ? t("rhythm.title") : item.name;
  const dates = formatChallengeDates(item.starts_on, item.ends_on, language);
  const awarded = new Set(entry?.awards ?? []);
  const completed = state === "past" && done >= target;
  const link = challengeInviteLink(item);

  return <header className="rhythm-hero">
    <div className={row}>
      <p className={caption}>{t("rhythm.kicker")}</p>
      {management}
    </div>
    <h2 className="rhythm-title">{title}</h2>
    <p className="rhythm-dates">{dates} · {item.timezone}</p>
    <p className="rhythm-headline">{t("rhythm.headline")}</p>
    <p className={BODY}>{t("rhythm.rule")}</p>
    <ol className="rhythm-levels" aria-label={t("rhythm.levels")}>
      {days.map(day => {
        const earned = awarded.has(day) || Boolean(item.levels?.find(level => level.days === day)?.awarded);
        const locked = item.joined && !earned;
        return <li key={day} className={"rhythm-level " + (earned ? "is-earned" : locked ? "is-locked" : "")}>
          <img src={rhythmBadgeUrl(day, !locked)} alt="" width={56} height={56} />
          <div>
            <strong>{levelName(t, day)}</strong>
            <span className="rhythm-level-threshold">{levelThreshold(t, day, language)}</span>
            <span className={caption}>{t("rhythm.reward", { name: levelName(t, day) })}</span>
          </div>
        </li>;
      })}
    </ol>
    {!item.joined && state !== "past" && <button type="button" className={PRIMARY_BUTTON + " rhythm-cta"}
      disabled={busy} onClick={() => void update("join", { sponsor_consent: consent })}>
      {t("rhythm.joinCta")}
    </button>}
    {item.joined && <section className="rhythm-mine" aria-label={t("rhythm.progressLabel")}>
      <div className={row}>
        <strong>{t("rhythm.progress", { done, target })}</strong>
        {state === "active" && <span className={caption}>{item.today_value === 1 ? t("rhythm.todayDone") : t("rhythm.todayOpen")}</span>}
      </div>
      <div className="rhythm-bar" role="progressbar" aria-label={t("rhythm.progressLabel")}
        aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(done, target)}>
        <span style={{ width: percent + "%" }} />
      </div>
      <p className={BODY}>
        {state === "past" ? (completed ? t("rhythm.finished") : t("rhythm.ended")) :
          next ? t("rhythm.nextLevel", {
            days: Math.max(1, next - done),
            word: t("rhythm.dayWord." + daysWord(Math.max(1, next - done), language)),
            name: levelName(t, next),
          }) : t("rhythm.allDone")}
      </p>
      <p className={MUTED}>{t("rhythm.restNote")}</p>
    </section>}
    <div className="rhythm-tools">
      <RhythmPosterButton item={item} link={link} />
      {item.joined && item.scope !== "personal" && <span className={caption}>{t("rhythm.tableHint")}</span>}
    </div>
    {link.local && <p className={MUTED}>{t("rhythm.localLink")}</p>}
    {item.joined && item.scope !== "personal" && <p className={MUTED}>{t("rhythm.manualNote")}</p>}
    <RhythmInvitePreview item={item} link={link} />
    <p className={MUTED}>{t("rhythm.privacy")}</p>
  </header>;
}
