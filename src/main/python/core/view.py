from collections.abc import Callable
from pathlib import Path

from PySide6.QtCore import QLocale, QPoint, Qt, Signal
from PySide6.QtGui import (
    QAction, QCloseEvent, QColor, QFocusEvent, QIntValidator, QPainter,
    QPaintEvent, QPen, QPolygon,
)
from PySide6.QtWidgets import (
    QAbstractItemView, QButtonGroup, QComboBox, QFileDialog, QFrame, QGridLayout,
    QGroupBox, QHBoxLayout, QHeaderView, QLabel, QLineEdit, QListWidget,
    QListWidgetItem, QMainWindow, QMenu, QMessageBox, QPushButton, QScrollArea,
    QSizePolicy, QSplitter, QStackedWidget, QToolButton, QTreeWidget,
    QTreeWidgetItem, QTreeWidgetItemIterator, QVBoxLayout, QWidget,
)

from core.theme import apply_theme
from definitions import (
    LATEST_SEASON, MAX_DWARF_XP, PROMO_RANKS, SEASON_NAMES, XP_PER_SEASON_LEVEL,
)
from helpers.datatypes import Item, OcData
from helpers.enums import Category, Dwarf, Resource, Status
from helpers.overclock import Overclock

MINERALS = {
    Resource.BISMOR: "Bismor", Resource.CROPPA: "Croppa", Resource.ENOR: "Enor Pearl",
    Resource.JADIZ: "Jadiz", Resource.MAGNITE: "Magnite", Resource.UMANITE: "Umanite",
}
BREWING = {
    Resource.BARLEY: "Barley Bulb", Resource.MALT: "Malt Star",
    Resource.STARCH: "Starch Nut", Resource.YEAST: "Yeast Cone",
}
SUPPLIES = {
    Resource.CORES: "Blank Matrix Cores", Resource.ERROR: "Error Cubes",
    Resource.DATA: "Data Cells", Resource.PHAZ: "Phazyonite",
}
DWARF_COLORS = {
    Dwarf.DRILLER: "#f6bb64", Dwarf.ENGINEER: "#f6a8a2",
    Dwarf.GUNNER: "#9bd6b7", Dwarf.SCOUT: "#9acbf6",
}
STATUS_COLORS = {
    Status.FORGED: "#9bd6b7", Status.UNFORGED: "#f6bb64", Status.UNACQUIRED: "#abb9c9",
}
MAX_INT = 2**31 - 1


class NumberEdit(QLineEdit):
    value_edited = Signal(int)

    def __init__(self, label: str, minimum: int = 0, maximum: int = MAX_INT):
        super().__init__()
        self.previous_text = ""
        self.setAccessibleName(label)
        self.setAlignment(Qt.AlignmentFlag.AlignRight)
        validator = QIntValidator(minimum, maximum, self)
        locale = QLocale.c()
        locale.setNumberOptions(QLocale.NumberOption.RejectGroupSeparator)
        validator.setLocale(locale)
        self.setValidator(validator)
        self.setMaxLength(10)

    def value(self) -> int:
        return int(self.text())

    def focusInEvent(self, event: QFocusEvent) -> None:
        self.previous_text = self.text()
        super().focusInEvent(event)

    def focusOutEvent(self, event: QFocusEvent) -> None:
        if self.isModified():
            if self.hasAcceptableInput():
                self.value_edited.emit(self.value())
            else:
                self.setText(self.previous_text)
            self.setModified(False)
        super().focusOutEvent(event)


class EditorWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.confirm_close: Callable[[], bool] = lambda: True

    def closeEvent(self, event: QCloseEvent) -> None:
        event.setAccepted(self.confirm_close())


class DropDown(QComboBox):
    def paintEvent(self, event: QPaintEvent) -> None:
        super().paintEvent(event)
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        painter.setPen(QPen(QColor("#abb9c9" if self.isEnabled() else "#657587"), 1.5))
        x, y = self.width() - 13, self.height() // 2
        painter.drawPolyline(QPolygon([QPoint(x - 4, y - 2), QPoint(x, y + 2), QPoint(x + 4, y - 2)]))
        painter.end()


class EditorUI:
    def __init__(self):
        self.inner = EditorWindow()
        self.inner.setWindowTitle("DRG Save Editor")
        self.inner.resize(1180, 800)
        self.inner.setMinimumSize(820, 600)
        apply_theme(self.inner)

        self.actionOpen_Save_File = self.make_action("Open save", "Ctrl+O")
        self.actionSave_copy = self.make_action("Save a copy", "Ctrl+Shift+S")
        self.actionSave_changes = self.make_action("Save changes to original", "Ctrl+S")
        self.actionReset_to_original_values = self.make_action("Revert changes", "Ctrl+R")
        self.actionSet_All_Classes_to_25 = self.make_action("Set all classes to level 25")
        self.actionMax_all_available_weapons = self.make_action("Max weapon maintenance")
        self.actionAdd_overclock_crafting_materials = self.make_action("Add forging materials")
        self.edit_actions = [
            self.actionSave_copy, self.actionSave_changes, self.actionReset_to_original_values,
            self.actionSet_All_Classes_to_25, self.actionMax_all_available_weapons,
            self.actionAdd_overclock_crafting_materials,
        ]

        root = QWidget()
        root_layout = QVBoxLayout(root)
        root_layout.setContentsMargins(0, 0, 0, 0)
        root_layout.setSpacing(0)
        self.inner.setCentralWidget(root)
        root_layout.addWidget(self.build_header())
        root_layout.addWidget(self.build_file_bar())
        body = QHBoxLayout()
        body.setSpacing(0)
        root_layout.addLayout(body, 1)

        sidebar = QFrame()
        sidebar.setObjectName("sidebar")
        sidebar.setFixedWidth(174)
        navigation = QVBoxLayout(sidebar)
        navigation.setContentsMargins(14, 23, 14, 16)
        navigation.setSpacing(7)
        body.addWidget(sidebar)

        self.pages = QStackedWidget()
        self.pages.setObjectName("workspace")
        self.navigation = QButtonGroup(self.inner)
        body.addWidget(self.pages, 1)
        for index, (name, page) in enumerate((
            ("Resources", self.build_resources_page()),
            ("Progression", self.build_progression_page()),
            ("Overclocks", self.build_overclocks_page()),
        )):
            self.pages.addWidget(page)
            button = QPushButton(name)
            button.setProperty("kind", "nav")
            button.setCheckable(True)
            button.setChecked(index == 0)
            self.navigation.addButton(button, index)
            navigation.addWidget(button)
        navigation.addStretch()
        self.navigation.idClicked.connect(self.pages.setCurrentIndex)

        self.inner.statusBar().setSizeGripEnabled(False)
        self.set_file_state(None)
        self.set_loaded(False)

    def make_action(self, text: str, shortcut: str = "") -> QAction:
        action = QAction(text, self.inner)
        if shortcut:
            action.setShortcut(shortcut)
        self.inner.addAction(action)
        return action

    @staticmethod
    def action_button(action: QAction, primary: bool = False) -> QPushButton:
        button = QPushButton(action.text())
        if primary:
            button.setProperty("kind", "primary")
        button.clicked.connect(action.trigger)
        action.changed.connect(lambda: button.setEnabled(action.isEnabled()))
        return button

    def build_header(self) -> QFrame:
        header = QFrame()
        header.setObjectName("header")
        layout = QHBoxLayout(header)
        layout.setContentsMargins(22, 16, 22, 16)
        layout.setSpacing(12)
        mark = QLabel("DRG")
        mark.setAlignment(Qt.AlignmentFlag.AlignCenter)
        mark.setFixedSize(49, 45)
        mark.setStyleSheet(
            "background: #f6bb64; color: #17212b; font-size: 15px;"
            "font-weight: 900; border-radius: 7px;"
        )
        layout.addWidget(mark)
        titles = QVBoxLayout()
        titles.setSpacing(1)
        titles.addWidget(self.label("Save Editor", "brand"))
        titles.addWidget(self.label(
            f"Season {LATEST_SEASON:02} · {SEASON_NAMES[LATEST_SEASON]}", "muted",
        ))
        layout.addLayout(titles)
        layout.addStretch(1)
        layout.addWidget(self.action_button(self.actionOpen_Save_File))
        layout.addWidget(self.action_button(self.actionSave_copy, primary=True))
        button = QToolButton()
        button.setText("Actions")
        button.setPopupMode(QToolButton.ToolButtonPopupMode.InstantPopup)
        menu = QMenu(button)
        menu.addAction(self.actionSave_changes)
        menu.addAction(self.actionReset_to_original_values)
        menu.addSeparator()
        for action in self.edit_actions[3:]:
            menu.addAction(action)
        button.setMenu(menu)
        layout.addWidget(button)
        return header

    def build_file_bar(self) -> QFrame:
        bar = QFrame()
        bar.setObjectName("fileBar")
        layout = QHBoxLayout(bar)
        layout.setContentsMargins(22, 9, 22, 9)
        layout.setSpacing(14)
        self.file_status = self.label("", "status")
        self.file_label = QLabel()
        self.file_label.setTextFormat(Qt.TextFormat.PlainText)
        self.file_label.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        layout.addWidget(self.file_status)
        layout.addWidget(self.file_label, 1)
        return bar

    @staticmethod
    def label(text: str, kind: str) -> QLabel:
        label = QLabel(text)
        label.setTextFormat(Qt.TextFormat.PlainText)
        label.setProperty("kind", kind)
        return label

    def page(self, title: str, description: str) -> tuple[QWidget, QVBoxLayout]:
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(25, 22, 25, 22)
        layout.setSpacing(15)
        heading = QVBoxLayout()
        heading.setSpacing(4)
        heading.addWidget(self.label(title, "title"))
        description_label = self.label(description, "muted")
        description_label.setWordWrap(True)
        heading.addWidget(description_label)
        layout.addLayout(heading)
        return page, layout

    @staticmethod
    def scroll_content(layout: QVBoxLayout) -> QVBoxLayout:
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        content = QWidget()
        content.setObjectName("scrollContent")
        panels = QVBoxLayout(content)
        panels.setContentsMargins(0, 0, 0, 0)
        panels.setSpacing(16)
        scroll.setWidget(content)
        layout.addWidget(scroll, 1)
        return panels

    def card(self, title: str) -> tuple[QFrame, QVBoxLayout]:
        frame = QFrame()
        frame.setProperty("card", True)
        layout = QVBoxLayout(frame)
        layout.setContentsMargins(15, 13, 15, 15)
        layout.setSpacing(9)
        layout.addWidget(self.label(title, "section"))
        return frame, layout

    def build_resources_page(self) -> QWidget:
        page, layout = self.page("Resources", "Edit the currencies, minerals and brewing supplies in your save.")
        panels = self.scroll_content(layout)
        self.resource_fields: dict[Resource, NumberEdit] = {}
        self.credits_text = NumberEdit("Credits")
        self.perk_text = NumberEdit("Perk Points")
        columns = QGridLayout()
        columns.setSpacing(14)
        for position, (title, resources) in enumerate((
            ("Minerals", MINERALS), ("Currencies & supplies", SUPPLIES),
            ("Brewing ingredients", BREWING),
        )):
            card, fields = self.card(title)
            rows = QGridLayout()
            rows.setColumnStretch(0, 1)
            rows.setColumnStretch(1, 1)
            rows.setSpacing(8)
            offset = 0
            if resources is SUPPLIES:
                self.add_field(rows, 0, "Credits", self.credits_text)
                self.add_field(rows, 1, "Perk Points", self.perk_text)
                offset = 2
            for row, (resource, name) in enumerate(resources.items(), offset):
                field = NumberEdit(name)
                self.resource_fields[resource] = field
                self.add_field(rows, row, name, field)
            fields.addLayout(rows)
            columns.addWidget(card, position // 2, position % 2, Qt.AlignmentFlag.AlignTop)
        columns.setColumnStretch(0, 1)
        columns.setColumnStretch(1, 1)
        panels.addLayout(columns)
        panels.addStretch(1)
        return page

    @staticmethod
    def add_field(layout: QGridLayout, row: int, name: str, field: QWidget) -> None:
        label = QLabel(name)
        label.setBuddy(field)
        field.setAccessibleName(name)
        layout.addWidget(label, row, 0)
        layout.addWidget(field, row, 1)

    def build_progression_page(self) -> QWidget:
        page, layout = self.page("Progression", "Manage dwarf levels, promotions and Performance Pass progress.")
        panels = self.scroll_content(layout)
        classes, class_layout = self.card("Dwarf classes")
        self.rank_label = self.label("", "muted")
        self.rank_label.setWordWrap(True)
        class_layout.addWidget(self.rank_label)
        table = QGridLayout()
        table.setSpacing(8)
        self.class_fields: dict[Dwarf, tuple[NumberEdit, NumberEdit, NumberEdit, QComboBox]] = {}
        for column, name in enumerate(("Class", "Level", "XP in level", "Total XP", "Promotion")):
            table.addWidget(self.label(name, "muted"), 0, column)
            table.setColumnStretch(column, 1 if column < 4 else 2)
        for row, (dwarf, color) in enumerate(DWARF_COLORS.items(), 1):
            name_label = QLabel(dwarf)
            name_label.setStyleSheet(f"color: {color}; font-weight: 650;")
            total = NumberEdit(f"{dwarf} total XP", maximum=MAX_DWARF_XP)
            level = NumberEdit(f"{dwarf} level", 1, 25)
            progress = NumberEdit(f"{dwarf} XP in level", maximum=MAX_DWARF_XP)
            promo = DropDown()
            promo.setAccessibleName(f"{dwarf} promotion")
            promo.addItems(PROMO_RANKS)
            self.class_fields[dwarf] = (total, level, progress, promo)
            for column, field in enumerate((name_label, level, progress, total, promo)):
                table.addWidget(field, row, column)
        class_layout.addLayout(table)
        panels.addWidget(classes)

        self.season_group = QGroupBox("Performance Pass")
        self.season_group.setProperty("card", True)
        seasons = QGridLayout(self.season_group)
        seasons.setContentsMargins(16, 12, 16, 16)
        seasons.setSpacing(8)
        self.season_box = DropDown()
        self.season_lvl_text = NumberEdit("Season level", maximum=MAX_INT // XP_PER_SEASON_LEVEL)
        self.season_xp = NumberEdit("Season XP in level", maximum=XP_PER_SEASON_LEVEL - 1)
        self.scrip_text = NumberEdit("Scrip")
        self.season_hint = self.label("", "muted")
        for row, (name, field) in enumerate((
            ("Season", self.season_box), ("Level", self.season_lvl_text),
            ("XP in level", self.season_xp), ("Scrip", self.scrip_text),
        )):
            self.add_field(seasons, row, name, field)
        seasons.setColumnStretch(1, 1)
        seasons.setColumnStretch(2, 1)
        seasons.addWidget(self.season_hint, 4, 0, 1, 3)
        panels.addWidget(self.season_group)
        panels.addStretch()
        return page

    def build_overclocks_page(self) -> QWidget:
        page, layout = self.page("Overclocks", "Browse weapon overclocks and cosmetics, then manage your unforged cores.")
        splitter = QSplitter()
        splitter.setChildrenCollapsible(False)
        layout.addWidget(splitter, 1)

        catalog, catalog_layout = self.card("Schematic catalog")
        filters = QHBoxLayout()
        self.oc_search = QLineEdit(placeholderText="Find by name, class or weapon")
        self.oc_search.setAccessibleName("Search schematic catalog")
        self.oc_search.setClearButtonEnabled(True)
        self.combo_oc_filter = DropDown()
        self.combo_oc_filter.setAccessibleName("Schematic status")
        self.combo_oc_filter.addItems(["All statuses", Status.UNACQUIRED, Status.UNFORGED, Status.FORGED])
        filters.addWidget(self.oc_search, 1)
        filters.addWidget(self.combo_oc_filter)
        catalog_layout.addLayout(filters)
        self.oc_results = self.label("", "muted")
        catalog_layout.addWidget(self.oc_results)
        self.overclock_tree = QTreeWidget()
        self.overclock_tree.setHeaderLabels(["Schematic", "Status", "GUID"])
        self.overclock_tree.hideColumn(2)
        self.overclock_tree.header().setStretchLastSection(False)
        self.overclock_tree.header().setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        self.overclock_tree.header().setSectionResizeMode(1, QHeaderView.ResizeMode.ResizeToContents)
        self.overclock_tree.setSelectionMode(QAbstractItemView.SelectionMode.ExtendedSelection)
        self.overclock_tree.setAlternatingRowColors(True)
        self.overclock_tree.setUniformRowHeights(True)
        catalog_layout.addWidget(self.overclock_tree, 1)
        self.add_cores_button = QPushButton("Add selected to inventory")
        catalog_layout.addWidget(self.add_cores_button)
        splitter.addWidget(catalog)

        inventory, inventory_layout = self.card("Unforged inventory")
        self.inventory_count = self.label("0 schematics", "muted")
        inventory_layout.addWidget(self.inventory_count)
        self.unforged_list = QListWidget()
        self.unforged_list.setWordWrap(True)
        self.unforged_list.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.unforged_list.setSelectionMode(QAbstractItemView.SelectionMode.ExtendedSelection)
        self.unforged_list.setAlternatingRowColors(True)
        self.unforged_list.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Expanding)
        self.unforged_list.setMinimumWidth(210)
        inventory_layout.addWidget(self.unforged_list, 1)
        self.remove_selected_ocs = QPushButton("Remove selected")
        self.remove_all_ocs = QPushButton("Remove all")
        inventory_layout.addWidget(self.remove_selected_ocs)
        inventory_layout.addWidget(self.remove_all_ocs)
        splitter.addWidget(inventory)
        splitter.setStretchFactor(0, 3)
        splitter.setStretchFactor(1, 2)
        splitter.setSizes([590, 330])
        self.oc_search.textChanged.connect(self.filter_overclocks)
        self.combo_oc_filter.currentIndexChanged.connect(self.filter_overclocks)
        self.unforged_list.itemSelectionChanged.connect(
            lambda: self.remove_selected_ocs.setEnabled(bool(self.unforged_list.selectedItems()))
        )
        return page

    def show(self) -> None:
        self.inner.show()

    def finish_editing(self) -> None:
        focused = self.inner.focusWidget()
        if isinstance(focused, NumberEdit):
            focused.clearFocus()

    def set_loaded(self, loaded: bool) -> None:
        for action in self.edit_actions:
            action.setEnabled(loaded)
        for widget in (
            self.credits_text, self.perk_text, *self.resource_fields.values(),
            *(field for fields in self.class_fields.values() for field in fields),
            self.season_group, self.oc_search, self.combo_oc_filter, self.overclock_tree,
            self.unforged_list,
        ):
            widget.setEnabled(loaded)
        self.add_cores_button.setEnabled(loaded)
        self.remove_selected_ocs.setEnabled(False)
        self.remove_all_ocs.setEnabled(False)
        self.season_hint.setText("Open a save to edit seasonal progress.")
        self.oc_results.setText("Open a save to browse its schematics.")

    def set_file_state(self, path: Path | None, dirty: bool = False) -> None:
        if path is None:
            status, state = "No save open", "empty"
            self.file_label.setText("Open a Deep Rock Galactic .sav file to start.")
        else:
            status, state = ("Unsaved changes", "dirty") if dirty else ("Save loaded", "clean")
            self.file_label.setText(path.name)
        self.actionReset_to_original_values.setEnabled(dirty)
        self.file_label.setToolTip(str(path) if path else "")
        self.file_status.setText(status)
        self.file_status.setProperty("state", state)
        style = self.file_status.style()
        style.unpolish(self.file_status)
        style.polish(self.file_status)

    def show_empty_oc_tree(self):
        QTreeWidgetItem(self.overclock_tree, ["No dwarf promoted yet"])
        self.add_cores_button.setEnabled(False)
        self.oc_results.setText("Promote a dwarf to unlock the Forge.")

    def build_oc_tree(self, oc_data: OcData, guid_dict: dict[str, Item]) -> None:
        weapons = QTreeWidgetItem(self.overclock_tree, [Category.WEAPONS])
        for dwarf, dwarf_weapons in oc_data.weapon.items():
            dwarf_item = QTreeWidgetItem(weapons, [dwarf])
            for weapon, names in dwarf_weapons.items():
                bank = QTreeWidgetItem(dwarf_item, [weapon])
                for name, guid in names.items():
                    self.make_schematic_item(bank, name, guid, guid_dict[guid].status)
        for category, data in oc_data.non_weapon.items():
            category_item = QTreeWidgetItem(self.overclock_tree, [category])
            for name, dwarves in data.items():
                item = QTreeWidgetItem(category_item, [name])
                for dwarf, guid in dwarves.items():
                    self.make_schematic_item(item, dwarf, guid, guid_dict[guid].status)
        self.overclock_tree.sortItems(0, Qt.SortOrder.AscendingOrder)
        weapons.setExpanded(True)
        self.add_cores_button.setEnabled(True)
        self.filter_overclocks()

    @staticmethod
    def make_schematic_item(parent: QTreeWidgetItem, name: str, guid: str, status: Status) -> None:
        item = QTreeWidgetItem(parent, [name, status, guid])
        item.setToolTip(0, guid)
        item.setForeground(1, QColor(STATUS_COLORS[status]))

    def update_schematic_statuses(self, guid_dict: dict[str, Item]) -> None:
        iterator = QTreeWidgetItemIterator(self.overclock_tree)
        while (item := iterator.value()) is not None:
            schematic = guid_dict.get(item.text(2))
            if schematic is not None:
                status = schematic.status
                item.setText(1, status)
                item.setForeground(1, QColor(STATUS_COLORS[status]))
            iterator += 1
        self.filter_overclocks()

    def populate_unforged_list(self, unforged: list[Overclock]) -> None:
        self.unforged_list.clear()
        for oc in unforged:
            if oc.category == Category.WEAPONS:
                name = f"{oc.name} · {oc.weapon}"
            else:
                name = f"{oc.name} · {oc.dwarf}" if oc.name else f"Unknown schematic · {oc.guid}"
            item = QListWidgetItem(name, self.unforged_list)
            item.setData(Qt.ItemDataRole.UserRole, oc.guid)
            item.setToolTip(f"{name}\n{oc.guid}")
        self.unforged_list.sortItems()
        self.inventory_count.setText(f"{len(unforged)} {'schematic' if len(unforged) == 1 else 'schematics'}")
        self.remove_all_ocs.setEnabled(bool(unforged))

    def get_file_name(self, start_dir: str) -> str:
        return QFileDialog.getOpenFileName(self.inner, "Open a DRG save", start_dir, "DRG saves (*.sav);;All files (*)")[0]

    def get_export_name(self, name: Path) -> str:
        return QFileDialog.getSaveFileName(self.inner, "Save an edited copy", str(name), "DRG saves (*.sav)")[0]

    def show_error(self, title: str, message: str) -> None:
        QMessageBox.warning(self.inner, title, message)

    def confirm(self, title: str, message: str) -> bool:
        return QMessageBox.question(
            self.inner, title, message,
            QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
            QMessageBox.StandardButton.No,
        ) == QMessageBox.StandardButton.Yes

    def filter_overclocks(self) -> None:
        if not self.add_cores_button.isEnabled():
            return
        terms = self.oc_search.text().casefold().split()
        status_filter = self.combo_oc_filter.currentText() if self.combo_oc_filter.currentIndex() else ""
        count = self.filter_branch(self.overclock_tree.invisibleRootItem(), "", terms, status_filter)
        self.oc_results.setText(f"{count} matching {'schematic' if count == 1 else 'schematics'}")

    def filter_branch(self, node: QTreeWidgetItem, context: str, terms: list[str], status: str) -> int:
        count = 0
        for index in range(node.childCount()):
            child = node.child(index)
            if child is None:
                continue
            path = f"{context} {child.text(0).casefold()}"
            if child.childCount():
                matches = self.filter_branch(child, path, terms, status)
                if matches and (terms or status):
                    child.setExpanded(True)
            else:
                matches = int(
                    (not status or child.text(1) == status)
                    and all(term in path for term in terms)
                )
            child.setHidden(not matches)
            count += matches
        return count
