import { useTranslation } from "react-i18next";
import { GuidesPage } from "../guides/GuidesPage";
import { coreToolSlugs, fileToolSlugs, resourceSections } from "../resources";
import { Link } from "../router";
import { BODY, PAGE, SECONDARY_BUTTON } from "../styles";
import { LabCalculator } from "../tools/lab";
import { labGroups, labSlugs } from "../tools/lab/catalog";
import { BuilderPage } from "./BuilderPage";
import { FileToolPanel } from "./FileToolsPage";
import { IntegrationsPage } from "./IntegrationsPage";
import { RacePlanPage } from "./RacePlanPage";
import { SummaryPage } from "./SummaryPage";
import { CoreCalculator } from "./ToolsPage";
import { WidgetsPage } from "./WidgetsPage";

export function ResourcePage({ path }: { path: string }) {
  const { t } = useTranslation();
  const section = resourceSections.get(path);
  if (!section) return null;
  const slug = path.split("/")[2];
  if (path.startsWith("/guides")) return <GuidesPage slug={slug} />;
  if (path === "/workouts/builder") return <BuilderPage />;
  if (path === "/widgets") return <WidgetsPage />;
  if (path === "/integrations") return <IntegrationsPage />;
  if (path === "/tools/race-plan") return <RacePlanPage />;
  if (path === "/tools/summary") return <SummaryPage />;
  const core = coreToolSlugs.find(value => value === slug);
  const fileTool = fileToolSlugs.find(value => value === slug);
  const lab = labSlugs.find(value => value === slug);
  const group = lab ? labGroups[lab] : core === "watts-per-kg" ? "bike" : core === "triathlon" ? "multi" : "run";
  return <main className={PAGE + " space-y-5"}>
    <Link className={BODY + " underline underline-offset-4"} to="/tools">← {t("discovery.more")}</Link>
    <header className="max-w-3xl space-y-3">
      <h1 className="text-2xl font-bold">{t(section + ".heading")}</h1>
      <p className={BODY}>{t(section + ".intro")}</p>
    </header>
    <noscript>{t("discovery.nojs")}</noscript>
    {core ? <>
      <CoreCalculator slug={core} />
      <p className={BODY}>{t(section + ".example")}</p>
    </> : fileTool ? <>
      <FileToolPanel slug={fileTool} />
      <p className={BODY}>{t(section + ".example")}</p>
    </> : <LabCalculator slug={slug} />}
    <h3 className="font-bold">{t("discovery.related")}</h3>
    <nav className="flex flex-wrap gap-2">
      {core === "tcx-to-gpx" || fileTool ? <>
        {fileToolSlugs.filter(id => id !== slug).map(id =>
          <Link key={id} className={SECONDARY_BUTTON} to={"/tools/" + id}>{t("fileTools." + id + ".heading")}</Link>)}
        <Link to="/guides/fit-gpx-tcx" className={SECONDARY_BUTTON}>{t("guides.fit-gpx-tcx.heading")}</Link>
      </> :
        labSlugs.filter(id => labGroups[id] === group && id !== slug).slice(0, 3).map(id =>
          <Link key={id} className={SECONDARY_BUTTON} to={"/tools/" + id}>{t("lab." + id + ".heading")}</Link>)}
    </nav>
  </main>;
}
