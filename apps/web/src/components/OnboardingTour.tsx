import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";

export const TOUR_DONE_KEY = "eh_site_tour_v1_done";

const STEPS = [
  { key: "today", body: "tour.todayBody" },
  { key: "coach", body: "tour.coachBody" },
  { key: "calendar", body: "tour.calendarBody" },
  { key: "settings", body: "tour.settingsBody" },
] as const;

type CardPosition = {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
};

const TARGET_CLASS = "eh-tour-target";

/**
 * Lightweight 4-step site guide. It highlights the matching navigation item
 * without a blocking backdrop, so the rest of the page stays clickable.
 */
export function OnboardingTour({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);
  const [position, setPosition] = useState<CardPosition>({ top: 76, left: 16, width: 360 });
  const current = STEPS[step];

  useEffect(() => {
    const target = document.querySelector<HTMLElement>(`[data-nav-key="${current.key}"]`);
    if (!target) return;
    target.classList.add(TARGET_CLASS);
    target.setAttribute("data-tour-active", "true");
    return () => {
      target.classList.remove(TARGET_CLASS);
      target.removeAttribute("data-tour-active");
    };
  }, [current.key]);

  const placeCard = useCallback(() => {
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    const width = Math.min(360, Math.max(200, viewportWidth - 32));
    const margin = 16;
    const target = document.querySelector<HTMLElement>(`[data-nav-key="${current.key}"]`);
    if (!target) {
      setPosition({ top: 76, left: margin, width });
      return;
    }
    const rect = target.getBoundingClientRect();
    // The mobile tab bar can wrap into two rows: keep the card outside the whole panel.
    const panelRect = target.closest(".daily-nav")?.getBoundingClientRect() ?? rect;
    const centered = rect.left + rect.width / 2 - width / 2;
    const left = Math.min(
      Math.max(centered, margin),
      Math.max(margin, viewportWidth - width - margin),
    );
    // Desktop navigation sits at the top; the mobile tab bar is fixed at the bottom.
    if (panelRect.top < viewportHeight / 2) {
      const top = Math.min(panelRect.bottom + 12, Math.max(margin, viewportHeight - 200));
      setPosition({ top, left, width });
    } else {
      const bottom = Math.max(viewportHeight - panelRect.top + 12, margin);
      setPosition({ bottom, left, width });
    }
  }, [current.key]);

  useLayoutEffect(() => {
    placeCard();
    window.addEventListener("resize", placeCard);
    window.addEventListener("scroll", placeCard, true);
    return () => {
      window.removeEventListener("resize", placeCard);
      window.removeEventListener("scroll", placeCard, true);
    };
  }, [placeCard]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onDone();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onDone]);

  const last = step === STEPS.length - 1;

  return (
    <div
      className="eh-tour"
      role="dialog"
      aria-modal="false"
      aria-label={t("tour.label")}
      style={{
        top: position.top,
        bottom: position.bottom,
        left: position.left,
        width: position.width,
      }}
    >
      <div className="eh-tour-head">
        <span
          className="eh-tour-step"
          aria-label={t("tour.progress", { current: step + 1, total: STEPS.length })}
        >
          {step + 1} / {STEPS.length}
        </span>
        <button type="button" className="eh-tour-skip" onClick={onDone}>
          {t("tour.skip")}
        </button>
      </div>
      <h3>{t(`nav.${current.key}`)}</h3>
      <p>{t(current.body)}</p>
      <div className="eh-tour-actions">
        <button
          type="button"
          className="eh-tour-secondary"
          disabled={step === 0}
          onClick={() => setStep((value) => Math.max(0, value - 1))}
        >
          {t("tour.previous")}
        </button>
        <button
          type="button"
          className="eh-tour-primary"
          onClick={() => {
            if (last) onDone();
            else setStep((value) => Math.min(STEPS.length - 1, value + 1));
          }}
        >
          {t(last ? "tour.done" : "tour.next")}
        </button>
      </div>
    </div>
  );
}
