"""Build optional inventory artwork for maps whose terrain comes from the player's world.

These packs contain only icon metadata and PNGs. Nothing from a world or save is read.
The keys are the unlocalized names the providers use for discoveries.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import sys

import UnityPy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from icons import trim_icon, write_icon_index  # noqa: E402


VALHEIM = {
    "Copper": "copperore",
    "Tin": "TinOre",
    "Silver": "silverore",
    "Obsidian": "obsidian",
    "Flametal": "flametalore",
    "Muddy Scrap Pile": "ironscrap",
    "Bog Iron": "ironore",
    "Surtling Core": "surtling_core",
    "Black Core": "BlackCore",
    "Molten Core": "MoltenCore",
    "Sulfur": "Sulfur",
    "Lingonberries": "lingonberry",
    "Jotun Puffs": "mushroomjotunpuffs",
    "Magecap": "mushroommagecap",
    "Fiddlehead": "fiddlehead",
    "Smoke Puff": "mushroomsmokepuff",
    "Raspberries": "raspberry",
    "Blueberries": "blueberries",
    "Cloudberries": "cloudberry",
    "Mushrooms": "mushroom",
    "Yellow Mushrooms": "mushroomyellow",
    "Blue Mushrooms": "mushroomblue",
    "Thistle": "thistle",
    "Dandelion": "dandelion",
    "Flax": "flax",
    "Barley": "barley",
    "Dragon Egg": "dragonegg",
    "Tar Pit": "tar",
    "Portal": "portal_wood",
    "Stone Portal": "portal_stone",
    "Cart": "cart",
    "Raft": "raft",
    "Karve": "karve",
    "Longship": "longship",
    "Drakkar": "longship_ashlands",
}

STRANDED_DEEP = {
    "Crate": "CONTAINER-WOOD",
    "Tyres": "SCRAP_BUOYANT-TYRES",
    "Barrels": "SCRAP_BUOYANT-BARREL",
    "Buoy balls": "SCRAP_BUOYANT-BUOYBALLS",
    "Driftwood": "CRAFTING_STICK-DRIFTWOOD",
    "Cloth": "CRAFTING_CLOTH",
    "Scrap planks": "SCRAP-PLANK",
    "Corrugated scrap": "SCRAP-CORRUGATED",
    "Potato": "FOOD_POTATO",
    "Yucca": "FOOD_FRUIT-YUCCA",
    "Kura fruit": "FOOD_FRUIT-KURA",
    "Quwawa": "FOOD_FRUIT-QUWAWA",
    "Pipi": "MEDICAL_PIPI",
    "Wavulavula": "MEDICAL_WAVULAVULA",
    "Aloe vera": "MEDICAL_ALOE",
    "Ajuga": "MEDICAL_AJUGA",
    "Clay": "CRAFTING_CLAY",
    "Stone": "CRAFTING_ROCK",
    "Gyrocopter": "Gyrocopter",
    "Bed": "CRAFTING_BED",
    "Water still": "CRAFTING_WATER_STILL",
    "Fuel still": "CRAFTING_FUEL_STILL",
    "Smoker": "CRAFTING_SMOKER",
}


def valheim_atlases(folder: Path) -> list[Path]:
    """Resolve the icon atlas from the current install, not a build-specific bundle id."""
    base = folder / "valheim_Data" / "StreamingAssets" / "SoftRef"
    text = (base / "manifest_extended").read_text(encoding="utf-8-sig")
    names = re.findall(r"^  bundle: ([0-9a-f]+)\n  path in bundle: Assets/GameElements/Items/_icons/", text, re.M)
    if not names:
        raise ValueError("Valheim's inventory icon bundle is missing")
    return [base / "Bundles" / name for name in sorted(set(names))]


def extract(game: str, install: Path, out: Path) -> None:
    if game == "valheim":
        sprites, sources = VALHEIM, valheim_atlases(install)
    else:
        sprites, sources = STRANDED_DEEP, [install / "Stranded_Deep_Data" / "resources.assets"]
    wanted = set(sprites.values())
    images = {}
    for path in sources:
        env = UnityPy.load(str(path))
        for obj in env.objects:
            if obj.type.name != "Sprite" or (name := obj.peek_name()) not in wanted:
                continue
            image = obj.read().image.convert("RGBA")
            if image.getchannel("A").getbbox() is None:
                continue
            # Some menu and in-world sprites share a name at different sizes.
            if name not in images or image.width > images[name].width:
                images[name] = image
    if missing := wanted - images.keys():
        raise ValueError(f"Missing {game} inventory sprites: {sorted(missing)}")
    folder = out / "icons" / "game"
    folder.mkdir(parents=True, exist_ok=True)
    kinds = {}
    for label, name in sprites.items():
        icon = "item-" + name
        trim_icon(images[name]).save(folder / (icon + ".png"))
        kinds[label] = "game:" + icon
    write_icon_index(str(folder))
    (out / "icons" / "kinds.json").write_text(json.dumps(kinds, indent=2, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
    print(f"{game}: {len(kinds)} inventory pictures")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("id", choices=["valheim", "stranded-deep"])
    parser.add_argument("--game", type=Path, required=True, help="game install directory")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    extract(args.id, args.game, args.out)
