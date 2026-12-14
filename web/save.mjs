// Deep Rock Galactic GVAS layout. All offsets are validated before writes.
import { GvasError, child, guidHex, parseGvas, readGuids, writeGuids, writeGvas } from "./gvas.mjs";

const encoder = new TextEncoder();
export const MAX_INT = 0x7fffffff;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
const intSize = 4;

export class SaveError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code;
    this.details = details;
  }
}

function bytes(...parts) {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function uint(value, size = 4) {
  const result = new Uint8Array(size);
  new DataView(result.buffer).setUint32(0, value, true);
  return result;
}

function hex(value) {
  if (!/^[0-9a-f]{32}$/i.test(value)) throw new SaveError("errorName");
  return Uint8Array.from(value.match(/../g), (pair) => Number.parseInt(pair, 16));
}

function guid(data, offset) {
  return Array.from(data.subarray(offset, offset + 16), (value) => (
    value.toString(16).padStart(2, "0")
  )).join("").toUpperCase();
}

function nameTag(name) {
  const text = encoder.encode(name);
  return bytes(uint(text.length + 1), text, [0]);
}

function intTag(name) {
  return bytes(nameTag(name), nameTag("IntProperty"), uint(4, 8), [0]);
}

function find(data, tag, start = 0, end = data.length) {
  for (let offset = data.indexOf(tag[0], start); offset >= 0 && offset + tag.length <= end;
    offset = data.indexOf(tag[0], offset + 1)) {
    if (tag.every((part, index) => data[offset + index] === part)) return offset;
  }
  return -1;
}

function intPosition(data, name, start = 0, end = data.length) {
  const tag = intTag(name);
  const offset = find(data, tag, start, end);
  if (offset >= 0 && offset + tag.length + intSize > data.length) {
    throw new SaveError("errorIncomplete", { name });
  }
  return offset < 0 ? null : offset + tag.length;
}

function requiredInt(data, name, start, end) {
  const position = intPosition(data, name, start, end);
  if (position === null) throw new SaveError("errorMissing", { name });
  return position;
}

function findResourceFields(data, view, resources) {
  const tag = bytes(nameTag("OwnedResources"), nameTag("MapProperty"));
  const start = find(data, tag);
  if (start < 0) return {};
  const sizeOffset = start + tag.length;
  const size = Number(view.getBigUint64(sizeOffset, true));
  const types = bytes(nameTag("StructProperty"), nameTag("FloatProperty"), [0]);
  const typeOffset = sizeOffset + 8;
  const payload = typeOffset + types.length;
  if (find(data, types, typeOffset, payload) !== typeOffset || size < 8 || payload + size > data.length) {
    throw new SaveError("errorResourceMap");
  }
  const removed = view.getUint32(payload, true);
  const count = view.getUint32(payload + 4, true);
  if (removed || size !== 8 + count * 20) throw new SaveError("errorResourceMap");
  const names = new Map(Object.entries(resources).map(([name, id]) => [id, name]));
  const fields = {};
  for (let offset = payload + 8; offset < payload + size; offset += 20) {
    const name = names.get(guid(data, offset));
    if (name) fields[name] = offset + 16;
  }
  return fields;
}

const structType = nameTag("StructProperty");
const arrayType = nameTag("ArrayProperty");
const ownedName = nameTag("OwnedSchematics");
const ownedTag = bytes(ownedName, arrayType);
const forgedName = nameTag("ForgedSchematics");
const forgedTag = bytes(forgedName, arrayType);

function guidArrayEntry(name, tag, ids) {
  const data = bytes(...ids.map(hex));
  const payload = bytes(uint(ids.length), name, structType, uint(data.length, 8),
    nameTag("Guid"), new Uint8Array(17), data);
  return bytes(tag, uint(payload.length, 8), structType, [0], payload);
}

function guidArray(data, view, position, tag, end) {
  const sizeOffset = position + tag.length;
  const size = Number(view.getBigUint64(sizeOffset, true));
  const payload = sizeOffset + 8 + structType.length + 1;
  const arrayEnd = payload + size;
  if (arrayEnd > end || find(data, structType, sizeOffset + 8, payload) !== sizeOffset + 8) {
    throw new SaveError("errorForge");
  }
  const count = view.getUint32(payload, true);
  const start = arrayEnd - count * 16;
  if (size !== tag.length + 39 + count * 16 || start < payload + 4) {
    throw new SaveError("errorForge");
  }
  return { end: arrayEnd, ids: Array.from({ length: count }, (_, index) => guid(data, start + index * 16)) };
}

function forgeFields(data, view) {
  const struct = bytes(nameTag("SchematicSave"), structType);
  const start = find(data, struct);
  if (start < 0) return null;
  const sizeOffset = start + struct.length;
  const size = Number(view.getBigUint64(sizeOffset, true));
  const payload = sizeOffset + 8 + nameTag("SchematicSave").length + 17;
  const end = payload + size;
  if (end > data.length) throw new SaveError("errorForge");
  const forgedPosition = find(data, forgedTag, payload, end);
  const forged = forgedPosition < 0 ? null : guidArray(data, view, forgedPosition, forgedTag, end);
  const ownedPosition = find(data, ownedTag, forged?.end ?? payload, end);
  const existing = ownedPosition < 0 ? null : guidArray(data, view, ownedPosition, ownedTag, end);
  return {
    forged: forged?.ids ?? [], owned: existing?.ids ?? [],
    forgedStart: forged ? forgedPosition : null, forgedEnd: forged?.end ?? null,
    start: existing ? ownedPosition : forged?.end ?? null,
    end: existing?.end ?? forged?.end ?? null,
    sizeOffset, size, editable: Boolean(forged),
  };
}

function countIds(ids) {
  const counts = new Map();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

// Forging is one-way: every schematic the input had forged stays forged, and each new one appears once.
function validateInventory(save, owned, forged) {
  const originalForged = countIds(save.forged);
  const forgedCounts = countIds(forged);
  for (const [id, count] of originalForged) {
    if ((forgedCounts.get(id) ?? 0) < count) throw new SaveError("errorForge");
  }
  for (const [id, count] of forgedCounts) {
    if (count > Math.max(originalForged.get(id) ?? 0, 1)) throw new SaveError("errorDuplicate");
  }
  const allowed = countIds(save.owned);
  const counts = new Map();
  for (const id of owned) {
    const count = (counts.get(id) ?? 0) + 1;
    const limit = Math.max(allowed.get(id) ?? 0, forgedCounts.has(id) ? 0 : 1);
    if (count > limit) throw new SaveError("errorDuplicate");
    counts.set(id, count);
  }
}

function findWeapons(data, view) {
  const header = find(data, nameTag("WeaponMaintenanceEntry"));
  if (header < 0) return [];
  const tag = nameTag("WeaponID");
  const result = [];
  for (let offset = header + 44; offset + 217 <= data.length &&
    find(data, tag, offset, offset + tag.length) === offset; offset += 217) {
    result.push({ offset, id: guid(data, offset + 0x42), xp: view.getInt32(offset + 0x72, true),
      level: view.getInt32(offset + 0x99, true), levelup: Boolean(view.getUint8(offset + 0xce)) });
  }
  return result;
}

export function weaponXpFor(weapon, target, format) {
  const needed = Object.entries(format.weaponXpPerLevel).reduce((total, [level, amount]) => (
    Number(level) > weapon.level && Number(level) <= target ? total + amount : total
  ), 0);
  return needed ? Math.max(weapon.xp, needed) : weapon.xp;
}

export function maxWeaponLevel(format) {
  return Math.max(...Object.keys(format.weaponXpPerLevel).map(Number));
}

// Jetty Boots keeps a fixed leaderboard of names and scores. Only the fixed-size scores are editable.
function findJettyScores(data, view) {
  const struct = bytes(nameTag("JettyBootsSave"), structType);
  const start = find(data, struct);
  if (start < 0) return [];
  const sizeOffset = start + struct.length;
  const payload = sizeOffset + 8 + nameTag("JettyBootsSave").length + 17;
  const end = payload + Number(view.getBigUint64(sizeOffset, true));
  if (end > data.length) return [];
  const nameField = bytes(nameTag("PlayerName"), nameTag("StrProperty"));
  const scoreField = intTag("Score");
  const decoder16 = new TextDecoder("utf-16le");
  const decoder8 = new TextDecoder();
  const result = [];
  for (let offset = find(data, nameField, payload, end); offset >= 0;
    offset = find(data, nameField, offset + nameField.length, end)) {
    const text = offset + nameField.length + 9;
    if (text + 4 > end) break;
    const length = view.getInt32(text, true);
    const byteLength = length < 0 ? -length * 2 : length;
    const after = text + 4 + byteLength;
    if (!length || after > end || find(data, scoreField, after, after + scoreField.length) !== after) break;
    const raw = data.subarray(text + 4, after - (length < 0 ? 2 : 1));
    const name = length < 0 ? decoder16.decode(raw) : decoder8.decode(raw);
    result.push({ name, offset: after + scoreField.length });
  }
  return result;
}

// Lists of unlocked IDs. Each is null when the save does not contain it.
const UNLOCK_PATHS = {
  drinks: ["Drinks", "UnlockedDrinks"], pickaxe: ["UnlockedPickaxeParts"],
  unlockedItems: ["UnlockedItems"], ownedItems: ["OwnedItems"], upgrades: ["PurchasedItemUpgrades"],
};
const SECONDS_PER_HOUR = 3600;
export const MAX_HOURS = 100_000;

function characterSaves(tree, format) {
  const byId = new Map();
  for (const element of child(tree.properties, "CharacterSaves")?.value?.elements ?? []) {
    const id = element.properties && (child(element.properties, "SavegameID") ?? child(element.properties, "SaveGameID"));
    if (id?.value?.raw?.length === 16) byId.set(guidHex(id.value.raw), element.properties);
  }
  return Object.fromEntries(Object.entries(format.dwarves).map(([dwarf, id]) => [dwarf, byId.get(id) ?? null]));
}

function unlockProperties(tree, format) {
  const result = Object.fromEntries(Object.entries(UNLOCK_PATHS).map(([key, path]) => [key, child(tree.properties, ...path)]));
  result.vanity = {};
  result.poses = {};
  for (const [dwarf, properties] of Object.entries(characterSaves(tree, format))) {
    result.vanity[dwarf] = properties && child(properties, "Vanity", "UnLockedVanityItemIDs");
    result.poses[dwarf] = properties && child(properties, "VictoryPose", "UnlockedVictoryPoses");
  }
  return result;
}

function readUnlocks(tree, format) {
  const properties = unlockProperties(tree, format);
  const result = {};
  for (const [key, value] of Object.entries(properties)) {
    result[key] = key === "vanity" || key === "poses"
      ? Object.fromEntries(Object.entries(value).map(([dwarf, property]) => [dwarf, property ? readGuids(property) : null]))
      : value ? readGuids(value) : null;
  }
  return result;
}

// Mission statistics already recorded in the save; new counters are never created.
function findStats(tree, format) {
  const classes = new Map(Object.entries(format.dwarves).map(([dwarf, id]) => [id, dwarf]));
  const counters = [];
  for (const element of child(tree.properties, "MissionStatsSave", "Counters")?.value?.elements ?? []) {
    const dwarf = element.properties && classes.get(guidHex(child(element.properties, "PlayerClassID")?.value?.raw ?? []));
    const stat = element.properties && child(element.properties, "MissionStatID")?.value?.raw;
    const value = element.properties && child(element.properties, "Value");
    if (dwarf && stat?.length === 16 && value?.type === "FloatProperty" && value.value.raw?.length === 4) {
      counters.push({ dwarf, id: guidHex(stat), offset: value.offset });
    }
  }
  const scalar = (name, type) => {
    const property = child(tree.properties, name);
    return property?.type === type && property.value.raw?.length === 4 ? property.offset : null;
  };
  return { counters, games: scalar("NumberOfGamesPlayed", "IntProperty"), time: scalar("TotalPlayTimeSeconds", "FloatProperty") };
}

function parseTree(data) {
  try {
    return parseGvas(data);
  } catch (error) {
    if (error instanceof GvasError) return null;
    throw error;
  }
}

export function readSave(data, format, catalog) {
  if (data.length > MAX_FILE_BYTES) throw new SaveError("errorLimit");
  if (find(data, encoder.encode("GVAS"), 0, 4) !== 0) throw new SaveError("errorInvalidFile");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const fields = new Map();
  const values = {};
  function add(key, offset, type = "int") {
    if (offset !== null) fields.set(key, { offset, type });
    const value = offset === null ? 0 : type === "float"
      ? Math.trunc(view.getFloat32(offset, true)) : type === "hours"
        ? Math.floor(view.getFloat32(offset, true) / SECONDS_PER_HOUR) : view.getInt32(offset, true);
    if (!Number.isFinite(value) || value < 0) throw new SaveError("errorBadValue", { field: key });
    values[key] = value;
  }
  add("credits", requiredInt(data, "Credits"));
  add("perks", intPosition(data, "PerkPoints"));
  const resourceFields = findResourceFields(data, view, format.resources);
  for (const [name, offset] of Object.entries(resourceFields)) add(name, offset, "float");
  for (const [dwarf, identifier] of Object.entries(format.dwarves)) {
    const tag = bytes(hex(identifier), intTag("XP"));
    const start = find(data, tag);
    if (start < 0) throw new SaveError("errorDwarf", { name: dwarf });
    const xp = requiredInt(data, "XP", start + 16, start + 64);
    const promotion = requiredInt(data, "TimesRetired", xp + 4, xp + 120);
    add(`${dwarf}:xp`, xp);
    add(`${dwarf}:promo`, promotion, "promotion");
    fields.get(`${dwarf}:promo`).retired = requiredInt(data, "RetiredCharacterLevels", promotion + 4, promotion + 60);
  }
  const seasons = [];
  for (const [number, season] of Object.entries(catalog.seasons)) {
    const start = find(data, hex(season.guid));
    if (start < 0) continue;
    add(`season:${number}:xp`, requiredInt(data, "XP", start + 16, start + 256));
    add(`season:${number}:scrip`, requiredInt(data, "Tokens", start + 16, start + 256));
    seasons.push(Number(number));
  }
  const jetty = findJettyScores(data, view);
  jetty.forEach((entry, index) => add(`jetty:${index}`, entry.offset));
  const forge = forgeFields(data, view);
  const tree = parseTree(data);
  const stats = [];
  if (tree) {
    const found = findStats(tree, format);
    if (found.games !== null) add("stats:games", found.games);
    if (found.time !== null && view.getFloat32(found.time, true) >= 0) add("stats:hours", found.time, "hours");
    for (const counter of found.counters) {
      const value = view.getFloat32(counter.offset, true);
      if (!Number.isFinite(value) || value < 0 || value > MAX_INT) continue;
      const key = `stat:${counter.dwarf}:${counter.id}`;
      if (fields.has(key)) continue;
      add(key, counter.offset, "float");
      stats.push({ key, dwarf: counter.dwarf, id: counter.id });
    }
  }
  return { data, fields, values, seasons, forge, weapons: findWeapons(data, view), stats,
    unlocks: tree ? readUnlocks(tree, format) : null,
    jetty: jetty.map(({ name }) => name), owned: forge?.owned ?? [], forged: forge?.forged ?? [] };
}

export function writeSave(save, edits, format, catalog) {
  let output = new Uint8Array(save.data);
  const view = new DataView(output.buffer);
  let insertPerks = null;
  for (const [key, value] of Object.entries(edits.values)) {
    if (value === save.values[key]) continue;
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_INT) throw new SaveError("errorRange", { field: key });
    const field = save.fields.get(key);
    if (!field) {
      if (key !== "perks") throw new SaveError("errorMissing", { field: key });
      insertPerks = value;
    } else if (field.type === "float") {
      if (Math.fround(value) !== value) throw new SaveError("errorFloat", { field: key });
      view.setFloat32(field.offset, value, true);
    } else if (field.type === "hours") {
      if (value > MAX_HOURS) throw new SaveError("errorRange", { field: key });
      // Keep the minutes already played so the hour count reads back exactly.
      const minutes = Math.min(view.getFloat32(field.offset, true) % SECONDS_PER_HOUR, SECONDS_PER_HOUR / 2);
      view.setFloat32(field.offset, value * SECONDS_PER_HOUR + minutes, true);
    } else {
      view.setInt32(field.offset, value, true);
      if (field.type === "promotion") {
        if (value * 25 > MAX_INT) throw new SaveError("errorRange", { field: key });
        view.setInt32(field.retired, value * 25, true);
      }
    }
  }
  const weaponXp = new Map();
  const maxLevel = maxWeaponLevel(format);
  for (const [index, target] of Object.entries(edits.weapons ?? {})) {
    const weapon = save.weapons[index];
    if (!weapon || !Number.isInteger(target) || target > maxLevel) throw new SaveError("errorWeapon");
    if (target <= weapon.level) continue;
    const xp = weaponXpFor(weapon, target, format);
    if (xp > MAX_INT) throw new SaveError("errorWeapon");
    view.setInt32(weapon.offset + 0x72, xp, true);
    view.setUint8(weapon.offset + 0xce, 1);
    weaponXp.set(Number(index), xp);
  }
  const forged = edits.forged ?? save.forged;
  const ownedChanged = edits.owned.join(",") !== save.owned.join(",");
  const forgedChanged = forged.join(",") !== save.forged.join(",");
  if (ownedChanged || forgedChanged) {
    const forge = save.forge;
    if (!forge?.editable) throw new SaveError("forgeRequired");
    validateInventory(save, edits.owned, forged);
    const parts = [];
    if (ownedChanged) {
      parts.push({ start: forge.start, end: forge.end,
        entry: edits.owned.length ? guidArrayEntry(ownedName, ownedTag, edits.owned) : new Uint8Array() });
    }
    if (forgedChanged) {
      parts.push({ start: forge.forgedStart, end: forge.forgedEnd, entry: guidArrayEntry(forgedName, forgedTag, forged) });
    }
    const growth = parts.reduce((total, part) => total + part.entry.length - (part.end - part.start), 0);
    view.setBigUint64(forge.sizeOffset, BigInt(forge.size + growth), true);
    for (const part of parts.sort((a, b) => b.start - a.start)) {
      output = bytes(output.subarray(0, part.start), part.entry, output.subarray(part.end));
    }
  }
  if (insertPerks !== null) {
    const position = find(output, bytes(nameTag("UnLockedMissions"), arrayType));
    if (position < 0) throw new SaveError("errorNoPerks");
    output = bytes(output.subarray(0, position), intTag("PerkPoints"), uint(insertPerks), output.subarray(position));
  }
  const unlocked = edits.unlocks && planUnlocks(save, edits.unlocks, catalog);
  if (unlocked) {
    const tree = parseTree(output);
    if (!tree) throw new SaveError("errorUnlock");
    const properties = unlockProperties(tree, format);
    for (const [key, ids] of Object.entries(unlocked)) {
      const [section, dwarf] = key.split(":");
      const property = dwarf ? properties[section][dwarf] : properties[section];
      if (!property || !writeGuids(property, ids)) throw new SaveError("errorUnlock");
    }
    output = writeGvas(tree);
  }
  const checked = readSave(output, format, catalog);
  if (unlocked && Object.entries(unlocked).some(([key, ids]) => {
    const [section, dwarf] = key.split(":");
    const result = dwarf ? checked.unlocks?.[section]?.[dwarf] : checked.unlocks?.[section];
    return result?.join(",") !== ids.join(",");
  })) {
    throw new SaveError("errorVerify");
  }
  if (Object.entries(edits.values).some(([key, value]) => checked.values[key] !== value) ||
      checked.owned.join(",") !== edits.owned.join(",") || checked.forged.join(",") !== forged.join(",") ||
      [...weaponXp].some(([index, xp]) => checked.weapons[index]?.xp !== xp || !checked.weapons[index].levelup)) {
    throw new SaveError("errorVerify");
  }
  return output;
}

// Turn requested unlocks into final ID lists. Unlocks only add catalog IDs; nothing is removed.
function planUnlocks(save, requested, catalog) {
  const plan = {};
  const current = (key) => {
    const [section, dwarf] = key.split(":");
    const ids = dwarf ? save.unlocks?.[section]?.[dwarf] : save.unlocks?.[section];
    if (!ids) throw new SaveError("errorUnlock");
    return ids;
  };
  const add = (key, id) => {
    plan[key] ??= [...current(key)];
    if (!plan[key].includes(id)) plan[key].push(id);
  };
  const known = (section, id) => {
    if (!Object.hasOwn(catalog[section] ?? {}, id)) throw new SaveError("errorUnlock");
    return catalog[section][id];
  };
  for (const id of requested.drinks ?? []) { known("drinks", id); add("drinks", id); }
  for (const id of requested.pickaxe ?? []) { known("pickaxe_parts", id); add("pickaxe", id); }
  for (const id of requested.upgrades ?? []) { known("upgrades", id); add("upgrades", id); }
  for (const id of requested.gear ?? []) {
    const item = known("gear", id);
    if (!item.buyable) throw new SaveError("errorUnlock");
    if (item.kind === "weapon") add("unlockedItems", id);
    add("ownedItems", id);
  }
  for (const [section, catalogSection] of [["vanity", "vanity"], ["poses", "victory_poses"]]) {
    for (const [dwarf, ids] of Object.entries(requested[section] ?? {})) {
      for (const id of ids) {
        const entry = known(catalogSection, id);
        if (entry.dwarves && !entry.dwarves.includes(dwarf)) throw new SaveError("errorUnlock");
        add(`${section}:${dwarf}`, id);
      }
    }
  }
  for (const key of Object.keys(plan)) {
    if (plan[key].length === current(key).length) delete plan[key];
  }
  return Object.keys(plan).length ? plan : null;
}

export function splitXp(xp, table) {
  let level = table.length;
  while (level > 1 && xp < table[level - 1]) level--;
  return { level, remainder: level === table.length ? 0 : xp - table[level - 1] };
}

export function inventoryDelta(originalIds, currentIds) {
  const original = new Set(originalIds);
  const current = new Set(currentIds);
  return {
    added: [...current].filter((id) => !original.has(id)),
    removed: [...original].filter((id) => !current.has(id)),
  };
}
