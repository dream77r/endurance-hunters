import type { TFunction } from "i18next";

import type { UserProfile } from "../api";

export function shortTelegramId(subject: string | null | undefined, fallbackId: string): string {
  const raw = (subject ?? "").trim();
  if (raw.length > 6) return `ID ···${raw.slice(-5)}`;
  if (raw.length > 0) return `ID ${raw}`;
  return `ID ${fallbackId.slice(0, 6)}`;
}

export function profilePrimaryText(profile: UserProfile): string {
  if (profile.display_name?.trim()) return profile.display_name.trim();
  if (profile.auth_method === "telegram") {
    return profile.telegram_username ? `@${profile.telegram_username}` : "Telegram";
  }
  return profile.email ?? profile.id.slice(0, 8);
}

export function profileSecondaryText(profile: UserProfile, t: TFunction): string {
  if (profile.auth_method === "telegram") {
    if (profile.display_name?.trim() && profile.telegram_username) {
      return `Telegram · @${profile.telegram_username}`;
    }
    if (profile.telegram_username) {
      return t("profile.signedInTelegram");
    }
    return shortTelegramId(profile.telegram_subject, profile.id);
  }
  if (profile.display_name?.trim() && profile.email) {
    return `${t("profile.methodEmail")} · ${profile.email}`;
  }
  return t("profile.signedInEmail");
}

export function ProfileAvatar({ profile }: { profile: UserProfile }) {
  const named = profile.display_name?.trim();
  const initialSource = named || (profile.auth_method === "email" ? profile.email : profile.telegram_username);
  const initial = initialSource?.trim().charAt(0).toUpperCase();

  if (initial) {
    return (
      <span className="journal-profile-avatar" aria-hidden="true">
        {initial}
      </span>
    );
  }

  return (
    <span
      className={`journal-profile-avatar ${profile.auth_method === "telegram" ? "is-telegram" : ""}`}
      aria-hidden="true"
    >
      {profile.auth_method === "telegram" ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 4 3 11l6.5 2.5L18 7l-6 8.5L17.5 20 21 4Z" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m3 7 9 6 9-6" />
        </svg>
      )}
    </span>
  );
}
