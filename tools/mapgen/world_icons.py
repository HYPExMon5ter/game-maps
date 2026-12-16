"""Build optional artwork for maps whose terrain comes from the player's world: inventory
pictures of what's found there, and pictures of its creatures.

These packs contain only icon metadata and PNGs. Nothing from a world or save is read.
The keys are the unlocalized names the providers use for discoveries and creatures.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import sys

import UnityPy
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from icons import trim_icon, write_creature_icons, write_icon_index  # noqa: E402
from portraits import WHOLE, View, portrait  # noqa: E402
from unity_world import Assets, Hierarchy  # noqa: E402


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

# The trophy that shows a creature, by its name's key in the game's translations. The young
# and the variants without a trophy of their own have the one they look like.
VALHEIM_CREATURES = {
    "Abomination": ["enemy_abomination"],
    "Asksvin": ["enemy_asksvin", "enemy_asksvin_hatchling"],
    "Barka": ["enemy_barka"],
    "Bjorn": ["enemy_bjorn"],
    "BjornUndead": ["enemy_unbjorn"],
    "Blob": ["enemy_blob", "enemy_blobelite"],
    "Blob_Frost": ["enemy_blobfrost"],
    "Blob_Lava": ["enemy_bloblava"],
    "Blob_Morkhalla": ["enemy_blobmork", "enemy_blobmorkmini", "enemy_bigblob"],
    "Boar": ["enemy_boar", "enemy_boarpiggy"],
    "BonemawSerpent": ["enemy_bonemawserpent"],
    "Bonemass": ["enemy_bonemass", "enemy_aspect_bonemass"],
    "CharredArcher": ["enemy_charred_archer"],
    "CharredMage": ["enemy_charred_mage"],
    "CharredMelee": ["enemy_charred", "enemy_charred_grunt", "enemy_charred_melee", "enemy_charred_twitcher", "enemy_charred_twitcher_summoned"],
    "Cultist": ["enemy_fenringcultist"],
    "CultistHildir": ["enemy_fenringcultist_hildir"],
    "DeathSquito": ["enemy_deathsquito"],
    "Deer": ["enemy_deer"],
    "DragonQueen": ["enemy_dragon", "enemy_aspect_dragon"],
    "Draugr": ["enemy_draugr"],
    "DraugrElite": ["enemy_draugrelite"],
    "Dvergr": ["enemy_dvergr", "enemy_dvergr_deepnorth", "enemy_dvergr_mage", "enemy_dvergrs"],
    "Eikthyr": ["enemy_eikthyr", "enemy_aspect_eikthyr"],
    "Elaking": ["enemy_elaking"],
    "Fader": ["enemy_fader", "enemy_aspect_fader"],
    "FallenValkyrie": ["enemy_fallenvalkyrie"],
    "Fenring": ["enemy_fenring"],
    "ForestTroll": ["enemy_troll", "enemy_summonedtroll"],
    "FrostTroll": ["enemy_trollfrost"],
    "Ghost": ["enemy_ghost"],
    "Gjall": ["enemy_gjall"],
    "Goblin": ["enemy_goblin", "enemy_goblin_deepnorth", "enemy_gemgoblin"],
    "GoblinBrute": ["enemy_goblinbrute"],
    "GoblinBruteBro": ["enemy_goblinbrute_hildir", "enemy_goblinbrute_hildircombined"],
    "GoblinKing": ["enemy_goblinking", "enemy_aspect_goblinking"],
    "GoblinShaman": ["enemy_goblinshaman"],
    "GoblinShamanBro": ["enemy_goblin_hildir"],
    "Greydwarf": ["enemy_greydwarf", "enemy_greyling"],
    "GreydwarfBrute": ["enemy_greydwarfbrute"],
    "GreydwarfShaman": ["enemy_greydwarfshaman"],
    "Growth": ["enemy_blobtar"],
    "Hare": ["enemy_hare"],
    "Hatchling": ["enemy_drake"],
    "JotunWarrior": ["enemy_jotun_warrior"],
    "JotunWitch": ["enemy_jotun_witch"],
    "Leech": ["enemy_leech"],
    "Lox": ["enemy_lox", "enemy_loxcalf"],
    "Mole": ["enemy_elakingmole"],
    "Moose": ["enemy_moose", "enemy_moosecalf"],
    "Morgen": ["enemy_morgen"],
    "Neck": ["enemy_neck"],
    "SGolem": ["enemy_stonegolem"],
    "Seal": ["enemy_seal", "enemy_seal_baby"],
    "Seeker": ["enemy_seeker", "enemy_babyseeker"],
    "SeekerBrute": ["enemy_seekerbrute"],
    "SeekerQueen": ["enemy_seekerqueen", "enemy_aspect_seekerqueen"],
    "Serpent": ["enemy_serpent"],
    "Skeleton": ["enemy_skeleton", "enemy_skeleton_summoned"],
    "SkeletonHildir": ["enemy_skeletonfire"],
    "SkeletonPoison": ["enemy_skeletonpoison"],
    "Surtling": ["enemy_surtling"],
    "TheElder": ["enemy_gdking", "enemy_aspect_gdking"],
    "Tick": ["enemy_tick"],
    "Ulv": ["enemy_ulv"],
    "Volture": ["enemy_volture"],
    "Wolf": ["enemy_wolf", "enemy_wolfcub"],
    "Wraith": ["enemy_wraith"],
    "Writhan": ["enemy_writhan"],
}
# Pins that are a creature: what it's a pin of, and its picture.
VALHEIM_LAIRS = {
    "Eikthyr": "Eikthyr",
    "The Elder": "TheElder",
    "Bonemass": "Bonemass",
    "Moder": "DragonQueen",
    "Yagluth": "GoblinKing",
    "The Queen": "SeekerQueen",
    "Fader": "Fader",
}

# The bosses have trophies of their own. The other animals have no picture in the game: they're
# drawn from its models.
STRANDED_DEEP_TROPHIES = {"The Great Abaia": "EEL", "Megalodon": "MEGALODON", "Lusca the Great": "SQUID"}
STRANDED_DEEP_ANIMALS = {
    "Tiger shark": "SHARK - TIGER",
    "Goblin shark": "SHARK - GOBLIN",
    "Hammerhead shark": "SHARK - HAMMERHEAD",
    "Great white shark": "SHARK - GREAT WHITE",
    "Whale shark": "SHARK - WHALE",
    "Whale": "WHALE",
    "Marlin": "MARLIN",
    "Giant crab": "GIANT_CRAB",
    "Crab": "CRAB",
    "Boar": "BOAR",
    "Wild hog": "HOG",
    "Snake": "SNAKE",
}
STRANDED_DEEP_VIEWS = {"Snake": View(yaw=55.0, pitch=35.0, front=0.3)}
STRANDED_DEEP_LAIRS = {name: name for name in (*STRANDED_DEEP_TROPHIES, "Giant crab", "Boar", "Wild hog", "Snake")}


def valheim_atlases(folder: Path) -> list[Path]:
    """Resolve the icon atlas from the current install, not a build-specific bundle id."""
    base = folder / "valheim_Data" / "StreamingAssets" / "SoftRef"
    text = (base / "manifest_extended").read_text(encoding="utf-8-sig")
    names = re.findall(r"^  bundle: ([0-9a-f]+)\n  path in bundle: Assets/GameElements/Items/_icons/", text, re.M)
    if not names:
        raise ValueError("Valheim's inventory icon bundle is missing")
    return [base / "Bundles" / name for name in sorted(set(names))]


def read_sprites(sources: list[Path], wanted: set[str]) -> dict[str, Image.Image]:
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
        raise ValueError(f"Missing sprites: {sorted(missing)}")
    return images


def stranded_deep_portraits(data: Path) -> dict[str, Image.Image]:
    assets = Assets()
    assets.load(*(str(path) for path in sorted(data.glob("*.assets"))))
    prefabs = Hierarchy(assets, "resources.assets")
    by_name = {prefabs.nodes[tid].name: tid for tid in prefabs.roots()}
    return {name: portrait(assets, prefabs, by_name[prefab], STRANDED_DEEP_VIEWS.get(name, WHOLE)) for name, prefab in STRANDED_DEEP_ANIMALS.items()}


def icon_name(creature: str) -> str:
    return creature.replace(" ", "-")


def extract(game: str, install: Path, out: Path) -> None:
    """`items` and `lairs`: the picture of each pin by its name. `creatures`: the picture of
    each creature the agent reports."""
    if game == "valheim":
        items, lairs = VALHEIM, VALHEIM_LAIRS
        creatures = {key: name for name, keys in VALHEIM_CREATURES.items() for key in keys}
        trophies = {name: f"Trophy{name}" for name in VALHEIM_CREATURES}
        images = read_sprites(valheim_atlases(install), {*items.values(), *trophies.values()})
        pictures = {name: images[sprite] for name, sprite in trophies.items()}
    else:
        items = STRANDED_DEEP
        lairs = {label: icon_name(name) for label, name in STRANDED_DEEP_LAIRS.items()}
        creatures = {name: icon_name(name) for name in (*STRANDED_DEEP_TROPHIES, *STRANDED_DEEP_ANIMALS)}
        data = install / "Stranded_Deep_Data"
        trophies = {name: f"TROPHY-{sprite}" for name, sprite in STRANDED_DEEP_TROPHIES.items()}
        images = read_sprites([data / "resources.assets"], {*items.values(), *trophies.values()})
        pictures = {icon_name(name): image for name, image in ({name: images[sprite] for name, sprite in trophies.items()} | stranded_deep_portraits(data)).items()}
    folder = out / "icons" / "game"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    kinds = {label: f"game:creature-{name}" for label, name in lairs.items()}
    for label, name in items.items():
        icon = "item-" + name
        trim_icon(images[name]).save(folder / (icon + ".png"))
        kinds[label] = "game:" + icon
    print(f"{game}: {len(kinds)} pictures of places and items, {write_creature_icons(str(out), pictures, creatures)} of creatures")
    write_icon_index(str(folder))
    (out / "icons" / "kinds.json").write_text(json.dumps(kinds, indent=2, sort_keys=True) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("id", choices=["valheim", "stranded-deep"])
    parser.add_argument("--game", type=Path, required=True, help="game install directory")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    extract(args.id, args.game, args.out)
