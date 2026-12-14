// Full GVAS (Unreal Engine 4 save) property tree: parse, edit and write back with recomputed sizes.
// Values the editor does not need to understand stay as raw bytes, so unchanged saves round-trip exactly.
const encoder = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true });
const utf16 = new TextDecoder("utf-16le");

export class GvasError extends Error {}

// Structs with a fixed binary layout instead of a property list.
const FIXED_STRUCTS = {
  Guid: 16, DateTime: 8, Timespan: 8, Vector: 12, Rotator: 12, Vector2D: 8, IntPoint: 8,
  IntVector: 12, LinearColor: 16, Color: 4, Quat: 16, Box: 25,
};
const SCALAR_SIZES = {
  IntProperty: 4, UInt32Property: 4, FloatProperty: 4, Int64Property: 8, UInt64Property: 8,
  DoubleProperty: 8, Int16Property: 2, UInt16Property: 2, Int8Property: 1, BoolProperty: 1,
};

class Reader {
  constructor(data) {
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.offset = 0;
  }

  need(size, end = this.data.length) {
    if (size < 0 || this.offset + size > end) throw new GvasError("truncated");
  }

  u8() { this.need(1); return this.data[this.offset++]; }
  i32() { this.need(4); const value = this.view.getInt32(this.offset, true); this.offset += 4; return value; }
  u64() {
    this.need(8);
    const value = this.view.getBigUint64(this.offset, true);
    this.offset += 8;
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new GvasError("size");
    return Number(value);
  }

  raw(size) {
    this.need(size);
    const value = this.data.slice(this.offset, this.offset + size);
    this.offset += size;
    return value;
  }

  string() {
    const length = this.i32();
    if (length === 0) return "";
    if (length < 0) {
      if (length === -0x80000000) throw new GvasError("string");
      const value = utf16.decode(this.raw(-length * 2));
      return value.slice(0, -1);
    }
    const value = this.raw(length);
    if (value[length - 1] !== 0) throw new GvasError("string");
    try {
      return utf8.decode(value.subarray(0, -1));
    } catch {
      throw new GvasError("string");
    }
  }
}

function stringBytes(value) {
  if (value === "") return new Uint8Array(4);
  if (/^[\x00-\x7f]*$/.test(value)) {
    const text = encoder.encode(value);
    const result = new Uint8Array(text.length + 5);
    new DataView(result.buffer).setInt32(0, text.length + 1, true);
    result.set(text, 4);
    return result;
  }
  const result = new Uint8Array(4 + (value.length + 1) * 2);
  const view = new DataView(result.buffer);
  view.setInt32(0, -(value.length + 1), true);
  for (let index = 0; index < value.length; index++) view.setUint16(4 + index * 2, value.charCodeAt(index), true);
  return result;
}

class Writer {
  constructor() { this.parts = []; this.length = 0; }
  push(part) { this.parts.push(part); this.length += part.length; }
  u8(value) { this.push(Uint8Array.of(value)); }
  i32(value) { const part = new Uint8Array(4); new DataView(part.buffer).setInt32(0, value, true); this.push(part); }
  u64(value) { const part = new Uint8Array(8); new DataView(part.buffer).setBigUint64(0, BigInt(value), true); this.push(part); }
  string(value) { this.push(stringBytes(value)); }
  bytes() {
    const result = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) { result.set(part, offset); offset += part.length; }
    return result;
  }
}

function readPropertyGuid(reader) {
  const flag = reader.u8();
  return flag ? Uint8Array.of(flag, ...reader.raw(16)) : Uint8Array.of(0);
}

function readProperties(reader, end) {
  const properties = [];
  for (;;) {
    const name = reader.string();
    if (name === "None") return properties;
    const type = reader.string();
    const size = reader.u64();
    properties.push(readProperty(reader, name, type, size, end));
  }
}

function readProperty(reader, name, type, size, limit) {
  const property = { name, type };
  if (type === "StructProperty") {
    property.structType = reader.string();
    property.structGuid = reader.raw(16);
  } else if (type === "ArrayProperty" || type === "SetProperty") {
    property.inner = reader.string();
  } else if (type === "MapProperty") {
    property.keyType = reader.string();
    property.valueType = reader.string();
  } else if (type === "ByteProperty" || type === "EnumProperty") {
    property.enumType = reader.string();
  } else if (type === "BoolProperty") {
    property.value = reader.u8();
  }
  property.propertyGuid = readPropertyGuid(reader);
  const start = reader.offset;
  const end = start + size;
  if (end > limit) throw new GvasError("bounds");
  property.offset = start;
  if (type === "BoolProperty") {
    if (size !== 0) throw new GvasError("bool");
    return property;
  }
  try {
    if (type === "StructProperty") property.value = readStruct(reader, property.structType, end);
    else if (type === "ArrayProperty") property.value = readArray(reader, property.inner, end);
    else if (type === "SetProperty") property.value = readSet(reader, property.inner, end);
    else if (type === "MapProperty") property.value = readMap(reader, property.keyType, property.valueType, end);
    else property.value = { raw: reader.raw(size) };
    if (reader.offset !== end) throw new GvasError("size");
  } catch (error) {
    if (!(error instanceof GvasError)) throw error;
    reader.offset = start;
    property.value = { raw: reader.raw(size) };
  }
  return property;
}

function readStruct(reader, structType, end) {
  if (structType in FIXED_STRUCTS) return { raw: reader.raw(FIXED_STRUCTS[structType]) };
  return { properties: readProperties(reader, end) };
}

function readElement(reader, type, end, structType = null) {
  if (type === "StructProperty") {
    if (structType && structType !== "Guid") return readStruct(reader, structType, end);
    return { raw: reader.raw(16) };
  }
  if (type in SCALAR_SIZES) {
    const offset = reader.offset;
    return { raw: reader.raw(SCALAR_SIZES[type]), offset };
  }
  const start = reader.offset;
  if (["StrProperty", "NameProperty", "EnumProperty", "ObjectProperty"].includes(type)) reader.string();
  else if (type === "SoftObjectProperty") { reader.string(); reader.string(); }
  else if (type === "ByteProperty") reader.raw(1);
  else throw new GvasError(`element ${type}`);
  // Strings stay as their original bytes so any encoding round-trips unchanged.
  return { raw: reader.data.slice(start, reader.offset) };
}

function readArray(reader, inner, end) {
  const count = reader.i32();
  if (count < 0) throw new GvasError("count");
  if (inner !== "StructProperty") {
    return { elements: Array.from({ length: count }, () => readElement(reader, inner, end)) };
  }
  const header = {
    name: reader.string(), type: reader.string(), size: reader.u64(),
    structType: reader.string(), structGuid: reader.raw(16), propertyGuid: readPropertyGuid(reader),
  };
  const elementsEnd = reader.offset + header.size;
  if (header.type !== "StructProperty" || elementsEnd !== end) throw new GvasError("array");
  const elements = Array.from({ length: count }, () => readStruct(reader, header.structType, elementsEnd));
  return { header, elements };
}

function readSet(reader, inner, end) {
  if (reader.i32() !== 0) throw new GvasError("removed");
  const count = reader.i32();
  if (count < 0) throw new GvasError("count");
  return { elements: Array.from({ length: count }, () => readElement(reader, inner, end)) };
}

function readMap(reader, keyType, valueType, end) {
  if (reader.i32() !== 0) throw new GvasError("removed");
  const count = reader.i32();
  if (count < 0) throw new GvasError("count");
  const entries = [];
  for (let index = 0; index < count; index++) {
    const key = readElement(reader, keyType, end);
    const value = valueType === "StructProperty"
      ? { properties: readProperties(reader, end) } : readElement(reader, valueType, end);
    entries.push({ key, value });
  }
  return { entries };
}

export function parseGvas(data) {
  const reader = new Reader(data);
  if (reader.raw(4).some((value, index) => value !== "GVAS".charCodeAt(index))) throw new GvasError("magic");
  reader.i32();
  reader.i32();
  reader.raw(10);
  reader.string();
  reader.i32();
  const versions = reader.i32();
  if (versions < 0 || versions > 4096) throw new GvasError("versions");
  reader.raw(versions * 20);
  reader.string();
  const header = data.slice(0, reader.offset);
  const properties = readProperties(reader, data.length);
  return { header, properties, tail: data.slice(reader.offset) };
}

function writeProperties(writer, properties) {
  for (const property of properties) writeProperty(writer, property);
  writer.string("None");
}

function writeProperty(writer, property) {
  const body = new Writer();
  if (property.type !== "BoolProperty") writeValue(body, property);
  writer.string(property.name);
  writer.string(property.type);
  writer.u64(body.length);
  if (property.type === "StructProperty") {
    writer.string(property.structType);
    writer.push(property.structGuid);
  } else if (property.type === "ArrayProperty" || property.type === "SetProperty") {
    writer.string(property.inner);
  } else if (property.type === "MapProperty") {
    writer.string(property.keyType);
    writer.string(property.valueType);
  } else if (property.type === "ByteProperty" || property.type === "EnumProperty") {
    writer.string(property.enumType);
  } else if (property.type === "BoolProperty") {
    writer.u8(property.value);
  }
  writer.push(property.propertyGuid);
  if (property.type !== "BoolProperty") writer.push(body.bytes());
}

function writeElement(writer, element) {
  if (element.raw) writer.push(element.raw);
  else writeProperties(writer, element.properties);
}

function writeValue(writer, property) {
  const value = property.value;
  if (value.raw) { writer.push(value.raw); return; }
  if (property.type === "StructProperty") { writeProperties(writer, value.properties); return; }
  if (property.type === "ArrayProperty") {
    writer.i32(value.elements.length);
    if (!value.header) { value.elements.forEach((element) => writeElement(writer, element)); return; }
    const elements = new Writer();
    value.elements.forEach((element) => writeElement(elements, element));
    const { header } = value;
    writer.string(header.name);
    writer.string(header.type);
    writer.u64(elements.length);
    writer.string(header.structType);
    writer.push(header.structGuid);
    writer.push(header.propertyGuid);
    writer.push(elements.bytes());
    return;
  }
  writer.i32(0);
  if (property.type === "SetProperty") {
    writer.i32(value.elements.length);
    value.elements.forEach((element) => writeElement(writer, element));
    return;
  }
  writer.i32(value.entries.length);
  for (const { key, value: entry } of value.entries) {
    writeElement(writer, key);
    writeElement(writer, entry);
  }
}

export function writeGvas(tree) {
  const writer = new Writer();
  writer.push(tree.header);
  writeProperties(writer, tree.properties);
  writer.push(tree.tail);
  return writer.bytes();
}

export function guidHex(bytes) {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function guidBytes(hex) {
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new GvasError("guid");
  return Uint8Array.from(hex.match(/../g), (pair) => Number.parseInt(pair, 16));
}

// Find a property in a list, or walk a path of struct property names.
export function child(properties, ...path) {
  let current = null;
  let list = properties;
  for (const name of path) {
    current = list?.find((property) => property.name === name) ?? null;
    list = current?.value?.properties;
  }
  return current;
}

function guidContainer(property) {
  if (!property?.value?.elements) return null;
  const { type, inner, value } = property;
  if (inner !== "StructProperty" || (type === "ArrayProperty" && value.header?.structType !== "Guid")) return null;
  return value.elements;
}

export function readGuids(property) {
  const elements = guidContainer(property);
  return elements ? elements.map((element) => guidHex(element.raw)) : null;
}

// Replace a GUID array or set with the given IDs; returns false if the property cannot hold them.
export function writeGuids(property, ids) {
  const elements = guidContainer(property);
  if (!elements) return false;
  elements.splice(0, elements.length, ...ids.map((id) => ({ raw: guidBytes(id) })));
  return true;
}
