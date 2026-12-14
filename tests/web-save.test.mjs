import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parseGvas, writeGvas } from "../web/gvas.mjs";
import { inventoryDelta, readSave, splitXp, weaponXpFor, writeSave } from "../web/save.mjs";

const output = process.env.WEB_DIST ?? "dist/web";
const format = JSON.parse(fs.readFileSync(path.join(output, "save-format.json")));
const catalog = JSON.parse(fs.readFileSync(path.join(output, "game_data.json")));
const fixture = (name = "sample.sav") => new Uint8Array(fs.readFileSync(`tests/${name}`));
const parse = (data) => readSave(data, format, catalog);
const write = (save, edits) => writeSave(save, edits, format, catalog);

test("reads the reference fixture and preserves its bytes on a no-op", () => {
  const data = fixture();
  const save = parse(data);
  assert.equal(save.values.credits, 60044);
  assert.equal(save.values.BISMOR, 785);
  assert.equal(save.values["Driller:xp"], 132020);
  assert.equal(save.values["season:5:xp"], 238581);
  assert.equal(save.weapons.length, 14);
  assert.equal(save.owned.length, 18);
  assert.deepEqual(write(save, { values: save.values, owned: save.owned }), data);
});

test("keeps single-season saves usable and rejects unrelated data", () => {
  assert.deepEqual(parse(fixture("sample_issue97.sav")).seasons, [4]);
  assert.deepEqual(parse(fixture("sample_missing_all_but_one_season.sav")).seasons, [1]);
  assert.throws(() => parse(new Uint8Array([0, 0, 0, 0])), { code: "errorInvalidFile" });
});

test("round-trips edits to resources, promotions, maintenance and schematics", () => {
  const save = parse(fixture());
  const id = Object.entries(catalog.items.Weapons).find(([, item]) => item.name === "Shell Shocker")[0];
  const values = { ...save.values, credits: 62401, perks: 0, BISMOR: 937, "Driller:promo": 4 };
  const owned = [...save.owned.slice(1), id];
  const weapons = Object.fromEntries(save.weapons.map((weapon, index) => [index, 9]));
  const updated = parse(write(save, { values, owned, weapons }));
  assert.deepEqual(updated.values, values);
  assert.deepEqual(updated.owned, owned);
  assert.deepEqual(updated.forged, save.forged);
  assert.ok(updated.weapons.every((weapon) => weapon.level >= 9 || weapon.levelup));
});

test("writes a Season 07 level and scrip without touching other data", () => {
  const original = Buffer.from(fixture());
  const season = original.indexOf(Buffer.from(catalog.seasons["5"].guid, "hex"));
  Buffer.from(catalog.seasons["7"].guid, "hex").copy(original, season);
  const save = parse(original);
  const expected = new Uint8Array(original);
  const view = new DataView(expected.buffer);
  const values = { ...save.values, "season:7:xp": 65432, "season:7:scrip": 5 };
  view.setInt32(save.fields.get("season:7:xp").offset, 65432, true);
  view.setInt32(save.fields.get("season:7:scrip").offset, 5, true);
  assert.deepEqual(write(save, { values, owned: save.owned }), expected);
});

test("calculates derived levels and refuses values the resource field cannot store", () => {
  assert.deepEqual(splitXp(132020, format.xpTable), { level: 14, remainder: 15020 });
  const save = parse(fixture());
  assert.throws(() => write(save, { values: { ...save.values, BISMOR: 2 ** 24 + 1 },
    owned: save.owned }), { code: "errorFloat" });
});

test("preserves duplicate inventory entries already present in the input", () => {
  const data = fixture();
  const normal = parse(data);
  const start = normal.forge.end - normal.owned.length * 16;
  data.copyWithin(start + 16, start, start + 16);
  const save = parse(data);
  assert.equal(save.owned[0], save.owned[1]);
  const id = Object.entries(catalog.items.Weapons).find(([, item]) => item.name === "Shell Shocker")[0];
  const owned = [...save.owned, id];
  assert.deepEqual(parse(write(save, { values: save.values, owned })).owned, owned);
  assert.throws(() => write(save, { values: save.values, owned: [...owned, id] }), { code: "errorDuplicate" });
});

test("the change review handles existing inventory entries and reports each added or removed schematic once", () => {
  const save = parse(fixture());
  assert.deepEqual(inventoryDelta(save.owned, [...save.owned]), { added: [], removed: [] });
  const current = [...save.owned.slice(1), "NEW", "NEW"];
  assert.deepEqual(inventoryDelta(save.owned, current), { added: ["NEW"], removed: [save.owned[0]] });
});

test("adds and removes schematics but never forges or unforges them", () => {
  const save = parse(fixture());
  const ownedOverclock = save.owned.find((id) => catalog.items.Weapons[id]);
  const fresh = Object.keys(catalog.items.Weapons).find((id) => !save.owned.includes(id) && !save.forged.includes(id));
  const owned = [...save.owned.filter((id) => id !== ownedOverclock), fresh];
  const updated = parse(write(save, { values: save.values, owned }));
  assert.deepEqual(updated.owned, owned);
  assert.deepEqual(updated.forged, save.forged);
  assert.deepEqual(updated.values, save.values);
  assert.deepEqual(parse(write(save, { values: save.values, owned: [] })).owned, []);
  assert.throws(() => write(save, { values: save.values, owned: save.owned, forged: [...save.forged, ownedOverclock] }),
    { code: "errorForge" });
  assert.throws(() => write(save, { values: save.values, owned: save.owned, forged: save.forged.slice(1) }),
    { code: "errorForge" });
  assert.throws(() => write(save, { values: save.values, owned: [...save.owned, save.forged[0]] }),
    { code: "errorDuplicate" });
  assert.throws(() => write(save, { values: save.values, owned: [...save.owned, fresh, fresh] }),
    { code: "errorDuplicate" });
  assert.throws(() => write(parse(fixture("sample_issue97.sav")), { values: {}, owned: [fresh] }),
    { code: "forgeRequired" });
});

test("levels a single weapon to the chosen maintenance level", () => {
  const save = parse(fixture());
  const index = save.weapons.findIndex((weapon) => weapon.level === 6);
  const weapon = save.weapons[index];
  const updated = parse(write(save, { values: save.values, owned: save.owned, weapons: { [index]: 8 } }));
  const expected = Math.max(weapon.xp, format.weaponXpPerLevel[7] + format.weaponXpPerLevel[8]);
  assert.equal(weaponXpFor(weapon, 8, format), expected);
  assert.equal(updated.weapons[index].xp, expected);
  assert.ok(updated.weapons[index].levelup);
  updated.weapons.forEach((other, position) => {
    if (position !== index) assert.deepEqual({ ...other }, { ...save.weapons[position] });
  });
  assert.throws(() => write(save, { values: save.values, owned: save.owned, weapons: { [index]: 10 } }),
    { code: "errorWeapon" });
});

test("reads the Jetty Boots leaderboard and edits only the scores", () => {
  const save = parse(fixture());
  assert.equal(save.jetty.length, 15);
  assert.equal(save.jetty[0], "Gravn");
  assert.equal(save.values["jetty:0"], 43);
  const values = { ...save.values, "jetty:0": 999 };
  const output = write(save, { values, owned: save.owned });
  assert.equal(output.length, save.data.length);
  assert.equal(parse(output).values["jetty:0"], 999);
  const unicode = parse(fixture("sample_issue97.sav"));
  assert.equal(unicode.jetty.length, 15);
  assert.equal(unicode.values["jetty:0"], 50);
  assert.match(unicode.jetty[0], /^\p{Script=Cyrillic}+$/u);
  assert.deepEqual(parse(fixture("sample_missing_all_but_one_season.sav")).jetty, []);
});

test("rewrites every fixture byte for byte through the full property tree", () => {
  for (const name of ["sample.sav", "sample_issue97.sav", "sample_missing_all_but_one_season.sav"]) {
    const data = fixture(name);
    assert.deepEqual(writeGvas(parseGvas(data)), data, name);
  }
});

test("unlocks drinks, cosmetics, poses and pickaxe parts by adding catalog IDs", () => {
  const save = parse(fixture());
  const locked = (section, have, filter = () => true) => Object.entries(catalog[section])
    .filter(([id, info]) => !have.includes(id) && filter(info)).map(([id]) => id);
  const drinks = locked("drinks", save.unlocks.drinks);
  const pickaxe = locked("pickaxe_parts", save.unlocks.pickaxe).slice(0, 3);
  const vanity = locked("vanity", save.unlocks.vanity.Scout, (info) => info.dwarves.includes("Scout")).slice(0, 4);
  const poses = locked("victory_poses", save.unlocks.poses.Gunner).slice(0, 2);
  assert.ok(drinks.length && pickaxe.length && vanity.length && poses.length);
  const updated = parse(write(save, { values: save.values, owned: save.owned,
    unlocks: { drinks, pickaxe, vanity: { Scout: vanity }, poses: { Gunner: poses } } }));
  assert.deepEqual(updated.unlocks.drinks, [...save.unlocks.drinks, ...drinks]);
  assert.deepEqual(updated.unlocks.pickaxe, [...save.unlocks.pickaxe, ...pickaxe]);
  assert.deepEqual(updated.unlocks.vanity.Scout, [...save.unlocks.vanity.Scout, ...vanity]);
  assert.deepEqual(updated.unlocks.vanity.Driller, save.unlocks.vanity.Driller);
  assert.deepEqual(updated.unlocks.poses.Gunner, [...save.unlocks.poses.Gunner, ...poses]);
  assert.deepEqual(updated.values, save.values);
  assert.deepEqual(updated.owned, save.owned);
});

test("buys weapons, grenades and upgrades and unlocks bought weapons", () => {
  const save = parse(fixture("sample_issue97.sav"));
  const buyable = Object.entries(catalog.gear).filter(([id, info]) => info.buyable && !save.unlocks.ownedItems.includes(id));
  const weapon = buyable.find(([, info]) => info.kind === "weapon")[0];
  const grenade = buyable.find(([, info]) => info.kind === "grenade")[0];
  const upgrades = Object.entries(catalog.upgrades).filter(([id, info]) => info.item === weapon && !save.unlocks.upgrades.includes(id))
    .map(([id]) => id);
  const updated = parse(write(save, { values: save.values, owned: save.owned, unlocks: { gear: [weapon, grenade], upgrades } }));
  assert.deepEqual(updated.unlocks.ownedItems, [...save.unlocks.ownedItems, weapon, grenade]);
  assert.deepEqual(updated.unlocks.unlockedItems, [...save.unlocks.unlockedItems, weapon]);
  assert.deepEqual(updated.unlocks.upgrades, [...save.unlocks.upgrades, ...upgrades]);
});

test("refuses unlocks outside the catalog and items that cannot be bought", () => {
  const save = parse(fixture());
  const starter = Object.entries(catalog.gear).find(([, info]) => !info.buyable)[0];
  const edits = (unlocks) => ({ values: save.values, owned: save.owned, unlocks });
  assert.throws(() => write(save, edits({ drinks: ["00".repeat(16)] })), { code: "errorUnlock" });
  assert.throws(() => write(save, edits({ gear: [starter] })), { code: "errorUnlock" });
  const driller = Object.entries(catalog.vanity).find(([, info]) => !info.dwarves.includes("Scout"))[0];
  assert.throws(() => write(save, edits({ vanity: { Scout: [driller] } })), { code: "errorUnlock" });
  assert.deepEqual(write(save, edits({ drinks: [...save.unlocks.drinks] })), fixture());
});

test("edits games played, hours and recorded mission statistics", () => {
  const save = parse(fixture());
  assert.equal(save.values["stats:games"], 135);
  assert.equal(save.values["stats:hours"], 88);
  const stat = save.stats.find((entry) => catalog.mission_stats[entry.id]?.name === "Missions Completed" && entry.dwarf === "Gunner");
  assert.equal(save.values[stat.key], 62);
  const values = { ...save.values, "stats:games": 500, "stats:hours": 1000, [stat.key]: 300 };
  const updated = parse(write(save, { values, owned: save.owned }));
  assert.deepEqual(updated.values, values);
  assert.equal(updated.data.length, save.data.length);
});
