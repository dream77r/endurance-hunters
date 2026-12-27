// Run from apps/web. A fresh destination keeps previous exports and stray files out of releases.
import assert from "node:assert/strict";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "vite";

assert.ok(process.argv[2], "Pass a new output directory");
const dest = resolve(process.argv[2]);
await mkdir(dest);
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  appType: "custom",
});
try {
  const { widgetKinds, widgetDocument } = await server.ssrLoadModule("/src/tools/widgets.ts");
  const { rides, rideFiles } = await server.ssrLoadModule("/src/workouts/rides.ts");
  const packs = {
    "club-widgets": {
      help: "Open an HTML file locally, or host it on your site. No network connection is needed.\nОткройте HTML на компьютере или разместите у себя на сайте. Интернет для расчёта не нужен.\nhttps://endurance-hunters.ru/widgets",
      files: ["ru", "en"].flatMap(lang => widgetKinds.map(kind => [kind + "-" + lang + ".html", widgetDocument(kind, lang)])),
    },
    "indoor-rides": {
      help: "Each ride has two formats. Import one of them and check the intervals before riding.\nУ каждой тренировки два формата. Импортируйте один и проверьте интервалы перед заездом.\nhttps://endurance-hunters.ru/workouts",
      files: rides.flatMap(ride => rideFiles(ride).map(({ filename, href }) => [filename, decodeURIComponent(href.slice(href.indexOf(",") + 1))])),
    },
  };
  for (const [name, { files, help }] of Object.entries(packs)) {
    const dir = join(dest, name);
    await mkdir(dir);
    await copyFile("../../LICENSE", join(dir, "LICENSE"));
    const source = "https://github.com/dream77r/endurance-hunters/tree/community-kit-v1.0.0/apps/web/src";
    await writeFile(join(dir, "README.txt"), "Endurance Hunters\n\n" + help + "\n\nAGPL-3.0-only\n" + source + "\n");
    for (const [file, data] of files) {
      assert.match(file, /^[a-z0-9-]+\.(html|mrc|zwo)$/);
      assert.ok(data.length > 100);
      await writeFile(join(dir, file), data, { flag: "wx" });
    }
    console.log(name, files.length);
  }
} finally {
  await server.close();
}
