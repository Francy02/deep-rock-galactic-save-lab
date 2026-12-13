// Deep Rock Galactic GVAS layout. All offsets are validated before writes.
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
const forgedTag = bytes(nameTag("ForgedSchematics"), arrayType);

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
    start: existing ? ownedPosition : forged?.end ?? null,
    end: existing?.end ?? forged?.end ?? null,
    sizeOffset, size, editable: Boolean(forged),
  };
}

function validateInventory(save, owned) {
  const allowed = new Map();
  for (const id of save.owned) allowed.set(id, (allowed.get(id) ?? 0) + 1);
  const forged = new Set(save.forged);
  const counts = new Map();
  for (const id of owned) {
    const count = (counts.get(id) ?? 0) + 1;
    const limit = Math.max(allowed.get(id) ?? 0, forged.has(id) ? 0 : 1);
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
    result.push({ offset, xp: view.getInt32(offset + 0x72, true),
      level: view.getInt32(offset + 0x99, true), levelup: Boolean(view.getUint8(offset + 0xce)) });
  }
  return result;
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
      ? Math.trunc(view.getFloat32(offset, true)) : view.getInt32(offset, true);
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
  const forge = forgeFields(data, view);
  return { data, fields, values, seasons, forge, weapons: findWeapons(data, view),
    owned: forge?.owned ?? [], forged: forge?.forged ?? [] };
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
    } else {
      view.setInt32(field.offset, value, true);
      if (field.type === "promotion") {
        if (value * 25 > MAX_INT) throw new SaveError("errorRange", { field: key });
        view.setInt32(field.retired, value * 25, true);
      }
    }
  }
  if (edits.maxWeapons) {
    for (const weapon of save.weapons) {
      const xp = Object.entries(format.weaponXpPerLevel).reduce((total, [level, amount]) => (
        Number(level) > weapon.level ? total + amount : total
      ), 0);
      if (xp) {
        view.setInt32(weapon.offset + 0x72, xp, true);
        view.setUint8(weapon.offset + 0xce, 1);
      }
    }
  }
  if (edits.owned.join(",") !== save.owned.join(",")) {
    const forge = save.forge;
    if (!forge?.editable) throw new SaveError("forgeRequired");
    validateInventory(save, edits.owned);
    let entry = new Uint8Array();
    if (edits.owned.length) {
      const ids = bytes(...edits.owned.map(hex));
      const payload = bytes(uint(edits.owned.length), ownedName, structType, uint(ids.length, 8),
        nameTag("Guid"), new Uint8Array(17), ids);
      entry = bytes(ownedTag, uint(payload.length, 8), structType, [0], payload);
    }
    view.setBigUint64(forge.sizeOffset, BigInt(forge.size + entry.length - (forge.end - forge.start)), true);
    output = bytes(output.subarray(0, forge.start), entry, output.subarray(forge.end));
  }
  if (insertPerks !== null) {
    const position = find(output, bytes(nameTag("UnLockedMissions"), arrayType));
    if (position < 0) throw new SaveError("errorNoPerks");
    output = bytes(output.subarray(0, position), intTag("PerkPoints"), uint(insertPerks), output.subarray(position));
  }
  const checked = readSave(output, format, catalog);
  if (Object.entries(edits.values).some(([key, value]) => checked.values[key] !== value) ||
      checked.owned.join(",") !== edits.owned.join(",")) {
    throw new SaveError("errorVerify");
  }
  return output;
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
