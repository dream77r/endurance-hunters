import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

export const GITHUB_REPO = "dream77r/endurance-hunters";
export const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
const STARS_API_URL = `https://api.github.com/repos/${GITHUB_REPO}`;
// Self-hosted diaries do not contact GitHub by default.
const SHOW_STARS = import.meta.env.MODE !== "test" &&
  (import.meta.env.DEV || ["https://endurance-hunters.org", "https://endurance-hunters.ru"].includes(import.meta.env.VITE_PUBLIC_ORIGIN));

const CACHE_KEY = "eh.github.stars";
const CACHE_TTL_MS = 10 * 60 * 1000;

export function formatStarCount(count: number): string {
  if (count >= 1000) {
    const scaled = count / 1000;
    return `${scaled >= 10 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(count);
}

function readCachedStars(): number | null {
  try {
    const raw = window.sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { count?: unknown; at?: unknown };
    if (
      typeof parsed.count === "number" &&
      Number.isFinite(parsed.count) &&
      parsed.count >= 0 &&
      typeof parsed.at === "number" &&
      Date.now() - parsed.at < CACHE_TTL_MS
    ) {
      return parsed.count;
    }
  } catch {
    /* Storage can be unavailable in private mode. */
  }
  return null;
}

function writeCachedStars(count: number): void {
  try {
    window.sessionStorage.setItem(CACHE_KEY, JSON.stringify({ count, at: Date.now() }));
  } catch {
    /* Ignore quota/privacy errors. */
  }
}

// Both header layouts may mount together, including during a route change.
let pending: Promise<number | null> | undefined;

function loadStars() {
  pending ??= fetch(STARS_API_URL, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout?.(5000),
    priority: "low",
    headers: { Accept: "application/vnd.github+json" },
  })
    .then(async response => {
      if (!response.ok) return null;
      const count: unknown = (await response.json()).stargazers_count;
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return null;
      writeCachedStars(count);
      return count;
    })
    .catch(() => null)
    .finally(() => { pending = undefined; });
  return pending;
}

export function GitHubLink({
  className = "",
  fetchStars = SHOW_STARS,
}: {
  className?: string;
  fetchStars?: boolean;
}) {
  const { t } = useTranslation();
  const [stars, setStars] = useState<number | null>(() => (fetchStars ? readCachedStars() : null));

  useEffect(() => {
    if (!fetchStars) return;
    const cached = readCachedStars();
    if (cached !== null) {
      setStars(cached);
      return;
    }
    let active = true;
    void loadStars().then(count => {
      if (active && count !== null) setStars(count);
    });
    return () => { active = false; };
  }, [fetchStars]);

  const ariaLabel =
    stars !== null ? t("github.ariaStars", { count: stars }) : t("github.aria");

  return (
    <a
      href={GITHUB_URL}
      target="_blank"
      rel="noreferrer noopener"
      className={`github-pill ${className}`.trim()}
      aria-label={ariaLabel}
      title={GITHUB_REPO}
    >
      <svg className="github-pill-mark" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-1.04-.01-1.88-2.78.62-3.37-1.2-3.37-1.2-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.05 1.53 1.05.9 1.57 2.35 1.12 2.92.85.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.06 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.36 9.36 0 0 1 12 6.82c.85 0 1.71.12 2.51.34 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.93-2.34 4.8-4.57 5.05.36.32.68.94.68 1.9 0 1.38-.01 2.49-.01 2.83 0 .27.18.59.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z"
        />
      </svg>
      {stars !== null ? (
        <span className="github-pill-stars">
          <svg className="github-pill-star" viewBox="0 0 16 16" aria-hidden="true">
            <path
              fill="currentColor"
              d="M8 .6l2.24 4.54 5 .73-3.62 3.53.85 4.98L8 12.03l-4.47 2.35.85-4.98L.76 5.87l5-.73L8 .6z"
            />
          </svg>
          <span>{formatStarCount(stars)}</span>
        </span>
      ) : (
        <span className="github-pill-label">{t("github.label")}</span>
      )}
    </a>
  );
}
