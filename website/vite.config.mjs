import { defineConfig, normalizePath, runnerImport } from "vite";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { loadClips } from "./clips.mjs";

const file = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const desktop = normalizePath(file("../src/"));
// The browser entry already builds these styles. The markup-only runner has no CSS pipeline.
const skipStyles = {
  name: "readray-trial-html",
  enforce: "pre",
  resolveId(id) {
    if (id.endsWith(".css")) return "\0trial-style";
  },
  load(id) {
    if (id === "\0trial-style") return "export {}";
  },
};
const origin = process.env.SITE_URL ? new URL(process.env.SITE_URL) : null;
if (
  origin &&
  (!/^https?:$/.test(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    !origin.pathname.endsWith("/"))
)
  throw Error("SITE_URL must be an absolute site URL ending in /");

// Use the same markup and card CSS as the app, scoped to the demo roots.
// Light DOM keeps the native text selection API working for phrase lookup.
const scope = {
  postcssPlugin: "scope-desktop-styles",
  Once(root) {
    const fromDesktop = (node) => normalizePath(node.source?.input.file || "").startsWith(desktop);
    root.walkAtRules((rule) => {
      if (!fromDesktop(rule)) return;
      if (
        rule.name === "font-face" ||
        (rule.name === "media" && rule.params.includes("prefers-color-scheme"))
      )
        rule.remove();
      else if (rule.name === "media" && rule.params.includes("875px")) rule.params = "(max-width: 940px)";
    });
    root.walkRules((rule) => {
      if (!fromDesktop(rule) || rule.parent.name?.endsWith("keyframes")) return;
      rule.selectors = rule.selectors.map((s) => ":where([data-embed]) " + s.replaceAll(":root", ".rr"));
    });
  },
};

function websiteAssets() {
  const clips = loadClips();
  const sources = new Map();
  const urls = {};
  for (const [text, bytes] of clips) {
    const name = "audio/" + createHash("sha256").update(bytes).digest("hex").slice(0, 16) + ".wav";
    sources.set(name, bytes);
    urls[text.toLowerCase()] = name;
  }
  if (sources.size !== 33 || Object.keys(urls).length !== 33)
    throw Error("Missing or duplicated speech clips");
  const speech = {
    name: "readray-trial-speech",
    enforce: "pre",
    resolveId(id, importer) {
      if (id === "virtual:clips") return "\0" + id;
      if (id === "../speech" && importer && normalizePath(importer).startsWith(desktop))
        return file("src/demo/speech.ts");
    },
    load(id) {
      if (id === "\0virtual:clips") return "export default " + JSON.stringify(urls);
    },
  };
  return {
    ...speech,
    name: "readray-website",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const audio = sources.get(req.url?.slice(1));
        if (!audio) return next();
        res.setHeader("Content-Type", "audio/wav");
        res.end(audio);
      });
    },
    generateBundle(_, bundle) {
      for (const [name, source] of sources) this.emitFile({ type: "asset", fileName: name, source });
      for (const chunk of Object.values(bundle))
        if (
          chunk.type === "chunk" &&
          Object.keys(chunk.modules).some((id) => id.includes("@tauri-apps") || id === desktop + "speech.ts")
        )
          this.error("Desktop APIs must not ship in the website");
      const notices = [
        "LICENSE",
        "licenses/Geist-OFL.txt",
        "licenses/Newsreader-OFL.txt",
        "licenses/Inter-OFL.txt",
        "node_modules/react/LICENSE",
        "node_modules/react-dom/LICENSE",
      ];
      this.emitFile({
        type: "asset",
        fileName: "licenses.txt",
        source: notices.map((name) => name + "\n\n" + readFileSync(file("../" + name), "utf8")).join("\n\n"),
      });
      this.emitFile({
        type: "asset",
        fileName: "robots.txt",
        source: "User-agent: *\nAllow: /\n" + (origin ? "\nSitemap: " + new URL("sitemap.xml", origin).href + "\n" : ""),
      });
      if (origin)
        this.emitFile({
          type: "asset",
          fileName: "sitemap.xml",
          source:
            '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' +
            origin.href.replaceAll("&", "&amp;") +
            "</loc></url></urlset>",
        });
    },
    async transformIndexHtml(html, { server, bundle }) {
      // Reuse the live components at build time. The deployed site remains purely static.
      const entry = "/src/demo/prerender.tsx";
      const trial = server
        ? await server.ssrLoadModule(entry)
        : (await runnerImport(entry, {
            root: file("./"),
            esbuild: { jsx: "automatic" },
            plugins: [speech, skipStyles],
          })).module;
      const tags = [];
      const demo = Object.values(bundle ?? {}).find(
        (chunk) => chunk.isDynamicEntry && chunk.facadeModuleId?.endsWith("/demo/index.tsx"),
      );
      if (demo)
        tags.push({
          tag: "link",
          injectTo: "head",
          attrs: { rel: "modulepreload", href: "./" + demo.fileName, fetchpriority: "low" },
        });
      if (origin) {
        const image = new URL("share.jpg", origin).href;
        tags.push(
          { tag: "link", attrs: { rel: "canonical", href: origin.href } },
          { tag: "meta", attrs: { property: "og:url", content: origin.href } },
          { tag: "meta", attrs: { property: "og:image", content: image } },
          { tag: "meta", attrs: { name: "twitter:image", content: image } },
        );
      }
      return { html: html.replace("<!--trial-->", () => trial.renderTrial()), tags };
    },
  };
}

export default defineConfig({
  appType: "mpa",
  base: "./",
  plugins: [websiteAssets()],
  css: { postcss: { plugins: [scope] } },
  resolve: { alias: { "/branding": file("../public/branding") } },
  esbuild: { jsx: "automatic" },
  server: { open: false },
  build: { assetsInlineLimit: 0 },
});
