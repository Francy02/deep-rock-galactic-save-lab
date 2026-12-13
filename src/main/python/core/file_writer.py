import struct

from core.save_fields import dwarf_positions, int_position, int_tag, name_tag, resource_positions
from core.season import season_positions
from core.state_manager import Stats
from definitions import SEASON_GUIDS


def make_save_file(save_data: bytes, new_values: Stats) -> bytes:
    original = Stats()
    original.parse_data(save_data)
    data = bytearray(save_data)

    for resource, position in resource_positions(save_data).items():
        value = new_values.resources[resource]
        if value != original.resources[resource]:
            struct.pack_into("<f", data, position, value)
    if new_values.credits != original.credits:
        struct.pack_into("<i", data, int_position(save_data, b"Credits"), new_values.credits)

    for dwarf, xp in new_values.dwarf_xp.items():
        promotions = new_values.dwarf_promo[dwarf]
        if xp != original.dwarf_xp[dwarf] or promotions != original.dwarf_promo[dwarf]:
            xp_pos, promo_pos, retired_pos = dwarf_positions(save_data, dwarf)
            struct.pack_into("<i", data, xp_pos, xp)
            if promotions != original.dwarf_promo[dwarf]:
                struct.pack_into("<i", data, promo_pos, promotions)
                struct.pack_into("<i", data, retired_pos, promotions * 25)

    for position, (xp, _, levelup) in new_values.weapons.items():
        original_xp, _, original_levelup = original.weapons[position]
        if xp != original_xp:
            struct.pack_into("<i", data, position + 0x6E, xp)
        if levelup != original_levelup:
            struct.pack_into("<?", data, position + 0xCA, levelup)

    output = write_season_data(new_values, bytes(data))
    new_owned = [oc.guid for oc in new_values.get_unforged_overclocks()]
    if new_owned != [oc.guid for oc in original.get_unforged_overclocks()]:
        output = write_owned_schematics(output, new_owned)
    if new_values.perk_points != original.perk_points:
        output = write_perk_points(output, new_values.perk_points)
    return output


def write_season_data(new_values: Stats, save_data: bytes) -> bytes:
    result = bytearray(save_data)
    for season_num, values in new_values.season_data.items():
        xp_pos, scrip_pos = season_positions(save_data, SEASON_GUIDS[season_num])
        struct.pack_into("<i", result, xp_pos, values["xp"])
        struct.pack_into("<i", result, scrip_pos, values["scrip"])
    return bytes(result)


def write_perk_points(data: bytes, points: int) -> bytes:
    value = struct.pack("<i", points)
    try:
        position = int_position(data, b"PerkPoints")
    except LookupError:
        anchor = name_tag(b"UnLockedMissions") + name_tag(b"ArrayProperty")
        position = data.find(anchor)
        if position < 0:
            raise ValueError("This save has no supported perk point section.") from None
        return data[:position] + int_tag(b"PerkPoints") + value + data[position:]
    return data[:position] + value + data[position + 4:]


def write_owned_schematics(data: bytes, guids: list[str]) -> bytes:
    struct_type = name_tag(b"StructProperty")
    array_type = name_tag(b"ArrayProperty")
    container = name_tag(b"SchematicSave") + struct_type
    schematic_start = data.find(container)
    if schematic_start < 0:
        raise ValueError("This save has no Forge inventory.")
    size_offset = schematic_start + len(container)
    size = struct.unpack_from("<Q", data, size_offset)[0]
    payload_start = size_offset + 8 + len(name_tag(b"SchematicSave")) + 17
    payload_end = payload_start + size
    if payload_end > len(data):
        raise ValueError("Truncated Forge inventory.")

    forged_tag = name_tag(b"ForgedSchematics") + array_type
    forged_start = data.find(forged_tag, payload_start, payload_end)
    if forged_start < 0:
        raise ValueError("Forge a schematic in game before editing this inventory.")
    forged_size = struct.unpack_from("<Q", data, forged_start + len(forged_tag))[0]
    start = forged_start + len(forged_tag) + 8 + len(struct_type) + 1 + forged_size
    if not payload_start < start < payload_end:
        raise ValueError("Invalid forged schematic array.")

    owned_name = name_tag(b"OwnedSchematics")
    owned_tag = owned_name + array_type
    end = start
    if data.startswith(owned_tag, start):
        owned_size = struct.unpack_from("<Q", data, start + len(owned_tag))[0]
        end = start + len(owned_tag) + 8 + len(struct_type) + 1 + owned_size
        if end > payload_end:
            raise ValueError("Invalid unforged schematic array.")

    entry = b""
    if guids:
        ids = b"".join(bytes.fromhex(guid) for guid in guids)
        contents = (
            struct.pack("<I", len(guids)) + owned_name + struct_type
            + struct.pack("<Q", len(ids)) + name_tag(b"Guid") + bytes(17) + ids
        )
        entry = owned_tag + struct.pack("<Q", len(contents)) + struct_type + b"\0" + contents

    updated_size = struct.pack("<Q", size + len(entry) - (end - start))
    return data[:size_offset] + updated_size + data[size_offset + 8:start] + entry + data[end:]
