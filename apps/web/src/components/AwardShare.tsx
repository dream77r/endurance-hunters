import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BODY, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import { paintPoster, patchUrl, type Format, type Scene } from "./awardArt";
import { drawYear, type YearPoster } from "./yearArt";

const artwork: Record<string, Scene> = {
  visits5: "crew", visits10: "crew", visits25: "crew", visits50: "crew",
  first_5k: "run", century_ride: "ride", swim_1k: "swim", group_training: "crew",
  marathon_finisher: "run", first_century_ride: "ride", green_week_90pct: "week", challenge_finisher: "finish",
};

type Award = { date?: string; level?: number; localOnly?: boolean; year?: YearPoster; title: string; scene: Scene; headline: string; caption: string };

export function AwardTile({ code, earned, title, detail, status, date, rarity, shareable = true }: {
  code: string; earned: boolean; title: string; detail: string; status: string; date?: string; rarity?: number; shareable?: boolean;
}) {
  const { t } = useTranslation();
  const scene = artwork[code] ?? "finish";
  return <li className={"flex flex-col items-center gap-2 rounded-2xl border p-3 text-center " +
    (earned ? "border-[var(--eh-blush-border)] bg-[var(--eh-blush)]" : "border-transparent bg-[var(--eh-subtle)]")}>
    <img className={"w-28 max-w-full " + (earned ? "drop-shadow-md" : "opacity-40 grayscale")}
      alt="" width="112" height="112" src={patchUrl(scene)} />
    <span className="text-xs text-[var(--eh-ink-2)]">{status}</span>
    <strong className="text-sm">{title}</strong>
    {date && <span className="text-xs">{date}</span>}
    {rarity != null && <Rarity percent={rarity} />}
    <p className="grow text-xs text-[var(--eh-ink-2)]">{detail}</p>
    {earned && shareable && <AwardShare date={date} title={title} scene={scene}
      headline={t("award." + code, { defaultValue: t("award.challenge_finisher") })}
      caption={t("award." + code + "Caption", { defaultValue: title })} />}
  </li>;
}

export function AwardShare(award: Award) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  const action = t(award.localOnly ? "year.save" : "shareCard.share");
  return <>
    <button type="button" aria-label={action + " · " + award.title}
      className="journal-link inline-flex min-h-10 max-w-full items-center justify-center gap-1 text-xs"
      onClick={() => setOpen(true)}>
      {!award.localOnly && <svg viewBox="0 0 24 24" className="hidden w-4 shrink-0 min-[380px]:block" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="6" cy="12" r="3"/><circle cx="18" cy="5" r="3"/><circle cx="18" cy="19" r="3"/>
        <path d="m8.5 10.5 7-4m-7 7 7 4"/>
      </svg>}{action}
    </button>
    {open && <Preview {...award} close={() => setOpen(false)} />}
  </>;
}

function canSend(file: File) {
  try {
    return !!navigator.share && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

async function renderYear(data: YearPoster, format: Format, signature: string) {
  await document.fonts?.ready;
  const canvas = document.createElement("canvas");
  await drawYear(canvas, data, format, signature);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(), "image/png"));
}

function Preview({ title, date, level, localOnly, year, scene, headline, caption, close }: Award & { close: () => void }) {
  const { t } = useTranslation();
  const modal = useRef<HTMLDialogElement>(null);
  const [format, setFormat] = useState<Format>("4x5");
  const [signature, setSignature] = useState("");
  const [output, setOutput] = useState<{ key: string; url: string; file: File }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify([format, scene, headline, caption, signature, year, level, date]);
  const png = output?.key === key ? output : undefined;
  useEffect(() => {
    const dialog = modal.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);
  useEffect(() => {
    // Encode before the click. Mobile browsers require share() directly in the tap handler.
    let cancelled = false;
    let url: string | undefined;
    setOutput(undefined);
    setError("");
    const timer = window.setTimeout(async () => {
      try {
        const blob = year
          ? await renderYear(year, format, signature.trim())
          : await paintPoster({ date, level, scene, headline, caption, signature: signature.trim() }, format);
        if (cancelled) return;
        const file = new File([blob], "endurance-hunters-" + format + ".png", { type: "image/png" });
        url = URL.createObjectURL(file);
        setOutput({ file, url, key });
      } catch {
        if (!cancelled) setError("shareCard.exportError");
      }
    }, signature ? 160 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [format, scene, headline, caption, signature, key, year, level, date]);

  async function send(file: File) {
    setBusy(true);
    setError("");
    try {
      await navigator.share({ files: [file] });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError("award.sendError");
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={modal} aria-label={title} onCancel={close}
    className="m-auto max-h-[94dvh] w-[min(94vw,28rem)] overflow-auto rounded-2xl bg-[var(--eh-bg)] p-4 text-left text-[var(--eh-ink)] backdrop:bg-black/65">
    <div className="flex items-center justify-between gap-2">
      <strong>{title}</strong>
      <button type="button" className="h-10 w-10 shrink-0 text-2xl" aria-label={t("common.close")} onClick={close}>×</button>
    </div>
    <div className="my-3 grid grid-cols-2 gap-2">
      {(["4x5", "9x16"] as const).map(f => <button key={f} type="button" aria-pressed={format === f}
        className={format === f ? PRIMARY_BUTTON : SECONDARY_BUTTON} onClick={() => setFormat(f)}>
        {t(f === "4x5" ? "award.post" : "award.story")}
      </button>)}
    </div>
    <div className="mx-auto grid h-[min(47dvh,460px)] place-items-center">
      {png ? <img alt={headline + " · " + caption + " " + signature} className="max-h-[min(47dvh,460px)] max-w-full rounded-xl"
        src={png.url} /> : !error && <p role="status">{t("common.loading")}</p>}
    </div>
    <label className="mt-3 block text-xs">{t("award.signature")}
      <input className={INPUT + " mt-1"} maxLength={32} value={signature} onChange={e => setSignature(e.target.value)} />
    </label>
    <p className={BODY + " my-3"}>{t(localOnly ? "year.local" : "award.privacy")}</p>
    {error && <p role="alert" className="mb-2 text-sm text-[var(--eh-error)]">{t(error)}</p>}
    {png && <div className="flex flex-wrap justify-center gap-2">
      {!localOnly && canSend(png.file) && <button type="button" disabled={busy} className={PRIMARY_BUTTON}
        onClick={() => void send(png.file)}>{t("shareCard.share")}</button>}
      <a href={png.url} download={png.file.name} className={!localOnly && canSend(png.file) ? SECONDARY_BUTTON : PRIMARY_BUTTON}>
        {t("shareCard.download")}
      </a>
    </div>}
  </dialog>;
}

export function Rarity({ percent }: { percent: number }) {
  const { t, i18n } = useTranslation();
  const level = percent < 1 ? 4 : percent < 5 ? 3 : percent < 10 ? 2 : percent < 25 ? 1 : 0;
  const color = ["#269e73", "#3788d3", "#915de0", "#e48621", "#0eacbd"][level];
  return <span className="inline-flex items-center gap-1 text-xs">
    <span className="size-2 rounded-full" style={{ backgroundColor: color }}/>
    {t("medal.rank" + level)} · {percent.toLocaleString(i18n.language)}%
  </span>;
}
