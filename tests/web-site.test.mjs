import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { chooseLocale, languages, localePath, messages, translate } from "../web/i18n.mjs";

const output = process.env.WEB_DIST ?? "dist/web";
const root = "https://francy02.github.io/deep-rock-galactic-save-lab/";
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

test("detects the browser language in preference order and falls back to English", () => {
  const automatic = { pageLocale: "en", automatic: true };
  assert.equal(chooseLocale({ ...automatic, browserLanguages: ["ja-JP", "it-IT", "en-US"] }), "it");
  assert.equal(chooseLocale({ ...automatic, browserLanguages: ["pt-PT"] }), "pt-BR");
  assert.equal(chooseLocale({ ...automatic, preferred: "FR", browserLanguages: ["it"] }), "fr");
  assert.equal(chooseLocale({ ...automatic, browserLanguages: ["ja-JP"] }), "en");
  assert.equal(chooseLocale({ pageLocale: "de", preferred: "it", browserLanguages: ["en-US"] }), "de");
});

test("the translations cover the complete interface and use the same parameters", () => {
  for (const [locale, dictionary] of Object.entries(messages)) {
    assert.deepEqual(Object.keys(dictionary).sort(), Object.keys(messages.en).sort(), locale);
    for (const [key, value] of Object.entries(dictionary)) {
      assert.ok(value.trim(), `${locale}.${key}`);
      assert.deepEqual(placeholders(value), placeholders(messages.en[key]), `${locale}.${key}`);
    }
  }
  assert.equal(translate("it", "added", { name: "Shell Shocker" }), "Aggiunto: Shell Shocker");
  assert.equal(translate("fr", "errorFloat", { name: "Bismor" }), "Choisissez une valeur plus petite pour Bismor.");
});

test("static language pages have distinct canonical URLs and reciprocal alternates", () => {
  const sitemap = fs.readFileSync(path.join(output, "sitemap.xml"), "utf8");
  for (const locale of Object.keys(languages)) {
    const url = root + localePath(locale);
    const html = fs.readFileSync(path.join(output, localePath(locale), "index.html"), "utf8");
    assert.ok(html.includes(`<html lang="${locale}" data-automatic-language="${locale === "en"}">`));
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`));
    assert.ok(html.includes(`<title>${messages[locale].title}</title>`));
    assert.ok(sitemap.includes(`<loc>${url}</loc>`));
    assert.ok(html.includes(`hreflang="x-default" href="${root}"`));
    for (const other of Object.keys(languages)) {
      assert.ok(html.includes(`hreflang="${other}" href="${root + localePath(other)}"`));
    }
    assert.doesNotMatch(html, /id="demo"|excavation\.jpg|\{\{\w+\}\}/i);
  }
});

test("every game image the interface references is in the build", async () => {
  const { dwarfImage, groupIcons, imagePath, pageIcons, promotionEmblems, promotionImage, resourceIcons } =
    await import("../web/images.mjs");
  const names = [...Object.values(resourceIcons), ...Object.values(groupIcons), ...Object.values(pageIcons),
    "performance-pass", "level", "forged"];
  const paths = [
    ...names.map(imagePath),
    ...["Driller", "Engineer", "Gunner", "Scout"].map(dwarfImage),
    ...Array.from({ length: promotionEmblems + 3 }, (_, rank) => promotionImage(rank + 1)),
  ];
  for (const locale of Object.keys(languages)) {
    const html = fs.readFileSync(path.join(output, localePath(locale), "index.html"), "utf8");
    const prefix = locale === "en" ? "./" : "../";
    for (const [, src] of html.matchAll(/<img src="([^"]+)"/g)) {
      assert.ok(src.startsWith(prefix), src);
      paths.push(src.slice(prefix.length));
    }
  }
  assert.equal(promotionImage(0), null);
  for (const file of new Set(paths)) assert.ok(fs.existsSync(path.join(output, file)), file);
});
