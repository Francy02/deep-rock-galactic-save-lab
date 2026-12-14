// Runs before the page is drawn: on the default (English) page, a visitor whose saved
// or browser language is another one goes straight to that language's static page,
// so English never flashes. Must choose like chooseLocale in i18n.mjs.
(() => {
  const script = document.currentScript;
  const codes = script.dataset.locales.split(" ");
  const match = (locale) => {
    if (!locale) return undefined;
    const code = String(locale).toLowerCase();
    const primary = code.split("-")[0];
    return codes.find((key) => key.toLowerCase() === code)
      ?? codes.find((key) => key.toLowerCase().split("-")[0] === primary);
  };
  let preferred;
  try { preferred = localStorage.getItem("deep-rock-save-lab-language"); } catch { /* Storage is optional. */ }
  const browser = navigator.languages?.length ? navigator.languages : [navigator.language];
  const chosen = match(preferred) ?? browser.map(match).find(Boolean) ?? "en";
  if (chosen === "en") return;
  const target = new URL(`${chosen.toLowerCase()}/`, script.src);
  location.replace(target.href + location.search + location.hash);
})();
