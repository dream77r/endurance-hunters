import { useTranslation } from "react-i18next";
import { Link } from "../../router";
import { goalPath, overview, percent, phase, useGoals, usePins, type Summary } from "./goals";

export function Progress({ item }: { item: Summary }) {
  const { t } = useTranslation();
  const value = percent(item);
  if (value == null) return <span className="text-xs">{t("common.noData")}</span>;
  return <span className="flex min-w-0 items-center gap-3">
    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--eh-border)]"
      role="progressbar" aria-label={item.name} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <span className="block h-full rounded-full bg-[var(--eh-salmon)]" style={{ width: value + "%" }} />
    </span>
    <span className="w-10 text-right text-xs tabular-nums">{value}%</span>
  </span>;
}

export function Pin({ item }: { item: Summary }) {
  const { t } = useTranslation();
  const { pins, toggle, error } = usePins();
  const path = goalPath(item);
  const pinned = pins.includes(path);
  if (!item.joined || phase(item) !== "active") return null;
  return <div>
    <button className="journal-link text-sm" aria-pressed={pinned} onClick={() => toggle(path)}>
      {t(pinned ? "goals.unpin" : "goals.pin")}
    </button>
    {!pinned && pins.length === 3 && <p className="text-xs">{t("goals.replace")}</p>}
    {error && <p role="alert">{t("goals.pinError")}</p>}
  </div>;
}

export function TodayChallenges() {
  const { t } = useTranslation();
  const { items } = useGoals();
  const { pins } = usePins();
  const priority = (item: Summary) => {
    const index = pins.indexOf(goalPath(item));
    return index >= 0 ? index : percent(item) === 100 ? 4 : 3;
  };
  const active = items.filter(item => item.joined && phase(item) === "active").map(item => overview(item))
    .sort((a, b) => priority(a) - priority(b));
  if (!active.length) return null;
  return <section className="today-card" aria-label={t("community.views.challenges")}>
    <div className="today-card-head">
      <h3 className="today-section-kicker">{t("community.views.challenges")}</h3>
      <Link className="today-card-link" to="/community">{t("goals.all")} ({active.length}) →</Link>
    </div>
    {active.slice(0, 3).map(item => <Link key={goalPath(item)} to={goalPath(item)}
      className="grid min-h-10 grid-cols-[minmax(0,1fr)_40%] items-center gap-3 text-sm">
      <span className="truncate">{item.name}</span><Progress item={item} />
    </Link>)}
  </section>;
}
