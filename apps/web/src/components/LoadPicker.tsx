import { useTranslation } from "react-i18next";
import { loads, type LoadFilter } from "../workoutTemplates";
import { INPUT, LABEL } from "../styles";

export function LoadPicker({ value, onChange }: { value: LoadFilter; onChange: (value: LoadFilter) => void }) {
  const { t } = useTranslation();
  return <label className="lib-level-select">
    <span className={LABEL}>{t("effort.label")}</span>
    <select className={INPUT + " !min-h-[40px] !py-1 text-sm"} value={value}
      onChange={event => onChange(event.target.value as LoadFilter)}>
      {loads.map(load => <option key={load} value={load}>{t("effort." + load)}</option>)}
    </select>
  </label>;
}
