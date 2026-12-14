import { MAX_FILE_BYTES, MAX_HOURS, MAX_INT, SaveError, inventoryDelta, maxWeaponLevel, readSave, splitXp,
  writeSave } from "./save.mjs";
import { chooseLocale, languages, translate } from "./i18n.mjs";
import { dwarfImage, groupIcons, imagePath, promotionImage, resourceIcons } from "./images.mjs";

const $ = (selector) => document.querySelector(selector);
const page = $("#editor-page");
const dialog = $("#dialog");
const picker = $("#file-picker");
let locale = "en";
let numbers = new Intl.NumberFormat(locale);
const t = (key, values) => translate(locale, key, values);
const displayedErrors = new Map();
const resources = {
  CORES: "Blank Matrix Cores", DATA: "Data Cells",
  ERROR: "Error Cubes", PHAZ: "Phazyonite", BISMOR: "Bismor", CROPPA: "Croppa",
  ENOR: "Enor Pearl", JADIZ: "Jadiz", MAGNITE: "Magnite", UMANITE: "Umanite",
  BARLEY: "Barley Bulb", MALT: "Malt Star", STARCH: "Starch Nut", YEAST: "Yeast Cone",
};
const groups = {
  currencies: ["credits", "perks", "CORES", "PHAZ", "DATA", "ERROR"],
  minerals: ["BISMOR", "CROPPA", "ENOR", "JADIZ", "MAGNITE", "UMANITE"],
  brewing: ["BARLEY", "MALT", "STARCH", "YEAST"],
};
const categories = {
  Weapons: "catWeapons", "Weapon Skins": "catSkins", "Victory Moves": "catMoves",
  "Cosmetic - Beard": "catBeards", "Cosmetic - Headwear": "catHeadwear",
  "Cosmetic - Moustache": "catMoustaches", "Cosmetic - Sideburns": "catSideburns", Unknown: "catUnknown",
};
const statusNames = { available: "unacquired", owned: "unforged", forged: "forged" };
const headings = {
  resources: "resourceDescription", progress: "progressDescription", forge: "forgeDescription",
  collection: "collectionDescription", armory: "armoryDescription", stats: "statsDescription",
};
const vanityTypes = {
  armor: "typeArmor", paint: "typePaint", headwear: "typeHeadwear", beard: "typeBeard",
  moustache: "typeMoustache", sideburns: "typeSideburns", eyebrows: "typeEyebrows",
  hairColor: "typeHairColor", skinColor: "typeSkinColor", tattoo: "typeTattoo",
};
const pickaxeSlots = {
  blade: "slotBlade", bladeBack: "slotBladeBack", bladeSpecial: "slotBladeSpecial", head: "slotHead",
  shaft: "slotShaft", handle: "slotHandle", pommel: "slotPommel", paint: "slotPaint",
};
const gearKinds = { weapon: "kindWeapon", grenade: "kindGrenade", tool: "kindTool" };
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

function picture(path, size, className = "icon") {
  return el("img", { src: new URL(path, import.meta.url).href, alt: "", width: size, height: size,
    class: className, decoding: "async" });
}

function icon(name, size = 32) {
  return picture(imagePath(name), size);
}

function card(title, ...children) {
  return el("section", { class: "panel card" }, el("h3", {}, title), ...children);
}

function iconCard(name, title, ...children) {
  return el("section", { class: "panel card" }, el("h3", { class: "with-icon" }, icon(name, 36), title), ...children);
}

function announce(message) {
  $("#announcement").textContent = message;
}

function showError(error, target = $("#error")) {
  if (error) displayedErrors.set(target, error);
  else displayedErrors.delete(target);
  const details = error instanceof SaveError ? error.details : {};
  const name = details.field ? labelFor(details.field) : details.name;
  target.textContent = error ? t(error instanceof SaveError ? error.code : "errorGeneric", { name }) : "";
  target.hidden = !error;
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
  if (key === "credits") return t("credits");
  if (key === "perks") return t("perkPoints");
  if (resources[key]) return resources[key];
  if (key === "stats:games") return t("gamesPlayed");
  if (key === "stats:hours") return t("hoursPlayed");
  if (key.startsWith("stat:")) {
    const [, dwarf, id] = key.split(":");
    return `${dwarf} · ${catalog.mission_stats?.[id]?.name ?? t("unknownStat")}`;
  }
  if (key.startsWith("jetty:")) {
    const index = Number(key.slice(6));
    return `Jetty Boots #${index + 1} · ${session?.save.jetty[index] ?? ""}`;
  }
  if (key.startsWith("season:")) {
    const [, season, field] = key.split(":");
    return `${t("seasonPattern", { number: String(season).padStart(2, "0") })} · ${field === "xp" ? "XP" : "Scrip"}`;
  }
  const [dwarf, field] = key.split(":");
  return field ? `${dwarf} · ${field === "xp" ? "XP" : t("promotions")}` : key;
}

function weaponName(weapon, index) {
  return catalog.weapons?.[weapon.id]?.name ?? t("unknownWeapon", { number: index + 1 });
}

function changeList() {
  if (!session) return [];
  const { save, edited, owned, forged, weaponTargets } = session;
  const changes = Object.entries(edited).flatMap(([key, value]) => value === save.values[key] ? []
    : [`${labelFor(key)}: ${numbers.format(save.values[key])} → ${numbers.format(value)}`]);
  const forgedNow = inventoryDelta(save.forged, forged).added;
  const { added, removed } = inventoryDelta(save.owned, owned);
  for (const id of forgedNow) changes.push(t("forgedChange", { name: items.get(id)?.name ?? id }));
  for (const id of added) changes.push(t("added", { name: items.get(id)?.name ?? id }));
  for (const id of removed.filter((id) => !forgedNow.includes(id))) {
    changes.push(t("removed", { name: items.get(id)?.name ?? id }));
  }
  for (const [index, target] of Object.entries(weaponTargets)) {
    const weapon = save.weapons[index];
    if (target > weapon.level) {
      changes.push(t("weaponChange", { name: weaponName(weapon, Number(index)), from: weapon.level, to: target }));
    }
  }
  const { unlocks } = session;
  const count = (section, ids, dwarf, key = "unlockChange") => {
    if (ids.size) changes.push(t(key, { section: dwarf ? `${dwarf} · ${t(section)}` : t(section), count: numbers.format(ids.size) }));
  };
  count("drinks", unlocks.drinks);
  count("pickaxeParts", unlocks.pickaxe);
  for (const dwarf of classes) {
    count("cosmetics", unlocks.vanity[dwarf], dwarf);
    count("victoryPoses", unlocks.poses[dwarf], dwarf);
  }
  count("gearTitle", unlocks.gear, null, "buyChange");
  count("upgradesTitle", unlocks.upgrades, null, "buyChange");
  return changes;
}

function emptyUnlocks() {
  const perDwarf = () => Object.fromEntries(classes.map((dwarf) => [dwarf, new Set()]));
  return { drinks: new Set(), pickaxe: new Set(), gear: new Set(), upgrades: new Set(), vanity: perDwarf(), poses: perDwarf() };
}

function unlockEdits() {
  const { unlocks } = session;
  const perDwarf = (sets) => Object.fromEntries(Object.entries(sets).map(([dwarf, ids]) => [dwarf, [...ids]]));
  return { drinks: [...unlocks.drinks], pickaxe: [...unlocks.pickaxe], gear: [...unlocks.gear],
    upgrades: [...unlocks.upgrades], vanity: perDwarf(unlocks.vanity), poses: perDwarf(unlocks.poses) };
}

function updateSummary() {
  const changes = changeList();
  const current = editSignature();
  const exported = Boolean(changes.length && current === session.exported);
  $("#save-status").textContent = t(exported ? "exported" : changes.length ? "changesPending" : "loaded");
  $("#change-count").textContent = changes.length;
  $("#review").disabled = !changes.length;
  return { changes, exported };
}

function editSignature() {
  return JSON.stringify([session.edited, session.owned, session.forged, session.weaponTargets, unlockEdits()]);
}

function setValue(key, value) {
  session.edited[key] = value;
  updateSummary();
}

function numberField(label, value, onValue, max = MAX_INT, min = 0) {
  const input = el("input", { type: "number", min, max, step: 1, inputmode: "numeric", "aria-label": label });
  if (value === undefined) {
    input.disabled = true;
    input.placeholder = t("absent");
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

function valueField(key, max = MAX_INT) {
  const input = numberField(labelFor(key), session.edited[key], (value) => {
    setValue(key, value);
    input.classList.toggle("changed", value !== session.save.values[key]);
  }, max);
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
    iconCard(groupIcons[title], t(title), el("div", { class: "fields" }, ...keys.map((key) => (
      el("label", { class: "field" }, el("span", { class: "field-label" }, icon(resourceIcons[key]), labelFor(key)),
        valueField(key))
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
  const level = numberField(t("dwarfLevel", { name: dwarf }), start.level, (value) => {
    const current = splitXp(session.edited[xpKey], table);
    if (value !== current.level) applyXp(table[value - 1]);
  }, maxLevel, 1);
  const levelXp = numberField(t("dwarfXp", { name: dwarf }), start.remainder, (value) => {
    const current = splitXp(session.edited[xpKey], table);
    applyXp(Math.min(table[maxLevel - 1], table[current.level - 1] + value));
  }, table[maxLevel - 1]);
  const total = el("span", { class: "muted" });
  const badge = el("span", { class: "level-badge" });
  const emblem = picture(imagePath("level"), 44, "emblem");
  const progress = el("progress", { "aria-label": t("dwarfNext", { name: dwarf }), max: "1", value: "0" });
  const ranks = format.promotionRanks.slice(0, lastRank)
    .map((name, value) => [value, value === 0 ? t("none") : name]);
  const originalPromotion = session.save.values[promoKey];
  if (originalPromotion >= lastRank) ranks.push([originalPromotion, t("legendaryRank", { count: originalPromotion })]);
  const promotions = selectField(t("dwarfPromotion", { name: dwarf }), ranks,
    session.edited[promoKey], (value) => {
      setValue(promoKey, Number(value));
      showEmblem();
    });
  function showEmblem() {
    const path = promotionImage(session.edited[promoKey]);
    emblem.classList.toggle("empty", !path);
    if (path) emblem.src = new URL(path, import.meta.url).href;
  }
  showEmblem();
  function applyXp(value) {
    setValue(xpKey, value);
    sync();
  }
  function sync() {
    const xp = session.edited[xpKey];
    const current = splitXp(xp, table);
    level.value = current.level;
    badge.textContent = current.level;
    levelXp.value = current.remainder;
    levelXp.disabled = current.level === maxLevel;
    total.textContent = t("totalXp", { xp: numbers.format(xp) });
    progress.max = current.level === maxLevel ? 1 : table[current.level] - table[current.level - 1];
    progress.value = current.level === maxLevel ? 1 : current.remainder;
  }
  sync();
  const header = el("div", { class: "dwarf-header" },
    picture(dwarfImage(dwarf), 64, "portrait"),
    el("div", {}, el("h3", {}, dwarf), total),
    el("span", { class: "level-mark", title: t("level") }, icon("level", 22), badge));
  return el("section", { class: `panel card dwarf-card dwarf-${dwarf.toLowerCase()}` }, header,
    el("div", { class: "progress-track" }, progress),
    el("div", { class: "pair" }, el("label", {}, t("level"), level), el("label", {}, t("progressXp"), levelXp)),
    el("label", { class: "field promotion" }, el("span", { class: "field-label" }, emblem, t("promotion")), promotions));
}

function seasonCard() {
  if (!session.save.seasons.length) {
    return iconCard("performance-pass", t("performancePass"), el("p", { class: "muted" }, t("seasonAbsent")));
  }
  const fields = el("div", { class: "fields pass-fields" });
  const seasons = session.save.seasons.map((number) => [
    number, `${t("seasonPattern", { number: String(number).padStart(2, "0") })} · ${format.seasons[number]}`,
  ]);
  const select = selectField(t("seasonLabel"), seasons, session.season, (number) => {
    session.season = Number(number);
    renderFields();
  });
  function renderFields() {
    const xpKey = `season:${session.season}:xp`;
    const scripKey = `season:${session.season}:scrip`;
    const perLevel = format.seasonXpPerLevel;
    const maxLevel = Math.floor(MAX_INT / perLevel);
    const level = numberField(t("passLevel"), Math.floor(session.edited[xpKey] / perLevel),
      (value) => applyXp(value, remainder.valueAsNumber), maxLevel);
    const remainder = numberField(t("passXp"), session.edited[xpKey] % perLevel,
      (value) => applyXp(level.valueAsNumber, value), perLevel - 1);
    function applyXp(levelValue, progressValue) {
      if (!Number.isInteger(levelValue) || !Number.isInteger(progressValue)) return;
      const xp = Math.min(MAX_INT, levelValue * perLevel + progressValue);
      setValue(xpKey, xp);
      remainder.value = xp % perLevel;
    }
    fields.replaceChildren(
      el("div", { class: "pair" }, el("label", {}, t("level"), level), el("label", {}, t("progressXp"), remainder)),
      el("label", { class: "field" }, el("span", { class: "field-label" }, icon(resourceIcons.scrip), "Scrip"),
        valueField(scripKey)),
    );
  }
  renderFields();
  return iconCard("performance-pass", t("performancePass"), select, fields);
}

function jettyCard() {
  const names = session.save.jetty;
  if (!names.length) return card("Jetty Boots", el("p", { class: "muted" }, t("jettyAbsent")));
  return card("Jetty Boots", el("p", { class: "muted card-intro" }, t("jettyDescription")),
    el("div", { class: "fields jetty" }, ...names.map((name, index) => el("label", { class: "field" },
      el("span", { class: "field-label" }, el("b", { class: "rank" }, `#${index + 1}`), name),
      valueField(`jetty:${index}`)))));
}

function maintenanceCard() {
  const maxLevel = maxWeaponLevel(format);
  const weapons = session.save.weapons.map((weapon, index) => ({ weapon, index,
    info: catalog.weapons?.[weapon.id] ?? { name: weaponName(weapon, index), dwarf: "" } }))
    .sort((a, b) => classes.indexOf(a.info.dwarf) - classes.indexOf(b.info.dwarf) || a.info.name.localeCompare(b.info.name, locale, { numeric: true }));
  const open = weapons.filter(({ weapon }) => weapon.level < maxLevel);
  if (!open.length) return card(t("weaponMaintenance"), el("p", { class: "muted" }, t("maintAbsent")));
  const selects = [];
  const rows = weapons.map(({ weapon, index, info }) => {
    const levels = Array.from({ length: maxLevel - weapon.level + 1 }, (_, step) => weapon.level + step);
    const select = selectField(`${t("targetLevel")} · ${info.name}`, levels.map((level) => (
      [level, level === weapon.level ? t("currentLevel", { level }) : String(level)]
    )), session.weaponTargets[index] ?? weapon.level, (value) => setTarget(index, Number(value)));
    select.disabled = weapon.level >= maxLevel;
    selects.push([select, index, weapon]);
    const avatar = info.dwarf ? picture(dwarfImage(info.dwarf), 40, "avatar") : el("span", { class: "avatar" });
    return el("div", { class: "weapon-row" }, avatar,
      el("span", {}, el("strong", {}, info.name), el("small", {}, t("weaponLevel", {
        level: weapon.level, max: maxLevel, xp: numbers.format(weapon.xp) }))), select);
  });
  function setTarget(index, target) {
    if (target > session.save.weapons[index].level) session.weaponTargets[index] = target;
    else delete session.weaponTargets[index];
    updateSummary();
  }
  function setAll(max) {
    for (const [select, index, weapon] of selects) {
      if (weapon.level >= maxLevel) continue;
      select.value = String(max ? maxLevel : weapon.level);
      setTarget(index, Number(select.value));
    }
  }
  return el("section", { class: "panel card maintenance" },
    el("h3", { class: "with-icon" }, icon("forged", 36), t("weaponMaintenance")),
    el("p", { class: "muted card-intro" }, t("maintDescription")),
    el("div", { class: "weapon-list" }, ...rows),
    el("div", { class: "forge-tools" }, action(t("maxMaintenance"), () => setAll(true)),
      action(t("resetMaintenance"), () => setAll(false))));
}

function renderProgress() {
  return el("div", { class: "stack" },
    el("div", { class: "cards" }, ...classes.map(dwarfCard)),
    el("div", { class: "cards" }, seasonCard(), jettyCard()),
    maintenanceCard());
}

// A checklist of unlockable IDs: what the save already has stays checked and locked.
function unlockChecklist(entries, original, added, describe, onChange) {
  return el("div", { class: "unlock-grid" }, ...entries.map(([id, info]) => {
    const has = original.has(id);
    const box = el("input", { type: "checkbox", "data-id": id });
    box.checked = has || added.has(id);
    box.disabled = has;
    box.addEventListener("change", () => {
      if (box.checked) added.add(id);
      else added.delete(id);
      onChange();
    });
    const detail = describe?.(info);
    return el("label", { class: `unlock-item${has ? " owned" : ""}` }, box,
      el("span", {}, info.name, detail ? el("small", {}, detail) : ""));
  }));
}

function unlockGroup(title, entries, original, added, describe, buy = false) {
  const total = entries.length;
  const counter = el("span", { class: "muted" });
  const update = () => {
    const have = entries.filter(([id]) => original.has(id) || added.has(id)).length;
    counter.textContent = t(buy ? "ownedCount" : "unlockedCount", { count: numbers.format(have), total: numbers.format(total) });
  };
  const changed = () => { update(); updateSummary(); };
  const list = unlockChecklist(entries, original, added, describe, changed);
  const all = action(t(buy ? "buyAll" : "unlockAll"), () => {
    for (const [id] of entries) if (!original.has(id)) added.add(id);
    for (const box of list.querySelectorAll("input:not(:disabled)")) box.checked = true;
    changed();
  });
  update();
  return el("details", { class: "unlock-group" },
    el("summary", {}, el("strong", {}, title), counter), el("div", { class: "unlock-tools" }, all), list);
}

function grouped(entries, key) {
  const groups = new Map();
  for (const entry of entries) {
    const name = entry[1][key];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(entry);
  }
  return groups;
}

function absentCard(iconName, title) {
  return iconCard(iconName, title, el("p", { class: "muted" }, t("unlockAbsent")));
}

function dwarfPicker(onChange) {
  return el("label", { class: "dwarf-picker" }, t("dwarfClass"),
    selectField(t("dwarfClass"), classes.map((name) => [name, name]), session.dwarf, (value) => {
      session.dwarf = value;
      onChange();
    }));
}

function drinksCard() {
  const original = new Set(session.save.unlocks?.drinks ?? []);
  if (!session.save.unlocks?.drinks) return absentCard("barley", t("drinks"));
  const entries = Object.entries(catalog.drinks ?? {});
  return iconCard("barley", t("drinks"), el("p", { class: "muted card-intro" }, t("drinksIntro")),
    unlockGroup(t("drinks"), entries, original, session.unlocks.drinks,
      (info) => info.rank ? t("requiredRank", { rank: info.rank }) : ""));
}

function pickaxeCard() {
  if (!session.save.unlocks?.pickaxe) return absentCard("collection", t("pickaxeParts"));
  const original = new Set(session.save.unlocks.pickaxe);
  const groups = grouped(Object.entries(catalog.pickaxe_parts ?? {}), "slot");
  return iconCard("collection", t("pickaxeParts"), el("p", { class: "muted card-intro" }, t("pickaxeIntro")),
    ...Object.keys(pickaxeSlots).filter((slot) => groups.has(slot)).map((slot) => (
      unlockGroup(t(pickaxeSlots[slot]), groups.get(slot), original, session.unlocks.pickaxe)
    )));
}

function cosmeticsCard() {
  const body = el("div", { class: "stack" });
  function render() {
    const dwarf = session.dwarf;
    const vanity = session.save.unlocks?.vanity?.[dwarf];
    const poses = session.save.unlocks?.poses?.[dwarf];
    const parts = [];
    if (vanity) {
      const original = new Set(vanity);
      const groups = grouped(Object.entries(catalog.vanity ?? {}).filter(([, info]) => info.dwarves.includes(dwarf)), "type");
      parts.push(...Object.keys(vanityTypes).filter((type) => groups.has(type)).map((type) => (
        unlockGroup(t(vanityTypes[type]), groups.get(type), original, session.unlocks.vanity[dwarf])
      )));
    }
    if (poses) {
      parts.push(unlockGroup(t("victoryPoses"), Object.entries(catalog.victory_poses ?? {}), new Set(poses),
        session.unlocks.poses[dwarf]));
    }
    body.replaceChildren(...(parts.length ? parts : [el("p", { class: "muted" }, t("unlockAbsent"))]));
  }
  render();
  return el("section", { class: "panel card" },
    el("div", { class: "card-heading" }, el("h3", { class: "with-icon" }, picture(dwarfImage(session.dwarf), 36, "avatar"), t("cosmetics")),
      dwarfPicker(() => renderPage())),
    el("p", { class: "muted card-intro" }, t("cosmeticsIntro")), body);
}

function renderCollection() {
  return el("div", { class: "stack" }, cosmeticsCard(), el("div", { class: "cards" }, drinksCard(), pickaxeCard()));
}

function gearCard() {
  const unlocks = session.save.unlocks;
  if (!unlocks?.ownedItems) return absentCard("gear", t("gearTitle"));
  const owned = new Set(unlocks.ownedItems);
  const entries = Object.entries(catalog.gear ?? {}).filter(([, info]) => info.buyable && info.dwarf === session.dwarf);
  const groups = grouped(entries, "kind");
  return iconCard("gear", t("gearTitle"), el("p", { class: "muted card-intro" }, t("gearIntro")),
    ...Object.keys(gearKinds).filter((kind) => groups.has(kind)).map((kind) => (
      unlockGroup(t(gearKinds[kind]), groups.get(kind), owned, session.unlocks.gear,
        (info) => info.level ? t("requiredLevel", { level: info.level }) : "", true)
    )));
}

function upgradesCard() {
  const purchased = session.save.unlocks?.upgrades;
  if (!purchased) return absentCard("upgrade", t("upgradesTitle"));
  const original = new Set(purchased);
  const byItem = grouped(Object.entries(catalog.upgrades ?? {}), "item");
  const items = Object.entries(catalog.gear ?? {}).filter(([id, info]) => info.dwarf === session.dwarf && byItem.has(id));
  const all = action(t("buyAllUpgrades"), () => {
    for (const [id] of items) for (const [upgrade] of byItem.get(id)) if (!original.has(upgrade)) session.unlocks.upgrades.add(upgrade);
    updateSummary();
    renderPage();
    announce(t("buyAllUpgrades"));
  });
  return iconCard("upgrade", t("upgradesTitle"), el("p", { class: "muted card-intro" }, t("upgradesIntro")),
    el("div", { class: "unlock-tools" }, all),
    ...items.map(([id, info]) => unlockGroup(info.name, byItem.get(id), original, session.unlocks.upgrades,
      (upgrade) => t("tierLabel", { tier: upgrade.tier }), true)));
}

function renderArmory() {
  return el("div", { class: "stack" },
    el("div", { class: "page-tools" }, dwarfPicker(() => renderPage())),
    el("div", { class: "cards" }, gearCard(), upgradesCard()));
}

function renderStats() {
  const general = ["stats:games", "stats:hours"].filter((key) => session.save.fields.has(key));
  const generalCard = iconCard("stats", t("generalStats"), general.length
    ? el("div", { class: "fields" }, ...general.map((key) => el("label", { class: "field" },
      el("span", { class: "field-label" }, labelFor(key)), valueField(key, key === "stats:hours" ? MAX_HOURS : MAX_INT))))
    : el("p", { class: "muted" }, t("statsAbsent")));
  const stats = session.save.stats.filter((stat) => stat.dwarf === session.dwarf)
    .map((stat) => ({ ...stat, info: catalog.mission_stats?.[stat.id] ?? { name: t("unknownStat"), category: "" } }))
    .sort((a, b) => a.info.category.localeCompare(b.info.category, locale) || a.info.name.localeCompare(b.info.name, locale));
  const categories = grouped(stats.map((stat) => [stat.key, stat.info]), "category");
  const missionCard = el("section", { class: "panel card" },
    el("div", { class: "card-heading" }, el("h3", { class: "with-icon" }, picture(dwarfImage(session.dwarf), 36, "avatar"), t("missionStats")),
      dwarfPicker(() => renderPage())),
    el("p", { class: "muted card-intro" }, t("statsIntro")),
    ...(stats.length ? [...categories].map(([category, entries]) => el("div", { class: "stat-group" },
      el("h4", {}, category || t("otherStats")),
      el("div", { class: "fields stat-fields" }, ...entries.map(([key, info]) => el("label", { class: "field" },
        el("span", { class: "field-label" }, info.name), valueField(key))))))
      : [el("p", { class: "muted" }, t("statsAbsent"))]));
  return el("div", { class: "stack" }, generalCard, missionCard);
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
  const label = t(changed ? "materialsAdded" : "materialsUnavailable");
  button.textContent = label;
  button.disabled = true;
  announce(label);
}

function isOverclock(id) {
  return items.get(id)?.category === "Weapons";
}

// Forging an owned schematic moves it from the owned list; undo puts back what was there.
function forgeSchematic(id) {
  const count = session.owned.filter((owned) => owned === id).length;
  session.owned = session.owned.filter((owned) => owned !== id);
  session.forged.push(id);
  session.forgedFrom.set(id, count);
}

function unforgeSchematic(id) {
  session.forged.splice(session.forged.lastIndexOf(id), 1);
  for (let count = session.forgedFrom.get(id) ?? 0; count > 0; count--) session.owned.push(id);
  session.forgedFrom.delete(id);
}

function renderForge() {
  const list = el("div", { id: "forge-results" });
  const count = el("span", { class: "muted", role: "status" });
  const toolbar = el("div", { class: "forge-tools" });
  const controls = el("div", { class: "forge-filters" });
  const search = el("input", { type: "search", placeholder: t("searchExample"), "aria-label": t("searchSchematics") });
  search.value = filters.search;
  const selectOptions = [
    [t("category"), "category", Object.entries(categories).map(([key, label]) => [key, t(label)])],
    [t("dwarfClass"), "dwarf", classes.map((name) => [name, name])],
    [t("status"), "status", Object.entries(statusNames).map(([key, label]) => [key, t(label)])],
  ];
  controls.append(el("label", {}, t("search"), search), ...selectOptions.map(([label, key, options]) =>
    el("label", {}, label, selectField(label, [["", t("all")], ...options], filters[key], (value) => {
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
  const materials = action(t("addMaterials"), () => addMaterials(materials));
  const forgeOwned = action(t("forgeOwned"), () => {
    const ids = [...new Set(session.owned)].filter(isOverclock);
    ids.forEach(forgeSchematic);
    updateSummary();
    renderList();
    announce(t("forgeOwnedDone", { count: numbers.format(ids.length) }));
  });
  toolbar.append(materials, forgeOwned, el("p", { class: "muted forge-hint" }, t("forgeHint")));
  const pager = el("div", { class: "pager" }, count);
  const previous = action(t("prev"), () => { filters.index--; renderList(); });
  const next = action(t("next"), () => { filters.index++; renderList(); });
  pager.append(previous, next);
  const forgeAvailable = session.save.forge?.editable;
  function renderList(focusId = null) {
    const forged = new Set(session.forged);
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
      const detail = [item.weapon || t(categories[item.category]), item.dwarf].filter(Boolean).join(" · ");
      const change = (callback, message) => () => {
        callback();
        updateSummary();
        renderList(item.id);
        announce(t(message, { name: item.name }));
      };
      const buttons = [];
      if (item.status === "forged") {
        if (session.forgedFrom.has(item.id)) {
          buttons.push(action(t("unforge"), change(() => unforgeSchematic(item.id), "unforgeItem"),
            { disabled: !forgeAvailable, "data-id": item.id, "aria-label": t("unforgeItem", { name: item.name }) }));
        }
      } else {
        const remove = item.status === "owned";
        buttons.push(action(t(remove ? "remove" : "add"), change(() => {
          if (remove) session.owned = session.owned.filter((id) => id !== item.id);
          else session.owned.push(item.id);
        }, remove ? "removed" : "added"), { disabled: !forgeAvailable, "data-id": item.id,
          "aria-label": t(remove ? "removeItem" : "addItem", { name: item.name }) }));
        if (isOverclock(item.id)) {
          buttons.push(action(t("forge"), change(() => forgeSchematic(item.id), "forgedChange"),
            { disabled: !forgeAvailable, "aria-label": t("forgeItem", { name: item.name }) }));
        }
      }
      const avatar = item.dwarf ? picture(dwarfImage(item.dwarf), 40, "avatar") : el("span", { class: "avatar" });
      const status = el("span", { class: `status ${item.status}` }, t(statusNames[item.status]));
      if (item.status === "forged") status.prepend(icon("forged", 18));
      return el("div", { class: "forge-row" }, avatar,
        el("span", {}, el("strong", {}, item.name), el("small", {}, detail)), status,
        el("span", { class: "row-actions" }, ...buttons));
    }));
    if (!results.length) list.append(el("p", { class: "muted" }, t("noMatches")));
    count.textContent = results.length ? t("resultCount", {
      first: numbers.format(start + 1), last: numbers.format(start + slices.length), total: numbers.format(results.length),
    }) : "";
    previous.disabled = filters.index === 0;
    next.disabled = filters.index === last;
    materials.disabled = !session.owned.length;
    forgeOwned.disabled = !forgeAvailable || !session.owned.some(isOverclock);
    materials.textContent = t("addMaterials");
    if (focusId) (list.querySelector(`[data-id="${focusId}"]`) ?? search).focus();
  }
  renderList();
  return card(t("catalog"), controls,
    forgeAvailable ? "" : el("p", { class: "notice" }, t("forgeRequired")),
    list, pager, toolbar);
}

function renderPage() {
  const title = t(session.page);
  const description = t(headings[session.page]);
  for (const tab of document.querySelectorAll("[data-page]")) {
    const active = tab.dataset.page === session.page;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  page.setAttribute("aria-labelledby", `tab-${session.page}`);
  const content = { resources: renderResources, progress: renderProgress, forge: renderForge,
    collection: renderCollection, armory: renderArmory, stats: renderStats };
  page.replaceChildren(
    el("div", { class: "page-heading" }, el("h2", {}, title), el("p", {}, description)),
    content[session.page](),
  );
}

function start(save, name) {
  session = { save, name, page: "resources", season: save.seasons.at(-1), weaponTargets: {}, dwarf: classes[0],
    edited: { ...save.values }, owned: [...save.owned], forged: [...save.forged], forgedFrom: new Map(),
    unlocks: emptyUnlocks(), exported: "" };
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
    if (file.size > MAX_FILE_BYTES) throw new SaveError("errorLimit");
    const data = new Uint8Array(await file.arrayBuffer());
    if (request !== openRequest) return;
    const parsed = readSave(data, format, catalog);
    if (session) {
      const { changes, exported } = updateSummary();
      if (changes.length && !exported && !window.confirm(t("discard"))) return;
    }
    showError(null);
    start(parsed, file.name);
    announce(t("opened"));
  } catch (error) {
    if (request === openRequest) showError(error);
  }
}

function renderReview() {
  $("#review-list").replaceChildren(...changeList().map((change) => el("li", {}, change)));
}

function applyLanguage(nextLocale) {
  locale = nextLocale;
  numbers = new Intl.NumberFormat(locale);
  document.documentElement.lang = locale;
  document.title = t("title");
  $("meta[name=description]").setAttribute("content", t("description"));
  $("#current-language").textContent = languages[locale];
  for (const link of document.querySelectorAll("[data-locale]")) {
    if (link.dataset.locale === locale) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll("[data-i18n-aria]")) {
    node.setAttribute("aria-label", t(node.dataset.i18nAria));
  }
  $("#season-number").textContent = t("seasonPattern", { number: "07" });
  if (session) {
    updateSummary();
    renderPage();
    if (dialog.open) renderReview();
  }
  for (const [target, error] of displayedErrors) showError(error, target);
}

const preferenceKey = "deep-rock-save-lab-language";
let preferred;
try { preferred = localStorage.getItem(preferenceKey); } catch { /* Storage is optional. */ }
applyLanguage(chooseLocale({
  pageLocale: document.documentElement.lang,
  automatic: document.documentElement.dataset.automaticLanguage === "true",
  preferred, browserLanguages: navigator.languages?.length ? navigator.languages : [navigator.language],
}));
const languageMenu = $(".language-switch");
for (const link of languageMenu.querySelectorAll("[data-locale]")) link.href = link.href;
for (const [id, file] of [["#site-icon", "pickaxe.svg"], ["#site-icon-png", "favicon.png"], ["#touch-icon", "apple-touch-icon.png"]]) {
  $(id).href = new URL(file, import.meta.url);
}
$("#license").href = new URL("LICENSE", import.meta.url);
languageMenu.addEventListener("click", (event) => {
  const link = event.target.closest("[data-locale]");
  if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const nextLocale = link.dataset.locale;
  try { localStorage.setItem(preferenceKey, nextLocale); } catch { /* Storage is optional. */ }
  history.replaceState(null, "", link.href);
  applyLanguage(nextLocale);
  languageMenu.open = false;
  languageMenu.querySelector("summary").focus();
});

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
  renderReview();
  showError(null, $("#review-error"));
  dialog.showModal();
});
$("#close-dialog").addEventListener("click", () => dialog.close());
$("#reset").addEventListener("click", () => {
  session.edited = { ...session.save.values };
  session.owned = [...session.save.owned];
  session.forged = [...session.save.forged];
  session.forgedFrom = new Map();
  session.weaponTargets = {};
  session.unlocks = emptyUnlocks();
  dialog.close();
  updateSummary();
  renderPage();
  $("#save-name").focus();
  announce(t("resetDone"));
});
$("#export").addEventListener("click", () => {
  try {
    const data = writeSave(session.save, { values: session.edited, owned: session.owned,
      forged: session.forged, weapons: session.weaponTargets, unlocks: unlockEdits() }, format, catalog);
    download(data, `${session.name.replace(/\.sav$/i, "")}.edited.sav`);
    session.exported = editSignature();
    dialog.close();
    updateSummary();
    announce(t("downloaded"));
  } catch (error) {
    showError(error, $("#review-error"));
  }
});
window.addEventListener("beforeunload", (event) => {
  if (!session) return;
  const changes = changeList();
  if (changes.length && editSignature() !== session.exported) {
    event.preventDefault();
    event.returnValue = "";
  }
});
async function loadJson(name) {
  const response = await fetch(new URL(name, import.meta.url));
  if (!response.ok) throw new SaveError("errorCatalog");
  return response.json();
}

const ready = Promise.all([loadJson("save-format.json"), loadJson("game_data.json")]).then(([metadata, data]) => {
  format = metadata;
  catalog = data;
  items = new Map(Object.entries(catalog.items).flatMap(([category, entries]) =>
    Object.entries(entries).map(([id, item]) => [id, { ...item, category, id }]),
  ).sort(([, a], [, b]) => a.name.localeCompare(b.name)));
});
ready.catch(() => showError(new SaveError("errorCatalog")));
