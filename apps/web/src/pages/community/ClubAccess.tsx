import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../../api";
import { BODY, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import { clubLabel, ConfirmAction, field, line, row, type Run } from "./shared";
import type { Club } from "./Groups";

const modes = ["open", "approval", "invite"] as const;
export type ClubMode = typeof modes[number];
type Ticket = { code: string; expires_at: string };
type Preview = { id: string; name: string };
const badInvite = { 404: "groups.invalidCode", 422: "groups.invalidCode", 409: "groups.already" };

export function ClubActions({ run, reset }: { run: Run; reset: () => void }) {
  const { t } = useTranslation();
  const [action, setAction] = useState<"create" | "accept">();
  const [access, setAccess] = useState<ClubMode>("open");
  const [code, setCode] = useState("");
  const [preview, setPreview] = useState<Preview>();
  function close() {
    setCode("");
    setPreview(undefined);
    setAction(undefined);
    reset();
  }
  return <div className="grid gap-3">
    <div className="flex flex-wrap gap-2">
      <button className={PRIMARY_BUTTON} aria-expanded={action === "create"}
        onClick={() => setAction(action === "create" ? undefined : "create")}>{t("groups.new")}</button>
      <button className={SECONDARY_BUTTON} aria-expanded={action === "accept"}
        onClick={() => setAction(action === "accept" ? undefined : "accept")}>{t("groups.enter")}</button>
    </div>
    {action === "create" && <form className="community-create" onSubmit={e => {
      e.preventDefault();
      const name = String(new FormData(e.currentTarget).get("name")).trim();
      if (!name) return;
      void run(async () => {
        await apiRequest("/community/groups", { body: access === "open" ? { name } : { name, access } });
        close();
      }, { key: "groups.created", name }, { 409: "groups.duplicate" });
    }}>
      <label className={field}>{t("community.club")}<input className={INPUT} name="name" placeholder={t("groups.example")} maxLength={64} required pattern=".*\S.*" /></label>
      <fieldset className="min-w-0">
        <legend className="mb-2 font-semibold">{t("groups.access")}</legend>
        {modes.map(mode => <label key={mode} className="club-choice">
          <input name="access" type="radio" value={mode} checked={access === mode} onChange={() => setAccess(mode)}
            aria-label={t("groups." + mode)} aria-describedby={"club-" + mode} />
          <span><strong>{t("groups." + mode)}</strong><span id={"club-" + mode}>{t("groups." + mode + "Hint")}</span></span>
        </label>)}
      </fieldset>
      <p className={BODY}>{t("groups.newHint")}</p>
      <button className={PRIMARY_BUTTON + " justify-self-start"}>{t(access === "open" ? "groups.publish" : "groups.closed")}</button>
    </form>}
    {action === "accept" && <form className="community-create" onSubmit={e => {
      e.preventDefault();
      if (preview) return;
      void run(async () => {
        setPreview(await apiRequest<Preview>("/community/groups/invitations/preview", { body: { code } }));
      }, undefined, badInvite);
    }}>
      <label className={field}>{t("groups.code")}
        <input className={INPUT} autoComplete="off" autoCapitalize="none" spellCheck={false} required
          value={code} onChange={e => { setPreview(undefined); setCode(e.target.value.trim()); }} />
      </label>
      {preview ? <div className={row}>
        <div><strong>{clubLabel(preview.name, preview.id, "invite")}</strong><p className={BODY}>{t("groups.confirmEntry")}</p></div>
        <button type="button" className={PRIMARY_BUTTON} onClick={() => run(async () => {
          setPreview(undefined);
          await apiRequest("/community/groups/" + encodeURIComponent(preview.id) + "/accept", { body: { code } });
          close();
        }, "groups.joined", badInvite)}>{t("groups.join")}</button>
      </div> : <button className={SECONDARY_BUTTON + " justify-self-start"}>{t("groups.preview")}</button>}
    </form>}
  </div>;
}

function OneTimeInvite({ path, run, expiry }: { path: string; run: Run; expiry?: string | null }) {
  const { t } = useTranslation();
  const [ticket, setTicket] = useState<Ticket>();
  const [copy, setCopy] = useState("");
  useEffect(() => {
    setTicket(current => current?.expires_at === expiry ? current : undefined);
    setCopy("");
  }, [expiry]);
  const code = ticket?.expires_at === expiry ? ticket?.code : undefined;
  const issue = () => run(async () => {
    setTicket(undefined);
    setTicket(await apiRequest<Ticket>(path + "/invite", { body: {} }));
  });
  return <div className="grid gap-2">
    <p className={BODY}>{t("groups.ticketHint")}</p>
    {code && <div className={row}>
      <input className={INPUT + " flex-1 min-w-0"} aria-label={t("groups.code")} readOnly value={code} onFocus={e => e.target.select()} />
      <button className={SECONDARY_BUTTON} onClick={async () => {
        try {
          await navigator.clipboard.writeText(code);
          setCopy("groups.copied");
        } catch { setCopy("groups.copyManually"); }
      }}>{t("groups.copy")}</button>
      {copy && <span role="status">{t(copy)}</span>}
    </div>}
    {expiry ? <div className={row}>
      <ConfirmAction label={t("groups.rotate")} hint={t("groups.rotateHint")} confirm={t("groups.issue")} onConfirm={issue} />
      <button className={SECONDARY_BUTTON} onClick={() => run(async () => {
        await apiRequest(path + "/revoke", { body: {} });
        setTicket(undefined);
      }, "groups.revoked")}>{t("groups.revoke")}</button>
    </div> : <button className={SECONDARY_BUTTON + " justify-self-start"} onClick={issue}>{t("groups.issue")}</button>}
  </div>;
}

export function Moderation({ club, path, run }: { club: Club; path: string; run: Run }) {
  const { t } = useTranslation();
  const send = (suffix: string, success: string) => run(() =>
    apiRequest(path + suffix, { body: {} }), "groups." + success, { 404: "groups.changed" });
  return <>
    {club.access === "invite" && <OneTimeInvite path={path} run={run} expiry={club.invite_expires_at} />}
    {club.access === "approval" && <div>
      <h4>{t("groups.requests")} · {club.requests?.length ?? 0}</h4>
      {club.requests?.map(r => <div key={r.id} className={line}>
        <strong>{r.alias}</strong>
        <div className="flex flex-wrap gap-2">
          {["approve", "reject"].map(action => <button key={action} className={action === "approve" ? PRIMARY_BUTTON : SECONDARY_BUTTON}
            onClick={() => send("/requests/" + encodeURIComponent(r.id) + "/" + action, action === "approve" ? "approved" : "rejected")}>{t("groups." + action)}</button>)}
        </div>
      </div>)}
    </div>}
    {!!club.members?.length && <details>
      <summary className="journal-link cursor-pointer">{t("groups.roster")}</summary>
      {club.members.map(m => <div className={line} key={m.id}>
        <span>{m.alias}</span>
        <ConfirmAction label={t("groups.remove")} hint={t("groups.removeHint", { name: m.alias })}
          confirm={t("groups.confirmRemoval")} onConfirm={() => send("/members/" + encodeURIComponent(m.id) + "/remove", "removed")} />
      </div>)}
    </details>}
  </>;
}
