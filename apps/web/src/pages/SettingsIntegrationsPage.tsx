import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "../router";
import { useTranslation } from "react-i18next";

import {
  ApiError,
  apiRequest,
  isUserProfile,
  type Activity,
  type AthleteFact,
  type Plan,
  type TokenInfo,
  type UserProfile,
} from "../api";
import { AiCoachSetup } from "../components/AiCoachSetup";
import { ThemeToggle } from "../components/ThemeToggle";
import { GarminPanel } from "../components/GarminPanel";
import { HelpTip } from "../components/HelpTip";
import { IntervalsPanel } from "../components/IntervalsPanel";
import {
  ProfileAvatar,
  profilePrimaryText,
  profileSecondaryText,
} from "../components/ProfileIdentity";
import { isoDayOffset, journalDate, journalDuration, todayIso } from "../format";
import {
  INPUT,
  LABEL,
  MUTED,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  SUBTLE_CARD,
} from "../styles";

const SCOPES = ["read:activities", "read:wellness", "read:plan", "propose:plan"] as const;
const FACT_CATEGORIES = ["health", "schedule", "life", "training", "communication", "other"] as const;
const ADVANCED_TARGETS = ["#strava-archive", "#activities-history", "#intervals", "#priority", "#athlete-facts", "#tokens", "#ai-coach"];

type CloudProvider = { provider: string; name: string; ready: boolean; connected: boolean };
type CoachAthlete = { id: string; label: string; role: string };

export function SettingsIntegrationsPage({
  hasSession,
  profile: initialProfile,
  onProfileChange,
}: {
  hasSession: boolean;
  profile?: UserProfile | null;
  onProfileChange?: (profile: UserProfile | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en" : "ru";
  const [advancedOpen, setAdvancedOpen] = useState(() => ADVANCED_TARGETS.includes(window.location.hash));
  useEffect(() => {
    function openSource() {
      const hash = window.location.hash;
      if (!hash || hash.length < 2) return;
      if (ADVANCED_TARGETS.includes(hash)) setAdvancedOpen(true);
      window.setTimeout(() => {
        const target = document.getElementById(hash.slice(1));
        if (!target) return;
        if (target instanceof HTMLDetailsElement) target.open = true;
        let parent = target.parentElement;
        while (parent) {
          if (parent instanceof HTMLDetailsElement) parent.open = true;
          parent = parent.parentElement;
        }
        target.scrollIntoView?.({ block: "start" });
      }, 0);
    }
    openSource();
    window.addEventListener("hashchange", openSource);
    return () => window.removeEventListener("hashchange", openSource);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const [providers, setProviders] = useState<string[]>([]);
  const [providerDraft, setProviderDraft] = useState("");
  const [activities, setActivities] = useState<Activity[]>([]);
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? activities : activities.slice(0, 4);
  const [files, setFiles] = useState<File[]>([]);
  const [archiveFiles, setArchiveFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const uploadRequest = useRef<AbortController | null>(null);
  const [appleFile, setAppleFile] = useState<File | null>(null);
  const [sendingApple, setSendingApple] = useState(false);
  const [catalog, setCatalog] = useState<CloudProvider[]>([]);
  const [historyDays, setHistoryDays] = useState("7");
  const validDays = /^\d+$/.test(historyDays) && Number(historyDays) >= 1 && Number(historyDays) <= 3650;
  const [connecting, setConnecting] = useState(false);
  const [linked, setLinked] = useState<boolean | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncRange, setSyncRange] = useState(() => ({
    oldest: isoDayOffset(todayIso(), -6), newest: todayIso(),
  }));
  const [wearablesJson, setWearablesJson] = useState("");
  const [plans, setPlans] = useState<Plan[]>([]);
  const [profile, setProfile] = useState<UserProfile | null>(initialProfile ?? null);
  const [displayNameDraft, setDisplayNameDraft] = useState(initialProfile?.display_name ?? "");
  const [profileBusy, setProfileBusy] = useState(false);

  useEffect(() => {
    if (initialProfile) {
      setProfile(initialProfile);
      setDisplayNameDraft(initialProfile.display_name ?? "");
    }
  }, [initialProfile]);

  useEffect(() => {
    if (!hasSession) {
      setProfile(null);
      return;
    }
    const abort = new AbortController();
    void apiRequest<unknown>("/profile", { signal: abort.signal })
      .then((data) => {
        if (abort.signal.aborted || !isUserProfile(data)) return;
        setProfile(data);
        setDisplayNameDraft(data.display_name ?? "");
        onProfileChange?.(data);
      })
      .catch(() => { /* ignore */ });
    return () => abort.abort();
  }, [hasSession, onProfileChange]);

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (profileBusy || !hasSession) return;
    setProfileBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await apiRequest<UserProfile>("/profile", {
        method: "PATCH",
        body: { display_name: displayNameDraft.trim() || null },
      });
      setProfile(saved);
      setDisplayNameDraft(saved.display_name ?? "");
      onProfileChange?.(saved);
      setNotice(t("profile.saved"));
    } catch (caught) {
      fail(caught);
    } finally {
      setProfileBusy(false);
    }
  }

  const [facts, setFacts] = useState<AthleteFact[]>([]);
  const [factForm, setFactForm] = useState<{ category: string; content: string }>({
    category: "health",
    content: "",
  });
  const [tokens, setTokens] = useState<TokenInfo[]>([]);
  const [athletes, setAthletes] = useState<CoachAthlete[]>([]);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [tokenForm, setTokenForm] = useState<{
    name: string;
    scopes: string[];
    expires_at: string;
    subject_athlete_id: string;
  }>({
    name: "",
    scopes: ["read:activities"],
    expires_at: "",
    subject_athlete_id: "",
  });
  const fail = useCallback((caught: unknown) => {
    const status = caught instanceof ApiError ? caught.status : 0;
    setError(t(`errors.${status}`, { defaultValue: t("errors.default") }));
  }, [t]);

  const loadActivities = useCallback(async () => {
    try {
      const data = await apiRequest<{ items: Activity[] }>("/activities?limit=50");
      setActivities(data.items);
    } catch (caught) {
      fail(caught);
    }
  }, [t]);

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    void apiRequest<{ providers: string[] }>("/state-window/priority", { signal: abort.signal })
      .then((data) => { if (!abort.signal.aborted) setProviders(data.providers); })
      .catch((caught) => { if (!abort.signal.aborted) fail(caught); });
    void apiRequest<{ facts: AthleteFact[] }>("/athlete-facts", { signal: abort.signal })
      .then((data) => { if (!abort.signal.aborted) setFacts(data.facts ?? []); })
      .catch((caught) => { if (!abort.signal.aborted) fail(caught); });
    void apiRequest<{ tokens: TokenInfo[] }>("/tokens", { signal: abort.signal })
      .then((data) => { if (!abort.signal.aborted) setTokens(data.tokens); })
      .catch((caught) => { if (!abort.signal.aborted) fail(caught); });
    void apiRequest<CoachAthlete[]>("/calendar/athletes", { signal: abort.signal })
      .then((data) => setAthletes(Array.isArray(data) ? data : []))
      .catch((caught) => { if (!abort.signal.aborted) fail(caught); });
    void apiRequest<{ linked: boolean }>("/integrations/open-wearables/status", { signal: abort.signal })
      .then(data => setLinked(data.linked))
      .catch(caught => { if (!abort.signal.aborted) fail(caught); });
    void apiRequest<{ plans: Plan[] }>("/plans", { signal: abort.signal })
      .then(data => setPlans(data.plans))
      .catch(caught => { if (!abort.signal.aborted) fail(caught); });
    void loadActivities();
    return () => abort.abort();
  }, [hasSession, loadActivities]);

  useEffect(() => {
    if (!hasSession || !linked) return;
    const abort = new AbortController();
    void apiRequest<CloudProvider[]>("/integrations/open-wearables/providers", { signal: abort.signal })
      .then(setCatalog)
      .catch(caught => { if (!abort.signal.aborted) fail(caught); });
    return () => abort.abort();
  }, [hasSession, linked]);

  async function connectCloud(provider: string) {
    if (connecting) return;
    setConnecting(true);
    setError(null);
    try {
      const result = await apiRequest<{ authorization_url: string }>(
        "/integrations/open-wearables/connect/" + encodeURIComponent(provider), { method: "POST" },
      );
      window.location.assign(result.authorization_url);
    } catch (caught) {
      fail(caught);
    } finally {
      setConnecting(false);
    }
  }

  async function pullCloud(provider: string) {
    if (connecting || !validDays) return;
    setConnecting(true);
    setError(null);
    setNotice(null);
    try {
      const result = await apiRequest<{ days: number | null }>(
        `/integrations/open-wearables/pull/${encodeURIComponent(provider)}?days=${Number(historyDays)}`, { method: "POST" },
      );
      setNotice(t(result.days === null ? "settings.historyAccepted" : "settings.historyDaysAccepted", { days: result.days }));
    } catch (caught) {
      fail(caught);
    } finally {
      setConnecting(false);
    }
  }

  async function savePriority(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    try {
      const data = await apiRequest<{ providers: string[] }>("/state-window/priority", {
        method: "PUT",
        body: { providers },
      });
      setProviders(data.providers);
      setNotice(t("settings.prioritySaved"));
    } catch (caught) {
      fail(caught);
    }
  }

  function moveProvider(index: number, delta: number) {
    const next = [...providers];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setProviders(next);
  }

  useEffect(() => () => uploadRequest.current?.abort(), []);

  async function uploadFiles(event: React.FormEvent<HTMLFormElement>, selected: File[], mode: "quick" | "archive") {
    event.preventDefault();
    if (!hasSession || !selected.length || uploadRequest.current) return;
    const input = event.currentTarget.querySelector<HTMLInputElement>('input[type="file"]');
    const request = new AbortController();
    uploadRequest.current = request;
    setUploading(true);
    setNotice(null);
    setError(null);
    let processed = 0;
    const summaries: string[] = [];
    const failures: string[] = [];
    const failed: File[] = [];
    try {
      for (const file of selected) {
        if (request.signal.aborted) return;
        const form = new FormData();
        form.append("file", file);
        try {
          if (file.name.toLowerCase().endsWith(".zip")) {
            const report = await apiRequest<{ imported: number; existing: number; skipped: number; failed: string[] }>(
              "/activities/import-archive", { form, signal: request.signal },
            );
            summaries.push(t("settings.archiveResult", { name: file.name, ...report }));
            if (report.failed.length) {
              failed.push(file);
              failures.push(...report.failed.map(name => file.name + " / " + name));
            }
          } else {
            await apiRequest<Activity>("/activities/upload", { form, signal: request.signal });
            processed++;
          }
        } catch (caught) {
          if (request.signal.aborted) return;
          if (caught instanceof ApiError && caught.status === 401) { fail(caught); return; }
          failed.push(file);
          failures.push(file.name);
        }
      }
      if (processed || !summaries.length) summaries.unshift(t("settings.uploadCount", { count: processed }));
      setNotice(summaries.join(" "));
      if (failed.length) setError(t("settings.uploadFailed", { names: failures.join(", ") }));
      if (mode === "archive") setArchiveFiles(failed);
      else setFiles(failed);
      if (input) input.value = "";
      await loadActivities();
    } finally {
      uploadRequest.current = null;
      setUploading(false);
    }
  }

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    await uploadFiles(event, files, "quick");
  }

  async function uploadArchive(event: React.FormEvent<HTMLFormElement>) {
    await uploadFiles(event, archiveFiles, "archive");
  }

  async function sendAppleHealth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!linked || !appleFile || sendingApple) return;
    const input = event.currentTarget.querySelector<HTMLInputElement>('input[type="file"]');
    const form = new FormData();
    form.append("file", appleFile);
    setSendingApple(true);
    setNotice(null);
    setError(null);
    try {
      await apiRequest("/integrations/open-wearables/apple-health", { form });
      setNotice(t("settings.appleQueued"));
      setAppleFile(null);
      if (input) input.value = "";
    } catch (caught) {
      fail(caught);
    } finally {
      setSendingApple(false);
    }
  }

  async function syncWearables(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!linked || syncing) return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const result = await apiRequest<{ created: number; updated: number; unchanged: number; skipped: number; workouts: Record<string, number> }>("/integrations/open-wearables/sync", {
        body: syncRange,
      });
      setNotice([t("settings.wearablesResult", result),
        result.workouts && t("settings.cloudWorkouts", result.workouts)].filter(Boolean).join(" "));
      await loadActivities();
    } catch (caught) {
      fail(caught);
    } finally {
      setSyncing(false);
    }
  }

  async function importWearables(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    let payload: unknown;
    try {
      payload = JSON.parse(wearablesJson);
    } catch {
      setError(t("errors.422"));
      return;
    }
    try {
      const result = await apiRequest<{
        created: number;
        updated: number;
        unchanged: number;
        skipped: number;
      }>("/integrations/open-wearables/import", { body: payload });
      setNotice(t("settings.wearablesResult", result));
    } catch (caught) {
      fail(caught);
    }
  }

  async function addFact(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasSession || !factForm.content.trim()) return;
    setError(null);
    try {
      const created = await apiRequest<AthleteFact>("/athlete-facts", {
        body: { category: factForm.category, content: factForm.content.trim() },
      });
      setFacts((current) => [...current, created]);
      setFactForm({ ...factForm, content: "" });
      setNotice(t("settings.factsAdded"));
    } catch (caught) {
      fail(caught);
    }
  }

  async function toggleFact(fact: AthleteFact) {
    setError(null);
    try {
      const updated = await apiRequest<AthleteFact>(`/athlete-facts/${fact.id}`, {
        method: "PATCH",
        body: { active: !fact.active },
      });
      setFacts((current) => current.map((item) => (item.id === fact.id ? updated : item)));
      setNotice(t("settings.factsUpdated"));
    } catch (caught) {
      fail(caught);
    }
  }

  async function removeFact(id: string) {
    setError(null);
    try {
      await apiRequest<void>(`/athlete-facts/${id}`, { method: "DELETE" });
      setFacts((current) => current.filter((fact) => fact.id !== id));
      setNotice(t("settings.factsDeleted"));
    } catch (caught) {
      fail(caught);
    }
  }

  async function createToken(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    try {
      const token = await apiRequest<TokenInfo>("/tokens", {
        body: {
          name: tokenForm.name,
          scopes: tokenForm.scopes,
          expires_at: tokenForm.expires_at
            ? new Date(tokenForm.expires_at).toISOString()
            : null,
          subject_athlete_id: tokenForm.subject_athlete_id || null,
        },
      });
      setTokens((current) => [token, ...current]);
      setCreatedToken(token.access_token ?? null);
      setTokenForm({ ...tokenForm, name: "" });
    } catch (caught) {
      fail(caught);
    }
  }

  async function revokeToken(id: string) {
    setError(null);
    try {
      await apiRequest<void>(`/tokens/${id}`, { method: "DELETE" });
      setTokens((current) => current.filter((token) => token.id !== id));
    } catch (caught) {
      fail(caught);
    }
  }

  async function copy(text: string, tag: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(tag);
    } catch {
      setError(t("errors.default"));
    }
  }

  function jumpToSection(hash: string) {
    if (ADVANCED_TARGETS.includes(hash)) setAdvancedOpen(true);
    window.setTimeout(() => {
      const target = document.getElementById(hash.slice(1));
      if (!target) return;
      if (target instanceof HTMLDetailsElement) target.open = true;
      let parent = target.parentElement;
      while (parent) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
        parent = parent.parentElement;
      }
      target.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }, 0);
  }

  return (
    <main className="journal-page journal-settings">
      <header className="settings-header">
        <h2>{t("settings.title")}</h2>
        <p className={`mt-1 ${MUTED}`}>{t("settings.subtitle")}</p>
        {!hasSession ? <p className={`mt-2 ${MUTED}`}>{t("settings.loginRequired")}</p> : null}
      </header>

      {error ? (
        <p role="alert" className="settings-alert">
          {error}
        </p>
      ) : null}
      {notice ? <p role="status" className="settings-notice">{notice}</p> : null}

      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t("settings.navLabel")}>
          <a href="#appearance" onClick={e => { e.preventDefault(); jumpToSection("#appearance"); }}>{t("settings.navAppearance")}</a>
          {hasSession && (
            <a href="#profile" onClick={e => { e.preventDefault(); jumpToSection("#profile"); }}>{t("settings.navProfile")}</a>
          )}
          <a href="#quick-start" onClick={e => { e.preventDefault(); jumpToSection("#quick-start"); }}>{t("settings.navDevices")}</a>
          <a href="#wearables-sync" onClick={e => { e.preventDefault(); jumpToSection("#wearables-sync"); }}>{t("settings.navWearables")}</a>
          <a href="#ai-coach" onClick={e => { e.preventDefault(); jumpToSection("#ai-coach"); }}>{t("settings.navAi")}</a>
          <a href="#intervals" onClick={e => { e.preventDefault(); jumpToSection("#intervals"); }}>{t("settings.navMore")}</a>
        </nav>

        <div className="settings-content">
          <section id="appearance" className="settings-row-card" aria-labelledby="appearance-title">
            <div className="min-w-0">
              <h3 id="appearance-title">{t("theme.title")}</h3>
              <p className={`mt-1 ${MUTED}`}>{t("theme.hint")}</p>
            </div>
            <ThemeToggle />
          </section>
          {hasSession && (
            <section id="profile" className="settings-row-card grid gap-4" aria-labelledby="profile-title">
              <div>
                <h3 id="profile-title">{t("profile.title")}</h3>
                <p className={`mt-1 ${MUTED}`}>{t("profile.subtitle")}</p>
              </div>

              {profile && (
                <div className="flex items-center gap-3 rounded-xl bg-[var(--eh-subtle)] px-3.5 py-3">
                  <ProfileAvatar profile={profile} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-[var(--eh-ink)]">
                      {profilePrimaryText(profile)}
                    </div>
                    <div className="truncate text-xs text-[var(--eh-ink-3)]">
                      {profileSecondaryText(profile, t)}
                    </div>
                  </div>
                </div>
              )}

              <form className="flex flex-wrap items-end gap-2" onSubmit={saveProfile}>
                <label className="grid min-w-[12rem] flex-1 gap-1">
                  <span className={LABEL}>{t("profile.displayName")}</span>
                  <input
                    type="text"
                    className={INPUT}
                    maxLength={80}
                    placeholder={t("profile.displayNamePlaceholder")}
                    value={displayNameDraft}
                    disabled={profileBusy}
                    onChange={(event) => setDisplayNameDraft(event.target.value)}
                  />
                </label>
                <button
                  type="submit"
                  className={
                    displayNameDraft.trim() === (profile?.display_name ?? "")
                      ? SECONDARY_BUTTON
                      : PRIMARY_BUTTON
                  }
                  disabled={profileBusy || displayNameDraft.trim() === (profile?.display_name ?? "")}
                >
                  {t("profile.save")}
                </button>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--eh-border)] pt-3">
                <div className="min-w-0">
                  <div className={LABEL}>{t("profile.factsSummaryTitle")}</div>
                  <p className={`mt-0.5 text-xs ${MUTED}`}>
                    {facts.filter((fact) => fact.active).length === 0
                      ? t("profile.factsEmpty")
                      : t("profile.factsCount", { count: facts.filter((fact) => fact.active).length })}
                  </p>
                </div>
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  onClick={() => jumpToSection("#athlete-facts")}
                >
                  {t("profile.manageFacts")}
                </button>
              </div>
            </section>
          )}
          <section id="quick-start" className="journal-quickstart" aria-labelledby="quick-start-title">
            <div className="settings-section-head">
              <div className="settings-title-with-tip">
                <h3 id="quick-start-title">{t("settings.quickStartTitle")}</h3>
                <HelpTip text={t("helpTip.settings")} />
              </div>
              <p className={`mt-1 ${MUTED}`}>{t("settings.quickStartHint")}</p>
            </div>

            <div className="settings-stack">
              <section id="device-files" className="journal-upload settings-row-card">
                <div className="min-w-0">
                  <h4>{t("settings.uploadTitle")}</h4>
                  <p className={`mt-1 ${MUTED}`}>{t("settings.uploadHint")}</p>
                </div>
                <form className="flex flex-wrap items-center gap-3" onSubmit={upload}>
                  <label className="file-picker">
                    <span>{t("settings.pick")}</span>
                    <input
                      type="file"
                      className="sr-only"
                      multiple
                      disabled={uploading || !hasSession}
                      accept=".fit,.gpx,.tcx"
                      aria-label={t("settings.uploadFile")}
                      onChange={(event) => setFiles(Array.from(event.target.files ?? []))}
                    />
                  </label>
                  {files.length > 0 && <button type="submit" className="journal-action" disabled={!hasSession || uploading}>
                    {t("settings.uploadSubmit")}
                  </button>}
                  {files.length > 0 && <output className="basis-full text-sm text-[var(--eh-ink-2)]">{files.map(f => f.name).join(", ")}</output>}
                </form>
              </section>

              <GarminPanel hasSession={hasSession} connecting={connecting} connect={() => void connectCloud("garmin")} reloadActivities={loadActivities} />

              <details className="journal-fold" id="wearables-sync">
                <summary>{t("settings.wearablesTitle")}</summary>
                <p className={`mt-1 text-xs ${MUTED}`}>{t("settings.wearablesHint")}</p>
                {linked && catalog.length > 0 ? (
                  <div className="settings-subsection">
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <h4 className={LABEL}>{t("settings.cloudCatalog")}</h4>
                      {catalog.some(p => p.ready && p.connected) && (
                        <label className="flex items-center gap-2">
                          <span className={LABEL}>{t("settings.historyDays")}</span>
                          <input className={`${INPUT} !w-24`} type="number" value={historyDays} min={1} max={3650}
                            onChange={e => setHistoryDays(e.target.value)} />
                        </label>
                      )}
                    </div>
                    <ul className="settings-provider-list">
                      {catalog.filter(p => p.provider !== "garmin" || p.connected).map(p => (
                        <li key={p.provider} className="settings-provider-row">
                          <span className="font-semibold text-[var(--eh-ink)]">{p.name}</span>
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            {p.connected && p.ready && (
                              <button type="button" className={SECONDARY_BUTTON} disabled={connecting || !validDays}
                                onClick={() => void pullCloud(p.provider)}>{t("settings.historyPull", { name: p.name })}</button>
                            )}
                            {p.connected || !p.ready ? (
                              <span className={p.connected ? "settings-pill settings-pill-ok" : "settings-pill"}>{t(p.connected ? "settings.cloudLinked" : "settings.cloudNoKey")}</span>
                            ) : (
                              <button className={SECONDARY_BUTTON} type="button" disabled={connecting}
                                onClick={() => void connectCloud(p.provider)}>
                                {t("settings.cloudAuthorize", { name: p.name })}
                              </button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {hasSession && linked === false ? <p className={`mt-3 ${MUTED}`}>{t("settings.wearablesUnlinked")}</p> : null}
                {linked && hasSession ? (
                  <form className="settings-subsection grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end" onSubmit={syncWearables}>
                    <label className="grid gap-1">
                      <span className={LABEL}>{t("settings.intervalsOldest")}</span>
                      <input type="date" required className={INPUT} value={syncRange.oldest}
                        max={syncRange.newest} onChange={e => setSyncRange({ ...syncRange, oldest: e.target.value })} />
                    </label>
                    <label className="grid gap-1">
                      <span className={LABEL}>{t("settings.intervalsNewest")}</span>
                      <input type="date" required className={INPUT} value={syncRange.newest}
                        min={syncRange.oldest} max={syncRange.oldest ? isoDayOffset(syncRange.oldest, 30) : undefined}
                        onChange={e => setSyncRange({ ...syncRange, newest: e.target.value })} />
                    </label>
                    <button type="submit" disabled={syncing} className={SECONDARY_BUTTON}>{t("settings.wearablesSync")}</button>
                  </form>
                ) : null}
                {linked && hasSession ? (
                  <form onSubmit={sendAppleHealth} className="settings-subsection grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                    <label className="grid gap-1">
                      <span className={LABEL}>{t("settings.appleFile")}</span>
                      <input type="file" className={INPUT} accept=".xml" disabled={sendingApple}
                        onChange={e => setAppleFile(e.target.files?.[0] ?? null)} />
                    </label>
                    <button className={SECONDARY_BUTTON} disabled={!appleFile || sendingApple}>{t("settings.appleSend")}</button>
                  </form>
                ) : null}
                <details className="settings-subfold">
                  <summary>{t("settings.jsonToggle")}</summary>
                  <form className="mt-2 grid gap-2" onSubmit={importWearables}>
                    <p className={MUTED}>{t("settings.jsonGuide")}</p>
                    <textarea
                      className={`${INPUT} min-h-24 font-mono`}
                      aria-label={t("settings.wearablesTitle")}
                      value={wearablesJson}
                      onChange={(event) => setWearablesJson(event.target.value)}
                    />
                    <div>
                      <button type="submit" className={SECONDARY_BUTTON} disabled={!hasSession || !wearablesJson}>
                        {t("settings.wearablesImport")}
                      </button>
                    </div>
                  </form>
                </details>
              </details>
            </div>
          </section>

          <section className="journal-advanced" aria-labelledby="advanced-title">
            <h3 id="advanced-title" className="journal-advanced-heading">
              <button
                type="button"
                className="journal-disclosure"
                aria-expanded={advancedOpen}
                aria-controls={advancedOpen ? "advanced-panel" : undefined}
                onClick={() => setAdvancedOpen(open => !open)}
              >
                <span>{t("settings.advancedTitle")}</span>
                <span className="journal-fold-chevron" aria-hidden="true" />
              </button>
            </h3>
            {!advancedOpen && <p className={`mt-1 ${MUTED}`}>{t("settings.advancedHint")}</p>}
            {advancedOpen && <div id="advanced-panel" className="journal-advanced-panel">
              <p className={MUTED}>{t("settings.advancedHint")}</p>

              <AiCoachSetup
                hasSession={hasSession}
                locale={locale}
                copied={copied}
                onCopy={copy}
                onError={fail}
              />

              <details className="journal-fold" id="athlete-facts">
                <summary>{t("settings.factsTitle")}</summary>
                <p className={`mt-1 text-xs ${MUTED}`}>{t("settings.factsHint")}</p>
                {facts.length === 0 ? (
                  <p className={`mt-2 ${MUTED}`}>{t("settings.factsEmpty")}</p>
                ) : (
                  <ul className="settings-provider-list mt-3 text-sm" aria-label={t("settings.factsTitle")}>
                    {facts.map((fact) => (
                      <li
                        key={fact.id}
                        className={`settings-provider-row ${!fact.active ? "opacity-60" : ""}`}
                      >
                        <span className="min-w-0">
                          <span className={`mr-2 ${LABEL}`}>
                            {t(`settings.factCategory.${fact.category}`, { defaultValue: fact.category })}
                          </span>
                          {fact.content}
                          {!fact.active ? (
                            <span className={`ml-2 text-xs ${MUTED}`}>
                              ({t("settings.factsInactive")})
                            </span>
                          ) : null}
                        </span>
                        <span className="flex shrink-0 gap-2">
                          <button
                            type="button"
                            className={SECONDARY_BUTTON}
                            onClick={() => void toggleFact(fact)}
                          >
                            {fact.active ? t("settings.factsDeactivate") : t("settings.factsActivate")}
                          </button>
                          <button
                            type="button"
                            className={SECONDARY_BUTTON}
                            onClick={() => void removeFact(fact.id)}
                          >
                            {t("settings.factsDelete")}
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <form className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto] sm:items-end" onSubmit={addFact}>
                  <label className="grid gap-1">
                    <span className={LABEL}>{t("settings.factsCategory")}</span>
                    <select
                      className={INPUT}
                      value={factForm.category}
                      onChange={(event) => setFactForm({ ...factForm, category: event.target.value })}
                    >
                      {FACT_CATEGORIES.map((category) => (
                        <option key={category} value={category}>
                          {t(`settings.factCategory.${category}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-1">
                    <span className={LABEL}>{t("settings.factsContent")}</span>
                    <input
                      className={INPUT}
                      maxLength={500}
                      placeholder={t("settings.factsPlaceholder")}
                      value={factForm.content}
                      onChange={(event) => setFactForm({ ...factForm, content: event.target.value })}
                    />
                  </label>
                  <button
                    type="submit"
                    className={SECONDARY_BUTTON}
                    disabled={!hasSession || !factForm.content.trim()}
                  >
                    {t("settings.factsAdd")}
                  </button>
                </form>
              </details>

              <IntervalsPanel
                hasSession={hasSession}
                plans={plans}
                onError={fail}
                onNotice={setNotice}
                onImported={loadActivities}
              />

              <section id="strava-archive" className="journal-archive settings-row-card">
                <div className="min-w-0">
                  <h4>{t("settings.archiveTitle")}</h4>
                  <p className={`mt-1 ${MUTED}`}>{t("settings.archiveHint")}</p>
                </div>
                <form className="flex flex-wrap items-center gap-3" onSubmit={uploadArchive}>
                  <label className="file-picker">
                    <span>{t("settings.archivePick")}</span>
                    <input
                      type="file"
                      className="sr-only"
                      accept=".zip"
                      disabled={uploading || !hasSession}
                      aria-label={t("settings.archiveFile")}
                      onChange={(event) => setArchiveFiles(Array.from(event.target.files ?? []))}
                    />
                  </label>
                  {archiveFiles.length > 0 && <button type="submit" className="journal-action" disabled={!hasSession || uploading}>
                    {t("settings.archiveSubmit")}
                  </button>}
                  {archiveFiles.length > 0 && <output className="basis-full text-sm text-[var(--eh-ink-2)]">{archiveFiles.map(f => f.name).join(", ")}</output>}
                </form>
              </section>

              <section id="activities-history" className="journal-history">
                <h4>{t("settings.activitiesTitle")}</h4>
                {activities.length === 0 ? <p className={MUTED}>{t("settings.activitiesEmpty")}</p> : <>
                  <p className={MUTED}>{t("settings.reviewHint")}</p>
                  <ul aria-label={t("settings.activitiesTitle")}>
                    {visible.map(activity => (
                      <li key={activity.id}>
                        <Link to={"/pro?activity=" + encodeURIComponent(activity.id)}>
                          <time dateTime={activity.start_at ?? undefined}>{journalDate(activity.start_at, locale)}</time>
                          <span>{t(`sport.${activity.sport}`, { defaultValue: activity.sport })}
                            {activity.auto_share_blocked && <svg role="img" aria-label={t("settings.private")} viewBox="0 0 20 20">
                              <rect x="4" y="8" width="12" height="9" rx="2" />
                              <path d="M7 8V6a3 3 0 0 1 6 0v2" />
                            </svg>}
                          </span>
                          <strong>{journalDuration(activity.duration_sec, {
                            hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec"),
                          })}</strong>
                          <span aria-hidden="true">›</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  {visible.some(a => a.auto_share_blocked) && <p className="privacy-note">{t("settings.privateHint")}</p>}
                  {activities.length > 4 && <button className="journal-link" aria-expanded={expanded}
                    onClick={() => setExpanded(!expanded)}>
                    {expanded ? t("settings.less") : t("settings.all", { count: activities.length })}
                  </button>}
                </>}
              </section>

              <details id="tokens" className="journal-fold">
                <summary>{t("settings.tokensTitle")}</summary>
                <p className={MUTED}>{t("settings.tokenGuide")}</p>
                {tokens.length === 0 ? (
                  <p className={`mt-2 ${MUTED}`}>{t("settings.tokensEmpty")}</p>
                ) : (
                  <ul className="settings-provider-list mt-3 text-sm">
                    {tokens.map((token) => (
                      <li key={token.id} className="settings-provider-row">
                        <span className="min-w-0">
                          <strong>{token.name}</strong> · <code>{token.token_prefix}</code> ·{" "}
                          {token.scopes.map((scope) => t(`scope.${scope.replace(":", "_")}`)).join(", ")}
                          {token.subject_athlete_id ? (
                            <>
                              {" · "}
                              {t("settings.tokensSubjectLinked", {
                                name:
                                  athletes.find((athlete) => athlete.id === token.subject_athlete_id)?.label ??
                                  token.subject_athlete_id,
                              })}
                            </>
                          ) : null}
                        </span>
                        <button
                          type="button"
                          className={SECONDARY_BUTTON}
                          onClick={() => void revokeToken(token.id)}
                          disabled={token.revoked_at !== null}
                        >
                          {t("settings.tokensRevoke")}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={createToken}>
                  <input
                    className={INPUT}
                    aria-label={t("settings.tokensName")}
                    placeholder={t("settings.tokensName")}
                    required
                    value={tokenForm.name}
                    onChange={(event) => setTokenForm({ ...tokenForm, name: event.target.value })}
                  />
                  <input
                    className={INPUT}
                    type="date"
                    aria-label={t("settings.tokensExpires")}
                    value={tokenForm.expires_at}
                    onChange={(event) => setTokenForm({ ...tokenForm, expires_at: event.target.value })}
                  />
                  {athletes.length > 0 ? (
                    <label className="grid gap-1 sm:col-span-2">
                      <span className={LABEL}>{t("settings.tokensSubject")}</span>
                      <select
                        className={INPUT}
                        aria-label={t("settings.tokensSubject")}
                        value={tokenForm.subject_athlete_id}
                        onChange={(event) =>
                          setTokenForm({ ...tokenForm, subject_athlete_id: event.target.value })
                        }
                      >
                        <option value="">{t("settings.tokensSubjectNone")}</option>
                        {athletes.map((athlete) => (
                          <option key={athlete.id} value={athlete.id}>
                            {athlete.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <div className="flex flex-wrap gap-3 sm:col-span-2">
                    {SCOPES.map((scope) => (
                      <label key={scope} className="flex items-center gap-1.5 text-xs text-[var(--eh-ink-2)]">
                        <input
                          type="checkbox"
                          checked={tokenForm.scopes.includes(scope)}
                          onChange={(event) =>
                            setTokenForm({
                              ...tokenForm,
                              scopes: event.target.checked
                                ? [...tokenForm.scopes, scope]
                                : tokenForm.scopes.filter((item) => item !== scope),
                            })
                          }
                        />
                        {t(`scope.${scope.replace(":", "_")}`)}
                      </label>
                    ))}
                  </div>
                  <div className="sm:col-span-2">
                    <button type="submit" className={SECONDARY_BUTTON} disabled={!hasSession}>
                      {t("settings.tokensCreate")}
                    </button>
                  </div>
                </form>
                {createdToken ? (
                  <div className={`mt-3 ${SUBTLE_CARD}`}>
                    <p className="text-xs text-[var(--eh-warn)]">{t("settings.tokensOnce")}</p>
                    <code className="mt-1 block break-all text-xs">{createdToken}</code>
                    <button
                      type="button"
                      className={`mt-2 ${SECONDARY_BUTTON}`}
                      onClick={() => void copy(createdToken, "token")}
                    >
                      {copied === "token" ? t("common.copied") : t("common.copy")}
                    </button>
                  </div>
                ) : null}
              </details>

              <details id="priority" className="journal-fold">
                <summary>{t("settings.priorityTitle")}</summary>
                <p className={`mt-1 text-xs ${MUTED}`}>{t("settings.priorityHint")}</p>
                {providers.length === 0 ? (
                  <p className={`mt-2 ${MUTED}`}>{t("settings.priorityEmpty")}</p>
                ) : (
                  <ol className="settings-provider-list mt-3">
                    {providers.map((provider, index) => (
                      <li key={`${provider}-${index}`} className="settings-provider-row text-sm">
                        <span className="font-semibold text-[var(--eh-ink)]">{index + 1}. {provider}</span>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className={SECONDARY_BUTTON} onClick={() => moveProvider(index, -1)}>
                            {t("common.up")}
                          </button>
                          <button type="button" className={SECONDARY_BUTTON} onClick={() => moveProvider(index, 1)}>
                            {t("common.down")}
                          </button>
                          <button
                            type="button"
                            className={SECONDARY_BUTTON}
                            onClick={() => setProviders(providers.filter((_, position) => position !== index))}
                          >
                            {t("common.remove")}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
                <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={savePriority}>
                  <input
                    className={`${INPUT} sm:!w-60`}
                    aria-label={t("settings.priorityProvider")}
                    placeholder={t("settings.priorityProvider")}
                    value={providerDraft}
                    onChange={(event) => setProviderDraft(event.target.value)}
                  />
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    onClick={() => {
                      if (!providerDraft.trim()) return;
                      setProviders([...providers, providerDraft.trim()]);
                      setProviderDraft("");
                    }}
                  >
                    {t("settings.priorityAdd")}
                  </button>
                  <button type="submit" className={PRIMARY_BUTTON} disabled={!hasSession}>
                    {t("settings.prioritySave")}
                  </button>
                </form>
              </details>
            </div>}
          </section>
        </div>
      </div>
    </main>
  );
}
