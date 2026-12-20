import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { loadClips } from "./clips.mjs";

const dist = new URL("./dist/", import.meta.url);
const output = (name) => new URL(name, dist);
const html = readFileSync(output("index.html"), "utf8");
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const hrefs = Array.from(html.matchAll(/\bhref="([^"]+)"/g), (match) => match[1]);
const download = readme.match(
  /href="(https:\/\/github\.com\/[^"]+\/releases\/latest\/download\/[^"]+\.exe)"/,
)?.[1];

assert(
  download && hrefs.filter((link) => link === download).length === 3,
  "Keep navigation, hero and footer downloads in sync with README",
);
assert(html.includes("屏幕所及，随处可译") && html.includes("<h1"), "Missing static headline");
assert(
  html.includes('class="preview"') && html.includes('class="key-toggle"') && !html.includes("file:///"),
  "Missing initial trial markup or non-portable asset URL",
);
assert(
  Buffer.byteLength(html) < 64 * 1024 && !/;base64,|\.wav["']/.test(html),
  "Unexpected inline or eager media",
);
for (const href of hrefs.filter((h) => h.startsWith("#")))
  assert(html.includes('id="' + href.slice(1) + '"'), "Broken anchor " + href);
for (const [, name] of html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g))
  assert(existsSync(output(name)), "Missing " + name);
for (const [, srcset] of html.matchAll(/srcset="([^"]+)"/g)) {
  for (const candidate of srcset.split(",")) {
    const [name] = candidate.trim().split(/\s+/);
    assert(existsSync(output(name)), "Missing responsive image " + name);
  }
}
for (const name of ["share.jpg", "icon.png", "licenses.txt"])
  assert(statSync(output(name)).size > 0, "Missing " + name);

const clips = loadClips();
assert.equal(readdirSync(output("audio/")).length, clips.size);
for (const bytes of clips.values()) {
  const id = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  assert(readFileSync(output("audio/" + id + ".wav")).equals(bytes), "Invalid audio " + id);
}
const robots = readFileSync(output("robots.txt"), "utf8");
assert(robots.startsWith("User-agent: *\nAllow: /\n"));
if (process.env.SITE_URL) {
  const site = new URL(process.env.SITE_URL);
  assert(robots.split("\n").includes("Sitemap: " + new URL("sitemap.xml", site).href));
  const cover = new URL("share.jpg", site).href;
  assert(
    html.includes('rel="canonical" href="' + site.href + '"') &&
      html.includes('property="og:url" content="' + site.href + '"'),
  );
  assert(
    html.includes('property="og:image" content="' + cover + '"') &&
      html.includes('name="twitter:image" content="' + cover + '"'),
  );
  assert(
    readFileSync(output("sitemap.xml"), "utf8").includes(
      "<loc>" + site.href.replaceAll("&", "&amp;") + "</loc>",
    ),
  );
} else {
  assert(
    !html.includes('rel="canonical"') && !existsSync(output("sitemap.xml")) && !robots.includes("Sitemap:"),
    "Unexpected public URL in preview",
  );
  console.log("SITE_URL is unset. Canonical URL, absolute share URLs and sitemap are omitted.");
}
console.log(
  "Static site checked. HTML " +
    Buffer.byteLength(html) +
    " bytes, " +
    clips.size +
    " audio clips, 3 download links.",
);
