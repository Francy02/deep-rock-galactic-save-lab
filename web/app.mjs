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
const pages = {
  resources: { title: "resources", description: "resourceDescription", render: renderResources },
  profile: { title: "profile", description: "profileDescription", render: renderProfile },
  rig: { title: "spaceRig", description: "spaceRigDescription", render: renderRig },
};
const dwarfTabs = { weapons: "tabWeapons", equipment: "tabEquipment", look: "tabLook", stats: "stats" };
const vanityTypes = {
  armor: "typeArmor", paint: "typePaint", headwear: "typeHeadwear", beard: "typeBeard",
  moustache: "typeMoustache", sideburns: "typeSideburns", eyebrows: "typeEyebrows",
  hairColor: "typeHairColor", skinColor: "typeSkinColor", tattoo: "typeTattoo",
};
const pickaxeSlots = {
  blade: "slotBlade", bladeBack: "slotBladeBack", bladeSpecial: "slotBladeSpecial", head: "slotHead",
  shaft: "slotShaft", handle: "slotHandle", pommel: "slotPommel", paint: "slotPaint",
};
const classes = ["Driller", "Engineer", "Gunner", "Scout"];

let format, catalog, items;
let session = null;
let openRequest = 0;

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
  $("#change-summary").textContent = changes.length ? t("changeCount", { count: numbers.format(changes.length) }) : t("noChanges");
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

function dwarfCard(dwarf, ...extra) {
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
    el("div", {}, el("h2", { id: "page-title" }, dwarf), total),
    el("span", { class: "level-mark", title: t("level") }, icon("level", 22), badge));
  return el("section", { class: `panel card dwarf-card dwarf-${dwarf.toLowerCase()}` }, header,
    el("div", { class: "progress-track" }, progress),
    el("div", { class: "pair" }, el("label", {}, t("level"), level), el("label", {}, t("progressXp"), levelXp)),
    el("label", { class: "field promotion" }, el("span", { class: "field-label" }, emblem, t("promotion")), promotions),
    ...extra);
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

function generalStatsCard() {
  const general = ["stats:games", "stats:hours"].filter((key) => session.save.fields.has(key));
  return iconCard("stats", t("generalStats"), general.length
    ? el("div", { class: "fields" }, ...general.map((key) => el("label", { class: "field" },
      el("span", { class: "field-label" }, labelFor(key)), valueField(key, key === "stats:hours" ? MAX_HOURS : MAX_INT))))
    : el("p", { class: "muted" }, t("statsAbsent")));
}

function materialsCard() {
  const materials = action(t("addMaterials"), () => addMaterials(materials));
  materials.disabled = !session.owned.length;
  return iconCard("forged", t("forgeMaterials"), el("p", { class: "muted card-intro" }, t("forgeMaterialsIntro")), materials);
}

function unknownSchematicsCard() {
  const unknown = [...new Set(session.owned)].filter((id) => !items.has(id)).map((id) => ({ id, name: id }));
  if (!unknown.length) return "";
  return card(t("unknownSchematics"), schematicList(unknown).body);
}

function renderResources() {
  return el("div", { class: "stack" },
    el("div", { class: "cards" }, ...Object.entries(groups).map(([title, keys]) => (
      iconCard(groupIcons[title], t(title), el("div", { class: "fields" }, ...keys.map((key) => (
        el("label", { class: "field" }, el("span", { class: "field-label" }, icon(resourceIcons[key]), labelFor(key)),
          valueField(key))
      ))))
    )), materialsCard()));
}

function renderProfile() {
  return el("div", { class: "stack" }, el("div", { class: "cards" }, seasonCard(), generalStatsCard()), unknownSchematicsCard());
}

function renderRig() {
  return el("div", { class: "stack" }, drinksCard(), el("div", { class: "cards" }, pickaxeCard(), jettyCard()));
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

function unlockGroup(title, entries, original, added, describe, buy = false, open = false) {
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
  return el("details", { class: "unlock-group", open }, el("summary", {}, el("strong", {}, title), counter),
    el("div", { class: "unlock-tools" }, all), list);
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

function drinksCard() {
  const original = new Set(session.save.unlocks?.drinks ?? []);
  if (!session.save.unlocks?.drinks) return absentCard("barley", t("drinks"));
  const entries = Object.entries(catalog.drinks ?? {});
  return iconCard("barley", t("drinks"), el("p", { class: "muted card-intro" }, t("drinksIntro")),
    unlockGroup(t("drinks"), entries, original, session.unlocks.drinks,
      (info) => info.rank ? t("requiredRank", { rank: info.rank }) : "", false, true));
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

// Forge schematics with their state and the actions the save allows; redraws only its own rows.
function schematicList(list, onChange) {
  const forgeAvailable = session.save.forge?.editable;
  const body = el("div", { class: "schematic-list" });
  function render(focusId = null) {
    const forged = new Set(session.forged);
    const owned = new Set(session.owned);
    body.replaceChildren(...list.map((item) => {
      const state = forged.has(item.id) ? "forged" : owned.has(item.id) ? "owned" : "available";
      const change = (callback, message) => () => {
        callback();
        updateSummary();
        render(item.id);
        onChange?.();
        announce(t(message, { name: item.name }));
      };
      const buttons = [];
      if (state === "forged") {
        if (session.forgedFrom.has(item.id)) {
          buttons.push(action(t("unforge"), change(() => unforgeSchematic(item.id), "unforgeItem"),
            { disabled: !forgeAvailable, "data-id": item.id, "aria-label": t("unforgeItem", { name: item.name }) }));
        }
      } else {
        const remove = state === "owned";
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
      const status = el("span", { class: `status ${state}` }, t(statusNames[state]));
      if (state === "forged") status.prepend(icon("forged", 18));
      return el("div", { class: "schematic-row" }, el("strong", {}, item.name), status,
        el("span", { class: "row-actions" }, ...buttons));
    }));
    if (focusId) body.querySelector(`[data-id="${focusId}"]`)?.focus();
  }
  render();
  return { body, render };
}

function schematicGroup(title, list, open = false) {
  const counter = el("span", { class: "muted" });
  const update = () => {
    const forged = new Set(session.forged);
    counter.textContent = t("forgedCount", {
      count: numbers.format(list.filter((item) => forged.has(item.id)).length), total: numbers.format(list.length) });
  };
  const { body } = schematicList(list, update);
  update();
  return el("details", { class: "unlock-group", open }, el("summary", {}, el("strong", {}, title), counter), body);
}

function forgeNotice() {
  return session.save.forge?.editable ? "" : el("p", { class: "notice" }, t("forgeRequired"));
}

function maintenanceRow(id) {
  const index = session.save.weapons.findIndex((weapon) => weapon.id === id);
  if (index < 0) return "";
  const weapon = session.save.weapons[index];
  const maxLevel = maxWeaponLevel(format);
  const levels = Array.from({ length: maxLevel - weapon.level + 1 }, (_, step) => weapon.level + step);
  const name = weaponName(weapon, index);
  const select = selectField(`${t("targetLevel")} · ${name}`, levels.map((level) => (
    [level, level === weapon.level ? t("currentLevel", { level }) : String(level)]
  )), session.weaponTargets[index] ?? weapon.level, (value) => {
    if (Number(value) > weapon.level) session.weaponTargets[index] = Number(value);
    else delete session.weaponTargets[index];
    updateSummary();
  });
  select.disabled = weapon.level >= maxLevel;
  return el("div", { class: "weapon-maint" },
    el("span", {}, el("strong", {}, t("maintenance")),
      el("small", {}, t("weaponLevel", { level: weapon.level, max: maxLevel, xp: numbers.format(weapon.xp) }))),
    select);
}

function ownership(id, info) {
  const owned = session.save.unlocks?.ownedItems;
  if (!owned) return "";
  if (owned.includes(id)) return el("span", { class: "badge owned" }, t("weaponOwned"));
  if (!info.buyable) return el("span", { class: "badge owned" }, t("weaponStarter"));
  const box = el("input", { type: "checkbox" });
  box.checked = session.unlocks.gear.has(id);
  box.addEventListener("change", () => {
    if (box.checked) session.unlocks.gear.add(id);
    else session.unlocks.gear.delete(id);
    updateSummary();
  });
  return el("label", { class: "badge buy", title: info.level ? t("requiredLevel", { level: info.level }) : null },
    box, t("buyWeapon"));
}

function upgradeGroup(id, title = t("upgradesTitle"), open = false) {
  const purchased = session.save.unlocks?.upgrades;
  const entries = Object.entries(catalog.upgrades ?? {}).filter(([, upgrade]) => upgrade.item === id);
  if (!purchased || !entries.length) return "";
  return unlockGroup(title, entries, new Set(purchased), session.unlocks.upgrades,
    (upgrade) => t("tierLabel", { tier: upgrade.tier }), true, open);
}

function dwarfGear(dwarf, kind) {
  return Object.entries(catalog.gear ?? {}).filter(([, info]) => info.dwarf === dwarf && info.kind === kind)
    .sort(([, a], [, b]) => a.name.localeCompare(b.name, locale, { numeric: true }));
}

function weaponsTab(dwarf) {
  const overclocks = [...items.values()].filter((item) => item.category === "Weapons" && item.dwarf === dwarf);
  return el("div", { class: "stack" }, forgeNotice(), el("p", { class: "muted tab-intro" }, t("maintDescription")),
    ...dwarfGear(dwarf, "weapon").map(([id, info]) => {
    const own = overclocks.filter((item) => item.weapon.toLowerCase() === info.name.toLowerCase());
    return el("section", { class: "panel card weapon-card" },
      el("div", { class: "weapon-head" }, el("h3", {}, info.name), ownership(id, info)),
      maintenanceRow(id), upgradeGroup(id),
      own.length ? schematicGroup(t("overclocks"), own) : "");
  }));
}

function equipmentTab(dwarf) {
  const owned = session.save.unlocks?.ownedItems;
  const grenades = dwarfGear(dwarf, "grenade").filter(([, info]) => info.buyable);
  const grenadeCard = owned
    ? iconCard("gear", t("kindGrenade"), el("p", { class: "muted card-intro" }, t("grenadesIntro")),
      unlockGroup(t("kindGrenade"), grenades, new Set(owned), session.unlocks.gear,
        (info) => info.level ? t("requiredLevel", { level: info.level }) : "", true, true),
      ...grenades.map(([id, info]) => upgradeGroup(id, `${t("upgradesTitle")} · ${info.name}`)))
    : absentCard("gear", t("kindGrenade"));
  const tools = dwarfGear(dwarf, "tool");
  const toolsCard = session.save.unlocks?.upgrades
    ? iconCard("upgrade", t("toolsTitle"), el("p", { class: "muted card-intro" }, t("toolsIntro")),
      ...tools.map(([id, info]) => upgradeGroup(id, info.name)))
    : absentCard("upgrade", t("toolsTitle"));
  return el("div", { class: "cards" }, grenadeCard, toolsCard);
}

function cosmeticsCard(dwarf) {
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
  return iconCard("collection", t("cosmetics"), el("p", { class: "muted card-intro" }, t("cosmeticsIntro")),
    ...(parts.length ? parts : [el("p", { class: "muted" }, t("unlockAbsent"))]));
}

function forgeCosmeticsCard(dwarf) {
  const groups = Object.keys(categories).filter((category) => category !== "Weapons" && category !== "Unknown")
    .map((category) => [category, [...items.values()].filter((item) => item.category === category && item.dwarf === dwarf)])
    .filter(([, list]) => list.length);
  return iconCard("forged", t("forgeCosmetics"), el("p", { class: "muted card-intro" }, t("forgeCosmeticsIntro")),
    forgeNotice(), ...groups.map(([category, list]) => schematicGroup(t(categories[category]), list)));
}

function lookTab(dwarf) {
  return el("div", { class: "stack" }, cosmeticsCard(dwarf), forgeCosmeticsCard(dwarf));
}

function statsTab(dwarf) {
  const stats = session.save.stats.filter((stat) => stat.dwarf === dwarf)
    .map((stat) => ({ ...stat, info: catalog.mission_stats?.[stat.id] ?? { name: t("unknownStat"), category: "" } }))
    .sort((a, b) => a.info.category.localeCompare(b.info.category, locale) || a.info.name.localeCompare(b.info.name, locale));
  const categories = grouped(stats.map((stat) => [stat.key, stat.info]), "category");
  return iconCard("stats", t("missionStats"), el("p", { class: "muted card-intro" }, t("statsIntro")),
    ...(stats.length ? [...categories].map(([category, entries]) => el("div", { class: "stat-group" },
      el("h4", {}, category || t("otherStats")),
      el("div", { class: "fields stat-fields" }, ...entries.map(([key, info]) => el("label", { class: "field" },
        el("span", { class: "field-label" }, info.name), valueField(key))))))
      : [el("p", { class: "muted" }, t("statsAbsent"))]));
}

// One-click actions that cover the whole class; the page is redrawn to show the result.
function quickActions(dwarf) {
  const weapons = dwarfGear(dwarf, "weapon").map(([id]) => id);
  const maxLevel = maxWeaponLevel(format);
  const maintenance = action(t("maxMaintenance"), () => {
    session.save.weapons.forEach((weapon, index) => {
      if (weapons.includes(weapon.id) && weapon.level < maxLevel) session.weaponTargets[index] = maxLevel;
    });
    updateSummary();
    renderPage();
    announce(t("maxMaintenance"));
  });
  maintenance.disabled = !session.save.weapons.some((weapon) => weapons.includes(weapon.id) && weapon.level < maxLevel);
  const gear = new Set(Object.entries(catalog.gear ?? {}).filter(([, info]) => info.dwarf === dwarf).map(([id]) => id));
  const purchased = session.save.unlocks?.upgrades;
  const upgrades = action(t("buyAllUpgrades"), () => {
    const original = new Set(purchased);
    for (const [id, upgrade] of Object.entries(catalog.upgrades ?? {})) {
      if (gear.has(upgrade.item) && !original.has(id)) session.unlocks.upgrades.add(id);
    }
    updateSummary();
    renderPage();
    announce(t("buyAllUpgrades"));
  });
  upgrades.disabled = !purchased;
  const forge = action(t("forgeOwned"), () => {
    const ids = [...new Set(session.owned)].filter((id) => isOverclock(id) && items.get(id).dwarf === dwarf);
    ids.forEach(forgeSchematic);
    updateSummary();
    renderPage();
    announce(t("forgeOwnedDone", { count: numbers.format(ids.length) }));
  });
  forge.disabled = !session.save.forge?.editable
    || !session.owned.some((id) => isOverclock(id) && items.get(id).dwarf === dwarf);
  return el("div", { class: "quick-actions" }, el("span", { class: "muted" }, t("quickActions")), upgrades, maintenance, forge);
}

function renderDwarf(dwarf) {
  const panels = { weapons: weaponsTab, equipment: equipmentTab, look: lookTab, stats: statsTab };
  const tabs = el("div", { class: "subtabs", role: "tablist", "aria-label": t("dwarfSections", { name: dwarf }) },
    ...Object.entries(dwarfTabs).map(([id, key]) => {
      const selected = session.dwarfTab === id;
      const tab = el("button", { type: "button", role: "tab", id: `subtab-${id}`, class: "subtab",
        "aria-selected": String(selected), "aria-controls": "dwarf-panel", tabindex: selected ? "0" : "-1" }, t(key));
      tab.addEventListener("click", () => {
        session.dwarfTab = id;
        renderPage();
        $(`#subtab-${id}`).focus();
      });
      return tab;
    }));
  tabs.addEventListener("keydown", (event) => {
    const ids = Object.keys(dwarfTabs);
    const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (move === undefined) return;
    event.preventDefault();
    tabs.querySelector(`#subtab-${ids[(ids.indexOf(session.dwarfTab) + move + ids.length) % ids.length]}`).click();
  });
  return el("div", { class: "stack" }, dwarfCard(dwarf, quickActions(dwarf)), tabs,
    el("div", { id: "dwarf-panel", role: "tabpanel", "aria-labelledby": `subtab-${session.dwarfTab}` },
      panels[session.dwarfTab](dwarf)));
}

function renderPage() {
  for (const button of document.querySelectorAll("[data-page]")) {
    if (button.dataset.page === session.page) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  const dwarf = classes.find((name) => session.page === `dwarf-${name.toLowerCase()}`);
  if (dwarf) {
    page.replaceChildren(renderDwarf(dwarf));
    return;
  }
  const { title, description, render } = pages[session.page];
  page.replaceChildren(
    el("div", { class: "page-heading" }, el("h2", { id: "page-title" }, t(title)), el("p", {}, t(description))),
    render(),
  );
}

function start(save, name) {
  session = { save, name, page: "resources", dwarfTab: "weapons", season: save.seasons.at(-1), weaponTargets: {},
    edited: { ...save.values }, owned: [...save.owned], forged: [...save.forged], forgedFrom: new Map(),
    unlocks: emptyUnlocks(), exported: "" };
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
for (const button of document.querySelectorAll("[data-page]")) {
  button.addEventListener("click", () => {
    session.page = button.dataset.page;
    renderPage();
    if (matchMedia("(max-width: 830px)").matches) page.scrollIntoView({ block: "start" });
  });
}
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
