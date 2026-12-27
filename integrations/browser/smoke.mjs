// Uses the existing web workspace browser, with a disposable profile.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const { chromium } = createRequire(new URL("../../apps/web/package.json", import.meta.url))("@playwright/test");
const directory = resolve(process.argv[2] || ".");
const context = await chromium.launchPersistentContext("", {
  channel: "chromium",
  headless: true,
  locale: "en-US",
  args: ["--disable-extensions-except=" + directory, "--load-extension=" + directory],
});
try {
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.goto("chrome://extensions/");
  const id = await page.locator("extensions-item").filter({ hasText: "Endurance Hunters" }).getAttribute("id");
  assert.ok(id);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (/^https?:/.test(request.url())) errors.push(request.url());
  });
  await context.setOffline(true);
  await page.goto("chrome-extension://" + id + "/popup.html");
  const result = page.locator("#result");
  await page.getByText("Run", { exact: true }).waitFor();
  assert.match(await result.innerText(), /5:00/);
  assert.equal(await page.locator("tbody tr").count(), 10);
  await page.locator("input").first().fill("5,5");
  assert.equal(await page.locator("tbody tr").count(), 6);
  await page.locator("select").selectOption("5");
  assert.equal(await page.locator("tbody tr").count(), 2);
  for (const language of ["en", "ru"]) {
    for (const [i, slug] of ["pace", "watts-per-kg", "triathlon"].entries()) {
      await page.locator("nav button").nth(i).click();
      assert.equal(await page.locator("a").getAttribute("href"),
        "https://endurance-hunters.ru/" + (language === "en" ? "en/" : "") + "tools/" + slug);
      const output = await result.innerText();
      if (i === 0) assert.match(output, /9:05/);
      if (i === 1) assert.match(output, /3[.,]20/);
      if (i === 2) assert.match(output, /2:45:00/);
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= 390 && document.body.scrollHeight < 600));
    }
    await page.locator("nav button").nth(3).click();
    const input = page.locator('input[type="file"]');
    const open = async (name, text, expected) => {
      await input.setInputFiles({ name, mimeType: "application/xml", buffer: Buffer.from(text) });
      await page.waitForFunction(text => document.querySelector("#result").innerText.includes(text), expected);
      assert.doesNotMatch(await page.locator("body").innerText(), /45[.,]98765|2026-04-05/);
    };
    const t1 = "2026-04-05T06:00:00Z";
    const t2 = "2026-04-05T07:03:08Z";
    const point = (time, lat = "45.98765") => '<trkpt lat="' + lat + '" lon="0"><time>' + time + '</time></trkpt>';
    const gpx = (...points) => "<gpx><trk><trkseg>" + points.join("") + "</trkseg></trk></gpx>";
    await open("walk.gpx", gpx(point(t1), point(t1, "95"), point(t2)), "1:03:08");
    assert.deepEqual(await result.locator("strong").allTextContents(), ["2", "1", "1:03:08"]);
    await open("missing.gpx", gpx(point(t1), point(""), point(t2)), "—");
    const tcp = stamp => "<Trackpoint><Time>" + stamp + "</Time><Position><LatitudeDegrees>45.98765</LatitudeDegrees><LongitudeDegrees>0</LongitudeDegrees></Position></Trackpoint>";
    await open("track.tcx", '<TrainingCenterDatabase xmlns="urn:sample"><Activities><Activity><Lap><Track>'
      + tcp(t1) + tcp(t2) + "</Track></Lap></Activity></Activities></TrainingCenterDatabase>", "1:03:08");
    const invalid = language === "en" ? "Invalid" : "Некорректный";
    await open("bad.tcx", "<!DOCTYPE gpx>" + gpx(point(t1)), invalid);
    await open("huge.gpx", " ".repeat(5000001), "5 MB");
    await open("empty.gpx", gpx(point(t1, "NaN")), invalid);
    await page.locator("nav button").nth(2).click();
    await page.locator("#language").click();
  }
  await page.locator("input").first().fill("");
  assert.doesNotMatch(await result.innerText(), /2:45:00/);
  assert.deepEqual(errors, []);
  console.log("Chromium extension passed offline smoke checks in EN and RU");
} finally {
  await context.close();
}
