import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { JSDOM } from "jsdom";
import { createServer, loadEnv } from "vite";

const origin = loadEnv("production", process.cwd()).VITE_PUBLIC_ORIGIN || "";
if (origin && (!origin.startsWith("https://") || new URL(origin).origin !== origin)) {
  throw new Error("VITE_PUBLIC_ORIGIN must be a bare HTTPS origin without a trailing slash");
}
const shell = await readFile("dist/index.html", "utf8");
await writeFile("dist/app.html", shell);
const server = await createServer({
  configFile: false,
  esbuild: { jsx: "automatic" },
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom",
  optimizeDeps: { noDiscovery: true },
});
try {
  const { publicPaths, renderPage } = await server.ssrLoadModule("/src/prerender.tsx");
  for (const path of publicPaths) {
    const dom = new JSDOM(shell);
    await renderPage(dom.window.document, path, origin);
    const file = "dist" + path + (path.endsWith("/") ? "index.html" : ".html");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, dom.serialize());
    dom.window.close();
  }
  if (origin) {
    const urls = publicPaths.map(path => `  <url><loc>${origin}${path}</loc></url>`).join("\n");
    await writeFile("dist/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`);
  }
  await writeFile("dist/robots.txt", `User-agent: GPTBot
Disallow: /

User-agent: OAI-SearchBot
Disallow: /api/
Disallow: /mcp/
Disallow: /oauth/
Allow: /

User-agent: *
Disallow: /api/
Disallow: /mcp/
Disallow: /oauth/
Allow: /
${origin ? "\nSitemap: " + origin + "/sitemap.xml\n" : ""}`);
} finally {
  await server.close();
}
