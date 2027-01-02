import type { KeyboardEvent } from "react";

/** Roving tabindex value for a tab inside a tablist. */
export function rovingTabIndex(active: boolean): 0 | -1 {
  return active ? 0 : -1;
}

/**
 * Arrow/Home/End keyboard navigation for a tablist with roving tabindex.
 * Focuses and activates the next enabled tab, wrapping at both ends.
 */
export function onRovingTabKeyDown(
  event: KeyboardEvent<HTMLElement>,
): void {
  const { key } = event;
  const list = event.currentTarget.closest('[role="tablist"]');
  if (!list) return;
  const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]')).filter(
    (tab) => !tab.disabled && tab.getAttribute("aria-disabled") !== "true",
  );
  if (tabs.length === 0) return;
  const current = tabs.indexOf(event.currentTarget as HTMLButtonElement);
  let nextIndex: number | null = null;
  if (key === "Home") nextIndex = 0;
  else if (key === "End") nextIndex = tabs.length - 1;
  else if (key === "ArrowRight" || key === "ArrowDown") nextIndex = (current + 1) % tabs.length;
  else if (key === "ArrowLeft" || key === "ArrowUp") nextIndex = (current - 1 + tabs.length) % tabs.length;
  if (nextIndex === null) return;
  event.preventDefault();
  const next = tabs[nextIndex];
  next.focus();
  next.click();
}
