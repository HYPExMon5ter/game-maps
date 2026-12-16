"""Build Subnautica 2 pin data.

One source, from the user's own game: `world.json` from `tools/mapgen/subnautica2-extract`,
which lists every actor placed in the level with its class, the label its developers gave
it, its texts, and the data assets its class carries. Nothing is hand-placed: what a thing
is called comes from the game's own data (an item's name, what the scanner calls it, what
a deposit drops), and where it goes from a few rules by class name below.

Only what's inside the world's edge gets a pin: the level already holds parts of regions
the game hasn't opened yet.

Usage:
    python -I tools/pins/subnautica2.py --out games/subnautica-2 WORLD.json

Standard library only. Re-run after a game update.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from inventory import copy_item_icons  # noqa: E402

CM = 100.0
DUPLICATE_RADIUS = 0.5

# What the Scanner Station lists, by the tag on its signal: (category, name).
SCANNER_SIGNALS = {
    "ScannerStation.Signals.CicadaWreck": ("wreck", "Cicada Wreck"),
    "ScannerStation.Signals.Bunker": ("bunker", "Colonist Bunker"),
    "ScannerStation.Signals.TechSite": ("tech-site", "Tech Site"),
    "ScannerStation.Signals.Anomaly": ("anomaly", "Anomaly"),
    "ScannerStation.Signals.Tailings": ("tailings", "Tailings Site"),
}

# Pins that are a creature, and its picture (`tools/mapgen/subnautica2.py`).
CREATURE_ICONS = {
    "angel-comb": "creature-AngelComb_Adult_01_IconBake",
    "great-jaw": "creature-Clamthulu_01",
    "leviathan": "creature-UI_Icon_Creatures_CollectorLeviathan",
}

# Things a class name alone says: (pattern, category, name).
BY_CLASS = [
    (r"^BP_StaticLifepod_Surface_C$", "lifepod", "Lifepod"),
    (r"^BP_BioLab(_Site\d+)?_C$", "biolab", "Biolab"),
    (r"^BP_BioBed_C$", "biobed", "Biobed"),
    (r"^BP_UpgradeTerminal_C$", "upgrade", "Biohacking Chamber"),
    (r"^BP_(World)?SupplyLocker|^BP_Cicada_SuitLocker|^BP_LifepodWallLocker", "locker", "Supply Locker"),
    (r"^BP_AxumGlyph", "glyph", "Axum Glyph"),
    (r"^BP_ComputerTextInterface_Terminal_C$", "terminal", "Terminal"),
    (r"^BP_AngelCombCore|^BP_HealthyAdultAngelComb", "angel-comb", "Angel Comb"),
    (r"^BP_AirFissure_C$", "oxygen", "Air Fissure"),
    (r"^BP_BO_HeatVent_", "vent", "Heat Vent"),
    (r"^BP_HidingSpotLeviathan_C$", "leviathan", "Leviathan Hiding Spot"),
    (r"^BP_LeviathanNest", "leviathan", "Leviathan Nest"),
    (r"^BP_LeviathanRestingSpot", "leviathan", "Leviathan Resting Spot"),
    (r"^BP_(Baby)?Clamthulu(_01_Static)?_C$", "great-jaw", "Great Jaw"),
]
BY_CLASS = [(re.compile(p), c, n) for p, c, n in BY_CLASS]

# Plants and vents a diver can breathe from, named as the scanner names them.
OXYGEN_CLASSES = re.compile(r"^BP_(OxygenPlant|PlantAirSac)")
# Scannable things: a class the scanner files under technology. One it pays for when its
# blueprint is known already is a fragment too, whatever its name.
FRAGMENT_CLASSES = re.compile(r"_Scannable|_Scan_|Fragment")
# Where the resources too big for a pocket are kept: carried by hand, they're no item.
HAND_CARRIED = "/Resources/MegaResources/"
# The developers' named places that get a pin: the caves. The game names no cave itself,
# so these are the names its developers go by; the rest of their list is spots for testing
# lighting, heat and encounters, and nicknames for places that have a pin already.
CAVE_PLACES = re.compile(r"^(?!.*(Lighting|View)).*(Cave|Nook|Tunnel|Crevisse)")
# What comes before a place's own name: "CoralGardens_Shallows_HourglassCave" is "Hourglass Cave".
PLACE_PREFIX = re.compile(r"^(DA_Location_)?(Coral_?Gardens|CG|AxumRuins|OvergrownRuins|SparsePlains|Scorpius)_([A-Za-z]+_)?(\d+_)?")


def to_agent(x: float, y: float, z: float) -> dict:
    """Unreal centimetres as the agent reports positions: east +X, up +Z, north -Y."""
    return {"x": round(x / CM, 2), "y": round(z / CM, 2), "z": round(-y / CM, 2)}


def pin_id(category: str, name: str, pos: dict) -> str:
    key = f"{category}|{name}|{round(pos['x'])}|{round(pos['y'])}|{round(pos['z'])}"
    return f"{category}-{hashlib.sha1(key.encode()).hexdigest()[:10]}"


def words(name: str) -> str:
    """A name written as code, in words: `BasicBattery` is "Basic Battery", `Nook10` "Nook 10"."""
    spaced = re.sub(r"(?<=[a-z])(?=[A-Z0-9])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=[0-9])(?=[A-Za-z])", " ", name.replace("_", " "))
    return re.sub(r"\s+", " ", spaced).strip()


def inside(polygon: list[tuple[float, float]] | None, x: float, y: float) -> bool:
    """Whether (x, y) is inside `polygon` (even-odd rule); everything is, without one."""
    if not polygon:
        return True
    hit = False
    ax, ay = polygon[-1]
    for bx, by in polygon:
        if (ay > y) != (by > y) and x < ax + (y - ay) * (bx - ax) / (by - ay):
            hit = not hit
        ax, ay = bx, by
    return hit


class World:
    """The extract, with what each class and data asset says looked up by name."""

    def __init__(self, data: dict) -> None:
        self.actors = data["actors"]
        self.classes = data.get("classes", {})
        self.assets = data.get("assets", {})
        self.locations = data.get("locations", [])
        self._class_assets: dict[str, list[dict]] = {}

    def asset(self, reference: str) -> dict:
        """The data asset a property points at (`Class'Name' @ /Game/Path`)."""
        if " @ " not in reference:
            return {}
        path = reference.split(" @ ", 1)[1]
        return self.assets.get(f"{path}.{path.rsplit('/', 1)[-1]}", {})

    def class_assets(self, cls: str) -> list[dict]:
        """The data assets a class carries, its own before those of the classes it extends."""
        if cls not in self._class_assets:
            found, seen = [], set()
            c = cls
            while c in self.classes and c not in seen:
                seen.add(c)
                info = self.classes[c]
                for part in info.get("parts", {}).values():
                    found.extend(self.asset(v) for k, v in sorted(part["props"].items()) if k.startswith("DataAssets[") and isinstance(v, str))
                c = info.get("parent")
            self._class_assets[cls] = [a for a in found if a.get("props")]
        return self._class_assets[cls]

    def class_asset(self, cls: str, kind: str) -> dict | None:
        """The properties of the first `kind` of data asset a class carries."""
        return next((a["props"] for a in self.class_assets(cls) if a.get("cls") == kind), None)

    def grows(self, cls: str) -> list[str]:
        """The classes a class grows and grows again once they're taken, in name order."""
        parts = self.classes.get(cls, {}).get("parts", {}).values()
        return sorted({p["props"]["SeedClass"].rsplit(".", 1)[-1] for p in parts if isinstance(p["props"].get("SeedClass"), str)})

    def edge(self) -> list[tuple[float, float]] | None:
        """The world's edge as Unreal (X, Y) points, if the level has one."""
        for actor in self.actors:
            if actor["cls"] == "BP_EdgeOfWorld_C":
                for part in actor["parts"].values():
                    points = part["props"].get("@spline")
                    if points and len(points) >= 3:
                        return [(p[0], p[1]) for p in points]
        return None


class Pins:
    def __init__(self) -> None:
        self.pins: list[dict] = []
        self.ids: set[str] = set()
        self.grid: dict[tuple[str, str, int, int], list[dict]] = {}

    def add(self, category: str, name: str, pos: dict, **extra) -> None:
        gx = int(pos["x"] // DUPLICATE_RADIUS)
        gz = int(pos["z"] // DUPLICATE_RADIUS)
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                for q in self.grid.get((category, name, gx + dx, gz + dz), ()):
                    if abs(q["x"] - pos["x"]) + abs(q["y"] - pos["y"]) + abs(q["z"] - pos["z"]) < DUPLICATE_RADIUS:
                        return
        self.grid.setdefault((category, name, gx, gz), []).append(pos)
        # Two of a kind within a meter of each other are two pins, and each needs an id of
        # its own. The first keeps the plain id, so marks made on it stand.
        base = pin_id(category, name, pos)
        unique, n = base, 2
        while unique in self.ids:
            unique = f"{base}#{n}"
            n += 1
        self.ids.add(unique)
        self.pins.append({"id": unique, "category": category, "name": name, "position": pos, **{k: v for k, v in extra.items() if v}})


def part_text(actor: dict, key: str) -> str | None:
    """A text property of an actor or one of its parts."""
    for props in [actor["props"]] + [p["props"] for p in actor["parts"].values()]:
        value = props.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def unlock_names(world: World, actor: dict) -> list[str]:
    """What a data card unlocks, by name: a recipe's, or its asset's name in words."""
    names = []
    for key, value in sorted(actor["props"].items()):
        if not key.startswith("AssetToUnlock[") or not isinstance(value, str):
            continue
        props = world.asset(value).get("props", {})
        name = props.get("Name") or props.get("DisplayName")
        if not isinstance(name, str) or not name.strip():
            asset_id = value.split("'")[1] if "'" in value else ""
            name = words(re.sub(r"^DA_|_?(ItemBrushData|Recipe|Snap|ScannerStationFilter)", "", asset_id))
        if name and name not in names:
            names.append(name.strip())
    return names


def resource(world: World, cls: str) -> tuple[str, str] | None:
    """(category, name) of a class that's a resource to gather, by how it's gathered."""
    scan = world.class_asset(cls, "UWEScanData") or {}
    item = world.class_asset(cls, "UWEItemType") or {}
    broken = world.class_asset(cls, "UWEResonatableData") or {}
    base = item.get("Name") or scan.get("Name")
    if cls.startswith("BP_ResourceDeposit_"):
        return ("deposit", broken.get("ResourceNodeName") or (f"{base} Deposit" if base else None)) if broken or base else None
    if cls.startswith("BP_ResourceNode_"):
        return ("node", broken.get("ResourceNodeName") or (f"{base} Node" if base else None)) if broken or base else None
    path = world.classes.get(cls, {}).get("path", "")
    if item.get("Name") and (cls.startswith("BP_WorldPopSpawned") or "/Items/Resources/" in path):
        return "loose", item["Name"]
    if scan.get("Name") and HAND_CARRIED in path:
        return "loose", scan["Name"]
    return None


def regrowing(world: World, cls: str) -> str | None:
    """What a class grows back, by name, if it grows anything to gather."""
    names = []
    for seed in world.grows(cls):
        name = (world.class_asset(seed, "UWEItemType") or {}).get("Name") or (world.class_asset(seed, "UWEScanData") or {}).get("Name")
        if name and name not in names:
            names.append(name)
    return ", ".join(names) or None


def classify(world: World, actor: dict) -> tuple[str, str, str | None] | None:
    """(category, name, description) of an actor worth a pin."""
    cls = actor["cls"]
    if cls.startswith("BP_Blackbox_Clickable"):
        text = part_text(actor, "VisibleText")
        return ("black-box", re.sub(r"^(Investigate )?Blackbox - ", "", text), None) if text else None
    if cls.startswith("BP_Nrtv_QuartzChip"):
        text = part_text(actor, "VisibleText")
        return ("log", text, None) if text else None
    if cls.startswith("BP_RecipeGainDataCard"):
        names = unlock_names(world, actor)
        return ("data-card", ", ".join(names), None) if names else None
    if cls == "BP_NarrativeSignal_C":
        text = part_text(actor, "SignalText")
        return ("signal", text, None) if text and not text.startswith("Placeholder") and not text.endswith("POI") else None
    if cls == "BP_ScannerStationSignal_C":
        known = SCANNER_SIGNALS.get(part_text(actor, "ExplicitTags[0]") or "")
        return (*known, None) if known else None
    if cls == "BP_AbandonedBaseSign_C":
        text = part_text(actor, "Text")
        return ("base", text, None) if text else None
    if cls.startswith("BP_SupplyCrate"):
        item = re.search(r"'BP_(\w+?)_C'", str(actor["props"].get("CrateItem", "")))
        return "crate", "Supply Crate", (words(item.group(1)) if item else None)
    for pattern, category, name in BY_CLASS:
        if pattern.search(cls):
            return category, name, None
    scan = world.class_asset(cls, "UWEScanData") or {}
    scan_name = re.sub(r"\s*\(PH\)", "", scan.get("Name") or "").strip()
    if cls.startswith(("BP_BlightNode", "BP_BlightCore")) and scan_name:
        return "blight", scan_name, None
    if OXYGEN_CLASSES.search(cls) and scan_name:
        return "oxygen", scan_name, None
    tech = bool(scan_name) and str(scan.get("ScanObjectType", "")).endswith("Tech")
    if tech and (FRAGMENT_CLASSES.search(cls) or any(key.startswith("ConsolationItemPrize") for key in scan)):
        needed = scan.get("NumRequired")
        return "fragment", scan_name, (f"Scan {needed} to unlock" if isinstance(needed, int) and needed > 1 else None)
    found = resource(world, cls)
    if found and found[1]:
        return (*found, None)
    grown = regrowing(world, cls)
    if grown:
        return "regrowing", grown, None
    # Technology that's no blueprint is scanned for what the databank says of it.
    return ("scan", scan_name, None) if tech else None


def place_name(name: str) -> str:
    return words(PLACE_PREFIX.sub("", name))


# The map uses node names, the inventory uses the name of the drop. The badge's
# outline and colour still show whether it's loose, a deposit or a node.
ITEM_NAMES = {
    "Large Sulfur Crystal": "Sulfur",
    "Enamel Husks": "Creature Enamel",
    "Acidic Raion Pouch, Medical Gel Sac": "Acidic Raion Pouch",
    "Methane Clathrate": "Methane Clathrate Cluster",
    "Scout Ray Chassis Fragment": "Tadpole Scout Ray Chassis",
    "Seafrog Chassis Fragment": "Tadpole Seafrog Chassis",
    'Unknown "Wall Lamp"': "Axum Wall Lamp",
}


def apply_pictures(pins: list[dict], thumbnails: dict[str, str]) -> None:
    """Use the game's own pictures except for placeholders and shared art."""
    art = {name.casefold(): icon for name, icon in thumbnails.items() if icon != "T_DefaultImage"}
    for pin in pins:
        if creature := CREATURE_ICONS.get(pin["category"]):
            pin["icon"] = f"game:{creature}"
        if pin["category"] not in ("deposit", "node", "loose", "regrowing", "fragment", "scan", "data-card"):
            continue
        name = pin["name"]
        if name == "Lab Chair":  # shares an image with Dining Chair
            continue
        item = ITEM_NAMES.get(name, re.sub(r" (Deposit|Node|Fragment)$", "", name))
        icon = art.get(item.casefold())
        if icon:
            pin["icon"] = f"game:item-{icon}"


def build(world: World) -> list[dict]:
    pins = Pins()
    edge = world.edge()
    for actor in world.actors:
        x, y, z = actor["at"]
        if not inside(edge, x, y):
            continue
        found = classify(world, actor)
        if found:
            category, name, description = found
            pins.add(category, name, to_agent(x, y, z), description=description)
    for location in world.locations:
        x, y, z = location["at"]
        name = location["name"] or ""
        if inside(edge, x, y) and CAVE_PLACES.search(name):
            pins.add("cave", place_name(name), to_agent(x, y, z))
    return sorted(pins.pins, key=lambda p: (p["category"], p["name"], p["id"]))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", required=True, help="games/subnautica-2 directory")
    ap.add_argument("world", help="world.json from tools/mapgen/subnautica2-extract")
    args = ap.parse_args()
    with open(args.world, encoding="utf-8") as f:
        world = World(json.load(f))
    result = build(world)
    data = os.path.dirname(args.world)
    catalog = os.path.join(data, "inventory.json")
    if os.path.isfile(catalog):
        with open(catalog, encoding="utf-8") as f:
            apply_pictures(result, json.load(f))
        copy_item_icons(result, os.path.join(data, "inventory"), args.out)
    with open(os.path.join(args.out, "pins.json"), "w", encoding="utf-8") as f:
        json.dump({"version": 1, "pins": result}, f, indent=1, ensure_ascii=False)
        f.write("\n")
    counts: dict[str, int] = {}
    for p in result:
        counts[p["category"]] = counts.get(p["category"], 0) + 1
    print(f"wrote {len(result)} pins: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
