import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

type PopoverPosition = { top: number; left: number; width: number };

/**
 * Calm contextual hint: a small `?` button that toggles a short popover.
 * Closes on a second click, Escape, or a click outside the widget.
 */
export function HelpTip({ text, label }: { text: string; label?: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<PopoverPosition | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLSpanElement>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: Event) {
      if (root.current && event.target instanceof Node && !root.current.contains(event.target)) {
        setOpen(false);
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("mousedown", closeOutside);
    document.addEventListener("click", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("mousedown", closeOutside);
      document.removeEventListener("click", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    function place() {
      const button = buttonRef.current;
      if (!button) return;
      const margin = 16;
      const viewportWidth = window.innerWidth || 1024;
      const viewportHeight = window.innerHeight || 768;
      const width = Math.min(288, Math.max(160, viewportWidth - margin * 2));
      const rect = button.getBoundingClientRect();
      const centered = rect.left + rect.width / 2 - width / 2;
      const left = Math.min(
        Math.max(centered, margin),
        Math.max(margin, viewportWidth - width - margin),
      );
      const height = popoverRef.current?.offsetHeight || 96;
      let top = rect.bottom + 8;
      if (top + height > viewportHeight - margin && rect.top - height - 8 >= margin) {
        top = rect.top - height - 8;
      }
      top = Math.max(margin, Math.min(top, Math.max(margin, viewportHeight - height - margin)));
      setPosition({ top, left, width });
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  return (
    <span className="help-tip" ref={root}>
      <button
        ref={buttonRef}
        type="button"
        className="help-tip-button"
        aria-label={label ?? t("helpTip.label")}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        ?
      </button>
      {open && (
        <span
          ref={popoverRef}
          id={popoverId}
          role="tooltip"
          className="help-tip-popover"
          style={position ? { top: position.top, left: position.left, width: position.width } : undefined}
        >
          {text}
        </span>
      )}
    </span>
  );
}
