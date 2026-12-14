import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { languages, messages, localePath, translate } from "../web/i18n.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = resolve(process.argv[2] ?? join(root, "dist/web"));
const publicUrl = "https://francy02.github.io/deep-rock-galactic-save-lab/";
const repoUrl = "https://github.com/Francy02/deep-rock-galactic-save-lab";
const repoLabel = new URL(repoUrl).pathname;
const assets = ["app.mjs", "gvas.mjs", "i18n.mjs", "images.mjs", "language.js", "save.mjs", "save-format.json", "styles.css",
  "raleway-latin.woff2", "raleway-latin-ext.woff2", "raleway-OFL.txt",
  "abel-latin.woff2", "abel-OFL.txt",
  "barlow-condensed-latin.woff2", "barlow-condensed-latin-ext.woff2", "barlow-condensed-OFL.txt",
  "github.svg", "pickaxe.svg", "save-icon.svg", "favicon.png", "apple-touch-icon.png"];
const template = await readFile(join(root, "web/index.html"), "utf8");

function escape(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

await mkdir(out, { recursive: true });
await Promise.all([
  ...assets.map((name) => copyFile(join(root, "web", name), join(out, name))),
  ...["game_data.json", "LICENSE"].map((name) => copyFile(join(root, name), join(out, name))),
  cp(join(root, "web/locales"), join(out, "locales"), { recursive: true }),
  cp(join(root, "web/img"), join(out, "img"), { recursive: true }),
]);

const locales = Object.keys(languages);
const urlFor = (locale) => new URL(localePath(locale), publicUrl).href;
const alternates = [...locales.map((locale) => [locale, urlFor(locale)]), ["x-default", publicUrl]]
  .map(([code, url]) => `  <link rel="alternate" hreflang="${escape(code)}" href="${escape(url)}">`).join("\n");

await Promise.all(locales.map(async (locale) => {
  const isDefault = locale === "en";
  const prefix = isDefault ? "./" : "../";
  const output = join(out, localePath(locale));
  await mkdir(output, { recursive: true });
  const translations = messages[locale];
  const languageLinks = locales.map((code) => (
    `<a href="${prefix + localePath(code)}" hreflang="${escape(code)}" lang="${escape(code)}"` +
    ` data-locale="${escape(code)}"${code === locale ? ' aria-current="true"' : ""}>${escape(languages[code])}</a>`
  )).join("\n");
  const languageScript = isDefault
    ? `<script src="./language.js" data-locales="${escape(locales.join(" "))}"></script>\n  `
    : "";
  const variables = {
    ...translations, locale, prefix, canonical: urlFor(locale), repoUrl, repoLabel,
    auto: isDefault ? "true" : "false", languageName: languages[locale],
    seasonKicker: translate(locale, "seasonPattern", { number: "07" }),
  };
  const html = template.replace(/\{\{([a-zA-Z]+)\}\}/g, (_, key) => {
    if (key === "alternates") return alternates;
    if (key === "languageLinks") return languageLinks;
    if (key === "languageScript") return languageScript;
    if (!Object.hasOwn(variables, key)) throw new Error(`Missing template value: ${locale}.${key}`);
    return escape(variables[key]);
  });
  await writeFile(join(output, "index.html"), html);
}));

const urls = locales.map((locale) => `  <url><loc>${escape(urlFor(locale))}</loc></url>`).join("\n");
await writeFile(join(out, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`);
