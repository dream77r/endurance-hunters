// Offline production smoke test. Requires caddy on PATH and a completed pnpm build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { JSDOM } from "jsdom";

const origin = process.env.VITE_PUBLIC_ORIGIN || "";
const local = "http://127.0.0.1:17892";
const config = (await readFile("../../deploy/Caddyfile", "utf8"))
  .replace(":80 {", local + " {")
  .replace("/srv/web", JSON.stringify(resolve("dist")));
const scratch = await mkdtemp(resolve(tmpdir(), "eh-caddy-"));
const caddy = spawn("caddy", ["run", "--config", "-", "--adapter", "caddyfile"], {
  env: { ...process.env, XDG_CONFIG_HOME: scratch, XDG_DATA_HOME: scratch },
  stdio: ["pipe", "inherit", "inherit"],
});
caddy.stdin.end(config);
async function get(path, status = 200) {
  const response = await fetch(local + path, { redirect: "manual", signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, status, path);
  return response;
}
try {
  for (let attempt = 0; attempt < 50; attempt++) {
    await delay(100);
    assert.equal(caddy.exitCode, null, "Caddy failed to start");
    try {
      await get("/");
      break;
    } catch (err) {
      if (attempt === 49) throw err;
    }
  }
  const paths = (await readdir("dist", { recursive: true }))
    .filter(file => file.endsWith(".html") && file !== "app.html")
    .map(file => "/" + file.replace(/(?:index)?\.html$/, "")).sort();
  // Matches publicPaths in src/tests/public-pages.test.ts (53 RU + 53 EN = 106).
  // Update together with public-pages.test.ts and deploy/Caddyfile when adding or removing public routes.
  assert.equal(paths.length, 106, "Expected 106 prerendered public pages");
  // The two large dictionaries should be independently cacheable on code-only releases.
  const bundles = await readdir("dist/assets");
  for (const lang of ["ru", "en"])
    assert.ok(bundles.some(name => name.startsWith("messages-" + lang + "-") && name.endsWith(".js")), lang);
  // Even a stray build artifact must not expose an unpublished route.
  const pattern = new RegExp(config.match(/@page path_regexp page (\S+)/)[1]);
  const wrongSections = paths.filter(path => /\/(tools|guides)\//.test(path))
    .map(path => path.replace(/\/(tools|guides)\//, (_, section) => section === "tools" ? "/guides/" : "/tools/"));
  // Cross-section /tools/ <-> /guides/ swaps must stay off the allowlist and return 404.
  assert.equal(wrongSections.length, 86, "Expected 86 cross-section /tools/ <-> /guides/ paths");
  for (const url of [...wrongSections, "/guides/unknown", "/tools/unknown"]) {
    assert.ok(!pattern.test(url), "not on the public allowlist " + url);
    await get(url, 404);
  }
  const graph = new Map();
  const assets = new Set();
  const titles = new Set();
  const robots = await get("/robots.txt");
  assert.match(robots.headers.get("content-type"), /^text\/plain/);
  const rules = await robots.text();
  assert.match(rules, /User-agent: GPTBot\nDisallow: \/\n/);
  assert.match(rules, /User-agent: OAI-SearchBot\nDisallow: \/api\/\nDisallow: \/mcp\/\nDisallow: \/oauth\/\nAllow: \/\n/);
  assert.match(rules, /User-agent: \*\nDisallow: \/api\/\nDisallow: \/mcp\/\nDisallow: \/oauth\/\nAllow: \/\n/);
  if (origin) {
    assert.ok(rules.includes("Sitemap: " + origin + "/sitemap.xml"));
    const xml = await get("/sitemap.xml");
    assert.match(xml.headers.get("content-type"), /xml/);
    const sitemap = new JSDOM(await xml.text(), { contentType: "application/xml" }).window.document;
    assert.deepEqual([...sitemap.querySelectorAll("loc")].map(el => el.textContent).sort(), paths.map(p => origin + p));
  } else {
    assert.doesNotMatch(rules, /Sitemap:/);
    await get("/sitemap.xml", 404);
  }
  for (const path of paths) {
    const response = await get(path);
    assert.match(response.headers.get("content-type"), /^text\/html/);
    const { window } = new JSDOM(await response.text());
    const doc = window.document;
    titles.add(doc.title);
    const links = [...doc.querySelectorAll('a[href^="/"]')].map(a => a.getAttribute("href").split(/[?#]/)[0]);
    graph.set(path, links.filter(url => paths.includes(url)));
    for (const url of links) {
      if (/^\/(en\/)?(tools|workouts|guides|widgets|integrations)(?:\/|$)/.test(url))
        assert.ok(paths.includes(url), path + " links to missing " + url);
    }
    assert.doesNotMatch(doc.querySelector("main").textContent, /\b(?:guides|lab|discovery|hub|summaryCard|racePlan|builder|widgets)\.[a-zA-Z][a-zA-Z0-9-]*\./, path);
    assert.equal(doc.documentElement.lang, path.startsWith("/en/") ? "en" : "ru");
    assert.ok(doc.head.querySelector('link[rel="stylesheet"][href$=".css"]'), path + " needs CSS without JavaScript");
    const fonts = [...doc.head.querySelectorAll('link[rel="preload"][as="font"][crossorigin]')];
    const subsets = doc.documentElement.lang === "ru" ? ["latin", "cyrillic"] : ["latin"];
    assert.deepEqual(fonts.map(font => font.href), subsets.map(subset => `/fonts/jetbrains-mono/${subset}.woff2`));
    for (const font of fonts) assets.add(font.href);
    assert.ok(doc.querySelector("main").textContent.length > 200, path);
    if (path.endsWith("/workouts")) assert.equal(doc.querySelectorAll("a[download]").length, 24);
    if (path.endsWith("/tools")) assert.ok(doc.querySelector("#run table"));
    if (path.endsWith("/")) {
      const prefix = path === "/" ? "docs/ru/" : "";
      for (const file of ["README.md", "CONTRIBUTING.md"]) {
        assert.ok(doc.querySelector(`a[href$="/blob/main/${prefix}${file}"]`));
      }
    }
    if (path.endsWith("/ai")) assert.ok(doc.querySelector("#support a[href]"));
    assert.equal(doc.querySelectorAll("h1").length, 1, path);
    if (!path.endsWith("/")) assert.ok(doc.querySelector("main h1")?.textContent, path);
    assert.equal(doc.querySelector("link[rel=canonical]")?.href, origin ? origin + path : undefined);
    assert.equal(doc.querySelectorAll("link[hreflang]").length, origin ? 3 : 0);
    assert.equal(doc.querySelectorAll("meta[name=robots]").length, origin ? 0 : 1);
    if (origin) {
      const image = doc.querySelector('meta[property="og:image"]').content;
      assert.match((await get(new URL(image).pathname)).headers.get("content-type"), /^image\/png/);
    }
    for (const node of doc.querySelectorAll("script[src], link[rel=stylesheet], link[rel=modulepreload]")) {
      assets.add(node.getAttribute("src") ?? node.getAttribute("href"));
    }
    window.close();
  }
  for (const asset of assets) await get(asset);
  assert.equal(titles.size, paths.length);
  const reachable = new Set(["/"]);
  for (const path of reachable) for (const link of graph.get(path)) reachable.add(link);
  assert.deepEqual([...reachable].sort(), paths, "orphan public pages");
  for (const path of ["/calendar", "/stats", "/settings", "/dream", "/admin", "/coach", "/clubs",
    "/community", "/pro", "/oauth/consent", "/c/sample", "/coaches/example/showcase"]) {
    const response = await get(path);
    assert.match(response.headers.get("x-robots-tag"), /noindex/);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.doesNotMatch(await response.text(), /canonical|<main|application\/ld\+json/);
  }
  for (const path of ["/missing", "/en/missing", "/assets/missing.js", "/app.html", "/privacy.html", "/tools/ghost", "/guides/unknown", "/en/tools/xyz", "/en/workouts/1", "/tools/pace.html", "/tools/pace/private"]) {
    await get(path, 404);
  }
  if (process.argv.includes("--browser")) {
    const { chromium } = await import("@playwright/test");
    const browser = await chromium.launch();
    try {
      for (const [path, width] of [["/tools", 375], ["/tools", 390], ["/en/workouts", 320], ["/tools/pace", 1280]]) {
        const page = await browser.newPage({ viewport: { width, height: 844 } });
        let blocked = false;
        await page.route("**/*", async route => {
          const url = new URL(route.request().url());
          if (url.href === "https://api.github.com/repos/dream77r/endurance-hunters") {
            await delay(250);
            return route.fulfill({ json: { stargazers_count: 3 } });
          }
          if (url.origin !== local || url.pathname.startsWith("/api/")) return route.abort();
          if (/\/(Tools|Workouts|Resource)Page-.*\.js$/.test(url.pathname)) {
            blocked = true;
            await delay(400);
          }
          await route.continue();
        });
        await page.addInitScript(() => {
          // Observe what a reader can see before the interactive controls are ready.
          window.articleSamples = [];
          function sample() {
            const main = document.querySelector("main");
            if (document.readyState !== "loading") window.articleSamples.push(main?.offsetTop ?? -1);
            requestAnimationFrame(sample);
          }
          requestAnimationFrame(sample);
        });
        await page.goto(local + path);
        await page.waitForLoadState("networkidle");
        await page.locator("details.journal-menu").waitFor({ timeout: 5000 });
        if (origin === "https://endurance-hunters.ru") {
          await page.locator(".github-pill-stars").first().waitFor({ timeout: 5000 });
        }
        const samples = await page.evaluate(() => window.articleSamples);
        assert.ok(blocked && samples.length > 1, "test must observe a delayed route");
        assert.ok(!samples.includes(-1), path + " lost its static content during startup");
        assert.ok(Math.max(...samples) - Math.min(...samples) <= 2, path + " changed its main offset");
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }
  console.log("Public pages, metadata, crawl policy, private shell and 404s passed");
} finally {
  if (caddy.kill()) await new Promise(done => caddy.once("close", done));
  await rm(scratch, { recursive: true, force: true });
}
