import struct

from definitions import RESOURCE_GUIDS
from helpers.enums import Dwarf, Resource


DWARF_GUIDS = {
    Dwarf.ENGINEER: "85EF626C65F1024A8DFEB5D0F3909D2E",
    Dwarf.SCOUT: "30D8EA17D8FBBA4C95306DE9655C2F8C",
    Dwarf.DRILLER: "9EDD56F1EEBCC5488D5B5E5B80B62DB4",
    Dwarf.GUNNER: "AE56E180FEC0C44D96FA29C28366B97B",
}


def name_tag(name: bytes) -> bytes:
    return struct.pack("<I", len(name) + 1) + name + b"\0"


def int_tag(name: bytes) -> bytes:
    return name_tag(name) + name_tag(b"IntProperty") + struct.pack("<Q", 4) + b"\0"


def int_position(data: bytes, name: bytes, start: int = 0, end: int | None = None) -> int:
    tag = int_tag(name)
    position = data.find(tag, start, len(data) if end is None else end)
    if position < 0:
        raise LookupError(f"Missing {name.decode()} property")
    position += len(tag)
    if position + 4 > len(data):
        raise ValueError(f"Truncated {name.decode()} property")
    return position


def dwarf_positions(data: bytes, dwarf: Dwarf) -> tuple[int, int, int]:
    guid = bytes.fromhex(DWARF_GUIDS[dwarf])
    start = data.find(guid + int_tag(b"XP"))
    if start < 0:
        raise ValueError(f"Missing {dwarf} progression")
    xp = int_position(data, b"XP", start + len(guid), start + 64)
    promos = int_position(data, b"TimesRetired", xp + 4, xp + 120)
    retired = int_position(data, b"RetiredCharacterLevels", promos + 4, promos + 60)
    return xp, promos, retired


def resource_positions(data: bytes) -> dict[Resource, int]:
    tag = name_tag(b"OwnedResources") + name_tag(b"MapProperty")
    start = data.find(tag)
    if start < 0:
        return {}
    size_offset = start + len(tag)
    size = struct.unpack_from("<Q", data, size_offset)[0]
    key_types = name_tag(b"StructProperty") + name_tag(b"FloatProperty") + b"\0"
    payload = size_offset + 8 + len(key_types)
    if data[size_offset + 8:payload] != key_types or payload + size > len(data) or size < 8:
        raise ValueError("Invalid resource map")
    removed, count = struct.unpack_from("<II", data, payload)
    if removed or size != 8 + count * 20:
        raise ValueError("Unsupported resource map")
    known = {bytes.fromhex(guid): resource for resource, guid in RESOURCE_GUIDS.items()}
    positions = {}
    for position in range(payload + 8, payload + size, 20):
        resource = known.get(data[position:position + 16])
        if resource is not None:
            positions[resource] = position + 16
    return positions
