import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BODY, CARD, INPUT, LABEL, PAGE, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import { widgetHeight, widgetDocument, widgetKinds, widgetSnippet, type WidgetKind } from "../tools/widgets";

export function WidgetsPage() {
  const { t, i18n } = useTranslation();
  const [kind, setKind] = useState<WidgetKind>("pace");
  const [credit, setCredit] = useState(false);
  const [message, setMessage] = useState("");
  const source = useRef<HTMLTextAreaElement>(null);
  const lang = i18n.resolvedLanguage === "en" ? "en" : "ru";
  const html = widgetDocument(kind, lang);
  const snippet = widgetSnippet(kind, lang, credit);
  async function copy() {
    try {
      await navigator.clipboard.writeText(snippet);
      setMessage("copied");
    } catch {
      source.current?.select();
      setMessage("manual");
    }
  }
  return <main className={PAGE + " space-y-5"}>
    <header className="max-w-3xl space-y-2">
      <h1 className="text-2xl font-bold">{t("widgets.heading")}</h1>
      <p className={BODY}>{t("widgets.intro")}</p>
    </header>
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="min-w-0 space-y-4">
        <label className={LABEL + " grid gap-2"}>{t("widgets.kind")}
          <select className={INPUT} value={kind} onChange={e => { setKind(e.target.value as WidgetKind); setMessage(""); }}>
            {widgetKinds.map(id => <option key={id} value={id}>{t("widgets." + id)}</option>)}
          </select>
        </label>
        <h3 className="font-bold">{t("widgets.preview")}</h3>
        <iframe className="w-full rounded-2xl" title={t("widgets." + kind)} sandbox="allow-scripts"
          referrerPolicy="no-referrer" srcDoc={html} height={widgetHeight(kind)} />
      </section>
      <section className={CARD + " min-w-0 space-y-4"}>
        <label className="grid gap-2 font-semibold">{t("widgets.embed")}
          <textarea className={INPUT + " min-w-0 font-mono text-xs font-normal"} ref={source} rows={5} readOnly
            value={snippet} onFocus={e => e.target.select()} />
        </label>
        <label className={BODY + " flex items-start gap-3"}>
          <input className="mt-1" type="checkbox" checked={credit}
            onChange={e => { setCredit(e.target.checked); setMessage(""); }} />{t("widgets.credit")}
        </label>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={copy} className={PRIMARY_BUTTON}>{t("widgets.copy")}</button>
          <a download={kind + "-" + lang + ".html"} href={"data:text/html;charset=utf-8," + encodeURIComponent(html)}
            className={SECONDARY_BUTTON}>{t("widgets.download")}</a>
        </div>
        <p role="status" className={BODY}>{message && t("widgets." + message)}</p>
        <p className={BODY}>{t("widgets.help")}</p>
        <p className={BODY}>{t("widgets.source")}</p>
      </section>
    </div>
  </main>;
}
