from copy import deepcopy
from pathlib import Path
import re
from struct import error as StructError
from sys import platform

from PySide6.QtCore import QIODevice, QSaveFile, QSignalBlocker, Qt

from core.file_writer import make_save_file
from core.state_manager import Stats
from core.view import EditorUI, MAX_INT
from definitions import (
    MAX_BADGES, MAX_DWARF_XP, RANK_TITLES, SEASON_NAMES, XP_PER_SEASON_LEVEL,
    XP_PER_WEAPON_LEVEL, XP_TABLE,
)
from helpers import utils
from helpers.datatypes import Cost
from helpers.enums import Dwarf

if platform == "win32":
    import winreg


class Controller:
    def __init__(self, widget: EditorUI, state_manager: Stats) -> None:
        self.widget = widget
        self.state_manager = state_manager
        self.file_path: Path | None = None
        self.source_bytes = b""
        self.season_selected: int | None = None
        self.dirty = False
        self.setup_connections()

    def setup_connections(self) -> None:
        widget = self.widget
        widget.inner.confirm_close = self.confirm_discard
        widget.actionOpen_Save_File.triggered.connect(self.open_file)
        widget.actionSave_copy.triggered.connect(self.save_copy)
        widget.actionSave_changes.triggered.connect(self.save_changes)
        widget.actionReset_to_original_values.triggered.connect(self.reset_values)
        widget.actionSet_All_Classes_to_25.triggered.connect(self.set_all_25)
        widget.actionMax_all_available_weapons.triggered.connect(self.max_all_available_weapon_maintenance)
        widget.actionAdd_overclock_crafting_materials.triggered.connect(self.add_crafting_mats)
        widget.season_box.currentIndexChanged.connect(self.update_season_data)
        widget.add_cores_button.clicked.connect(self.add_cores)
        widget.remove_all_ocs.clicked.connect(self.confirm_remove_all)
        widget.remove_selected_ocs.clicked.connect(self.remove_selected_ocs)

        for dwarf, (total, level, progress, promo) in widget.class_fields.items():
            total.value_edited.connect(lambda value, dwarf=dwarf: self.update_xp(dwarf, value))
            level.value_edited.connect(lambda value, dwarf=dwarf: self.update_xp(dwarf, XP_TABLE[value - 1]))
            progress.value_edited.connect(lambda value, dwarf=dwarf, level=level: self.update_xp(
                dwarf, XP_TABLE[level.value() - 1] + value,
            ))
            promo.activated.connect(self.promotion_changed)
        for field in (
            *widget.resource_fields.values(), widget.credits_text, widget.perk_text,
            widget.season_lvl_text, widget.season_xp, widget.scrip_text,
            *(field for fields in widget.class_fields.values() for field in fields[:3]),
        ):
            field.textEdited.connect(self.mark_dirty)

    def mark_dirty(self) -> None:
        if not self.dirty:
            self.dirty = True
            self.widget.set_file_state(self.file_path, dirty=True)

    def confirm_discard(self) -> bool:
        self.widget.finish_editing()
        return not self.dirty or self.widget.confirm(
            "Discard unsaved changes?", "The current edits will be discarded.",
        )

    def open_file(self) -> None:
        start_dir = str(self.file_path.parent) if self.file_path else get_steam_path()
        name = self.widget.get_file_name(start_dir)
        if not name or not self.confirm_discard():
            return

        path = Path(name)
        try:
            self.setup(path.read_bytes(), path)
        except (OSError, ValueError, LookupError, OverflowError, StructError) as error:
            self.widget.show_error("Could not open save", str(error))
            return
        self.widget.inner.statusBar().showMessage("Save opened", 5000)

    def setup(self, save_data: bytes, path: Path | None = None) -> None:
        parsed = Stats()
        parsed.parse_data(save_data)
        self.state_manager = parsed
        self.source_bytes = save_data
        self.file_path = path
        self.dirty = False

        widget = self.widget
        widget.set_loaded(True)
        with QSignalBlocker(widget.season_box):
            widget.season_box.clear()
            for number in sorted(parsed.season_data):
                widget.season_box.addItem(f"Season {number:02} · {SEASON_NAMES.get(number, 'Performance Pass')}", number)
            widget.season_box.setCurrentIndex(widget.season_box.count() - 1)
        self.season_selected = widget.season_box.currentData()
        widget.season_group.setEnabled(self.season_selected is not None)
        widget.season_hint.setText("" if self.season_selected is not None else "This save has no seasonal progress.")
        widget.season_hint.setVisible(self.season_selected is None)
        self.show_season_data()

        widget.credits_text.setText(str(parsed.credits))
        widget.perk_text.setText(str(parsed.perk_points))
        for resource, field in widget.resource_fields.items():
            amount = parsed.resources.get(resource)
            field.setEnabled(amount is not None)
            field.setPlaceholderText("Unavailable" if amount is None else "")
            field.setToolTip("This resource has no entry in the save." if amount is None else "")
            field.setText(str(amount) if amount is not None else "")
        for dwarf, (total, level, progress, promo) in widget.class_fields.items():
            xp = parsed.dwarf_xp[dwarf]
            current_level, remainder = utils.xp_total_to_level(xp)
            total.setText(str(xp))
            level.setText(str(current_level))
            progress.setText(str(remainder))
            promo.setCurrentIndex(min(parsed.dwarf_promo[dwarf], MAX_BADGES))
        self.update_rank()
        self.init_overclock_tree()
        widget.populate_unforged_list(parsed.get_unforged_overclocks())
        widget.set_file_state(path)

    def reset_values(self) -> None:
        if self.source_bytes and self.confirm_discard():
            self.setup(self.source_bytes, self.file_path)
            self.widget.inner.statusBar().showMessage("Changes reverted", 5000)

    def store_season_changes(self) -> None:
        if self.season_selected is None:
            return
        xp = self.widget.season_lvl_text.value() * XP_PER_SEASON_LEVEL + self.widget.season_xp.value()
        self.state_manager.season_data[self.season_selected] = {
            "xp": min(xp, MAX_INT),
            "scrip": self.widget.scrip_text.value(),
        }

    def show_season_data(self) -> None:
        if self.season_selected is None:
            for field in (self.widget.season_lvl_text, self.widget.season_xp, self.widget.scrip_text):
                field.clear()
            return
        season = self.state_manager.season_data[self.season_selected]
        level, progress = divmod(season["xp"], XP_PER_SEASON_LEVEL)
        self.widget.season_lvl_text.setText(str(level))
        self.widget.season_xp.setText(str(progress))
        self.widget.scrip_text.setText(str(season["scrip"]))

    def update_season_data(self) -> None:
        self.widget.finish_editing()
        self.store_season_changes()
        self.season_selected = self.widget.season_box.currentData()
        self.show_season_data()

    def collect_values(self) -> Stats:
        self.widget.finish_editing()
        self.store_season_changes()
        values = deepcopy(self.state_manager)
        for resource, field in self.widget.resource_fields.items():
            if field.isEnabled():
                values.resources[resource] = field.value()
        for dwarf, (total, _, _, promo) in self.widget.class_fields.items():
            values.dwarf_xp[dwarf] = total.value()
            if promo.currentIndex() < MAX_BADGES:
                values.dwarf_promo[dwarf] = promo.currentIndex()
        values.credits = self.widget.credits_text.value()
        values.perk_points = self.widget.perk_text.value()
        return values

    def save_copy(self) -> None:
        if self.file_path is None:
            return
        suggested = self.file_path.with_name(f"{self.file_path.stem}-edited.sav")
        name = self.widget.get_export_name(suggested)
        if not name:
            return
        target = Path(name)
        if not target.suffix:
            target = target.with_suffix(".sav")
        if target.resolve() == self.file_path.resolve():
            self.widget.show_error("Choose a different file", "Use Actions → Save changes to original to replace the open save.")
            return
        self.save_to(target, overwrite_original=False)

    def save_changes(self) -> None:
        if self.file_path is not None:
            self.save_to(self.file_path, overwrite_original=True)

    def save_to(self, target: Path, overwrite_original: bool) -> None:
        try:
            values = self.collect_values()
            result = make_save_file(self.source_bytes, values)
            self.verify_save(result, values)
            if overwrite_original:
                if result == self.source_bytes:
                    self.dirty = False
                    self.widget.set_file_state(target)
                    self.widget.inner.statusBar().showMessage("No changes to save", 5000)
                    return
                if not self.widget.confirm(
                    "Replace the open save?",
                    f"Save changes to {target.name}? A backup will be kept next to it.",
                ):
                    return
                if target.read_bytes() != self.source_bytes:
                    raise ValueError("The save changed on disk. Reopen it or export your edits to a copy.")
                self.backup_save(target)
            write_atomically(target, result)
            self.setup(result, target)
        except (OSError, ValueError, LookupError, OverflowError, StructError) as error:
            self.widget.show_error("Could not save changes", str(error))
            return

        self.widget.inner.statusBar().showMessage(f"Saved {target.name}", 8000)

    @staticmethod
    def verify_save(contents: bytes, expected: Stats) -> None:
        parsed = Stats()
        parsed.parse_data(contents)
        if parsed.resources != expected.resources:
            raise ValueError("A resource amount cannot be stored exactly. Try a smaller amount.")
        if (
            parsed.credits != expected.credits
            or parsed.perk_points != expected.perk_points
            or parsed.dwarf_xp != expected.dwarf_xp
            or parsed.dwarf_promo != expected.dwarf_promo
            or parsed.season_data != expected.season_data
            or list(parsed.weapons.values()) != list(expected.weapons.values())
            or parsed.get_unforged_overclocks() != expected.get_unforged_overclocks()
        ):
            raise ValueError("The changes could not be verified in the generated save.")

    def backup_save(self, target: Path) -> None:
        index = 0
        while True:
            ending = ".old" if index == 0 else f".{index}.old"
            backup = target.with_name(target.name + ending)
            if backup.exists():
                if backup.read_bytes() == self.source_bytes:
                    return
                index += 1
                continue
            write_atomically(backup, self.source_bytes)
            return

    def set_all_25(self) -> None:
        for dwarf in self.widget.class_fields:
            self.update_xp(dwarf, MAX_DWARF_XP)
        self.mark_dirty()

    def update_xp(self, dwarf: Dwarf, total_xp: int) -> None:
        total_xp = min(total_xp, MAX_DWARF_XP)
        total, level, progress, _ = self.widget.class_fields[dwarf]
        current_level, remainder = utils.xp_total_to_level(total_xp)
        total.setText(str(total_xp))
        level.setText(str(current_level))
        progress.setText(str(remainder))
        self.update_rank()

    def promotion_changed(self) -> None:
        self.update_rank()
        self.mark_dirty()

    def update_rank(self) -> None:
        total_levels = 0
        for dwarf, (_, level, _, promo) in self.widget.class_fields.items():
            promotions = promo.currentIndex()
            if promotions == MAX_BADGES:
                promotions = self.state_manager.dwarf_promo[dwarf]
            total_levels += promotions * 25 + level.value() - 1
        rank, progress = divmod(total_levels, 3)
        title = RANK_TITLES[rank] if rank < len(RANK_TITLES) else "Lord of the Deep"
        self.widget.rank_label.setText(f"Player rank {rank + 1} · {title} · {progress}/3 to next rank")

    def add_crafting_mats(self) -> None:
        cost = Cost()
        for oc in self.state_manager.get_unforged_overclocks():
            cost += oc.cost
        self.widget.credits_text.setText(str(min(self.widget.credits_text.value() + cost.credits, MAX_INT)))
        for resource, field in self.widget.resource_fields.items():
            amount = getattr(cost, resource.name.lower(), 0)
            if field.isEnabled() and amount:
                field.setText(str(min(field.value() + amount, MAX_INT)))
        if cost != Cost():
            self.mark_dirty()

    def max_all_available_weapon_maintenance(self) -> None:
        for weapon, [_, level, _] in self.state_manager.weapons.items():
            xp_needed = sum(xp for target, xp in XP_PER_WEAPON_LEVEL.items() if level < target)
            if xp_needed:
                self.state_manager.weapons[weapon] = [xp_needed, level, True]
                self.mark_dirty()

    def init_overclock_tree(self):
        self.widget.overclock_tree.clear()
        if self.state_manager.get_max_promo() > 0:
            self.widget.build_oc_tree(self.state_manager.build_oc_data(), self.state_manager.guid_dict)
        else:
            self.widget.show_empty_oc_tree()

    def add_cores(self) -> None:
        allowed = set(self.state_manager.get_unacquired_overclocks())
        guids = [
            item.text(2) for item in self.widget.overclock_tree.selectedItems()
            if item.text(2) in allowed and not item.isHidden()
        ]
        if guids:
            self.state_manager.set_overclocks_to_unforged(guids)
            self.refresh_overclocks()

    def remove_selected_ocs(self) -> None:
        self.remove_ocs([
            item.data(Qt.ItemDataRole.UserRole)
            for item in self.widget.unforged_list.selectedItems()
        ])

    def confirm_remove_all(self) -> None:
        if self.widget.confirm("Remove all unforged schematics?", "This clears the unforged inventory in the editor."):
            self.remove_all_ocs()

    def remove_all_ocs(self) -> None:
        self.remove_ocs([item.guid for item in self.state_manager.get_unforged_overclocks()])

    def remove_ocs(self, guids: list[str]) -> None:
        if guids:
            self.state_manager.set_overclocks_to_unacquired(guids)
            self.refresh_overclocks()

    def refresh_overclocks(self) -> None:
        self.widget.update_schematic_statuses(self.state_manager.guid_dict)
        self.widget.populate_unforged_list(self.state_manager.get_unforged_overclocks())
        self.mark_dirty()


def write_atomically(path: Path, contents: bytes) -> None:
    output = QSaveFile(str(path))
    if not output.open(QIODevice.OpenModeFlag.WriteOnly):
        raise OSError(output.errorString())
    if output.write(contents) != len(contents):
        output.cancelWriting()
        raise OSError(output.errorString())
    if not output.commit():
        raise OSError(output.errorString())


def get_steam_path() -> str:
    if platform == "win32":
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam") as steam_key:
                roots = [Path(winreg.QueryValueEx(steam_key, "SteamPath")[0])]
        except OSError:
            roots = []
    else:
        roots = [Path.home() / ".steam/steam", Path.home() / ".local/share/Steam"]
    for root in tuple(roots):
        try:
            libraries = (root / "steamapps/libraryfolders.vdf").read_text(encoding="utf-8")
        except OSError:
            continue
        roots.extend(Path(value.replace("\\\\", "\\")) for value in re.findall(r'"path"\s+"([^"]+)"', libraries))

    for root in roots:
        saves = root / "steamapps/common/Deep Rock Galactic/FSD/Saved/SaveGames"
        if saves.is_dir():
            return str(saves)
    return str(Path.home())
