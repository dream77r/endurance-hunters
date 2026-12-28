import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { INPUT } from "../styles";
import { formatTimezoneOption, timezoneGroups } from "../timezones";

export function TimezoneSelect({
  value,
  onChange,
  disabled,
  allowAuto,
  autoLabel,
  id,
  ariaLabel,
}: {
  value: string;
  onChange: (zone: string) => void;
  disabled?: boolean;
  allowAuto?: boolean;
  autoLabel?: string;
  id?: string;
  ariaLabel?: string;
}) {
  const { t } = useTranslation();
  const { popular, all } = useMemo(() => timezoneGroups(value), [value]);
  return (
    <select
      id={id}
      aria-label={ariaLabel}
      className={INPUT}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {allowAuto && <option value="">{autoLabel ?? t("profile.timezoneAuto")}</option>}
      <optgroup label={t("profile.timezonePopular")}>
        {popular.map((zone) => (
          <option key={zone} value={zone}>
            {formatTimezoneOption(zone)}
          </option>
        ))}
      </optgroup>
      <optgroup label={t("profile.timezoneAll")}>
        {all.map((zone) => (
          <option key={zone} value={zone}>
            {formatTimezoneOption(zone)}
          </option>
        ))}
      </optgroup>
    </select>
  );
}
