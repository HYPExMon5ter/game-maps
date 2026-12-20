"""Each game's marker set: its own icon for every pin category, and its markers for the player
and for friends, in the game's style. Writes `icons/game/marker-<slot>.png` and
`icons/markers.json` into a map pack (see docs/research/marker-spec.md).

Run it after the step that exports the pack's other icons: most of the game's map and HUD
icons are already in `icons/game` by then. What isn't is read from the installed game.

Where the game has no fitting icon, one is made: `games/<id>/markers/<slot>.svg` is a white
silhouette drawn in the game's manner, finished here the way the game finishes its own (its
outline, shading, texture). A `<slot>.png` there is finished art, used as it is: that's how
another artist's set replaces the game's, with no change here.

    markers.py <game> --game <install> --out <pack folder> [--icons <folder>]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from icons import write_icon_index  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
# A side of each marker picture, and the share of it left clear around the icon. The app draws
# them at most about 70 px a side on a 2x screen, in the middle of a frame.
SIZE = 128
PAD = 0.06
# Where an SVG silhouette is rasterized, as large as its finished picture.
SVG_TOOL = ROOT / "apps" / "overlay" / "scripts" / "svg-to-png.ts"
SLOT = re.compile(r"^[a-z0-9-]+$")


@dataclass(frozen=True)
class Icon:
    """One of the game's pictures, `name` as it's exported, and how it becomes a marker:
    `asis` keeps its colours; the rest make a white silhouette the game's finish is put on:
    `white` from its shape, `light` from its bright parts (a light symbol on a plate), `dark`
    from its dark parts inside a light plate (a dark symbol on a tile). `turn`: degrees
    anticlockwise that make an arrow point up, as people's markers that turn are drawn."""
    name: str
    how: str = "asis"
    turn: int = 0


# A slot the game has no icon for: drawn in `games/<id>/markers/<slot>.svg`.
MADE = "made"


@dataclass
class Game:
    # The game's pictures that aren't in the pack's icons yet, by name, from its install.
    read: Callable[[Path, set[str]], dict[str, Image.Image]]
    # How a white silhouette is made to look like the game's own icons.
    finish: Callable[[np.ndarray], Image.Image]
    categories: dict[str, Icon | str]
    player: Icon | str | None = None
    friend: Icon | str | None = None
    # People's markers that point the way their person looks (an arrow), drawn pointing up: the
    # app turns them. The player's looks (`player-<id>`) go with `player`.
    pointing: tuple[str, ...] = ("player",)


# --- reading the games' pictures -------------------------------------------------------------


def unity_sprites(files: list[Path], wanted: set[str], kinds: tuple[str, ...] = ("Sprite",)) -> dict[str, Image.Image]:
    """The largest Sprite (or Texture2D) of each wanted name in Unity asset files."""
    import UnityPy

    found: dict[str, Image.Image] = {}
    for path in files:
        if not wanted - found.keys():
            break
        env = UnityPy.load(str(path))
        for obj in env.objects:
            if obj.type.name not in kinds or (name := obj.peek_name()) not in wanted:
                continue
            image = obj.read().image.convert("RGBA")
            if image.getchannel("A").getbbox() is None:
                continue
            if name not in found or image.width > found[name].width:
                found[name] = image
    return found


def soft_ref_bundles(install: Path, folder: str) -> list[Path]:
    """Valheim's bundles holding assets under `folder`, by its manifest (bundle ids change)."""
    base = install / "valheim_Data" / "StreamingAssets" / "SoftRef"
    text = (base / "manifest_extended").read_text(encoding="utf-8-sig")
    names = re.findall(rf"^  bundle: ([0-9a-f]+)\n  path in bundle: {re.escape(folder)}", text, re.M)
    return [base / "Bundles" / name for name in sorted(set(names))]


def read_valheim(install: Path, wanted: set[str]) -> dict[str, Image.Image]:
    files = soft_ref_bundles(install, "Assets/UI/map/") + soft_ref_bundles(install, "Assets/GameElements/Items/_icons/")
    return unity_sprites(files, wanted)


def read_stranded_deep(install: Path, wanted: set[str]) -> dict[str, Image.Image]:
    data = install / "Stranded_Deep_Data"
    return unity_sprites([data / "resources.assets", *sorted(data.glob("sharedassets*.assets"))], wanted)


def read_sunkenland(install: Path, wanted: set[str]) -> dict[str, Image.Image]:
    data = install / "Sunkenland_Data"
    return unity_sprites([*sorted(data.glob("sharedassets*.assets")), data / "resources.assets"], wanted)


def read_sotf(install: Path, wanted: set[str]) -> dict[str, Image.Image]:
    data = install / "SonsOfTheForest_Data"
    bundles = data / "StreamingAssets" / "aa" / "StandaloneWindows64"
    files = sorted(p for p in bundles.iterdir() if p.name.startswith(("uishared_assets_all_", "items_assets_gpstrackeritem_", "items_assets_gpslocatoritem_")))
    return unity_sprites([*files, data / "resources.assets"], wanted, ("Texture2D",))


def read_tld(install: Path, wanted: set[str]) -> dict[str, Image.Image]:
    import tld

    return {name: image for name, image in tld.sprites(str(install)).items() if name in wanted}


def read_nothing(install: Path, wanted: set[str]) -> dict[str, Image.Image]:
    """Games whose map step exports every icon the set uses (the Unreal games, Enshrouded)."""
    return {}


# --- turning them into markers ---------------------------------------------------------------


def rgba(image: Image.Image) -> np.ndarray:
    return np.asarray(image.convert("RGBA"), dtype=np.float32) / 255.0


def luminance(a: np.ndarray) -> np.ndarray:
    return a[..., 0] * 0.2126 + a[..., 1] * 0.7152 + a[..., 2] * 0.0722


def silhouette(image: Image.Image, how: str) -> np.ndarray:
    """The white symbol in a picture, as alpha 0..1 (see `Icon`)."""
    a = rgba(image)
    alpha, lum = a[..., 3], luminance(a)
    if how == "white":
        return alpha
    if how == "light":
        # Above a mid-tone plate too (Enshrouded's orange ones are about 0.5).
        return alpha * np.clip((lum - 0.6) / 0.2, 0, 1)
    if how == "dark":
        # The plate: its light part with what's drawn on it, less its rim.
        plate = ndimage.binary_fill_holes((alpha > 0.5) & (lum > 0.55))
        plate = ndimage.binary_erosion(plate, iterations=max(1, round(min(alpha.shape) * 0.03)))
        return np.where(plate, alpha * np.clip((0.55 - lum) / 0.35, 0, 1), 0)
    raise ValueError(f"unknown way to read an icon: {how}")


def is_symbol(image: Image.Image) -> bool:
    """A white (or light grey) symbol, which the app darkens on a light frame, rather than art in
    colours of its own, which it shows on a light plate as it does items."""
    a = rgba(image)
    seen = a[..., 3] > 0.5
    if not seen.any():
        return True
    rgb = a[..., :3][seen]
    saturation = rgb.max(axis=1) - rgb.min(axis=1)
    return float(np.percentile(saturation, 90)) < 0.15 and float(np.median(luminance(rgb))) > 0.55


def fit(image: Image.Image) -> Image.Image:
    """`image` cropped to what's in it, as large as fits a SIZE square less PAD, centred."""
    image = image.convert("RGBA")
    box = image.getchannel("A").point(lambda v: 255 if v > 6 else 0).getbbox()
    if box:
        image = image.crop(box)
    room = round(SIZE * (1 - 2 * PAD))
    scale = room / max(image.size)
    size = (max(1, round(image.width * scale)), max(1, round(image.height * scale)))
    image = image.resize(size, Image.LANCZOS)
    out = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    out.alpha_composite(image, ((SIZE - size[0]) // 2, (SIZE - size[1]) // 2))
    return out


def fitted_mask(mask: np.ndarray) -> np.ndarray:
    """A silhouette (alpha 0..1, any size) cropped and fitted like `fit`: what finishes work on."""
    m = Image.fromarray(np.clip(mask * 255 + 0.5, 0, 255).astype(np.uint8), "L")
    return rgba(fit(Image.merge("RGBA", (Image.new("L", m.size, 255),) * 3 + (m,))))[..., 3]


def compose(fill: np.ndarray, alpha: np.ndarray, under: list[tuple[tuple[float, float, float], np.ndarray]] = ()) -> Image.Image:
    """`fill` (RGB) with `alpha`, over layers of a colour with their own alpha (outlines, shadows)."""
    out = np.zeros(alpha.shape + (4,), dtype=np.float32)
    for colour, a in under:
        a = np.clip(a, 0, 1)
        top = a + out[..., 3] * (1 - a)
        for c in range(3):
            out[..., c] = np.where(top > 0, (colour[c] * a + out[..., c] * out[..., 3] * (1 - a)) / np.maximum(top, 1e-6), 0)
        out[..., 3] = top
    a = np.clip(alpha, 0, 1)
    top = a + out[..., 3] * (1 - a)
    for c in range(3):
        out[..., c] = np.where(top > 0, (fill[..., c] * a + out[..., c] * out[..., 3] * (1 - a)) / np.maximum(top, 1e-6), 0)
    out[..., 3] = top
    return Image.fromarray(np.clip(out * 255 + 0.5, 0, 255).astype(np.uint8), "RGBA")


def grown(alpha: np.ndarray, px: float) -> np.ndarray:
    """`alpha` spread `px` pixels outward, keeping its soft edge."""
    return np.clip(ndimage.grey_dilation(alpha, footprint=disc(px)), 0, 1)


def disc(r: float) -> np.ndarray:
    n = int(np.ceil(r))
    y, x = np.mgrid[-n:n + 1, -n:n + 1]
    return x * x + y * y <= r * r + 0.5


def blurred(alpha: np.ndarray, px: float) -> np.ndarray:
    return ndimage.gaussian_filter(alpha, px)


def shifted(alpha: np.ndarray, dx: int, dy: int) -> np.ndarray:
    return ndimage.shift(alpha, (dy, dx), order=1, mode="constant")


def white(alpha: np.ndarray) -> np.ndarray:
    return np.ones(alpha.shape + (3,), dtype=np.float32)


def grain(shape: tuple[int, int], seed: int, scale: float) -> np.ndarray:
    """Even noise 0..1, the same for the same seed: a finish's texture stays as it was."""
    rng = np.random.default_rng(seed)
    return np.clip(ndimage.gaussian_filter(rng.random(shape, dtype=np.float32), scale) * 4 - 1.5, 0, 1)


def flat(alpha: np.ndarray) -> Image.Image:
    """White symbols as they are: Grounded 2's map flags (their symbol, white)."""
    return compose(white(alpha), alpha)


def chalk(alpha: np.ndarray) -> Image.Image:
    """The Long Dark: white, drawn in chalk, with a faint smudge around it."""
    rough = alpha * (1 - 0.35 * grain(alpha.shape, 7, 1.2))
    halo = blurred(grown(alpha, 3), 5) * 0.32
    return compose(white(alpha), rough, [((1, 1, 1), halo)])


def outlined(alpha: np.ndarray) -> Image.Image:
    """Sons of the Forest: white with a black edge, as its GPS map draws them."""
    return compose(white(alpha), alpha, [((0, 0, 0), grown(alpha, SIZE * 0.028))])


def shaded(alpha: np.ndarray) -> Image.Image:
    """Valheim: light grey shaded down to darker, in a soft dark edge."""
    h = alpha.shape[0]
    ramp = np.linspace(0.97, 0.66, h, dtype=np.float32)[:, None, None] * np.ones(alpha.shape + (3,), np.float32)
    # The edge of the symbol's face catches less light, as the game's do.
    inner = alpha - ndimage.grey_erosion(alpha, footprint=disc(SIZE * 0.02))
    ramp *= (1 - 0.28 * np.clip(inner, 0, 1))[..., None]
    edge = blurred(grown(alpha, SIZE * 0.03), SIZE * 0.012) * 0.9
    shadow = shifted(blurred(grown(alpha, SIZE * 0.03), SIZE * 0.03), 1, 3) * 0.55
    return compose(ramp, alpha, [((0, 0, 0), shadow), ((0.08, 0.07, 0.06), edge)])


def shadowed(alpha: np.ndarray) -> Image.Image:
    """Stranded Deep: flat white, with a soft shadow down and to the right."""
    shadow = shifted(blurred(alpha, SIZE * 0.025), round(SIZE * 0.025), round(SIZE * 0.025)) * 0.6
    return compose(white(alpha), alpha, [((0, 0, 0), shadow)])


def worn(alpha: np.ndarray) -> Image.Image:
    """Sunkenland: white, worn and scratched as its printed icons are."""
    # Light enough to stay a clean shape at the 22 px it's shown at.
    scratches = grain(alpha.shape, 11, 0.8) * 0.3 + grain(alpha.shape, 12, 2.5) * 0.15
    shade = 1 - 0.12 * grain(alpha.shape, 13, 4)
    return compose(white(alpha) * shade[..., None], alpha * (1 - np.clip(scratches, 0, 0.4)))


def ping(alpha: np.ndarray) -> Image.Image:
    """Subnautica 2: white, with a greyer line just inside its edge, as its HUD signals."""
    inner = alpha - ndimage.grey_erosion(alpha, footprint=disc(SIZE * 0.035))
    face = white(alpha)
    line = np.array([0.7, 0.74, 0.77], np.float32)
    fill = face * (1 - np.clip(inner, 0, 1))[..., None] + line * np.clip(inner, 0, 1)[..., None]
    return compose(fill, alpha)


def glow(alpha: np.ndarray) -> Image.Image:
    """Enshrouded: a white symbol in a faint glow, as on its map."""
    return compose(white(alpha), alpha, [((1, 1, 1), blurred(grown(alpha, 1.5), SIZE * 0.02) * 0.3)])


# --- the sets --------------------------------------------------------------------------------

GAMES: dict[str, Game] = {
    "valheim": Game(
        read=read_valheim,
        finish=shaded,
        categories={
            "boss": "mapicon_boss",
            "trader": "mapicon_trader",
            "dungeon": "mapicon_mysteriousplace2",
            "runestone": "mapicon_memorialplace",
            "camp": "mapicon_death",
            "tar": "tar",
            "dragon-egg": "dragonegg",
            "giant": MADE,
            "excavation": MADE,
            "ashlands-site": "mapicon_fire",
            "copper": "copperore",
            "tin": "TinOre",
            "silver": "silverore",
            "obsidian": "obsidian",
            "flametal": "flametalore",
            "scrap": "ironscrap",
            "cores": "surtling_core",
            "berries": "raspberry",
            "mushrooms": "mushroom",
            "herbs": "thistle",
            "crops": "barley",
            "portal": "mapicon_portal",
            "ship": "karve",
            "cart": "cart",
            "landmark": "mapicon_house",
        },
        # The game's own arrow is 21 px high: too small to draw larger.
        player=MADE,
        friend="mapicon_player_32",
    ),
    "stranded-deep": Game(
        read=read_stranded_deep,
        finish=shadowed,
        categories={
            "island": MADE,
            "boss": Icon("WorldMap_Icon_Mission", "white"),
            "carrier": Icon("WorldMap_Icon_Carrier", "white"),
            "wreck": MADE,
            "shelter": "Structures",
            "container": MADE,
            "salvage": MADE,
            "food": "Consumables",
            "medicine": MADE,
            "mining": MADE,
            "den": "Hunting",
            "boat": MADE,
            "build": "Tools",
        },
        player=Icon("Cartographer_North_Pointer", "white", turn=90),
        friend=MADE,
    ),
    "sunkenland": Game(
        read=read_sunkenland,
        finish=worn,
        categories={
            "location": "Island",
            "trader": "icon trade",
            "companion": MADE,
            "captive": "Cage",
            "research": "ICON RESEARCH",
            "fragment": "icon map",
            "airdrop": MADE,
            "supply": "Box-Outline-Icon",
            "valuable": "map icon military container",
            "ore": "icon chiop pickaxe",
            "fish": "icon fish",
            "forage": MADE,
            "container": MADE,
            "hazard": MADE,
        },
        player=Icon("arrow", "white"),
        friend=Icon("arrow", "white"),
        pointing=("player", "friend"),
    ),
    "sons-of-the-forest": Game(
        read=read_sotf,
        finish=outlined,
        categories={
            "cave": "Cave",
            "bunker": MADE,
            "weapon": "TacticalAxeIcon",
            "upgrade": "ScopeModIcon",
            "outfit": "ClothingIcon",
            "tool": "WrenchIcon",
            "key": "KeycardAIcon",
            "blueprint": "PaperIcon",
            "collectible": "BookIcon",
            "ammo": "AmmoIcon",
            "vehicle": "GolfCartIcon",
            "gps": "GPSTrackerIcon",
            "food": "CannedFoodIcon",
            "material": "DuctTapeIcon",
        },
        player="Arrow",
        friend="PlayerMarker",
    ),
    "enshrouded": Game(
        read=read_nothing,
        finish=glow,
        categories={
            "spire": Icon("mapmarker_tower", "light"),
            "fast-travel": Icon("mapmarker_fastTravel", "light"),
            "flame-shrine": Icon("mapmarker_flame_essence", "white"),
            "obelisk": Icon("mapmarker_obelisk", "light"),
            "gem-forge": Icon("mapmarker_shroudforge", "light"),
            "location": Icon("mapmarker_village", "white"),
            "camp": Icon("mapmarker_survivorcamp", "white"),
            "farm": Icon("mapmarker_farm", "white"),
            "mine": Icon("mapmarker_mine", "white"),
            "cave": Icon("mapmarker_cave", "white"),
            "enemy-camp": Icon("mapmarker_special_enemy_camp", "white"),
            "balefire": Icon("mapmarker_balefire", "light"),
            "shroud-root": Icon("mapmarker_well_plant", "light"),
            "shroud-lair": Icon("mapmarker_fognest", "white"),
            "dungeon": Icon("mapmarker_dungeon", "white"),
            "vault": Icon("mapmarker_challenge_chamber", "light"),
            "night-sanctum": Icon("mapmarker_nighttemple", "light"),
            "tomb": Icon("mapmarker_tomb", "white"),
            "hollow-halls": Icon("mapmarker_bigDungeon", "light"),
            "collectible": Icon("icon_loot", "white"),
            "gold-chest": Icon("icon_chest", "white"),
            "silver-chest": Icon("icon_chest", "white"),
            "search-area": Icon("mapmarker_investigation", "white"),
        },
        player=MADE,
        friend=MADE,
    ),
    "grounded-2": Game(
        read=read_nothing,
        finish=flat,
        categories={
            "landmark": Icon("T_UI_MapMarker_POI", "light"),
            "outpost": Icon("T_UI_Flag_Map_FieldStation", "dark"),
            "lab": Icon("T_UI_Flag_Map_Labs", "dark"),
            "mixr": Icon("T_UI_MapMarker_MIXR", "light"),
            "teleporter": MADE,
            "burgl": Icon("T_UI_Flag_burgl", "dark"),
            "analyzer": Icon("T_UI_Flag_Map_ScienceATM", "dark"),
            "comm-array": MADE,
            "disk": "T_UI_BChip_Generic",
            "note": MADE,
            "key": MADE,
            "recipe": MADE,
            "science": Icon("T_UI_Flag_Map_Science", "dark"),
            "paint": Icon("T_UI_MapMarker_SCAB", "light"),
            "orc": "T_UI_MapMarker_ORCFlag",
            "upgrade": Icon("T_UI_Flag_Map_Valuables", "dark"),
            "unique": Icon("T_UI_Flag_Map_Important", "dark"),
            "cache": Icon("T_UI_MapMarker_Backpack", "light"),
            "body": Icon("T_UI_Flag_Map_Death", "dark"),
            "resource": Icon("T_UI_Flag_Map_Resources", "dark"),
            "milk": "T_UI_MapMarker_MilkMolar",
            "dig": Icon("T_UI_Flag_Map_Pit", "dark"),
            "egg": MADE,
            "boss": Icon("T_UI_Flag_Map_Fight", "dark"),
        },
        # Players are their character's portrait (`playerIcons`), as on the game's own map.
    ),
    "subnautica-2": Game(
        read=read_nothing,
        finish=ping,
        categories={
            "lifepod": "DA_LifepodPing",
            "base": "DA_BasePing",
            "wreck": "DA_SignalPing_AlterraStructure",
            "bunker": MADE,
            "biolab": MADE,
            "tech-site": "DA_FindTechSitesPing",
            "tailings": Icon("DA_MiningSitePing", "light"),
            "anomaly": "DA_SignalPing_ExplorationArea_Large",
            "cave": MADE,
            "signal": "DA_SignalPing",
            "black-box": MADE,
            "log": MADE,
            "terminal": MADE,
            "glyph": "DA_SignalPing_AlienStructure_NoCompass",
            "scan": "DA_ScannerStationPing",
            "angel-comb": "DA_Signal_AngelComb_Ping",
            "blight": MADE,
            "fragment": MADE,
            "data-card": MADE,
            "upgrade": MADE,
            "biobed": MADE,
            "oxygen": MADE,
            "crate": MADE,
            "locker": MADE,
            "vent": "DA_ThermalPowerPing",
            "leviathan": "DA_LeviathanPing",
            "great-jaw": "DA_FaunaPing",
            "deposit": "DA_MineralPing",
            "node": MADE,
            "loose": MADE,
            "regrowing": "DA_FloraPing",
        },
        player=Icon("DA_PlayerPing", turn=180),
        friend="DA_EVASuitBeaconPing",
    ),
    "the-long-dark": Game(
        read=read_tld,
        finish=chalk,
        categories={
            "landmark": "icoMap_location",
            "building": "icoMap_cabin",
            "cave": "icoMap_cave",
            "exit": "icoMap_transitions",
            "prepper": "icoMap_hatch",
            "vista": "ico_collections_polaroids",
            "rope": "icoMap_rope",
            "poi": "icoMap_Generic",
            "bed": "ico_bedroll",
            "fire": "ico_Radial_campCraft",
            "crafting": "ico_crafting",
            "fishing": "icoMap_fishing",
            "collectible": "ico_log_Collectibles",
            "cairn": "ico_collections_cairns",
            "gear": "ico_inventory",
            "container": "icoMap_container",
            "corpse": "icoMap_corpse",
            "plant": "icoMap_rosehips",
            "wildlife": "icoMap_rabbit",
            # Bear dens keep the bear's own picture: the map has a cougar's den, not a bear's.
            "carcass": "icoMap_deerCarcass",
        },
        # The direction the player faces, as on the game's own map. One player only.
        player="ico_map_directional",
    ),
}


# --- writing the set -------------------------------------------------------------------------


def read_png(path: Path) -> Image.Image:
    """A picture read whole, its file closed again."""
    with Image.open(path) as image:
        return image.convert("RGBA")


def rasterize(svgs: dict[str, Path]) -> dict[str, np.ndarray]:
    """Silhouettes drawn from SVG, as alpha 0..1 at SIZE (fitted like every other icon)."""
    if not svgs:
        return {}
    with tempfile.TemporaryDirectory() as tmp:
        args = []
        for slot, svg in svgs.items():
            args += [str(svg), os.path.join(tmp, f"{slot}.png")]
        subprocess.run(["bun", str(SVG_TOOL), str(SIZE * 2), *args], check=True, cwd=ROOT / "apps" / "overlay")
        return {slot: fitted_mask(rgba(read_png(Path(tmp) / f"{slot}.png"))[..., 3]) for slot in svgs}


def own_art(game: str) -> dict[str, Path]:
    """`games/<id>/markers/`: made silhouettes (`.svg`) and finished art (`.png`), by slot."""
    folder = ROOT / "games" / game / "markers"
    art: dict[str, Path] = {}
    if folder.is_dir():
        for path in sorted(folder.iterdir()):
            if path.suffix in (".svg", ".png") and SLOT.match(path.stem):
                if path.stem in art:
                    raise ValueError(f"{folder}: {path.stem} is there twice; keep the .svg or the .png")
                art[path.stem] = path
    return art


def build(game_id: str, install: Path | None, out: Path, icons: Path) -> dict:
    game = GAMES[game_id]
    art = own_art(game_id)
    slots: dict[str, Icon | str | None] = {**game.categories, "player": game.player, "friend": game.friend}
    for variant in sorted(p.removeprefix("player-") for p in art if p.startswith("player-")):
        slots[f"player-{variant}"] = MADE
    # What's named but not there, from the game.
    names = {(s if isinstance(s, str) else s.name) for slot, s in slots.items() if s and s != MADE and slot not in art}
    pictures = {n: read_png(icons / f"{n}.png") for n in names if (icons / f"{n}.png").is_file()}
    if missing := names - pictures.keys():
        if install is None:
            raise SystemExit(f"{game_id}: {sorted(missing)} aren't in {icons}; give --game to read them from the game")
        pictures |= game.read(install, missing)
    if missing := names - pictures.keys():
        raise SystemExit(f"{game_id}: the game has no {sorted(missing)}")
    if made := [slot for slot, s in slots.items() if s == MADE and slot not in art]:
        raise SystemExit(f"{game_id}: no games/{game_id}/markers/<slot>.svg for {made}")

    masks = rasterize({slot: path for slot, path in art.items() if path.suffix == ".svg" and slot in slots})
    folder = out / "icons" / "game"
    folder.mkdir(parents=True, exist_ok=True)
    for old in [*folder.glob("marker-*.png"), *folder.glob("item-marker-*.png")]:
        old.unlink()
    written: dict[str, str] = {}
    for slot, source in slots.items():
        if source is None:
            continue
        if slot in masks:
            image = game.finish(masks[slot])
        elif slot in art:
            image = fit(read_png(art[slot]))
        else:
            icon = Icon(source) if isinstance(source, str) else source
            picture = pictures[icon.name].convert("RGBA")
            if icon.turn:
                picture = picture.rotate(icon.turn, resample=Image.BICUBIC, expand=True)
            # A symbol cut from its plate is fitted on its own, so it fills the frame's box.
            image = fit(picture) if icon.how == "asis" else game.finish(fitted_mask(silhouette(picture, icon.how)))
        # Symbols are `marker-`; art in its own colours is `item-marker-`, drawn as items are.
        symbol = slot in masks or is_symbol(image)
        name = f"marker-{slot}" if symbol else f"item-marker-{slot}"
        # A symbol is grey (the app colours it); art keeps 256 colours: a third to a half smaller.
        small = image.convert("LA") if symbol else image.quantize(256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
        small.save(folder / f"{name}.png", optimize=True)
        written[slot] = f"game:{name}"

    manifest: dict = {"categories": {c: written[c] for c in game.categories if c in written}}
    variants = [{"id": slot.removeprefix("player-"), "name": slot.removeprefix("player-").replace("-", " ").title(), "icon": ref}
                for slot, ref in written.items() if slot.startswith("player-")]
    if "player" in written:
        manifest["player"] = written["player"]
    if "friend" in written:
        manifest["friend"] = written["friend"]
    if variants:
        manifest["players"] = variants
    pointing = [ref for slot, ref in written.items()
                if slot in game.pointing or (slot.startswith("player-") and "player" in game.pointing)]
    if pointing:
        manifest["pointing"] = sorted(set(pointing))
    (out / "icons").mkdir(parents=True, exist_ok=True)
    with open(out / "icons" / "markers.json", "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    if (folder / "index.json").exists() or icons.resolve() == folder.resolve():
        write_icon_index(str(folder))
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("game", choices=sorted(GAMES))
    parser.add_argument("--game", dest="install", type=Path, help="the game's install folder, for icons the pack has no copy of")
    parser.add_argument("--out", type=Path, required=True, help="the map pack's folder")
    parser.add_argument("--icons", type=Path, help="where the pack's exported icons are (default: <out>/icons/game)")
    args = parser.parse_args()
    manifest = build(args.game, args.install, args.out, args.icons or args.out / "icons" / "game")
    print(f"{args.game}: {len(manifest['categories'])} category markers"
          + (", the player's" if "player" in manifest else "") + (", friends'" if "friend" in manifest else "")
          + (f", {len(manifest['players'])} looks" if "players" in manifest else ""))


if __name__ == "__main__":
    main()
