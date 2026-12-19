"""Build Grounded 2 pin data.

Two sources, both from the user's own game:

- `data.json` from `tools/mapgen/grounded2-extract`: points of interest and landmark
  actors placed in the level, harvestable foliage, what fixed chests, bodies and buried
  things hold or may hold, names, and the game's own inventory icons, map symbols and
  creature cards.
- A world export from the overlay app (Settings -> Advanced -> Export world data) taken in
  a new game: Grounded 2 keeps every item, science pickup, cache and creature of the whole
  world as light "LOD actors" from the start, so one export lists them all.

Usage:
    python -I tools/pins/grounded2.py --out games/grounded-2 --data DATA.json EXPORT.json

Standard library only. Re-run both steps after a game update; nothing is hand-placed.
"""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import math
import os
import re
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from inventory import copy_item_icons  # noqa: E402

CM = 100.0
# Exports of the same object from different sessions differ by float noise only.
DUPLICATE_RADIUS = 0.5

POI_CATEGORIES = {
    "PointOfInterest.Wonder": "landmark",
    "PointOfInterest.FieldStation": "outpost",
    "PointOfInterest.Lab": "lab",
    "PointOfInterest.MIXR": "mixr",
}

# Points of interest the level puts inside what's there, and the height (meters) to stand at
# instead, found in the game. Most of them are under something by design (a table, a leaf,
# the house), so the ground above them is no better a place.
STANDING_HEIGHTS = {
    # 16 m into the mound; a teleport there falls through the world.
    "Snackbar Anthill": -11.3,
}

LANDMARKS = {
    "BP_Teleporter_C": ("teleporter", "Teleporter"),
    "BP_BurgleStation_C": ("burgl", "BURG.L Station"),
    "BP_ResourceAnalyzer_Augusta_C": ("analyzer", "Resource Analyzer"),
    "BP_CommArray_simple_C": ("comm-array", "Comm Array"),
}

LOD_KINDS = {
    "ScienceCollectableLODActor": ("science", "Raw Science"),
    "ColorCollectibleLODActor": ("paint", "Paint"),
}

# The map's legend entry with the symbol of each category.
LEGEND = {
    "disk": "ChipLocation",
    "milk": "CollectibleUpgrade",
    "paint": "CollectibleColor",
    "orc": "OrcReceiver",
}

# Every Milk Molar's lite data is (a kind of) this one.
MOLAR = "LD_Milk_Nugget"
# By kind of spawn: each player finds their own, the party shares one, or it's for buggies.
MOLARS = {"Personal": "Milk Molar", "Party": "Mega Milk Molar", "Buggies": "Moldy Milk Molar"}
# How far (meters) a molar may have moved from its spawn: they fall to the ground.
MOLAR_REACH = 5.0

# Lite data (what a LOD actor stands for) worth a pin of its own.
LITE_KINDS = {
    "LD_World_BASE_Buried_Item": ("dig", "Buried Item"),
    "LD_BASE_OminentDeadBody": ("body", "Ominent Scientist"),
    "LD_LootBag": ("cache", "Loot Bag"),
}

# What's sure to be in a container, by how its spawn template's name starts: the container's
# own category and name (None: it isn't worth a pin by itself), and where that puts an item.
# The first that fits counts, and what's in none of them is found some other way.
CONTAINERS = [
    (r"(Dead|Ominent)[Bb]ody_", ("body", "Ominent Scientist"), "On a dead Ominent scientist"),
    (r"Ominent_Chest_", ("cache", "Ominent Chest"), "Inside an Ominent chest"),
    (r"World_Buried_.*Chest_", ("dig", "Buried Chest"), "Inside a buried chest"),
    (r"Gum_Node_", None, "Inside a chunk of gum"),
]
# The finds in them that get a pin of their own. Upgrade materials are in many.
TREASURE = {"disk", "note", "key", "recipe", "orc", "unique", "egg"}
# How far (meters) a body in the export may be from the spot it was placed at.
BODY_REACH = 5.0
# What the export calls a container it only knows the outside of: a container's own pin takes
# its place.
STAND_INS = {("cache", "Loot Bag"), ("dig", "Buried Item")}
# How far (meters) a buried thing in the export may be from the spawn point it came from.
BURIED_REACH = 1.0
# A line of a pin's description that lists items, as the app reads it (`i18n/pins.ts`).
ITEM_LIST = re.compile(r"^(Drops |Contains: |Also there: |Teaches: |May hold: )(.+)$")


def to_agent(x: float, y: float, z: float) -> dict:
    """Unreal centimeters (X forward, Y right, Z up) as the agent reports positions."""
    return {"x": round(y / CM, 2), "y": round(z / CM, 2), "z": round(x / CM, 2)}


def pin_id(category: str, name: str, pos: dict) -> str:
    key = f"{category}|{name}|{round(pos['x'])}|{round(pos['y'])}|{round(pos['z'])}"
    return f"{category}-{hashlib.sha1(key.encode()).hexdigest()[:10]}"


def item_category(row: str, item: dict | None) -> str | None:
    """The pin category for a world item, or None for everyday resources."""
    if row.startswith("TechChip_"):
        return "disk"
    if row.startswith("Recipe"):
        return "recipe"
    if row.startswith("Key") and item and item.get("type") == "EItemType::PartyKeyItem":
        return "key"
    if row.startswith("Upgrade"):
        return "upgrade"
    if row == "ORCChip":
        return "orc"
    if row.startswith("Taming_Egg"):
        return "egg"
    # Trinkets are accessories, and the badges of Ominent's departments.
    if "Unique" in row or "Unqiue" in row or row.startswith(("Accessory", "Ominent")):
        return "unique"
    if item and item.get("type") == "EItemType::PartyKeyItem":
        return "note" if item.get("keyItem") in ("KeyItem.Ominent", "KeyItem.Stranger") else "key"
    return None


def egg_name(row: str) -> str:
    """`Taming_EggBlackAnt` -> `Black Ant Egg`, for eggs without a name of their own."""
    words = re.sub(r"(?<!^)(?=[A-Z])", " ", row.removeprefix("Taming_Egg")).strip()
    return f"{words} Egg" if words else "Egg"


def drop_names(rows: list[str], items: dict) -> list[str]:
    names = []
    for row in rows:
        name = (items.get(row) or {}).get("name")
        if name and name not in names:
            names.append(name)
    return names


def resource_name(rows: list[str], items: dict) -> str | None:
    """A harvest node's name: what it mainly gives (its first drop)."""
    names = drop_names(rows, items)
    return names[0] if names else None


class Pins:
    def __init__(self) -> None:
        self.pins: list[dict] = []
        self.ids: set[str] = set()
        # Spatial grid by (category, name, cell_x, cell_z) for O(1) duplicate checks.
        self.grid: dict[tuple[str, str, int, int], list[dict]] = {}

    def add(self, category: str, name: str, pos: dict, known_as: str | None = None, known_at: dict | None = None, **extra) -> None:
        """`known_as` and `known_at`: the name and position the pin's id was made from before
        it had these."""
        gx = int(pos["x"] // DUPLICATE_RADIUS)
        gz = int(pos["z"] // DUPLICATE_RADIUS)
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                for q in self.grid.get((category, name, gx + dx, gz + dz), ()):
                    if abs(q["x"] - pos["x"]) + abs(q["y"] - pos["y"]) + abs(q["z"] - pos["z"]) < DUPLICATE_RADIUS:
                        return
        self.grid.setdefault((category, name, gx, gz), []).append(pos)
        # Ids are by the meter, duplicates by the half meter: two of a kind within a meter
        # of each other are two pins, and each needs an id of its own (found state and
        # selection go by it). The first keeps the plain id, so marks made on it stand.
        base = pin_id(category, known_as or name, known_at or pos)
        unique, n = base, 2
        while unique in self.ids:
            unique = f"{base}#{n}"
            n += 1
        self.ids.add(unique)
        self.pins.append({"id": unique, "category": category, "name": name, "position": pos, **extra})

    def remove(self, pin: dict) -> None:
        self.pins.remove(pin)
        self.ids.discard(pin["id"])
        pos = pin["position"]
        self.grid[(pin["category"], pin["name"], int(pos["x"] // DUPLICATE_RADIUS), int(pos["z"] // DUPLICATE_RADIUS))].remove(pos)


def item_icon(data: dict, row: str) -> dict:
    icon = data.get("icons", {}).get(row)
    return {"icon": f"game:item-{icon}"} if icon else {}


def add_node(pins: Pins, data: dict, rows: list[str], pos: dict) -> None:
    items = data["items"]
    drops = drop_names(rows, items)
    if not drops:
        return
    row = next(row for row in rows if items.get(row, {}).get("name") == drops[0])
    pins.add("resource", drops[0], pos, description="Drops " + ", ".join(drops),
             resourceRow=row, **item_icon(data, row))


def item_symbol(data: dict, row: str) -> dict:
    """An item's symbol on the game's own map, if it has one: each optical disk does."""
    symbol = data.get("itemSymbols", {}).get(row)
    return {"icon": f"game:{symbol}"} if symbol else item_icon(data, row)


def add_item(pins: Pins, data: dict, row: str, pos: dict, *where: str) -> None:
    """A pin for an item worth one. `where`: lines that say what it's in."""
    item = data["items"].get(row)
    category = item_category(row, item)
    if not category:
        return
    name = (item or {}).get("name") or (egg_name(row) if category == "egg" else row)
    # The Taz.T arm and trinkets are unique items of their own, not Stranger gear.
    lines = ["Masked Stranger gear", *where] if row.endswith("Unique") else where
    extra = {"description": "\n".join(lines)} if lines else {}
    # The map has a symbol for receivers, which the category shows.
    pins.add(category, name, pos, **extra, **({} if category == "orc" else item_symbol(data, row)))


def contents(loot: dict[str, int], items: dict, label: str) -> list[str]:
    """`Contains: Mint Glob ×2, Torch`, or nothing. With `May hold: `, the counts are the most
    there can be."""
    named = [(name, count) for row, count in loot.items() if (name := (items.get(row) or {}).get("name"))]
    if not named:
        return []
    return [label + ", ".join(f"{name} ×{count}" if count > 1 else name for name, count in named)]


def held(container: dict, items: dict) -> list[str]:
    """What a container holds, and what it may hold besides."""
    return contents(container["loot"], items, "Contains: ") + contents(container.get("chance", {}), items, "May hold: ")


def add_containers(pins: Pins, data: dict) -> None:
    """What the fixed chests, bodies and buried chests hold: on their own pins, and as pins
    for the finds worth one. Runs after the export, which has the bodies' pins and the stand-ins
    for the chests."""
    items = data["items"]
    bodies = [pin for pin in pins.pins if pin["category"] == "body"]
    stand_ins = [pin for pin in pins.pins if (pin["category"], pin["name"]) in STAND_INS]
    for container in data.get("containers", []):
        kind = next((kind for kind in CONTAINERS if re.match(kind[0], container["template"])), None)
        if not kind:
            continue
        _, own, where = kind
        loot = container["loot"]
        pos = to_agent(container["x"], container["y"], container["z"])
        inside = held(container, items)
        if own and own[0] == "body":
            body = min(bodies, key=lambda pin: distance(pin["position"], pos), default=None)
            if not body or distance(body["position"], pos) > BODY_REACH:
                raise ValueError(f"no body in the export for {container['template']}")
            body["description"] = "\n".join(inside)
            pos = body["position"]
        elif own:
            for pin in [pin for pin in stand_ins if pin["category"] == own[0] and distance(pin["position"], pos) <= BODY_REACH]:
                pins.remove(pin)
                stand_ins.remove(pin)
            pins.add(*own, pos, description="\n".join(inside))
        for row in loot:
            if item_category(row, items.get(row)) in TREASURE:
                others = {other: count for other, count in loot.items() if other != row}
                add_item(pins, data, row, pos, where, *contents(others, items, "Also there: "))


def add_buried(pins: Pins, data: dict) -> None:
    """What the buried things the export has hold or may hold, by the spawn point each came
    from: the level spreads each kind over many more points than it fills."""
    items = data["items"]
    spots = [(kind, to_agent(*xyz)) for kind in data.get("buried", {}).values() for xyz in kind["points"]]
    for pin in pins.pins:
        if (pin["category"], pin["name"]) != ("dig", "Buried Item") or not spots:
            continue
        kind, at = min(spots, key=lambda spot: distance(spot[1], pin["position"]))
        if distance(at, pin["position"]) <= BURIED_REACH and (lines := held(kind, items)):
            pin["description"] = "\n".join(lines)


def distance(a: dict, b: dict) -> float:
    return math.dist((a["x"], a["y"], a["z"]), (b["x"], b["y"], b["z"]))


def add_placements(pins: Pins, data: dict) -> None:
    """Supplement the live export. A rock and the shard it drops are different pins."""
    for row, positions in data.get("resources", {}).items():
        if row not in data["items"]:
            raise ValueError(f"resource {row} has no item name")
        for xyz in positions:
            add_node(pins, data, [row], to_agent(*xyz))


def add_level(pins: Pins, data: dict) -> None:
    for poi in data["pois"]:
        category = POI_CATEGORIES.get(poi.get("category"))
        if category and poi.get("name"):
            art = data.get("places", {}).get(poi.get("reward"))
            extra = {"photo": art["photo"], "icon": "game:" + art["icon"]} if art else {}
            placed = to_agent(poi["x"], poi["y"], poi["z"])
            height = STANDING_HEIGHTS.get(poi["name"])
            pos = placed if height is None else {**placed, "y": height}
            pins.add(category, poi["name"], pos, known_at=placed, **extra)
    for actor in data["landmarks"]:
        if actor["cls"] in LANDMARKS:
            category, name = LANDMARKS[actor["cls"]]
            pins.add(category, name, to_agent(actor["x"], actor["y"], actor["z"]))


def molar_kind(spawns: list[tuple[str, dict]], pos: dict) -> str:
    """Which kind of Milk Molar is at `pos`: that of the spawn it came from."""
    kind, at = min(spawns, key=lambda s: distance(s[1], pos), default=("Personal", pos))
    return kind if distance(at, pos) <= MOLAR_REACH else "Personal"


def add_export(pins: Pins, data: dict, entries: list[dict]) -> None:
    spawns = [(kind, to_agent(*xyz)) for kind, places in data.get("molars", {}).items() for xyz in places]
    characters = data["characters"]
    creatures: dict[tuple[str, str], list[dict]] = {}
    for e in entries:
        props = e.get("props", {})
        lod = props.get("lod")
        pos = e["position"]
        if lod in LOD_KINDS:
            category, name = LOD_KINDS[lod]
            pins.add(category, name, pos)
        elif props.get("lite", "").startswith(MOLAR):
            kind = molar_kind(spawns, pos)
            icon = data.get("molarIcons", {}).get(kind)
            pins.add("milk", MOLARS[kind], pos, known_as="Milk Nugget", **({"icon": f"game:{icon}"} if icon else {}))
        elif props.get("lite") in LITE_KINDS:
            category, name = LITE_KINDS[props["lite"]]
            pins.add(category, name, pos)
        elif lod == "HarvestNodeLODActor" and props.get("drops"):
            add_node(pins, data, props["drops"].split(","), pos)
        elif "item" in props:
            add_item(pins, data, props["item"], pos)
        elif lod == "CreatureLODActor" and props.get("name_id"):
            name = characters.get(props["name_id"])
            if name:
                creatures.setdefault((name.strip(), props["name_id"]), []).append(pos)
    # Bosses and named creatures: the ones there's only one of, other than the elite
    # (O.R.C.) versions of common bugs.
    cards = data.get("creatureIcons", {})
    for (name, name_id), places in creatures.items():
        if len(places) == 1 and not name.startswith("O.R.C."):
            pins.add("boss", name, places[0], **({"icon": f"game:{cards[name_id]}"} if name_id in cards else {}))


def pin_pack(pins: list[dict], data: dict) -> dict:
    """Old packs without artwork still use the built-in category symbols."""
    pack = {"version": 1, "pins": pins}
    if art := data.get("markerArt"):
        pack["markerArt"] = art
        portraits = [brush for brush in art["flags"].get("PlayerWaypoint", []) if brush]
        if portraits:
            pack["playerIcons"] = {brush.rpartition("_")[2]: f"game:{brush}" for brush in portraits}
    symbols: dict[str, Counter] = {}
    for pin in pins:
        if pin.get("photo") and pin.get("icon"):
            symbols.setdefault(pin["category"], Counter())[pin["icon"]] += 1
    icons = {key: options.most_common(1)[0][0] for key, options in symbols.items()}
    legend = data.get("legend", {})
    icons.update({key: f"game:{legend[entry]}" for key, entry in LEGEND.items() if entry in legend})
    if icons:
        pack["categoryIcons"] = dict(sorted(icons.items()))
    return pack


def listed_icons(pins: list[dict], data: dict) -> dict[str, str]:
    """The inventory icon of each item the pins' descriptions list, by its name."""
    by_name: dict[str, str] = {}
    for row, item in data["items"].items():
        if (name := (item or {}).get("name")) and (icon := data.get("icons", {}).get(row)):
            by_name.setdefault(name, icon)
    listed = {re.sub(r" ×\d+$", "", item) for pin in pins for line in pin.get("description", "").split("\n")
              if (found := ITEM_LIST.match(line)) for item in found.group(2).split(", ")}
    return {name: by_name[name] for name in sorted(listed) if name in by_name}


def copy_art(pack: dict, cards: dict[str, str], source: str, output: str, items: dict[str, str] | None = None) -> None:
    """Keep the location photos out of the custom marker picker and icon atlas. `cards`: the
    bestiary card of each creature by its name's id, for `icons/creatures.json`; `items`: the
    icon of each item the pins list, by its name, for `icons/items.json`."""
    pins = pack["pins"]
    photos = {p["photo"] for p in pins if p.get("photo")}
    icons = {p["icon"] for p in pins if p.get("icon")} | {*pack.get("categoryIcons", {}).values()}
    brushes = {icon.removeprefix("game:") for icon in icons if not icon.startswith("game:item-")}
    brushes.update(cards.values())
    art = pack.get("markerArt", {})
    brushes.update(brush for variants in art.get("flags", {}).values() for brush in variants if brush)
    if frame := art.get("frame"):
        brushes.add(frame)
    for name in photos | brushes:
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", name):
            raise ValueError(f"invalid place artwork: {name}")
    if photos:
        folder = os.path.join(output, "previews")
        os.makedirs(folder, exist_ok=True)
        for photo in sorted(photos):
            shutil.copyfile(os.path.join(source, "previews", photo + ".webp"), os.path.join(folder, photo + ".webp"))
    copy_item_icons(pins, os.path.join(source, "icons"), output, brushes, set((items or {}).values()))
    if items:
        with open(os.path.join(output, "icons", "items.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump({name: f"game:item-{icon}" for name, icon in items.items()}, f, indent=2, ensure_ascii=False)
            f.write("\n")
    if cards:
        with open(os.path.join(output, "icons", "creatures.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump({name_id: f"game:{card}" for name_id, card in cards.items()}, f, indent=2)
            f.write("\n")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", required=True, help="games/grounded-2 directory")
    ap.add_argument("--data", required=True, help="data.json from tools/mapgen/grounded2-extract")
    ap.add_argument("exports", nargs="+", help="world export JSON files from the overlay app")
    args = ap.parse_args()

    with open(args.data, encoding="utf-8-sig") as f:
        data = json.load(f)
    entries = []
    for path in args.exports:
        with open(path, encoding="utf-8") as f:
            export = json.load(f)
        if export.get("game") != "grounded-2":
            print(f"{path}: not a Grounded 2 export", file=sys.stderr)
            return 1
        entries.extend(export["entries"])

    pins = Pins()
    add_level(pins, data)
    add_export(pins, data, entries)
    add_placements(pins, data)
    add_containers(pins, data)
    add_buried(pins, data)
    result = sorted(pins.pins, key=lambda p: (p["category"], p["name"], p["id"]))
    pack = pin_pack(result, data)
    copy_art(pack, data.get("creatureIcons", {}), os.path.dirname(args.data), args.out, listed_icons(result, data))
    with open(os.path.join(args.out, "pins.json"), "w", encoding="utf-8") as f:
        json.dump(pack, f, indent=1, ensure_ascii=False)
        f.write("\n")
    counts: dict[str, int] = {}
    for p in result:
        counts[p["category"]] = counts.get(p["category"], 0) + 1
    print(f"wrote {len(result)} pins: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
