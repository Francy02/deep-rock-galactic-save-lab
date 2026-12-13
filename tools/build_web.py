"""Build the static browser editor using the desktop editor's game data."""

import argparse
import json
from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src/main/python"))

from core.save_fields import DWARF_GUIDS  # noqa: E402
from definitions import (  # noqa: E402
    PROMO_RANKS, RESOURCE_GUIDS, SEASON_NAMES, XP_PER_SEASON_LEVEL, XP_TABLE,
    XP_PER_WEAPON_LEVEL,
)


def build(output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    for path in (ROOT / "web").iterdir():
        if path.is_file():
            shutil.copyfile(path, output / path.name)
    shutil.copyfile(ROOT / "game_data.json", output / "game_data.json")
    shutil.copyfile(ROOT / "LICENSE", output / "LICENSE")
    (output / "save-format.json").write_text(json.dumps({
        "dwarves": DWARF_GUIDS,
        "resources": {resource.name: guid for resource, guid in RESOURCE_GUIDS.items()},
        "seasons": SEASON_NAMES,
        "seasonXpPerLevel": XP_PER_SEASON_LEVEL,
        "xpTable": XP_TABLE,
        "promotionRanks": PROMO_RANKS,
        "weaponXpPerLevel": XP_PER_WEAPON_LEVEL,
    }, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "dist/web")
    build(parser.parse_args().out)
