"""Rebuild schematic metadata from extracted DRG UE4.27 game assets.

Inputs contain FSD/Content, including English Game.locres and paired
.uasset/.uexp files. See tools/README.md for extraction and catalog generation.
Only Schematic exports are forgeable core IDs; underlying cosmetic IDs are not.
"""
import argparse
import re
from collections import defaultdict
import hashlib
import io
import json
from pathlib import Path
import struct


def integer(stream, fmt="<i"):
    size = struct.calcsize(fmt)
    return struct.unpack(fmt, stream.read(size))[0]


def fstring(stream):
    length = integer(stream)
    size = length if length >= 0 else -length * 2
    return stream.read(size).decode("utf-8" if length >= 0 else "utf-16-le").rstrip("\0")


def read_locres(path):
    stream = io.BytesIO(path.read_bytes())
    if stream.read(16) != bytes.fromhex("0e147475674a03fc4a15909dc3377f1b"):
        raise ValueError(f"Unsupported localization format: {path}")
    version = integer(stream, "<B")
    if version not in (2, 3):
        raise ValueError(f"Unsupported localization version {version}")
    offset = integer(stream, "<q")
    entries_offset = stream.tell()
    stream.seek(offset)
    strings = []
    for _ in range(integer(stream)):
        strings.append(fstring(stream))
        integer(stream)  # reference count
    stream.seek(entries_offset)
    integer(stream)  # entry count
    result = {}
    for _ in range(integer(stream)):
        integer(stream)  # namespace hash
        namespace = fstring(stream)
        for _ in range(integer(stream)):
            integer(stream)  # key hash
            key = fstring(stream)
            source_hash = integer(stream, "<I")
            result[(namespace, key)] = (source_hash, strings[integer(stream)])
    return result


class Asset:
    """Read tagged properties in DRG's cooked UE4.27 metadata, not mesh data."""

    def __init__(self, path):
        self.path = path
        header = path.read_bytes()
        if header[:8] != bytes.fromhex("c1832a9ef9ffffff"):
            raise ValueError(f"Unsupported asset header: {path}")
        stream = io.BytesIO(header)
        count, offset = struct.unpack_from("<2i", header, 41)
        stream.seek(offset)
        self.names = []
        for _ in range(count):
            self.names.append(fstring(stream))
            stream.read(4)
        ec, eo, ic, io_offset = struct.unpack_from("<4i", header, 57)
        self.imports = [struct.unpack_from("<7i", header, io_offset + i * 28) for i in range(ic)]
        data = path.with_suffix(".uexp").read_bytes()
        self.exports = []
        for i in range(ec):
            fields = struct.unpack_from("<6i", header, eo + i * 104)
            size, position = struct.unpack_from("<2q", header, eo + i * 104 + 28)
            start = position - len(header)
            if start < 0 or start + size > len(data):
                raise ValueError(f"Invalid export bounds: {path}")
            self.exports.append({"class": self.reference(fields[0]),
                                 "name": self.names[fields[4]],
                                 "data": data[start:start + size]})

    def reference(self, index):
        if index >= 0:
            return index
        entry = self.imports[-index - 1]
        name = self.names[entry[5]]
        return f"{self.reference(entry[4])}.{name}" if entry[4] < 0 else name

    def properties(self, export):
        return self.read_properties(export["data"])[0]

    def read_properties(self, data):
        """Read one tagged property list; return it and the bytes consumed, including None."""
        stream = io.BytesIO(data)
        result = {}
        while stream.tell() + 8 <= len(data):
            name = self.names[integer(stream)]
            stream.read(4)
            if name == "None":
                break
            kind = self.names[integer(stream)]
            stream.read(4)
            size = integer(stream)
            stream.read(4)  # array index
            metadata = None
            if kind == "StructProperty":
                metadata = self.names[integer(stream)]
                stream.read(20)
            elif kind in ("ArrayProperty", "SetProperty", "ByteProperty", "EnumProperty"):
                metadata = self.names[integer(stream)]
                stream.read(4)
            elif kind == "MapProperty":
                metadata = self.names[integer(stream)]
                stream.read(4)
                metadata = (metadata, self.names[integer(stream)])
                stream.read(4)
            elif kind == "BoolProperty":
                metadata = bool(integer(stream, "<B"))
            if integer(stream, "<B"):
                stream.read(16)
            value = stream.read(size)
            if len(value) != size:
                raise ValueError(f"Truncated property {name}: {self.path}")
            result[name] = (kind, metadata, value)
        return result, stream.tell()

    def struct_list(self, properties, name):
        """Decode an ArrayProperty of structs into one property list per element."""
        kind, metadata, data = properties[name]
        if kind != "ArrayProperty" or metadata != "StructProperty":
            raise ValueError(f"{name} is not a struct array in {self.path}")
        stream = io.BytesIO(data)
        count = integer(stream)
        stream.seek(4 + 8 + 8 + 8 + 8 + 16)  # inner name, type, size, struct name, struct GUID
        if integer(stream, "<B"):
            stream.read(16)
        rest, result = data[stream.tell():], []
        for _ in range(count):
            element, used = self.read_properties(rest)
            result.append(element)
            rest = rest[used:]
        return result

    def object_list(self, properties, name):
        """Decode an Array or Set of object references."""
        kind, metadata, data = properties[name]
        if metadata != "ObjectProperty" or kind not in ("ArrayProperty", "SetProperty"):
            raise ValueError(f"{name} is not an object list in {self.path}")
        stream = io.BytesIO(data)
        if kind == "SetProperty" and integer(stream):
            raise ValueError(f"Unexpected removed set entries in {self.path}")
        return [self.reference(integer(stream)) for _ in range(integer(stream))]

    def enum_value(self, properties, name):
        return self.names[struct.unpack_from("<i", properties[name][2])[0]].rsplit("::", 1)[-1]

    def value(self, properties, name):
        kind, metadata, data = properties[name]
        if kind == "ObjectProperty":
            return self.reference(struct.unpack("<i", data)[0])
        if kind == "SoftObjectProperty":
            stream = io.BytesIO(data)
            name, number = integer(stream), integer(stream)
            subpath = fstring(stream)
            if number or subpath:
                raise ValueError(f"Unsupported soft object reference in {self.path}")
            return self.names[name]
        if kind == "IntProperty":
            return struct.unpack("<i", data)[0]
        if kind == "StructProperty" and metadata == "Guid":
            return data.hex().upper()
        return data

    def text_key(self, property_value, english):
        stream = io.BytesIO(property_value[2])
        stream.read(4)
        history = integer(stream, "<B")
        if history == 0:
            namespace, key, source = fstring(stream), fstring(stream), fstring(stream)
            return (namespace, key), source
        if history == 11:
            table = self.names[integer(stream)].split(".")[0].rsplit("/", 1)[-1]
            stream.read(4)
            key = fstring(stream)
            matches = [k for k in english if k[1] == key]
            if (table, key) in english:
                matches = [(table, key)]
            if len(matches) == 1:
                return matches[0], english[matches[0]][1]
        raise ValueError(f"Unresolved localized name in {self.path}")


CATEGORY_NAMES = {
    "SCAT_Vanity_Beard": "Cosmetic - Beard",
    "SCAT_Vanity_Headwear": "Cosmetic - Headwear",
    "SCAT_Vanity_Moustache": "Cosmetic - Moustache",
    "SCAT_Vanity_Sideburn": "Cosmetic - Sideburns",
    "SCAT_Vanity_VictoryPose": "Victory Moves",
    "SCAT_Vanity_WeaponSkin": "Weapon Skins",
}
RESOURCE_NAMES = {"RES_Credits": "credits", "RES_CARVED_Bismor": "bismor",
                  "RES_VEIN_Croppa": "croppa", "RES_EMBED_Enor": "enor",
                  "RES_EMBED_Jadiz": "jadiz", "RES_CARVED_Magnite": "magnite",
                  "RES_CARVED_Umanite": "umanite"}


def collect_paths(inputs):
    paths, loc_paths = {}, {}
    for base in inputs:
        content = base / "FSD/Content"
        if not content.is_dir():
            raise ValueError(f"Expected extracted FSD/Content under {base}")
        for path in sorted(content.rglob("*.uasset")):
            paths["/Game/" + path.relative_to(content).as_posix()[:-7]] = path
        for path in sorted((content / "Localization/Game").glob("*/Game.locres")):
            loc_paths[path.parent.name] = path
    if "en" not in loc_paths:
        raise ValueError("Missing FSD/Content/Localization/Game/en/Game.locres")
    return paths, loc_paths


class AssetLibrary:
    """Resolve package/export references within one import operation."""

    def __init__(self, paths):
        self.paths = paths
        self.loaded = {}

    def load(self, reference):
        package = reference.split(".")[0]
        if package not in self.paths:
            raise ValueError(f"Missing extracted asset: {package}")
        if package not in self.loaded:
            self.loaded[package] = Asset(self.paths[package])
        return self.loaded[package]

    def resolve(self, owner, reference):
        if isinstance(reference, int):
            if not 1 <= reference <= len(owner.exports):
                raise ValueError(f"Invalid export reference {reference} in {owner.path}")
            return owner, owner.exports[reference - 1]
        target = self.load(reference)
        name = reference.rsplit(".", 1)[-1]
        for export in target.exports:
            if export["name"] == name:
                return target, export
        raise ValueError(f"Missing export: {reference}")

    def follow(self, owner, properties, field):
        target, export = self.resolve(owner, owner.value(properties, field))
        return target, target.properties(export)


def localized_name(owner, value, english):
    key, _ = owner.text_key(value, english)
    if key not in english:
        raise ValueError(f"Missing English localization: {key}")
    return key


def resolve_weapon_key(key, english, previous_weapon_keys):
    if key not in english:
        raise ValueError(f"Missing English localization: {key}")
    name = english[key][1]
    # Retain an existing translation identity when the asset uses an equivalent name.
    for previous_name, saved in previous_weapon_keys.items():
        if previous_name.casefold() == name.casefold():
            saved = tuple(saved)
            if saved not in english or english[saved][1] != previous_name:
                raise ValueError(f"Saved localization key no longer matches {previous_name!r}")
            return saved
    return key


def read_weapon_key(owner, properties, library, english, previous_weapon_keys):
    identifier, identifier_props = library.follow(owner, properties, "OwningItem")
    key = read_item_key(identifier, identifier_props, library, english)
    return resolve_weapon_key(key, english, previous_weapon_keys)


def read_item_key(identifier, identifier_props, library, english):
    blueprint = identifier.value(identifier_props, "Item")
    package, class_name = blueprint.rsplit(".", 1)
    weapon, default = library.resolve(identifier, package + ".Default__" + class_name)
    upgrade, upgrade_props = library.follow(weapon, weapon.properties(default), "UpgradableItem")
    data, data_props = library.follow(upgrade, upgrade_props, "ItemData")
    return localized_name(data, data_props["Name"], english)


def read_crafting_cost(owner, properties):
    costs = io.BytesIO(properties["CraftingCost"][2])
    if integer(costs):
        raise ValueError(f"Unexpected removed crafting costs: {owner.path}")
    result = {}
    for _ in range(integer(costs)):
        resource = owner.reference(integer(costs)).rsplit(".", 1)[-1]
        result[RESOURCE_NAMES[resource]] = integer(costs)
    return result


def read_schematics(paths, library, english, inputs, previous_weapon_keys):
    catalog, item_keys, weapon_keys = defaultdict(dict), {}, {}
    for package, path in sorted(paths.items()):
        if not path.name.startswith(("OSB_", "VAN_", "SKN_", "VP_")):
            continue
        owner = library.load(package)
        bank_key = None
        for export in owner.exports:
            if export["class"] != "/Script/FSD.Schematic":
                continue
            properties = owner.properties(export)
            category = owner.value(properties, "Category").rsplit(".", 1)[-1]
            category = "Weapons" if category.startswith("SCAT_OC_") else CATEGORY_NAMES[category]
            guid = owner.value(properties, "SaveGameID")
            dwarf = owner.value(properties, "UsedByCharacter").rsplit(".", 1)[-1].removesuffix("ID")
            item_owner, item_properties = library.follow(owner, properties, "Item")
            link = {"Weapons": "Overclock", "Victory Moves": "VictoryPose",
                    "Weapon Skins": "Skin"}.get(category, "Item")
            target, target_properties = library.follow(item_owner, item_properties, link)
            text_property = {"Weapons": "Name", "Victory Moves": "Title",
                             "Weapon Skins": "SkinName"}.get(category, "ItemName")
            text_key = localized_name(target, target_properties[text_property], english)
            item = {"dwarf": dwarf, "name": english[text_key][1]}
            if category == "Weapons":
                if bank_key is None:
                    bank_key = read_weapon_key(item_owner, item_properties, library,
                                               english, previous_weapon_keys)
                item["weapon"] = english[bank_key][1]
                weapon_keys[item["weapon"]] = list(bank_key)
            item["cost"] = read_crafting_cost(owner, properties)
            base = next(base for base in inputs if target.path.is_relative_to(base))
            item["asset"] = target.path.relative_to(base).as_posix()
            catalog[category][guid] = item
            item_keys[guid] = list(text_key)
    return dict(catalog), item_keys, weapon_keys


def read_weapons(paths, library, english, weapon_keys):
    """Map each gun's maintenance SaveGameID to the weapon names used by the schematic catalog."""
    names = {name.casefold(): name for name in weapon_keys}
    weapons = {}
    for package, path in sorted(paths.items()):
        if not path.name.startswith("ID_") or not package.startswith("/Game/WeaponsNTools/"):
            continue
        owner = library.load(package)
        for export in owner.exports:
            if export["class"] != "/Script/FSD.ItemID":
                continue
            properties = owner.properties(export)
            if "SaveGameID" not in properties or "ItemOwner" not in properties:
                continue
            try:
                key = read_item_key(owner, properties, library, english)
            except (KeyError, ValueError):
                continue  # Armor, tools and other items have no extracted weapon data.
            name = names.get(english[key][1].casefold())
            if name is None:
                continue
            dwarf = owner.value(properties, "ItemOwner").rsplit(".", 1)[-1].removesuffix("ID")
            weapons[owner.value(properties, "SaveGameID")] = {"name": name, "dwarf": dwarf}
    return dict(sorted(weapons.items()))


def read_seasons(paths, library, english):
    seasons = {}
    for package, path in sorted(paths.items()):
        if not re.fullmatch(r"Season_\d{2}", path.stem) or path.stem == "Season_00":
            continue
        owner, export = library.resolve(None, package + "." + path.stem)
        properties = owner.properties(export)
        number = owner.value(properties, "SeasonNumber")
        if number < 1:
            continue
        text_key = localized_name(owner, properties["SeasonName"], english)
        seasons[str(number)] = {"guid": owner.value(properties, "SaveGameID"), "name_key": list(text_key)}
    return seasons


def text_value(owner, value, english):
    """English text of a TextProperty: localized, string-table or culture-invariant."""
    stream = io.BytesIO(value[2])
    stream.read(4)
    history = integer(stream, "<b")
    if history == -1:
        return fstring(stream) if integer(stream) else ""
    if history == 0:
        key, source = (fstring(stream), fstring(stream)), fstring(stream)
        return english[key][1] if key in english else source  # Untranslated text keeps its source.
    return english[localized_name(owner, value, english)][1]


DWARF_IDS = {"DrillerID": "Driller", "EngineerID": "Engineer", "GunnerID": "Gunner", "ScoutID": "Scout"}
VANITY_TYPES = {
    "ArmorVanityItem": "armor", "ArmorMaterialVanityItem": "paint", "HeadVanityItem": "headwear",
    "BeardVanityItem": "beard", "MoustacheVanityItem": "moustache", "SideburnsVanityItem": "sideburns",
    "EyeBrowsVanityItem": "eyebrows", "BeardColorVanityItem": "hairColor",
    "SkinColorVanityItem": "skinColor", "TattooLeftVanityItem": "tattoo", "TattooRightVanityItem": "tattoo",
}
PICKAXE_SLOTS = {"BladeBack": "bladeBack", "BladeMain": "blade", "Blade_Main": "blade",
                 "BladeSpecial": "bladeSpecial", "Blade_Special": "bladeSpecial", "Handle": "handle",
                 "Head": "head", "Material": "paint", "Pommel": "pommel", "Shaft": "shaft"}
# Cosmetics with these acquisitions are paid DLC, forge schematics, granted by default or
# granted together with another item, so the editor never offers them as free unlocks.
EXCLUDED_ACQUISITIONS = {"DLCAquisition", "SchematicAquisition", "UnlockedAquisition", "LinkedAquisition"}


def acquisition(owner, properties):
    if "Aquisition" not in properties:
        return None
    reference = owner.value(properties, "Aquisition")
    if isinstance(reference, int) and 1 <= reference <= len(owner.exports):
        return str(owner.exports[reference - 1]["class"]).rsplit(".", 1)[-1]
    return str(reference).rsplit(".", 1)[-1]


def unlockable(owner, properties, package, seasons):
    if acquisition(owner, properties) in EXCLUDED_ACQUISITIONS or "DLC" in package or "/NotUsed/" in package:
        return False
    if any("DLCAquisition" in str(export["class"]) for export in owner.exports):
        return False
    season = re.search(r"/Season(\d+)/", package)
    return season is None or str(int(season.group(1))) in seasons


def restricted_dwarves(owner, properties):
    if "RestrictToCharacters" not in properties:
        return sorted(DWARF_IDS.values())
    names = (str(reference).rsplit(".", 1)[-1] for reference in owner.object_list(properties, "RestrictToCharacters"))
    return sorted(DWARF_IDS[name] for name in names)


def exports_of(paths, library, prefix, folder, classes):
    for package, path in sorted(paths.items()):
        if not path.name.startswith(prefix) or folder not in package:
            continue
        owner = library.load(package)
        for export in owner.exports:
            if str(export["class"]).rsplit(".", 1)[-1] in classes:
                properties = owner.properties(export)
                if "SaveGameID" in properties:
                    yield package, owner, export, properties


def read_drinks(paths, library, english):
    """Abyss Bar drinks bought with an unlock cost; starter and daily-special drinks are always available."""
    drinks = {}
    for package, owner, _, properties in exports_of(paths, library, "Drink_", "/Bar/", {"DrinkableDataAsset"}):
        # Drinks for special game modes live in subfolders and are not sold at the bar.
        if "UnlockCost" not in properties or not package.rsplit("/", 1)[0].endswith("/Bar/Drinkables"):
            continue
        rank = owner.value(properties, "RequiredPlayerRank") if "RequiredPlayerRank" in properties else 0
        drinks[owner.value(properties, "SaveGameID")] = {
            "name": text_value(owner, properties["DrinkableName"], english), "rank": rank}
    return dict(sorted(drinks.items(), key=lambda entry: (entry[1]["rank"], entry[1]["name"])))


def read_cosmetics(paths, library, english, seasons):
    vanity, poses, pickaxe = {}, {}, {}
    for package, owner, export, properties in exports_of(paths, library, "VAN_", "/Vanity2/", set(VANITY_TYPES)):
        if "ItemName" in properties and unlockable(owner, properties, package, seasons):
            vanity[owner.value(properties, "SaveGameID")] = {
                "name": text_value(owner, properties["ItemName"], english),
                "type": VANITY_TYPES[str(export["class"]).rsplit(".", 1)[-1]],
                "dwarves": restricted_dwarves(owner, properties)}
    for package, owner, _, properties in exports_of(paths, library, "VP_", "/VictoryPoses/Released/", {"VictoryPose"}):
        if "Title" in properties and unlockable(owner, properties, package, seasons):
            poses[owner.value(properties, "SaveGameID")] = {"name": text_value(owner, properties["Title"], english)}
    for package, owner, _, properties in exports_of(paths, library, "PXP_", "/Pickaxe/Customization/", {"PickaxePart"}):
        if "Title" in properties and unlockable(owner, properties, package, seasons):
            slot = next(slot for key, slot in PICKAXE_SLOTS.items() if package.rsplit("/", 1)[-1].startswith(f"PXP_{key}_"))
            pickaxe[owner.value(properties, "SaveGameID")] = {
                "name": text_value(owner, properties["Title"], english), "slot": slot}
    order = lambda entries, *keys: dict(sorted(entries.items(), key=lambda e: (*[e[1][k] for k in keys], e[1]["name"], e[0])))
    return order(vanity, "type"), order(poses), order(pickaxe, "slot")


INVENTORY_KINDS = {"PrimaryWeapons": "weapon", "SecondaryWeapons": "weapon", "Grenades": "grenade",
                   "TraversalTools": "tool", "ClassTools": "tool", "Armors": "tool", "Flares": "tool",
                   "MiningTools": "tool"}


def read_inventories(paths, library):
    """Each class's InventoryList is the game's list of items that class can equip."""
    inventories = {}
    for package, path in sorted(paths.items()):
        match = re.fullmatch(r"BP_(Driller|Engineer|Gunner|Scout)Inventory", path.stem)
        if not match or "/Character/InventoryLists/" not in package:
            continue
        owner = library.load(package)
        export = next(e for e in owner.exports if str(e["class"]).endswith(".InventoryList"))
        properties = owner.properties(export)
        for field, kind in INVENTORY_KINDS.items():
            if field in properties:
                for reference in owner.object_list(properties, field):
                    inventories[str(reference).split(".")[0]] = (match.group(1), kind)
    return inventories


def read_equipment(paths, library, english):
    """Class items with their price, and the upgrade tiers of every item blueprint."""
    prices = {}
    for package, path in sorted(paths.items()):
        if not path.name.startswith("IDAT_") or not package.startswith("/Game/WeaponsNTools/"):
            continue
        owner = library.load(package)
        for export in owner.exports:
            properties = owner.properties(export) if str(export["class"]).endswith(".ItemData") else {}
            if "CreditCost" in properties and "ItemID" in properties:
                level = owner.value(properties, "RequiredCharacterLevel") if "RequiredCharacterLevel" in properties else 0
                prices[owner.value(properties, "ItemID").split(".")[0]] = (
                    text_value(owner, properties["Name"], english), level)
    gear, upgrades = {}, {}
    for package, (dwarf, kind) in sorted(read_inventories(paths, library).items()):
        if package not in paths:
            continue
        owner = library.load(package)
        export = next((e for e in owner.exports if str(e["class"]).endswith(".ItemID")), None)
        properties = owner.properties(export) if export else {}
        if "SaveGameID" not in properties:
            continue
        guid = owner.value(properties, "SaveGameID")
        component = component_props = None
        if "Item" in properties:
            blueprint, class_name = owner.value(properties, "Item").rsplit(".", 1)
            if blueprint in paths:
                item, default = library.resolve(owner, blueprint + ".Default__" + class_name)
                item_props = item.properties(default)
                field = next((name for name in ("UpgradableItem", "Upgradable") if name in item_props), None)
                if field:  # Weapons and tools name the component UpgradableItem, armor Upgradable.
                    component, component_props = library.follow(item, item_props, field)
        if package in prices:
            name, level = prices[package]
            gear[guid] = {"name": name, "dwarf": dwarf, "kind": kind, "level": level, "buyable": kind != "tool"}
        elif component_props and "ItemData" in component_props:
            data, data_props = library.follow(component, component_props, "ItemData")
            gear[guid] = {"name": text_value(data, data_props["Name"], english), "dwarf": dwarf,
                          "kind": kind, "level": 0, "buyable": False}
        if not component_props or "UpgradeTiers" not in component_props or guid not in gear:
            continue
        for tier, entry in enumerate(component.struct_list(component_props, "UpgradeTiers"), 1):
            for reference in component.object_list(entry, "Upgrades"):
                if isinstance(reference, str) and reference.split(".")[0] not in library.paths:
                    continue  # The cooked game drops references to packages it does not ship.
                upgrade, upgrade_export = library.resolve(component, reference)
                upgrade_props = upgrade.properties(upgrade_export)
                upgrades[upgrade.value(upgrade_props, "SaveGameID")] = {
                    "name": text_value(upgrade, upgrade_props["Name"], english), "item": guid, "tier": tier}
    kinds = list(dict.fromkeys(INVENTORY_KINDS.values()))
    gear = dict(sorted(gear.items(), key=lambda e: (e[1]["dwarf"], kinds.index(e[1]["kind"]), e[1]["level"], e[1]["name"])))
    return gear, dict(sorted(upgrades.items(), key=lambda e: (e[1]["item"], e[1]["tier"], e[1]["name"], e[0])))


def read_mission_stats(paths, library, english):
    stats = {}
    for _, owner, _, properties in exports_of(paths, library, "MS_", "/KPI/MissionStats/", {"MissionStat"}):
        if "Title" not in properties:
            continue
        category = ""
        if "Category" in properties:
            target, target_props = library.follow(owner, properties, "Category")
            if "Title" in target_props:
                category = text_value(target, target_props["Title"], english)
        stats[owner.value(properties, "SaveGameID")] = {
            "name": text_value(owner, properties["Title"], english), "category": category}
    return dict(sorted(stats.items(), key=lambda e: (e[1]["category"], e[1]["name"], e[0])))


def build_catalog(inputs, previous, previous_weapon_keys=None):
    paths, loc_paths = collect_paths(inputs)
    english = read_locres(loc_paths["en"])
    library = AssetLibrary(paths)
    catalog, item_keys, weapon_keys = read_schematics(
        paths, library, english, inputs, previous_weapon_keys or {},
    )
    missing = {guid for items in previous.values() for guid in items} - {
        guid for items in catalog.values() for guid in items
    }
    if missing:
        raise ValueError(f"Existing schematics missing from extracted resources: {sorted(missing)}")
    seasons = read_seasons(paths, library, english)
    weapons = read_weapons(paths, library, english, weapon_keys)
    vanity, poses, pickaxe = read_cosmetics(paths, library, english, seasons)
    gear, upgrades = read_equipment(paths, library, english)
    return {
        "source": {"format": "DRG UE4.27 cooked assets / Game.locres",
                   "localization_sha256": {"en": hashlib.sha256(loc_paths["en"].read_bytes()).hexdigest()}},
        "seasons": seasons, "items": catalog,
        "item_keys": item_keys, "weapon_keys": weapon_keys,
        "weapons": weapons,
        "drinks": read_drinks(paths, library, english),
        "vanity": vanity, "victory_poses": poses, "pickaxe_parts": pickaxe,
        "gear": gear, "upgrades": upgrades,
        "mission_stats": read_mission_stats(paths, library, english),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, action="append", required=True)
    parser.add_argument("--previous", type=Path, required=True)
    output = parser.add_mutually_exclusive_group(required=True)
    output.add_argument("--output", type=Path, help="Write a new catalog; never overwrite")
    output.add_argument("--check", type=Path, help="Compare against an existing catalog without writing")
    args = parser.parse_args()
    previous_data = json.loads(args.previous.read_text(encoding="utf-8"))
    catalog = build_catalog(
        args.input, previous_data.get("items", previous_data),
        previous_data.get("weapon_keys", {}),
    )
    if args.check:
        if catalog != json.loads(args.check.read_text(encoding="utf-8")):
            parser.exit(1, f"Catalog differs from {args.check}\n")
        print(f"Catalog matches {args.check}")
    else:
        with args.output.open("x", encoding="utf-8", newline="\n") as stream:
            json.dump(catalog, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
    print(json.dumps({"seasons": list(catalog["seasons"]), "items": {k: len(v) for k, v in catalog["items"].items()}}, ensure_ascii=False))


if __name__ == "__main__":
    main()
