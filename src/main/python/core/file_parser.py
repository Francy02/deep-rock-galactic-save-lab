import struct
from typing import Literal

from definitions import SEASON_GUIDS
from helpers.enums import Dwarf, Resource, Category, Status
from helpers.overclock import Overclock, Cost
from helpers.datatypes import Item
from core.save_fields import dwarf_positions, int_position, resource_positions
from core.season import season_positions


class Parser:
    @staticmethod
    def get_one_season_data(
        save_bytes: bytes, season_guid: str
    ) -> dict[Literal["xp", "scrip"], int]:
        xp_pos, scrip_pos = season_positions(save_bytes, season_guid)
        return {"xp": struct.unpack_from("<i", save_bytes, xp_pos)[0],
                "scrip": struct.unpack_from("<i", save_bytes, scrip_pos)[0]}

    @staticmethod
    def get_season_data(save_bytes: bytes):
        season_data = {}
        for season, guid in SEASON_GUIDS.items():
            try:
                season_data[season] = Parser.get_one_season_data(save_bytes, guid)
            except LookupError:
                continue
        return season_data

    @staticmethod
    def get_dwarf_xp(save_bytes: bytes):
        dwarf_xp = {}
        dwarf_promo = {}
        for dwarf in Dwarf:
            xp_pos, promo_pos, _ = dwarf_positions(save_bytes, dwarf)
            dwarf_xp[dwarf] = struct.unpack_from("<i", save_bytes, xp_pos)[0]
            dwarf_promo[dwarf] = struct.unpack_from("<i", save_bytes, promo_pos)[0]
        return dwarf_xp, dwarf_promo

    @staticmethod
    def get_credits(save_bytes: bytes) -> int:
        return struct.unpack_from("<i", save_bytes, int_position(save_bytes, b"Credits"))[0]

    @staticmethod
    def get_perk_points(save_bytes: bytes):
        try:
            position = int_position(save_bytes, b"PerkPoints")
        except LookupError:
            return 0
        return struct.unpack_from("<i", save_bytes, position)[0]

    @staticmethod
    def get_resources(save_bytes: bytes) -> dict[Resource, int]:
        return {
            resource: int(struct.unpack_from("<f", save_bytes, position)[0])
            for resource, position in resource_positions(save_bytes).items()
        }

    @staticmethod
    def get_weapons(save_data: bytes):
        weapon = save_data.find(b"WeaponMaintenanceEntry") + 0x2C

        WEAPON_SIZE = 0xD9
        OFFSET_WEAPON_XP = 0x6E
        OFFSET_WEAPON_LEVEL = 0x95
        OFFSET_WEAPON_LEVEL_UP = 0xCA

        weapons = {}
        try:
            while save_data[weapon : weapon + 8].decode() == "WeaponID":
                xp = int.from_bytes(
                    save_data[
                        weapon + OFFSET_WEAPON_XP : weapon + OFFSET_WEAPON_XP + 4
                    ],
                    "little",
                )
                level = int.from_bytes(
                    save_data[
                        weapon + OFFSET_WEAPON_LEVEL : weapon + OFFSET_WEAPON_LEVEL + 4
                    ],
                    "little",
                )
                levelup = bool.from_bytes(
                    save_data[
                        weapon
                        + OFFSET_WEAPON_LEVEL_UP : weapon
                        + OFFSET_WEAPON_LEVEL_UP
                        + 1
                    ],
                    "little",
                )

                weapons[weapon] = [xp, level, levelup]
                weapon += WEAPON_SIZE
        except UnicodeDecodeError:
            print("Missing weapon data")
        return weapons

    @staticmethod
    def get_overclocks(save_data: bytes, guid_dict: dict):
        oc_parser = OverclockParser(guid_dict)
        oc_parser.parse(save_data)
        return oc_parser.overclocks


class OverclockParser:
    def __init__(self, guid_dict: dict[str, Item]) -> None:
        self.guid_dict = guid_dict
        self.overclocks: list[Overclock] = []

    def parse(self, save_data: bytes):
        try:
            start = self._find_overclocks_start(save_data)
        except LookupError:
            for i in self.guid_dict.values():
                i.status = Status.UNACQUIRED
            self._fill_missing_overclocks()
            return
        end = self._find_overclocks_end(save_data)

        for i in self.guid_dict.values():
            i.status = Status.UNACQUIRED

        self._get_forged_overclocks(save_data, start)

        oc_data = save_data[start:end]
        has_unforged: bool = oc_data.find(b"Owned") > 0

        if has_unforged:
            self._get_unforged_overclocks(save_data, start)

        # fill out overclocks that are known, but do not appear in the save
        self._fill_missing_overclocks()

    def _fill_missing_overclocks(self):
        loaded_ocs = {x.guid for x in self.overclocks}
        for uuid in self.guid_dict:
            if uuid not in loaded_ocs:
                self.guid_dict[uuid].status = Status.UNACQUIRED
                self._add_overclock(uuid)

    def _get_unforged_overclocks(self, save_data: bytes, start: int):
        num_pos = save_data.find(b"Owned", start) + 62
        num_unforged = struct.unpack("i", save_data[num_pos : num_pos + 4])[0]
        unforged_pos = num_pos + 77
        for j in range(num_unforged):
            uuid = self._get_uuid(
                save_data,
                start=unforged_pos + (j * 16),
                end=unforged_pos + (j * 16) + 16,
            )
            try:
                self.guid_dict[uuid].status = Status.UNFORGED
                self._add_overclock(uuid)
            except KeyError:
                # handle found overclocks with unidentifiable guids
                self.overclocks.append(
                    Overclock(
                        category=Category.UNKNOWN,
                        dwarf=Dwarf.SCOUT,
                        weapon="",
                        name="",
                        guid=uuid,
                        status=Status.UNFORGED,
                        cost=Cost(),
                    )
                )

    def _get_forged_overclocks(self, save_data: bytes, start: int):
        oc_list_offset = 141

        num_forged: int = struct.unpack("i", save_data[start + 63 : start + 67])[0]

        for j in range(num_forged):
            uuid = self._get_uuid(
                save_data,
                start=start + oc_list_offset + (j * 16),
                end=start + oc_list_offset + (j * 16) + 16,
            )
            try:
                self.guid_dict[uuid].status = Status.FORGED
                self._add_overclock(uuid)
            except KeyError:
                pass

    def _find_overclocks_end(self, save_data: bytes):
        search_end = b"SkinFixupCounter"
        end = save_data.find(search_end)
        if end == -1:
            search_end = b"bFirstSchematicMessageShown"
            end = save_data.find(search_end)
        return end

    def _find_overclocks_start(self, save_data: bytes):
        search_term = b"ForgedSchematics"
        start = save_data.find(search_term)
        if start == -1:
            raise LookupError("Could not locate overclocks in the save file")
        return start

    def _add_overclock(self, uuid: str):
        overclock_data = self.guid_dict[uuid]
        if overclock_data.cost:
            self.overclocks.append(
                Overclock(
                    category=overclock_data.category,
                    dwarf=overclock_data.dwarf,
                    weapon=overclock_data.weapon or "",
                    name=overclock_data.name,
                    guid=uuid,
                    status=overclock_data.status,
                    cost=Cost(**overclock_data.cost),
                )
            )
        else:
            self.overclocks.append(
                Overclock(
                    category=overclock_data.category,
                    dwarf=overclock_data.dwarf,
                    weapon="",
                    cost=Cost(),
                    name=overclock_data.name,
                    guid=uuid,
                    status=overclock_data.status,
                )
            )

    def _get_uuid(self, save_data: bytes, start: int, end: int):
        uuid = save_data[start:end].hex().upper()
        return uuid
