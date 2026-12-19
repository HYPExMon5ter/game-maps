"""Publish only the inventory art actually referenced by a map pack."""
from __future__ import annotations

import json
import os
import re
import shutil


def copy_item_icons(pins: list[dict], source: str, output: str, brushes: set[str] | None = None, items: set[str] | None = None) -> None:
    """`items`: inventory icons the pins don't use themselves but name, such as what a chest holds."""
    icons = {p["icon"].removeprefix("game:item-") for p in pins if p.get("icon", "").startswith("game:item-")} | (items or set())
    files = {f"item-{icon}": icon for icon in icons}
    files.update({name: name for name in brushes or ()})
    if not files:
        return
    folder = os.path.join(output, "icons", "game")
    os.makedirs(folder, exist_ok=True)
    for filename, icon in sorted(files.items()):
        if not re.fullmatch(r"[A-Za-z0-9_-]+", icon):
            raise ValueError(f"invalid item icon: {icon}")
        shutil.copyfile(os.path.join(source, icon + ".png"), os.path.join(folder, filename + ".png"))
    # Include non-inventory icons (e.g. Subnautica's beacons) in the custom pin picker.
    names = sorted(name[:-4] for name in os.listdir(folder) if name.endswith(".png"))
    with open(os.path.join(folder, "index.json"), "w", encoding="utf-8") as f:
        json.dump(names, f)
