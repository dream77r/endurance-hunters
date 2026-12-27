// Offline production smoke test. Requires caddy on PATH and a completed pnpm build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
  const paths = ["/", "/library", "/privacy", "/ai", "/tools", "/workouts", "/en/", "/en/library", "/en/privacy", "/en/ai", "/en/tools", "/en/workouts"];
  const robots = await get("/robots.txt");
  assert.match(robots.headers.get("content-type"), /^text\/plain/);
  const rules = await robots.text();
  assert.match(rules, /User-agent: GPTBot\nDisallow: \/\n/);
  assert.match(rules, /User-agent: \*\nAllow: \/\n/);
  if (origin) {
    assert.ok(rules.includes("Sitemap: " + origin + "/sitemap.xml"));
    const xml = await get("/sitemap.xml");
    assert.match(xml.headers.get("content-type"), /xml/);
    const sitemap = new JSDOM(await xml.text(), { contentType: "application/xml" }).window.document;
    assert.deepEqual([...sitemap.querySelectorAll("loc")].map(el => el.textContent), paths.map(p => origin + p));
  } else {
    assert.doesNotMatch(rules, /Sitemap:/);
    await get("/sitemap.xml", 404);
  }
  for (const path of paths) {
    const doc = new JSDOM(await (await get(path)).text()).window.document;
    assert.equal(doc.documentElement.lang, path.startsWith("/en/") ? "en" : "ru");
    assert.ok(doc.querySelector("main").textContent.length > 200, path);
    if (path.endsWith("/workouts")) assert.equal(doc.querySelectorAll("a[download]").length, 8);
    if (path.endsWith("/tools")) assert.ok(doc.querySelector("#run table"));
    if (path.endsWith("/")) {
      const prefix = path === "/" ? "docs/ru/" : "";
      for (const file of ["README.md", "CONTRIBUTING.md"]) {
        assert.ok(doc.querySelector(`a[href$="/blob/main/${prefix}${file}"]`));
      }
    }
    if (path.endsWith("/ai")) assert.ok(doc.querySelector("#support a[href]"));
    assert.ok(doc.querySelectorAll("h1").length === 1);
    assert.equal(doc.querySelector("link[rel=canonical]")?.href, origin ? origin + path : undefined);
    assert.equal(doc.querySelectorAll("link[hreflang]").length, origin ? 3 : 0);
    assert.equal(doc.querySelectorAll("meta[name=robots]").length, origin ? 0 : 1);
    if (origin) {
      const image = doc.querySelector('meta[property="og:image"]').content;
      assert.match((await get(new URL(image).pathname)).headers.get("content-type"), /^image\/png/);
    }
    for (const node of doc.querySelectorAll("script[src], link[rel=stylesheet]")) {
      await get(node.getAttribute("src") ?? node.getAttribute("href"));
    }
  }
  for (const path of ["/calendar", "/stats", "/settings", "/dream", "/admin", "/coach", "/clubs",
    "/community", "/pro", "/oauth/consent", "/c/sample", "/coaches/example/showcase"]) {
    const response = await get(path);
    assert.match(response.headers.get("x-robots-tag"), /noindex/);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.doesNotMatch(await response.text(), /canonical|<main|application\/ld\+json/);
  }
  for (const path of ["/missing", "/en/missing", "/assets/missing.js", "/app.html", "/privacy.html"]) {
    await get(path, 404);
  }
  console.log("Public pages, metadata, crawl policy, private shell and 404s passed");
} finally {
  if (caddy.kill()) await new Promise(done => caddy.once("close", done));
  await rm(scratch, { recursive: true, force: true });
}
