"""Build The Long Dark's pins from the world export.

Everything is placed in Survival's scenes, so the export comes straight from the game's
files (`tools/mapgen/tld.py --export-world`). Each scene has coordinates of its own; the
atlas (`games/the-long-dark/atlas.json`, written by `tools/mapgen/tld.py`) says where each
went on the map, and every pin goes there. Pins inside a building, cave or mine are on its
floor plan, in its area.

Usage:
    python -I tools/pins/tld.py --out games/the-long-dark world.json

Ids are the category, the scene, the name and the position in the scene to the metre, so
they stay the same when the layout moves. Several of the game's random variants of a place
put the same thing in the same spot: those are one pin. A door's or exit's `link` is the
pin where it comes out (the door back, inside the building or in the next region).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "mapgen"))
from tld_island import inside, nearest_inside  # noqa: E402


def to_atlas(scene: dict, x: float, z: float) -> tuple[float, float]:
    """A scene's (x, z) on the atlas: turned counter-clockwise by its `rotation` (seen from
    above, x east, z north), then moved by its `offset`. As `tools/mapgen/tld_island.py` and
    the agent's `MapFrame` have it."""
    t = math.radians(scene.get("rotation", 0.0))
    c, s = math.cos(t), math.sin(t)
    return x * c - z * s + scene["offset"][0], x * s + z * c + scene["offset"][1]


# Caves, mines and tunnels (as `tools/mapgen/tld.py` draws them).
UNDERGROUND = re.compile(r"Cave|Mine|Tunnel")
PREPPER = "PrepperCache"
# Metres from where a door lets the player out to the door back, at most, for a link.
LINK_REACH = 40.0
# Metres from a door within which the game's own map label of it is left out.
LABEL_REACH = 30.0
# A pin past the edge of its region's part of the island is moved onto it (a cave mouth,
# firewood beside it), unless it's further than this (metres) and in another region's part:
# there the two regions' ground overlaps, as Crash Mountain's does Ash Canyon's, and the pin
# stays where it is, where the live position shows the player standing on it, rather than on
# whatever edge of its own part is nearest, hundreds of metres off.
EDGE_REACH = 50.0
# Doors on something that isn't a building, by the prefab in their path: what they're the door
# of, the game's name for it. The Fulmar's storage door at Desolation Point leads to Cauldron
# Island's lighthouse.
DOOR_OF = {"OBJ_Fulmar_Boat_Prefab": "GAMEPLAY_FulmarBoatIcon"}
# That a gear spawn is only where loot can be is the gear category's `note` in game.json: said
# on each of thousands of pins, it slowed the app's search and made every one of them match
# "loot" or "empty".

# The game's map labels (`MapDetail.m_IconType`): 0 landmark, 1 small icon, 2 place name,
# 3 something to harvest or search (a plant, body, container: pinned from the thing itself),
# 4 what a note points to.
LANDMARK_TYPES = {0, 2}
SMALL_ICON = 1
# Small icons pinned from the thing itself, or as a door.
COVERED_SPRITES = {"icoMap_rope", "icoMap_fishing", "icoMap_hatch", "icoMap_cabin", "icoMap_trailer", "icoMap_mine"}
VISTA_SPRITE = "ico_collections_polaroids"
CAVE_SPRITE = "icoMap_cave"

CRAFTING = {"workbench": "Workbench", "forge": "Forge", "ammo_workbench": "Ammunition Workbench", "milling": "Milling Machine"}
# Stove parts that are another station's: the forge's fuel door, the ammo workbench's forge.
NOT_FIRES = {"GAMEPLAY_ForgeFuelDoor", "GAMEPLAY_AmmoForge"}
CORPSES = {"GAMEPLAY_Corpse", "GAMEPLAY_FrozenCorpse"}
# Containers that can't be opened.
NOT_CONTAINERS = {"GAMEPLAY_InaccessibleGear"}
COLLECTIBLE_TYPES = {1: "Note", 3: "Postcard"}
CARCASS_ICONS = {"GAMEPLAY_DeerCarcass": "icoMap_deerCarcass", "GAMEPLAY_DoeCarcass": "icoMap_deerCarcass",
                 "GAMEPLAY_WolfCarcass": "icoMap_wolfCarcass", "GAMEPLAY_HareCarcass": "icoMap_rabbit",
                 "GAMEPLAY_BearCarcass": "icoMap_bearCarcass", "GAMEPLAY_MooseCarcass": "icoMap_mooseCarcass"}
# Wildlife spawn areas by the prefabs they spawn, then by `AiSubType`: (name, picture).
ANIMALS = [("Timberwolf", ("Timberwolves", "wolf")), ("Wolf", ("Wolves", "wolf")), ("Bear", ("Bears", "bear")),
           ("Moose", ("Moose", "moose")), ("Doe", ("Deer", "doe")), ("Stag", ("Deer", "deer")),
           ("Rabbit", ("Rabbits", "rabbit")), ("Cougar", ("Cougars", "cougar")), ("crow", ("Crows", "crow"))]
AI_SUBTYPES = {1: ("Wolves", "wolf"), 2: ("Bears", "bear"), 3: ("Deer", "deer"), 4: ("Rabbits", "rabbit"), 5: ("Moose", "moose"),
               6: ("Cougars", "cougar")}


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def words(name: str) -> str:
    """`GEAR_KeroseneLampB (2)` -> `Kerosene Lamp B`."""
    name = re.sub(r"(_\d+|\s*\(\d+\))+$", "", name).removeprefix("GEAR_").removeprefix("INTERACTIVE_").replace("_", " ")
    return re.sub(r"(?<=[a-z])(?=[A-Z])", " ", name).strip()


def gear_item(prefab: str) -> str:
    """As `tools/mapgen/tld.py` names a gear prefab's picture (`item-<this>`)."""
    return re.sub(r"(_\d+|\s*\(\d+\))+$", "", prefab).removeprefix("GEAR_")


class Pins:
    """The pins of every scene on the atlas, with what's needed to link doors."""

    def __init__(self, world: dict, atlas: dict, icons: set[str] | None = None):
        self.world, self.scenes, self.icons = world, atlas["scenes"], icons
        self.strings: dict[str, str] = world["strings"]
        self.pins: dict[str, dict] = {}
        # Door pins: id -> (scene, target, arrival, local x, z).
        self.doors: dict[str, tuple[str, str, str, float, float]] = {}
        # The game object each door pin is (`StorageDoor_A`).
        self.door_names: dict[str, str] = {}

    def in_another(self, scene: str, east: float, north: float) -> bool:
        """Whether a spot is in another region's part of the map than `scene`'s."""
        return any(inside(entry["outline"], east, north) for name, entry in self.scenes.items() if name != scene and entry.get("outline"))

    def text(self, key: str, fallback: str = "") -> str:
        return self.strings.get(key, fallback).replace("\u2019", "'").strip() or fallback

    def icon(self, name: str) -> str | None:
        """A picture of the game's, if the map pack has it."""
        return f"game:{name}" if self.icons is None or name in self.icons else None

    def add(self, scene: str, category: str, name: str, local: list[float], **extra) -> str:
        x, y, z = local
        pin_id = f"{category}:{scene}:{slug(name)}@{round(x)},{round(z)}"
        if pin_id in self.pins:
            return pin_id
        entry = self.scenes[scene]
        east, north = to_atlas(entry, x, z)
        # A few things are just past the edge of the scene's part of the map (a cave mouth,
        # firewood by it): they go on the edge, so they're in the scene there too.
        if entry.get("outline"):
            edge = nearest_inside(entry["outline"], east, north)
            if math.dist(edge, (east, north)) <= EDGE_REACH or not self.in_another(scene, east, north):
                east, north = edge
        else:
            low_east, low_north, high_east, high_north = entry["bounds"]
            east, north = min(max(east, low_east), high_east), min(max(north, low_north), high_north)
        # Up as high as the region is raised on the map (`tools/mapgen/tld_island.py`'s lifts).
        up = y + entry.get("lift", 0.0)
        pin = {"id": pin_id, "category": category, "name": name, "position": {"x": round(east, 2), "y": round(up, 2), "z": round(north, 2)},
               "layer": "surface"}
        pin.update({k: v for k, v in extra.items() if v})
        self.pins[pin_id] = pin
        return pin_id

    def build(self) -> list[dict]:
        for scene in self.scenes:
            if scene in self.world["scenes"]:
                self.scene(scene, self.world["scenes"][scene]["entries"])
        self.link()
        return sorted(self.pins.values(), key=lambda p: (p["category"], p["name"], p["id"]))

    # --- one scene ---

    def scene(self, scene: str, entries: list[dict]) -> None:
        inside = self.scenes[scene]["kind"] == "interior"
        doors = [e for e in entries if e["kind"] == "door" and e["props"]["target"] in self.scenes and e["props"]["target"] != scene]
        for e in doors:
            self.door(scene, e)
        door_spots = [e["position"] for e in doors]
        collected = {e["path"] for e in entries if e["kind"] == "collectible"}
        gear_names = {e["path"]: e["props"]["loc"] for e in entries if e["kind"] == "gear"}
        for e in entries:
            kind, props, at = e["kind"], e.get("props", {}), e["position"]
            if kind == "mapdetail":
                self.label(scene, e, door_spots)
            elif kind == "bed":
                if not e["name"].startswith("GEAR_"):  # a bedroll lying around is gear
                    self.add(scene, "bed", "Vehicle" if "Vehicle" in e["name"] else "Bed", at)
            elif kind in CRAFTING:
                self.add(scene, "crafting", CRAFTING[kind], at)
            elif kind == "stove":
                if props["loc"] not in NOT_FIRES:
                    self.add(scene, "fire", self.text(props["loc"], "Stove"), at)
            elif kind == "fishing":
                water = "salt water" if "salt" in e["name"] else "fresh water"
                self.add(scene, "fishing", f"{self.text('GAMEPLAY_IceFishingHole', 'Ice Fishing Hole')} ({water})", at)
            elif kind == "container":
                if props["loc"] in NOT_CONTAINERS:
                    continue
                if props["corpse"] or props["loc"] in CORPSES:
                    self.add(scene, "corpse", self.text(props["loc"], "Body"), at)
                else:
                    self.add(scene, "container", self.text(props["loc"], words(e["name"])), at)
            elif kind == "gear":
                if e["path"] not in collected:
                    item = gear_item(e["name"])
                    self.add(scene, "gear", self.text(props["loc"], words(e["name"])), at, icon=self.icon(f"item-{item}"))
            elif kind == "collectible":
                name = self.text(gear_names.get(e["path"], ""), COLLECTIBLE_TYPES.get(props["type"], "Collectible"))
                snippet = self.text(props["text"]).split("\n")[0][:140]
                self.add(scene, "collectible", name, at, description=snippet, icon=self.icon(f"item-{gear_item(e['name'])}"))
            elif kind == "cairn":
                self.add(scene, "cairn", self.text("GAMEPLAY_Cairn", "Cairn"), at, description=f"Journal entry {props['number']}" if props["number"] else None)
            elif kind == "plant":
                item = gear_item(props["gear"])
                self.add(scene, "plant", self.text(props["loc"], words(props["gear"])), at, icon=self.icon(f"item-{item}"))
            elif kind == "spawn" and not inside:
                self.wildlife(scene, e)
            elif kind == "den":
                self.add(scene, "den", "Bear Den", at)
            elif kind == "carcass":
                self.add(scene, "carcass", self.text(props["loc"], "Carcass"), at, icon=self.icon(CARCASS_ICONS.get(props["loc"], "")))

    def door(self, scene: str, e: dict) -> None:
        props = e["props"]
        target = props["target"]
        here, there = self.scenes[scene], self.scenes[target]
        # Out in a region (inside, the same door is an exit like the others).
        of = next((key for prefab, key in DOOR_OF.items() if prefab in e.get("path", "").split("/")), None) if here["kind"] == "region" else None
        if of:
            category, name = "exit", f"{self.text('GAMEPLAY_Door', 'Door')} ({self.text(of)})"
        elif target.startswith(PREPPER) and here["kind"] == "region":
            category, name = "prepper", "Prepper Cache Hatch"
        elif here["kind"] == "region" and there["kind"] == "interior" and not self.world["scenes"][target]["outdoors"]:
            category, name = ("cave" if UNDERGROUND.search(target) else "building"), there["name"]
        elif here["kind"] == "interior" and there["kind"] == "region":
            category, name = "exit", f"Exit to {there['name']}"
        else:
            category, name = "exit", f"To {there['name']}"
        pin_id = self.add(scene, category, name, e["position"])
        x, _, z = e["position"]
        self.doors[pin_id] = (scene, target, props["arrival"], x, z)
        self.door_names[pin_id] = e["name"]

    def label(self, scene: str, e: dict, door_spots: list[list[float]]) -> None:
        props, at = e["props"], e["position"]
        name = self.text(props["loc"])
        sprite = props["sprite"]
        near_door = any(math.dist((at[0], at[2]), (d[0], d[2])) < LABEL_REACH for d in door_spots)
        if props["icon"] in LANDMARK_TYPES:
            if name:
                self.add(scene, "landmark", name, at, icon=self.icon(sprite) if sprite.startswith("icoMap_") else None)
        elif props["icon"] == SMALL_ICON:
            if sprite == VISTA_SPRITE:
                self.add(scene, "vista", name or "Vista", at)
            elif sprite == "icoMap_rope":
                self.add(scene, "rope", "Rope Climb", at)
            elif sprite == CAVE_SPRITE:
                if not near_door:
                    self.add(scene, "cave", name or "Cave", at)
            elif sprite not in COVERED_SPRITES and not (near_door and props["loc"].startswith("SCENENAME_")):
                self.add(scene, "poi", name or words(sprite.removeprefix("icoMap_")).capitalize(), at, icon=self.icon(sprite))

    def wildlife(self, scene: str, e: dict) -> None:
        props = e["props"]
        found = next((v for key, v in ANIMALS if any(key in p for p in props["prefabs"])), None) or AI_SUBTYPES.get(props["animal"])
        if found is None:
            return
        name, picture = found
        across = round(props["radius"])
        details = [f"Spawn area, about {across} m across" if across else "Spawn area"]
        if props["chance"] < 100:
            details.append(f"{round(props['chance'])}% chance it's in use")
        self.add(scene, "wildlife", name, e["position"], icon=self.icon(f"creature-{picture}"), description=", ".join(details))

    # --- links ---

    def arrivals(self, scene: str, name: str) -> list[tuple[float, float]]:
        """Where a scene lets the player out by that name (an instanced scene may have several)."""
        return [(e["position"][0], e["position"][2]) for e in self.world["scenes"][scene]["entries"] if e["kind"] == "arrival" and e["name"] == name]

    def link(self) -> None:
        """Each door's link: the door back nearest where it lets the player out, or, when the
        game names an arrival the scene doesn't have (prepper caches, the Fulmar's storage
        door), the only door back or the one that's the same object (the boat's door, on the
        boat moored in the lighthouse's cave). An
        interior several regions lead into (a trailer, a prepper cache) is one scene whose
        way out the game sends to the region the player came from: its doors out count as
        the way back to each of them."""
        out_of: dict[str, list[str]] = {}
        back: dict[tuple[str, str], list[str]] = {}
        for pin_id, (scene, target, _, _, _) in self.doors.items():
            back.setdefault((scene, target), []).append(pin_id)
            out_of.setdefault(scene, []).append(pin_id)
        for pin_id, (scene, target, arrival, _, _) in self.doors.items():
            candidates = back.get((target, scene), [])
            if not candidates and self.scenes[target]["kind"] == "interior":
                candidates = out_of.get(target, [])
            spots = self.arrivals(target, arrival)
            if not spots:
                if len(candidates) > 1:
                    candidates = [c for c in candidates if self.door_names[c] == self.door_names[pin_id]]
                if len(candidates) == 1:
                    self.pins[pin_id]["link"] = candidates[0]
                continue
            near = [(min(math.dist(s, self.doors[c][3:]) for s in spots), c) for c in candidates]
            near = [n for n in near if n[0] <= LINK_REACH]
            if near:
                self.pins[pin_id]["link"] = min(near)[1]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", required=True, help="games/the-long-dark (atlas.json is read from there)")
    ap.add_argument("export", help="the world export (tools/mapgen/tld.py --export-world)")
    args = ap.parse_args()
    with open(args.export, encoding="utf-8") as f:
        world = json.load(f)
    with open(os.path.join(args.out, "atlas.json"), encoding="utf-8") as f:
        atlas = json.load(f)
    missing = sorted(set(atlas["scenes"]) - set(world["scenes"]))
    if missing:
        print(f"warning: scenes on the atlas but not in the export: {', '.join(missing)}", file=sys.stderr)
    icons = None
    index = os.path.join(args.out, "icons", "game", "index.json")
    if os.path.exists(index):
        with open(index, encoding="utf-8") as f:
            icons = set(json.load(f))
    else:
        print("warning: no icons/game/index.json (run tools/mapgen/tld.py): pins name pictures that may not be there", file=sys.stderr)
    result = Pins(world, atlas, icons).build()
    with open(os.path.join(args.out, "pins.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump({"version": 1, "pins": result}, f, indent=1, ensure_ascii=False)
        f.write("\n")
    counts: dict[str, int] = {}
    for p in result:
        counts[p["category"]] = counts.get(p["category"], 0) + 1
    print(f"wrote {len(result)} pins: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
