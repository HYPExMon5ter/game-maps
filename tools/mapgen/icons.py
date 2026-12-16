"""Game icon export helpers shared by the map generators."""
from __future__ import annotations

import json
import os

from PIL import Image

CREATURE_SIZE = 128


def trim_icon(img: Image.Image, margin: float = 0.06) -> Image.Image:
    """Crops an icon to its visible glyph and centers it on a square canvas, so every
    icon fills pin badges the same way (inventory icons carry wide, uneven padding)."""
    img = img.convert("RGBA")
    bbox = img.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    if not bbox:
        return img
    glyph = img.crop(bbox)
    side = round(max(glyph.size) * (1 + 2 * margin))
    out = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    out.paste(glyph, ((side - glyph.width) // 2, (side - glyph.height) // 2))
    return out


def write_icon_index(icons_dir: str) -> None:
    """Lists every exported icon (`icons/game/index.json`), for the custom pin icon picker."""
    names = sorted(n[:-4] for n in os.listdir(icons_dir) if n.endswith(".png"))
    with open(os.path.join(icons_dir, "index.json"), "w") as f:
        json.dump(names, f)


def write_creature_icons(out_dir: str, pictures: dict[str, Image.Image], creatures: dict[str, str]) -> int:
    """Saves `pictures` of a game's creatures as `creature-<name>`, and `icons/creatures.json`:
    which of them shows each creature the agent reports, by its `species` or else its name.
    Pins use them too. Call before `write_icon_index`. Returns how many creatures have one."""
    icons_dir = os.path.join(out_dir, "icons", "game")
    os.makedirs(icons_dir, exist_ok=True)
    if missing := set(creatures.values()) - pictures.keys():
        raise ValueError(f"no picture of {sorted(missing)}")
    for name, picture in sorted(pictures.items()):
        icon = trim_icon(picture)
        icon.thumbnail((CREATURE_SIZE, CREATURE_SIZE), Image.LANCZOS)
        icon.save(os.path.join(icons_dir, f"creature-{name}.png"))
    with open(os.path.join(out_dir, "icons", "creatures.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump({creature: f"game:creature-{name}" for creature, name in sorted(creatures.items())}, f, indent=2, ensure_ascii=False)
        f.write("\n")
    return len(creatures)
