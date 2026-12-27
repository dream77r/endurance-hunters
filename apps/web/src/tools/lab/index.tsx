import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { BODY, CARD, INPUT, LABEL, SECONDARY_BUTTON, SECTION_TITLE } from "../../styles";
import { clock } from "../race";
import { calculate, calculators, fieldFor, parseField, type Format } from "./calculate";
import { labSlugs, type LabSlug } from "./catalog";

function formatResult(value: number, format: Format, language: string) {
  if (format === "number") return value.toLocaleString(language, { maximumFractionDigits: 2 });
  if (format === "clock") {
    return [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60]
      .map(part => String(part).padStart(2, "0")).join(":");
  }
  if (format === "split") {
    const tenths = Math.round(value * 10);
    const fraction = (tenths % 10 / 10).toLocaleString(language).slice(1);
    return clock(Math.floor(tenths / 10)) + fraction;
  }
  return clock(value);
}

function Calculator({ slug }: { slug: LabSlug }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const { fields, formats } = calculators[slug];
  const initial = fields.map(field => field.initial);
  const [values, setValues] = useState(initial);
  const result = calculate(slug, values);
  const inputs = fields.map((_, index) => fieldFor(slug, index, values));
  const invalid = inputs.map((field, index) => parseField(field, values[index]) === null);
  const key = "lab." + slug;
  function change(index: number, value: string) {
    const next = [...values];
    next[index] = value;
    if (inputs[index].kind === "unit") {
      const unit = Number(value);
      const converted = result?.[unit];
      next[0] = converted === undefined ? "" : unit < 2 ? clock(converted) : String(Number(converted.toFixed(3)));
    }
    setValues(next);
  }
  return (
    <section className={CARD + " space-y-5"} aria-label={t(key + ".heading")}>
      {inputs.some(field => field.kind === "duration") && <p className={BODY}>{t("lab.hint")}</p>}
      <div className={"grid gap-3 " + (inputs.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
        {inputs.map(({ kind, min, max }, index) => {
          const fieldId = id + "-" + index;
          const message = kind === "start" ? t("lab.clockError")
            : kind === "duration" ? t("lab.timeError", { min: clock(min), max: clock(max) })
            : t(kind === "integer" ? "lab.integer" : "lab.range", {
                min: min.toLocaleString(i18n.language), max: max.toLocaleString(i18n.language),
              });
          return (
            <div className="flex min-w-0 flex-col gap-2" key={index}>
              <label className={LABEL} htmlFor={fieldId}>{t(key + ".inputs." + index)}</label>
              {kind === "unit"
                ? <select id={fieldId} className={INPUT} value={values[index]} onChange={e => change(index, e.target.value)}>
                    {formats.map((_, unit) => <option key={unit} value={unit}>{t("lab.units." + unit)}</option>)}
                  </select>
                : <input id={fieldId} className={INPUT} value={values[index]} maxLength={12}
                    inputMode={kind === "decimal" ? "decimal" : kind === "integer" ? "numeric" : "text"}
                    aria-invalid={invalid[index]} aria-describedby={invalid[index] ? fieldId + "-error" : undefined}
                    onChange={e => change(index, e.target.value)} />}
              {invalid[index] && <p id={fieldId + "-error"} className="text-xs text-[var(--eh-error)]">{message}</p>}
            </div>
          );
        })}
      </div>
      <div role="status" aria-atomic="true">
        {result ? (
          <dl className="grid gap-4 rounded-xl bg-[var(--eh-blush)] p-4 sm:grid-cols-2">
            {result.map((value, index) => (
              <div key={index}>
                <dt className={BODY}>{t(key + ".outputs." + index)}</dt>
                <dd className="break-words text-lg font-bold tabular-nums">{formatResult(value, formats[index], i18n.language)}</dd>
              </div>
            ))}
          </dl>
        ) : <p className="text-sm text-[var(--eh-error)]">{t(invalid.includes(true) ? "lab.invalid" : key + ".error")}</p>}
      </div>
      <button className={SECONDARY_BUTTON} type="button" onClick={() => setValues(initial)}>{t("lab.reset")}</button>
      <div>
        <h2 className={SECTION_TITLE}>{t("lab.method")}</h2>
        <p className={BODY}>{t(key + ".method")}</p>
      </div>
      <div>
        <h2 className={SECTION_TITLE}>{t("lab.example")}</h2>
        <p className={BODY}>{t(key + ".exampleText")}</p>
      </div>
    </section>
  );
}

export function LabCalculator({ slug }: { slug: string }) {
  const match = labSlugs.find(name => name === slug);
  return match ? <Calculator key={match} slug={match} /> : null;
}
