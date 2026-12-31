import { useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../../api";
import { journalDate } from "../../format";
import { BODY, CARD, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import { field, line, type Controls, type Account, type Run } from "./shared";

type Code = { user_code: string; expires_in: number };

export function Connection({ status, run, revoked }: Controls & { revoked: boolean }) {
  const { t } = useTranslation();
  const [label, setLabel] = useState("");
  const [code, setCode] = useState<Code>();
  const [manual, setManual] = useState(false);
  if (!status.server) return <p className={BODY}>{t("community.disabled")}</p>;
  const hubLink = <a className="journal-link" href={status.server + "/community"} target="_blank" rel="noreferrer">
    {t("community.openHub", { server: status.server })} ↗
  </a>;
  const warning = (revoked || manual) && <div className={BODY} role="status">
    <p>{t("community.manualWithdrawal")}</p>{hubLink}
  </div>;
  if (status.connected) return (
    <>
      {warning}
      <details className="journal-fold">
        <summary>{t("community.connection")}</summary>
        <p className={BODY}>{t("community.disconnectHint")}</p>
        <button className={SECONDARY_BUTTON + " mt-3"} onClick={() => run(async () => {
          const result = await apiRequest<{ manual_withdrawal?: boolean }>("/community/connection", { method: "DELETE" });
          setManual(!!result.manual_withdrawal);
          setCode(undefined);
        }, "community.disconnected")}>{t("community.disconnect")}</button>
      </details>
    </>
  );
  return (
    <section className={CARD + " grid gap-4"}>
      {warning}
      <h3>{t("community.connect")}</h3>
      <p className={BODY}>{t("community.connectHint", { server: status.server })}</p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={e => {
        e.preventDefault();
        void run(async () => {
          const next = await apiRequest<Code>("/community/connect", { body: { label: label.trim() } });
          setCode(next);
          setManual(false);
        });
      }}>
        <label className={field}>{t("community.device")}
          <input className={INPUT} required maxLength={64} value={label} onChange={e => setLabel(e.target.value)} />
        </label>
        <button disabled={!label.trim()} className={code ? SECONDARY_BUTTON : PRIMARY_BUTTON}>
          {t(status.pending ? "community.newCode" : "community.requestCode")}
        </button>
      </form>
      {(code || status.pending) && <div className="grid justify-items-start gap-2">
        {code && <>
          <strong className="select-all text-2xl tracking-widest" role="status">{code.user_code}</strong>
          <p className={BODY}>{t("community.valid", { minutes: Math.ceil(code.expires_in / 60) })}</p>
        </>}
        {hubLink}
        <p className={BODY}>{t("community.confirmHint")}</p>
        <button className={PRIMARY_BUTTON} onClick={() => run(
          () => apiRequest("/community/claim", { body: {} }), "community.linked",
          { 409: "community.pending", 410: "community.expired" },
        )}>{t("community.claim")}</button>
      </div>}
    </section>
  );
}

export function ProfileForm({ account, run }: { account: Account; run: Run }) {
  const { t } = useTranslation();
  const [alias, setAlias] = useState(account.profile?.alias ?? "");
  const [editing, setEditing] = useState(false);
  if (account.profile && !editing) return <button type="button" className="journal-link text-sm"
    onClick={() => setEditing(true)}>{t("community.editAlias")}</button>;
  const edit = <form className="grid justify-items-start gap-3" onSubmit={e => {
    e.preventDefault();
    void run(async () => {
      await apiRequest("/community-hub/profile", { body: { alias: alias.trim() } });
      setEditing(false);
    },
      "community.nameSaved", { 409: "community.taken" });
  }}>
    <p className={BODY}>{t("community.aliasHint")}</p>
    <label className={field}>{t("community.alias")}
      <input className={INPUT} required minLength={2} maxLength={32} pattern="[^@]+"
        placeholder={t("community.example")} value={alias} onChange={e => setAlias(e.target.value)} />
    </label>
    <button className={PRIMARY_BUTTON} disabled={alias.trim().length < 2}>
      {t(account.profile ? "common.save" : "community.createProfile")}
    </button>
    {account.profile && <button type="button" className="journal-link" onClick={() => {
      setAlias(account.profile?.alias ?? "");
      setEditing(false);
    }}>{t("common.cancel")}</button>}
  </form>;
  if (!account.profile) return <section className={CARD}>
    <h3 className="mb-2">{t("community.createProfile")}</h3>{edit}
  </section>;
  return edit;
}

export function Devices({ account, run }: { account: Account; run: Run }) {
  const { t, i18n } = useTranslation();
  const [code, setCode] = useState("");
  return (
    <details className="journal-fold">
      <summary>{t("community.devices")}</summary>
      <form className="grid gap-3 pb-4" onSubmit={e => {
        e.preventDefault();
        void run(async () => {
          await apiRequest("/community-hub/approve", { body: { user_code: code } });
          setCode("");
        }, "community.approved", { 404: "community.invalidCode", 410: "community.invalidCode" });
      }}>
        <p className={BODY}>{t("community.approveHint")}</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className={field}>{t("community.code")}
            <input className={INPUT} autoComplete="off" value={code} required pattern="[A-Z0-9]{10}" maxLength={10}
              onChange={e => setCode(e.target.value.trim().toUpperCase())} />
          </label>
          <button className={PRIMARY_BUTTON} disabled={!/^[A-Z0-9]{10}$/.test(code)}>{t("community.approve")}</button>
        </div>
      </form>
      {account.devices.map(device => <div className={line} key={device.id}>
        <div><strong>{device.label}</strong> · {journalDate(device.created_at, i18n.language)}</div>
        <button className={SECONDARY_BUTTON} onClick={() => run(
          () => apiRequest("/community-hub/devices/" + encodeURIComponent(device.id), { method: "DELETE" }),
          "community.revokedDevice",
        )}>{t("community.revoke")}</button>
      </div>)}

    </details>
  );
}
