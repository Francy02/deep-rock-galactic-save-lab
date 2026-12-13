import { MAX_FILE_BYTES, MAX_INT, readSave, splitXp, writeSave } from "./save.mjs";

const $ = (selector) => document.querySelector(selector);
const page = $("#editor-page");
const dialog = $("#dialog");
const picker = $("#file-picker");
const numbers = new Intl.NumberFormat("it-IT");
const resources = {
  credits: "Crediti", perks: "Punti perk", CORES: "Blank Matrix Cores", DATA: "Data Cells",
  ERROR: "Error Cubes", PHAZ: "Phazyonite", BISMOR: "Bismor", CROPPA: "Croppa",
  ENOR: "Enor Pearl", JADIZ: "Jadiz", MAGNITE: "Magnite", UMANITE: "Umanite",
  BARLEY: "Barley Bulb", MALT: "Malt Star", STARCH: "Starch Nut", YEAST: "Yeast Cone",
};
const groups = {
  "Valute e risorse speciali": ["credits", "perks", "CORES", "PHAZ", "DATA", "ERROR"],
  "Minerali": ["BISMOR", "CROPPA", "ENOR", "JADIZ", "MAGNITE", "UMANITE"],
  "Ingredienti da birrificio": ["BARLEY", "MALT", "STARCH", "YEAST"],
};
const categories = {
  Weapons: "Overclock armi", "Weapon Skins": "Skin armi", "Victory Moves": "Pose di vittoria",
  "Cosmetic - Beard": "Barbe", "Cosmetic - Headwear": "Copricapi",
  "Cosmetic - Moustache": "Baffi", "Cosmetic - Sideburns": "Basette", Unknown: "Sconosciuti",
};
const statusNames = { available: "Da acquisire", owned: "Da forgiare", forged: "Forgiato" };
const headings = {
  resources: ["Risorse", "Modifica crediti, minerali e ingredienti presenti nel salvataggio."],
  progress: ["Progressione", "Gestisci i livelli delle classi e il Performance Pass."],
  forge: ["Forgia", "Cerca gli schemi per nome, arma o classe e organizza l’inventario."],
};
const classes = ["Driller", "Engineer", "Gunner", "Scout"];
const pageSize = 12;

let format, catalog, items;
let session = null;
let openRequest = 0;
const filters = { search: "", category: "", dwarf: "", status: "", index: 0 };

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value !== false && value !== null) node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children);
  return node;
}

function action(label, callback, options = {}) {
  const button = el("button", { type: "button", class: "button subtle", ...options }, label);
  button.addEventListener("click", callback);
  return button;
}

function card(title, ...children) {
  return el("section", { class: "panel card" }, el("h3", {}, title), ...children);
}

function announce(message) {
  $("#announcement").textContent = message;
}

function showError(message, target = $("#error")) {
  target.textContent = message;
  target.hidden = !message;
}

function download(data, name) {
  const url = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
  const link = el("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function labelFor(key) {
  if (resources[key]) return resources[key];
  if (key.startsWith("season:")) {
    const [, season, field] = key.split(":");
    return `Season ${String(season).padStart(2, "0")} · ${field === "xp" ? "XP" : "Scrip"}`;
  }
  const [dwarf, field] = key.split(":");
  return `${dwarf} · ${field === "xp" ? "XP" : "Promozioni"}`;
}

function changeList() {
  if (!session) return [];
  const { save, edited, owned, maxWeapons } = session;
  const changes = Object.entries(edited).flatMap(([key, value]) => value === save.values[key] ? []
    : [`${labelFor(key)}: ${numbers.format(save.values[key])} → ${numbers.format(value)}`]);
  const original = new Set(save.owned);
  for (const id of owned) if (!original.has(id)) changes.push(`Aggiunto: ${items.get(id)?.name ?? id}`);
  for (const id of original) if (!owned.has(id)) changes.push(`Rimosso: ${items.get(id)?.name ?? id}`);
  if (maxWeapons) changes.push("Manutenzione armi impostata al massimo");
  return changes;
}

function updateSummary() {
  const changes = changeList();
  const current = editSignature();
  const exported = Boolean(changes.length && current === session.exported);
  $("#save-status").textContent = session.demo ? "Modalità demo"
    : exported ? "Copia scaricata" : changes.length ? "Modifiche da esportare" : "Salvataggio aperto";
  $("#change-count").textContent = changes.length;
  $("#review").disabled = !changes.length;
  $("#backup").disabled = session.demo;
  return { changes, exported };
}

function editSignature() {
  return JSON.stringify([session.edited, session.owned, session.maxWeapons]);
}

function setValue(key, value) {
  session.edited[key] = value;
  updateSummary();
}

function numberField(label, value, onValue, max = MAX_INT, min = 0) {
  const input = el("input", { type: "number", min, max, step: 1, inputmode: "numeric", "aria-label": label });
  if (value === undefined) {
    input.disabled = true;
    input.placeholder = "Assente";
    return input;
  }
  input.value = value;
  let lastValid = value;
  input.addEventListener("focus", () => { lastValid = input.valueAsNumber; });
  input.addEventListener("input", () => {
    if (input.value !== "" && input.validity.valid && Number.isInteger(input.valueAsNumber)) {
      onValue(input.valueAsNumber);
      lastValid = input.valueAsNumber;
    }
  });
  input.addEventListener("blur", () => {
    if (input.value === "" || !input.validity.valid) input.value = lastValid;
  });
  return input;
}

function valueField(key) {
  const input = numberField(labelFor(key), session.edited[key], (value) => {
    setValue(key, value);
    input.classList.toggle("changed", value !== session.save.values[key]);
  });
  input.classList.toggle("changed", session.edited[key] !== session.save.values[key]);
  return input;
}

function selectField(label, pairs, selected, callback) {
  const select = el("select", { "aria-label": label }, ...pairs.map(([value, name]) => el("option", { value }, name)));
  select.value = String(selected);
  select.addEventListener("change", () => callback(select.value));
  return select;
}

function renderResources() {
  return el("div", { class: "cards" }, ...Object.entries(groups).map(([title, keys]) => (
    card(title, el("div", { class: "fields" }, ...keys.map((key) => (
      el("label", { class: "field" }, el("span", {}, resources[key]), valueField(key))
    ))))
  )));
}

function dwarfCard(dwarf) {
  const xpKey = `${dwarf}:xp`;
  const promoKey = `${dwarf}:promo`;
  const table = format.xpTable;
  const maxLevel = table.length;
  const lastRank = format.promotionRanks.length - 1;
  const start = splitXp(session.edited[xpKey], table);
  const level = numberField(`Livello ${dwarf}`, start.level, (value) => {
    const current = splitXp(session.edited[xpKey], table);
    if (value !== current.level) applyXp(table[value - 1]);
  }, maxLevel, 1);
  const levelXp = numberField(`XP nel livello ${dwarf}`, start.remainder, (value) => {
    const current = splitXp(session.edited[xpKey], table);
    applyXp(Math.min(table[maxLevel - 1], table[current.level - 1] + value));
  }, table[maxLevel - 1]);
  const total = el("span", { class: "muted" });
  const progress = el("progress", { "aria-label": `Verso il prossimo livello di ${dwarf}`, max: "1", value: "0" });
  const ranks = format.promotionRanks.slice(0, lastRank)
    .map((name, value) => [value, value === 0 ? "Nessuna" : name]);
  const originalPromotion = session.save.values[promoKey];
  if (originalPromotion >= lastRank) ranks.push([originalPromotion, `Leggendario 3+ (${originalPromotion})`]);
  const promotions = selectField(`Promozione ${dwarf}`, ranks,
    session.edited[promoKey], (value) => setValue(promoKey, Number(value)));
  function applyXp(value) {
    setValue(xpKey, value);
    sync();
  }
  function sync() {
    const xp = session.edited[xpKey];
    const current = splitXp(xp, table);
    level.value = current.level;
    levelXp.value = current.remainder;
    levelXp.disabled = current.level === maxLevel;
    total.textContent = `${numbers.format(xp)} XP totali`;
    progress.max = current.level === maxLevel ? 1 : table[current.level] - table[current.level - 1];
    progress.value = current.level === maxLevel ? 1 : current.remainder;
  }
  sync();
  const result = card(dwarf, total, el("div", { class: "progress-track" }, progress),
    el("div", { class: "pair" }, el("label", {}, "Livello", level), el("label", {}, "XP nel livello", levelXp)),
    el("label", { class: "field promotion" }, "Promozione", promotions));
  result.classList.add("dwarf-card", `dwarf-${dwarf.toLowerCase()}`);
  return result;
}

function seasonCard() {
  if (!session.save.seasons.length) return card("Performance Pass", el("p", { class: "muted" },
    "Il salvataggio non contiene progressi stagionali."));
  const fields = el("div", { class: "fields pass-fields" });
  const seasons = session.save.seasons.map((number) => [
    number, `Season ${String(number).padStart(2, "0")} · ${format.seasons[number]}`,
  ]);
  const select = selectField("Stagione", seasons, session.season, (number) => {
    session.season = Number(number);
    renderFields();
  });
  function renderFields() {
    const xpKey = `season:${session.season}:xp`;
    const scripKey = `season:${session.season}:scrip`;
    const perLevel = format.seasonXpPerLevel;
    const maxLevel = Math.floor(MAX_INT / perLevel);
    const level = numberField("Livello del Performance Pass", Math.floor(session.edited[xpKey] / perLevel),
      (value) => applyXp(value, remainder.valueAsNumber), maxLevel);
    const remainder = numberField("XP del Performance Pass nel livello", session.edited[xpKey] % perLevel,
      (value) => applyXp(level.valueAsNumber, value), perLevel - 1);
    function applyXp(levelValue, progressValue) {
      if (!Number.isInteger(levelValue) || !Number.isInteger(progressValue)) return;
      const xp = Math.min(MAX_INT, levelValue * perLevel + progressValue);
      setValue(xpKey, xp);
      remainder.value = xp % perLevel;
    }
    fields.replaceChildren(
      el("div", { class: "pair" }, el("label", {}, "Livello", level), el("label", {}, "XP nel livello", remainder)),
      el("label", { class: "field" }, "Scrip", valueField(scripKey)),
    );
  }
  renderFields();
  return card("Performance Pass", select, fields);
}

function renderProgress() {
  const hasWeapons = session.save.weapons.some((weapon) => weapon.level < 9);
  const button = action(session.maxWeapons ? "Ripristina manutenzione" : "Massimizza manutenzione", () => {
    session.maxWeapons = !session.maxWeapons;
    button.textContent = session.maxWeapons ? "Ripristina manutenzione" : "Massimizza manutenzione";
    updateSummary();
  }, { disabled: !hasWeapons });
  return el("div", { class: "stack" },
    el("div", { class: "cards" }, ...classes.map(dwarfCard)),
    el("div", { class: "cards" }, seasonCard(), card("Manutenzione armi",
      el("p", { class: "muted" }, hasWeapons ? "Assegna l’XP ai livelli di manutenzione rimanenti." : "Nessuna arma disponibile da potenziare."), button)));
}

function addMaterials(button) {
  let changed = 0;
  for (const id of session.owned) {
    const cost = items.get(id)?.cost ?? {};
    for (const [resource, value] of Object.entries(cost)) {
      const key = resource === "credits" ? resource : resource.toUpperCase();
      if (session.edited[key] === undefined || !value) continue;
      const limit = key === "credits" ? MAX_INT : 2 ** 24;
      if (session.edited[key] + value <= limit) {
        session.edited[key] += value;
        changed++;
      }
    }
  }
  updateSummary();
  const label = changed ? "Materiali aggiunti" : "Nessun materiale disponibile";
  button.textContent = label;
  button.disabled = true;
  announce(label);
}

function renderForge() {
  const list = el("div", { id: "forge-results" });
  const count = el("span", { class: "muted", role: "status" });
  const toolbar = el("div", { class: "forge-tools" });
  const controls = el("div", { class: "forge-filters" });
  const search = el("input", { type: "search", placeholder: "Es. Elemental Primer", "aria-label": "Cerca schemi" });
  search.value = filters.search;
  const selectOptions = [
    ["Categoria", "category", Object.entries(categories)],
    ["Classe", "dwarf", classes.map((name) => [name, name])],
    ["Stato", "status", Object.entries(statusNames)],
  ];
  controls.append(el("label", {}, "Cerca", search), ...selectOptions.map(([label, key, options]) =>
    el("label", {}, label, selectField(label, [["", "Tutti"], ...options], filters[key], (value) => {
      filters[key] = value;
      filters.index = 0;
      renderList();
    })),
  ));
  search.addEventListener("input", () => {
    filters.search = search.value;
    filters.index = 0;
    renderList();
  });
  const materials = action("Aggiungi materiali di forgiatura", () => addMaterials(materials));
  toolbar.append(materials);
  const pager = el("div", { class: "pager" }, count);
  const previous = action("Indietro", () => { filters.index--; renderList(); });
  const next = action("Avanti", () => { filters.index++; renderList(); });
  pager.append(previous, next);
  const forgeAvailable = session.demo || session.save.forge?.editable;
  function renderList(focusId = null) {
    const forged = new Set(session.save.forged);
    const owned = new Set(session.owned);
    const unknown = session.owned.filter((id) => !items.has(id)).map((id) => (
      { id, name: id, category: "Unknown", dwarf: "", weapon: "" }
    ));
    const terms = filters.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const results = [...items.values(), ...unknown].filter((item) => {
      const status = forged.has(item.id) ? "forged" : owned.has(item.id) ? "owned" : "available";
      const haystack = `${item.name} ${item.weapon ?? ""} ${item.dwarf}`.toLowerCase();
      return (!filters.status || filters.status === status) && (!filters.category || filters.category === item.category)
        && (!filters.dwarf || filters.dwarf === item.dwarf) && terms.every((term) => haystack.includes(term));
    }).map((item) => ({ ...item, status: forged.has(item.id) ? "forged" : owned.has(item.id) ? "owned" : "available" }));
    const last = Math.max(0, Math.ceil(results.length / pageSize) - 1);
    filters.index = Math.min(last, filters.index);
    const start = filters.index * pageSize;
    const slices = results.slice(start, start + pageSize);
    list.replaceChildren(...slices.map((item) => {
      const remove = item.status === "owned";
      const detail = [item.weapon || categories[item.category], item.dwarf].filter(Boolean).join(" · ");
      const button = action(remove ? "Rimuovi" : "Aggiungi", () => {
        if (remove) session.owned = session.owned.filter((id) => id !== item.id);
        else session.owned.push(item.id);
        updateSummary();
        renderList(item.id);
        announce(remove ? `${item.name} rimosso` : `${item.name} aggiunto`);
      }, { disabled: !forgeAvailable || item.status === "forged", "data-id": item.id,
        "aria-label": `${remove ? "Rimuovi" : "Aggiungi"} ${item.name}` });
      return el("div", { class: "forge-row" },
        el("span", {}, el("strong", {}, item.name), el("small", {}, detail)),
        el("span", { class: `status ${item.status}` }, statusNames[item.status]), button);
    }));
    if (!results.length) list.append(el("p", { class: "muted" }, "Nessuno schema corrisponde ai filtri."));
    count.textContent = results.length ? `${start + 1}–${start + slices.length} di ${results.length} schemi` : "0 schemi";
    previous.disabled = filters.index === 0;
    next.disabled = filters.index === last;
    materials.disabled = !session.owned.length;
    materials.textContent = "Aggiungi materiali di forgiatura";
    if (focusId) (list.querySelector(`[data-id="${focusId}"]`) ?? search).focus();
  }
  renderList();
  return card("Catalogo degli schemi", controls,
    forgeAvailable ? "" : el("p", { class: "notice" }, "Forgia almeno uno schema nel gioco per abilitare l’inventario."),
    list, pager, toolbar);
}

function renderPage() {
  const [title, description] = headings[session.page];
  for (const tab of document.querySelectorAll("[data-page]")) {
    const active = tab.dataset.page === session.page;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  page.setAttribute("aria-labelledby", `tab-${session.page}`);
  const content = { resources: renderResources, progress: renderProgress, forge: renderForge };
  page.replaceChildren(
    el("div", { class: "page-heading" }, el("h2", {}, title), el("p", {}, description)),
    content[session.page](),
  );
}

function start(save, name, demo = false) {
  session = { save, name, demo, page: "resources", season: save.seasons.at(-1), maxWeapons: false,
    edited: { ...save.values }, owned: [...save.owned], exported: "" };
  Object.assign(filters, { search: "", category: "", dwarf: "", status: "", index: 0 });
  $("#welcome").hidden = true;
  $("#workspace").hidden = false;
  $("#save-name").textContent = name;
  updateSummary();
  renderPage();
  $("#save-name").focus();
}

async function openFile(file) {
  const request = ++openRequest;
  if (!file) return;
  try {
    await ready;
    if (file.size > MAX_FILE_BYTES) throw new Error("Il file supera il limite di 64 MB.");
    const data = new Uint8Array(await file.arrayBuffer());
    if (request !== openRequest) return;
    const parsed = readSave(data, format, catalog);
    if (session && !session.demo) {
      const { changes, exported } = updateSummary();
      if (changes.length && !exported && !window.confirm("Aprire questo file e perdere le modifiche non esportate?")) return;
    }
    showError("");
    start(parsed, file.name);
    announce("Salvataggio aperto");
  } catch (error) {
    if (request === openRequest) showError(error.message);
  }
}

function demo() {
  const values = { credits: 62480, perks: 8, "season:7:xp": 63875, "season:7:scrip": 12 };
  const amounts = [284, 468, 239, 518, 806, 126, 14, 33, 22, 46, 3, 5, 92, 163];
  Object.keys(format.resources).forEach((key, index) => { values[key] = amounts[index]; });
  classes.forEach((name, index) => {
    values[`${name}:xp`] = [219500, 27300, 52620, 118900][index];
    values[`${name}:promo`] = [2, 0, 0, 1][index];
  });
  const weapons = [...items.values()].filter((item) => item.category === "Weapons");
  start({ values, seasons: [7], owned: weapons.slice(0, 4).map(({ id }) => id),
    forged: weapons.slice(4, 9).map(({ id }) => id), weapons: [] }, "Salvataggio dimostrativo", true);
}

document.querySelectorAll("[data-open]").forEach((button) => button.addEventListener("click", () => picker.click()));
picker.addEventListener("change", () => {
  const file = picker.files[0];
  picker.value = "";
  openFile(file);
});
const dropZone = $(".drop-zone");
for (const type of ["dragover", "drop"]) {
  window.addEventListener(type, (event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    if (type === "dragover") dropZone.classList.add("dragging");
    else {
      dropZone.classList.remove("dragging");
      openFile(event.dataTransfer.files[0]);
    }
  });
}
window.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) dropZone.classList.remove("dragging");
});
const tabs = [...document.querySelectorAll("[data-page]")];
tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => { session.page = tab.dataset.page; renderPage(); });
  tab.addEventListener("keydown", (event) => {
    const move = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (move === undefined && !["Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : (index + move + tabs.length) % tabs.length;
    tabs[target].click();
    tabs[target].focus();
  });
});
$("#backup").addEventListener("click", () => download(session.save.data,
  `${session.name.replace(/\.sav$/i, "")}.original.sav`));
$("#review").addEventListener("click", () => {
  const { changes } = updateSummary();
  $("#review-intro").textContent = session.demo ? "La demo consente di provare le modifiche senza esportare un file."
    : "Controlla le modifiche prima di scaricare la copia.";
  $("#review-list").replaceChildren(...changes.map((change) => el("li", {}, change)));
  $("#export").disabled = session.demo;
  showError("", $("#review-error"));
  dialog.showModal();
});
$("#close-dialog").addEventListener("click", () => dialog.close());
$("#reset").addEventListener("click", () => {
  session.edited = { ...session.save.values };
  session.owned = [...session.save.owned];
  session.maxWeapons = false;
  dialog.close();
  updateSummary();
  renderPage();
  $("#save-name").focus();
  announce("Modifiche annullate");
});
$("#export").addEventListener("click", () => {
  try {
    const data = writeSave(session.save, { values: session.edited, owned: session.owned,
      maxWeapons: session.maxWeapons }, format, catalog);
    download(data, `${session.name.replace(/\.sav$/i, "")}.edited.sav`);
    session.exported = editSignature();
    dialog.close();
    updateSummary();
    announce("Copia modificata scaricata");
  } catch (error) {
    showError(error.message, $("#review-error"));
  }
});
window.addEventListener("beforeunload", (event) => {
  if (!session || session.demo) return;
  const changes = changeList();
  if (changes.length && editSignature() !== session.exported) {
    event.preventDefault();
    event.returnValue = "";
  }
});
$("#demo").addEventListener("click", async () => {
  try { await ready; demo(); } catch (error) { showError(error.message); }
});
if (location.hostname.endsWith(".github.io")) {
  const repo = location.pathname.split("/").filter(Boolean)[0];
  if (repo) $("#source").href = `https://github.com/${location.hostname.split(".")[0]}/${repo}`;
}

async function loadJson(name) {
  const response = await fetch(new URL(name, import.meta.url));
  if (!response.ok) throw new Error("Impossibile caricare il catalogo. Ricarica la pagina.");
  return response.json();
}

const ready = Promise.all([loadJson("save-format.json"), loadJson("game_data.json")]).then(([metadata, data]) => {
  format = metadata;
  catalog = data;
  items = new Map(Object.entries(catalog.items).flatMap(([category, entries]) =>
    Object.entries(entries).map(([id, item]) => [id, { ...item, category, id }]),
  ).sort(([, a], [, b]) => a.name.localeCompare(b.name)));
});
ready.catch(() => showError("Impossibile inizializzare l’editor. Ricarica la pagina."));
