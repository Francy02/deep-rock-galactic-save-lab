import en from "./locales/en.mjs";
import it from "./locales/it.mjs";
import de from "./locales/de.mjs";
import fr from "./locales/fr.mjs";
import es from "./locales/es.mjs";
import pt from "./locales/pt-br.mjs";

export const messages = { en, it, de, fr, es, "pt-BR": pt };
export const languages = {
  en: "English", it: "Italiano", de: "Deutsch", fr: "Français", es: "Español",
  "pt-BR": "Português (Brasil)",
};

function match(locale) {
  if (!locale) return undefined;
  const code = locale.toLowerCase();
  const primary = code.split("-")[0];
  return Object.keys(languages).find((key) => key.toLowerCase() === code)
    ?? Object.keys(languages).find((key) => key.toLowerCase().split("-")[0] === primary);
}

export function chooseLocale({ pageLocale, automatic, preferred, browserLanguages = [] }) {
  if (!automatic) return match(pageLocale) ?? "en";
  return match(preferred) ?? browserLanguages.map(match).find(Boolean) ?? "en";
}

export function localePath(locale) {
  return locale === "en" ? "" : `${locale.toLowerCase()}/`;
}

export function translate(locale, key, values = {}) {
  const text = messages[locale]?.[key] ?? en[key];
  if (text === undefined) throw new Error(`Unknown message: ${key}`);
  return text.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? `{${name}}`));
}
