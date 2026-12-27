import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api";
import { BODY, LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";

export type SegmentDelivery = {
  segment_id: string; fingerprint: string; name: string | null; status: "queued" | "withdrawing" | "sent";
};
// Hidden clubs can have the same display name. Identify the same audience
// consistently in invitations, the directory, selectors and confirmations.
export function clubLabel(name: string, id?: string, mode?: string) {
  return mode === "invite" && id ? name + " · #" + id.slice(0, 8) : name;
}

export type Profile = { id: string; alias: string };
export type Account = { profile: Profile | null; devices: { id: string; label: string; created_at: string }[] };
export type Delivery = {
  challenge_id: string; fingerprint: string; status: "queued" | "withdrawing" | "sent";
  start_at: string | null; day: string | null; distance_m: number | null;
  sport: string | null; club: string | null; name: string | null;
};
export type Status = {
  server: string | null; hub: boolean; connected: boolean; pending: boolean;
  queued: number; profile: Profile | null; deliveries?: Delivery[]; segment_deliveries?: SegmentDelivery[];
  stats_withdrawals?: (string | null)[];
};
export type Run = (action?: () => Promise<unknown>, message?: string | { key: string; name: string }, errors?: Record<number, string>) => Promise<void>;

export type Controls = { run: Run; status: Status };
export type BoardControls = Controls & { fail: (error: unknown) => void };

export const row = "flex flex-wrap items-center justify-between gap-3";
export const line = row + " border-t border-[var(--eh-border)] py-2";
export const caption = "text-xs text-[var(--eh-ink-2)]";
export const field = LABEL + " grid min-w-0 gap-1";

export function errorKey(error: unknown, overrides?: Record<number, string>) {
  if (!(error instanceof ApiError)) return "community.unavailable";
  const defaults: Record<number, string> = {
    403: "community.revoked", 409: "community.conflict", 410: "community.withdrawn",
    422: "community.invalid", 429: "community.limit", 503: "community.unavailable",
  };
  return overrides?.[error.status] ?? defaults[error.status] ?? "errors.default";
}

export function ConfirmAction({ label, hint, confirm, onConfirm }: {
  label: string; hint: string; confirm: string; onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!open) return <button className={SECONDARY_BUTTON} onClick={() => setOpen(true)}>{label}</button>;
  return <div className="w-full rounded-xl bg-[var(--eh-subtle)] p-4">
    <p className={BODY}>{hint}</p>
    <div className="mt-3 flex flex-wrap gap-3">
      <button className={PRIMARY_BUTTON} onClick={() => { setOpen(false); onConfirm(); }}>{confirm}</button>
      <button className="journal-link" onClick={() => setOpen(false)}>{t("common.cancel")}</button>
    </div>
  </div>;
}

export function time(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ":" : "") + pad(Math.floor(seconds / 60) % 60) + ":" + pad(seconds % 60)
    + "." + String(milliseconds % 1000).padStart(3, "0");
}
