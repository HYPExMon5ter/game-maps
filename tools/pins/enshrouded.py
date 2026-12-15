"""Build Enshrouded pin data from the game's archive.

Source: `world.json` from `tools/mapgen/enshrouded-extract`, which lists the game's map
marker types, the templates that carry a map marker (with their labels in English), the
items pickups give, and where the world scene places every template. Everything here is
placed in the world from the start, so no in-game export is needed.

- Map markers become pins by their marker type's icon (`MARKER_CATEGORIES`), named by
  their label. The game's own map shows these.
- An Ancient Spire has two markers: one shown before it's climbed, and its fast travel
  point on top. They become one pin, at the fast travel point.
- Collectibles (pickups of the game's collections) and chests come from the templates
  placed in the world, named by the item or the chest's kind.
- Anything inside the Hollow Halls (big dungeons the game keeps in an area of their own,
  outside the map) is left out.
- A chest or collectible well under the ground (the extract's `map/base_height.bin`, the
  world's height at 8 m) is on the underground layer: it's in a cave, dungeon or vault
  below the surface. Map markers stay on the surface, where the game's own map shows them.

Usage:
    python -I tools/pins/enshrouded.py --out games/enshrouded <extract out dir>/world.json

Standard library only. Re-run after a game update; nothing is hand-placed.
"""
from __future__ import annotations

import argparse
import array
import hashlib
import json
import os
import re
import sys

# 32.32 fixed point, as the scene's bounds store positions.
FIXED = 2.0**32
WORLD = 10240.0
HEIGHT_STEP = 1 / 16
# Metres under the ground that count as underground: more than a building's cellar.
UNDERGROUND = 8.0
# Locked and fast travel markers of one spire stand this close (metres, across the ground).
SPIRE_RADIUS = 80.0

# Marker icon -> category. The game's icon names; a marker type without one isn't shown
# on the game's map either.
MARKER_CATEGORIES = {
    "mapmarker_village": "location",
    "mapmarker_survivorcamp": "camp",
    "mapmarker_farm": "farm",
    "mapmarker_special_enemy_camp": "enemy-camp",
    "mapmarker_balefire": "balefire",
    "mapmarker_mine": "mine",
    "mapmarker_cave": "cave",
    "mapmarker_dungeon": "dungeon",
    "mapmarker_challenge_chamber": "vault",
    "mapmarker_bigDungeon": "hollow-halls",
    "mapmarker_tomb": "tomb",
    "mapmarker_fognest": "shroud-lair",
    "mapmarker_well_plant": "shroud-root",
    "mapmarker_nighttemple": "night-sanctum",
    "mapmarker_tower": "spire",
    "mapmarker_tower_locked": "spire",
    "mapmarker_fastTravel": "fast-travel",
    "mapmarker_flame_essence": "flame-shrine",
    "mapmarker_obelisk": "obelisk",
    "mapmarker_shroudforge": "gem-forge",
    "mapmarker_investigation": "search-area",
}

# Names for markers without a label, by category.
UNNAMED = {
    "location": "Ruin",
    "camp": "Camp",
    "farm": "Farm",
    "enemy-camp": "Enemy Camp",
    "balefire": "Balefire Garrison",
    "mine": "Mine",
    "cave": "Cave",
    "dungeon": "Dungeon",
    "vault": "Ancient Vault",
    "hollow-halls": "Hollow Halls",
    "tomb": "Hidden Tomb",
    "shroud-lair": "Shroud Lair",
    "shroud-root": "Elixir Well",
    "night-sanctum": "Night Sanctum",
    "spire": "Ancient Spire",
    "fast-travel": "Fast Travel Point",
    "flame-shrine": "Flame Shrine",
    "obelisk": "Ancient Obelisk",
    "gem-forge": "Gem Forge",
    "search-area": "Search Area",
}

# Chests worth pins, by template name.
CHESTS = [
    (re.compile(r"^LootChest_Random_(gold|Gold_Locked|gold_fog|gold_Sarcophagus)", re.I), "gold-chest", "Golden Chest"),
    (re.compile(r"^LootChest_Random_(silver|Silver_Locked|silver_fog|silver_Sarcophagus)", re.I), "silver-chest", "Silver Chest"),
]
COLLECTIBLE = re.compile(r"^LootPickup_Collections_")

MARKUP = re.compile(r"</?[a-z]+>")


def clean(text: str | None) -> str | None:
    """A label as the game shows it: without its markup."""
    if not text:
        return None
    return MARKUP.sub("", text).strip() or None


def pin_id(category: str, key: str, position: list[float]) -> str:
    digest = hashlib.sha1(f"{key}|{position[0]:.1f}|{position[2]:.1f}".encode()).hexdigest()[:10]
    return f"{category}-{digest}"


def pin(category: str, name: str, key: str, position: list[float]) -> dict:
    return {
        "id": pin_id(category, key, position),
        "category": category,
        "name": name,
        "position": {"x": round(position[0], 2), "y": round(position[1], 2), "z": round(position[2], 2)},
    }


class Ground:
    """The world's height on its 8 m grid (row 0 at the north edge, as the game's map
    textures have it)."""

    def __init__(self, raw: bytes):
        self.heights = array.array("H")
        self.heights.frombytes(raw)
        if sys.byteorder == "big":
            self.heights.byteswap()
        self.side = int(len(self.heights) ** 0.5)
        if self.side * self.side != len(self.heights):
            raise ValueError("the height grid isn't square")

    def at(self, x: float, z: float) -> float:
        cell = WORLD / self.side
        col = min(max(int(x // cell), 0), self.side - 1)
        row = min(max(int((WORLD - z) // cell), 0), self.side - 1)
        return self.heights[row * self.side + col] * HEIGHT_STEP

    def lowest(self, x: float, z: float) -> float:
        """The lowest ground around (x, z): of the four cells nearest it and each one's
        neighbours, as the app's `groundHeight` reads `ground.bin`. On a slope or at a
        cliff's foot, a place is underground only when it's under all of that."""
        cell = WORLD / self.side
        x0 = int((x / cell - 0.5) // 1)
        # Rows of this grid count from the north; the app's from the south.
        y0 = int((z / cell - 0.5) // 1)
        cells = []
        for dx in range(-1, 3):
            for dy in range(-1, 3):
                col = min(max(x0 + dx, 0), self.side - 1)
                row = min(max(self.side - 1 - (y0 + dy), 0), self.side - 1)
                cells.append(self.heights[row * self.side + col])
        return min(cells) * HEIGHT_STEP


def with_layer(pins: list[dict], ground: Ground | None) -> list[dict]:
    if ground is None:
        return pins
    for p in pins:
        at = p["position"]
        if at["y"] < ground.lowest(at["x"], at["z"]) - UNDERGROUND:
            p["layer"] = "caves"
    return pins


def hidden_areas(world: dict) -> list[tuple[list[float], list[float]]]:
    """The boxes of the areas off the map (the Hollow Halls), in metres."""
    areas = []
    for area in (world.get("bounds") or {}).get("playableAreas", []):
        if "BigDungeon" not in area.get("flags", []):
            continue
        lo, hi = area["areaMin"], area["areaMax"]
        areas.append(([lo[a] / FIXED for a in "xyz"], [hi[a] / FIXED for a in "xyz"]))
    return areas


def inside(areas, p: list[float]) -> bool:
    return any(all(lo[i] <= p[i] <= hi[i] for i in range(3)) for lo, hi in areas)


# Markers on a fast travel point's platform, where the player stands: their height is real.
STANDING_MARKERS = {"spire", "fast-travel"}


def marker_pin(category: str, name: str, key: str, position: list[float], standing: bool = True) -> dict:
    """A pin at a map marker. A marker's height is where its icon floats, not the ground, so
    the pin has none to teleport to (`snapToGround`): the app uses the pack's ground. Fast
    travel platforms are where the player stands (`standing`, for their categories)."""
    p = pin(category, name, key, position)
    return p if standing and category in STANDING_MARKERS else {**p, "snapToGround": True}


def marker_pins(world: dict, areas) -> list[dict]:
    icons = {t["id"]: (t.get("icons") or {}).get("icon") for t in world["markerTypes"]}
    pins = []
    spires_locked = []
    for guid, marker in sorted(world["markerTemplates"].items()):
        icon = icons.get(marker.get("markerType"))
        category = MARKER_CATEGORIES.get(icon or "")
        if not category or marker.get("inBigDungeon"):
            continue
        name = clean(marker.get("label")) or UNNAMED.get(category)
        for p in world["placements"].get(guid, []):
            if inside(areas, p):
                continue
            if icon == "mapmarker_tower_locked":
                spires_locked.append((name, p))
                continue
            pins.append(marker_pin(category, name or UNNAMED[category], guid, p))
    # A climbed spire's marker is its fast travel point; the one before covers the same spire.
    spires = [p for p in pins if p["category"] == "spire"]
    for name, p in spires_locked:
        near = [s for s in spires if ((s["position"]["x"] - p[0]) ** 2 + (s["position"]["z"] - p[2]) ** 2) ** 0.5 <= SPIRE_RADIUS]
        if not near:
            # Shown before it's climbed: at the spire's foot, not on its platform.
            pins.append(marker_pin("spire", name or "Ancient Spire", "spire-locked", p, standing=False))
    return pins


def placed_pins(world: dict, areas) -> list[dict]:
    names = world["templateNames"]
    pickups = world.get("pickups", {})
    pins = []
    for guid, positions in sorted(world["placements"].items()):
        template = names.get(guid, "")
        found = None
        if COLLECTIBLE.match(template) and pickups.get(guid):
            found = ("collectible", clean(pickups[guid]))
        else:
            for pattern, category, name in CHESTS:
                if pattern.match(template):
                    found = (category, name)
                    break
        if not found:
            continue
        for p in positions:
            if not inside(areas, p):
                entry = pin(found[0], found[1], guid, p)
                icon = world.get("pickupIcons", {}).get(guid)
                if found[0] == "collectible" and isinstance(icon, str) and re.fullmatch(r"item-[A-Za-z0-9_-]+", icon):
                    entry["icon"] = "game:" + icon
                pins.append(entry)
    return pins


def build(world: dict, ground: Ground | None = None) -> list[dict]:
    areas = hidden_areas(world)
    pins = marker_pins(world, areas) + with_layer(placed_pins(world, areas), ground)
    # One pin per spot and kind (a template can be placed twice on top of itself).
    unique = {p["id"]: p for p in pins}
    return sorted(unique.values(), key=lambda p: (p["category"], p["name"], p["id"]))


# The agent's table of fast travel destinations by marker type id: it fast travels to
# these, and the archive is what says which types they are.
AGENT_DESTINATIONS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "crates", "agent", "src", "provider", "enshrouded", "markers.rs")


def agent_destination_types(source: str) -> set[int]:
    """The marker type ids in the agent's `TYPES` table."""
    table = re.search(r"const TYPES: \[\(u32, &str\); \d+\] = \[(.*?)\];", source, re.S)
    if not table:
        raise SystemExit("markers.rs has no TYPES table")
    return {int(n) for n in re.findall(r"\((\d+),", table.group(1))}


def check_destinations(world: dict, source: str) -> None:
    """Stops when the archive's fast travel marker types aren't the agent's: after a game
    patch, `TYPES` in markers.rs needs the same change."""
    archive = {t["id"] for t in world["markerTypes"] if t.get("isFastTravelDestination")}
    agent = agent_destination_types(source)
    if archive != agent:
        raise SystemExit(f"fast travel marker types changed: the archive has {sorted(archive)}, the agent's markers.rs {sorted(agent)}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="games/enshrouded")
    ap.add_argument("world", help="world.json from enshrouded-extract")
    args = ap.parse_args()
    with open(args.world, encoding="utf8") as f:
        world = json.load(f)
    with open(AGENT_DESTINATIONS, encoding="utf8") as f:
        check_destinations(world, f.read())
    with open(os.path.join(os.path.dirname(args.world), "map", "base_height.bin"), "rb") as f:
        ground = Ground(f.read())
    pins = build(world, ground)
    for p in pins:
        category = p["category"]
        if category in {"gold-chest", "silver-chest"} or (category == "shroud-root" and p["name"] == "Shroud Root"):
            icon = "item-" + category
            if os.path.isfile(os.path.join(args.out, "icons", "game", icon + ".png")):
                p["icon"] = "game:" + icon
    with open(os.path.join(args.out, "pins.json"), "w", encoding="utf8") as f:
        json.dump({"version": 1, "gameBuild": world.get("gameVersion", "").split("|")[0], "pins": pins}, f, indent=1, ensure_ascii=False)
    counts: dict[str, int] = {}
    for p in pins:
        counts[p["category"]] = counts.get(p["category"], 0) + 1
    print(f"{len(pins)} pins: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    print(f"{sum(1 for p in pins if p.get('layer') == 'caves')} underground")


if __name__ == "__main__":
    main()
