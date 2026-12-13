import pytest

from src.main.python.core.view import EditorUI
from src.main.python.core.controller import Controller
from src.main.python.core.state_manager import Stats

from PySide6.QtCore import QCoreApplication, Qt

QCoreApplication.setAttribute(Qt.ApplicationAttribute.AA_ShareOpenGLContexts, True)


def test_load_save(qtbot, save_data):
    stats = Stats()
    stats.parse_data(save_data)

    widget = EditorUI()
    controller = Controller(widget, stats)  # type: ignore[arg-type]
    controller.setup(save_data)

    # can add overclocks
    assert controller.widget.overclock_tree.topLevelItemCount() == 7
    assert controller.widget.add_cores_button.isEnabled()
    assert controller.widget.unforged_list.count() == 18

    # all textboxes are filled
    assert all(field.text() for field in controller.widget.resource_fields.values())
    assert controller.widget.season_xp.text()


def test_modify_overclocks(qtbot, save_data):
    stats = Stats()
    stats.parse_data(save_data)

    widget = EditorUI()
    controller = Controller(widget, stats)  # type: ignore[arg-type]
    controller.setup(save_data)

    assert controller.widget.unforged_list.count() == 18

    # modify overclocks
    controller.remove_all_ocs()
    assert controller.widget.unforged_list.count() == 0

    tree = controller.widget.overclock_tree
    # navigate down one branch of the tree until there is a selectable item
    parent = tree.topLevelItem(0)
    assert parent is not None, "Top level item should not be None"
    while parent and parent.childCount() > 0:
        parent = parent.child(0)
    # select the item
    tree.setCurrentItem(parent)

    controller.add_cores()
    assert controller.widget.unforged_list.count() == 1


def test_export_copy_with_season_and_inventory_edits(qtbot, save_data, tmp_path, monkeypatch):
    source = tmp_path / "source.sav"
    target = tmp_path / "export.sav"
    source.write_bytes(save_data)
    widget = EditorUI()
    controller = Controller(widget, Stats())
    controller.setup(save_data, source)
    monkeypatch.setattr(widget, "get_export_name", lambda _: str(target))
    monkeypatch.setattr(widget, "show_error", lambda title, details: pytest.fail(f"{title}: {details}"))
    widget.combo_oc_filter.setCurrentText("Unacquired")
    widget.oc_search.setText("Elemental Primer")
    assert widget.oc_results.text() == "1 matching schematic"
    item = widget.overclock_tree.findItems("Elemental Primer", Qt.MatchFlag.MatchRecursive)[0]
    widget.overclock_tree.setCurrentItem(item)
    controller.add_cores()
    assert item.text(2) in {core.guid for core in controller.state_manager.get_unforged_overclocks()}

    widget.scrip_text.setText("12")
    widget.credits_text.setText("70000")
    controller.save_copy()

    assert source.read_bytes() == save_data
    state = Stats()
    state.parse_data(target.read_bytes())
    assert state.credits == 70000
    assert state.season_data[5]["scrip"] == 12
    assert any(core.name == "Elemental Primer" for core in state.get_unforged_overclocks())


def test_cancelled_and_invalid_open_keep_the_current_save(qtbot, save_data, tmp_path, monkeypatch):
    source = tmp_path / "source.sav"
    invalid = tmp_path / "invalid.sav"
    invalid.write_bytes(b"not a save")
    widget = EditorUI()
    controller = Controller(widget, Stats())
    controller.setup(save_data, source)
    monkeypatch.setattr(widget, "get_file_name", lambda _: "")
    controller.open_file()
    assert controller.file_path == source

    errors = []
    monkeypatch.setattr(widget, "show_error", lambda title, message: errors.append(title))
    monkeypatch.setattr(widget, "get_file_name", lambda _: str(invalid))
    controller.open_file()
    assert errors == ["Could not open save"]
    assert controller.file_path == source
    assert controller.source_bytes == save_data
