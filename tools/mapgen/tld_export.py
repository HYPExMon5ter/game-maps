"""Everything on The Long Dark's map, read from Survival's scenes.

`export_scenes` reads Survival's scenes and keeps those a game reaches from its regions
through doors and exits (`LoadScene`), with what's in each: doors and exits
with where they lead, the game's own map labels (`MapDetail`), places to sleep, craft and
cook, containers, gear lying around, collectibles, plants, wildlife spawn areas and so on.
Positions are in each scene's own coordinates; `tools/pins/tld.py` places them on the atlas.
"""
from __future__ import annotations

import os
import re
import sys
from collections import deque
from concurrent.futures import ProcessPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tld_game import Game, Loaded, SceneSet  # noqa: E402
from unity_world import Hierarchy  # noqa: E402

# Script class -> entry kind.
KINDS = {
    "LoadScene": "door",
    "MapDetail": "mapdetail",
    "VistaLocation": "vista",
    "RopeClimbPoint": "rope",
    "Bed": "bed",
    "WorkBench": "workbench",
    "Forge": "forge",
    "AmmoWorkBench": "ammo_workbench",
    "MillingMachine": "milling",
    "WoodStove": "stove",
    "Container": "container",
    "GearItem": "gear",
    "NarrativeCollectibleItem": "collectible",
    "Cairn": "cairn",
    "Harvestable": "plant",
    "IceFishingHole": "fishing",
    "SpawnRegion": "spawn",
    "Den": "den",
    "BodyHarvest": "carcass",
    "TLD.Trader.TraderRadio": "trader",
}
# Transforms the game may spawn the player at when they come through a door (a door names
# its arrival; most end in EnterPoint or ExitPoint, a few don't: WhalingShipEnterHull).
ARRIVAL = re.compile(r"Enter|Exit|MysteryDoor")


def position(h: Hierarchy, tid: int) -> list[float]:
    x, y, z = h.world(tid)[:3, 3]
    return [round(float(x), 3), round(float(y), 3), round(float(z), 3)]


def loc(ref) -> str:
    return (ref or {}).get("m_LocalizationID", "") if isinstance(ref, dict) else ""


class SceneReader:
    """Reads one scene set's scenes into export entries."""

    def __init__(self, game: Game, scene: SceneSet):
        self.game, self.scene = game, scene
        self.assets: Loaded = game.assets()
        self.names: dict[tuple[str, int], str | None] = {}

    def object_name(self, owner: str, pptr) -> str | None:
        """The GameObject name behind a reference to a prefab, GameObject or component."""
        ref = self.assets.resolve(owner, pptr) if isinstance(pptr, dict) else None
        if not ref:
            return None
        if ref not in self.names:
            obj = self.assets.obj(ref)
            if obj.type.name == "GameObject":
                self.names[ref] = self.assets.tt(ref).get("m_Name")
            else:
                go = obj.read(check_read=False).m_GameObject
                found = self.assets.resolve(ref[0], {"m_FileID": go.m_FileID, "m_PathID": go.m_PathID})
                self.names[ref] = self.assets.tt(found).get("m_Name") if found else None
        return self.names[ref]

    def gear_loc(self, owner: str, gear: dict) -> str:
        """A GearItem's display name key, from its GearItemData."""
        data = self.assets.resolve(owner, gear.get("m_GearItemData") or {})
        return loc(self.assets.tt(data).get("m_LocalizedName")) if data else ""

    def prefab_gear_loc(self, owner: str, pptr) -> str:
        """The display name key of the gear a prefab is (a plant's harvest)."""
        ref = self.assets.resolve(owner, pptr) if isinstance(pptr, dict) else None
        if not ref:
            return ""
        if self.assets.obj(ref).type.name != "GameObject":
            go = self.assets.obj(ref).read(check_read=False).m_GameObject
            ref = self.assets.resolve(ref[0], {"m_FileID": go.m_FileID, "m_PathID": go.m_PathID})
            if not ref:
                return ""
        for c in self.assets.tt(ref).get("m_Component", []):
            part = self.assets.resolve(ref[0], c["component"])
            if part and self.assets.obj(part).type.name == "MonoBehaviour":
                fields = self.assets.tt(part)
                if "m_GearItemData" in fields:
                    return self.gear_loc(part[0], fields)
        return ""

    def read(self) -> list[dict]:
        entries: list[dict] = []
        for path in self.scene.scenes:
            key = self.assets.asset(path)
            h = Hierarchy(self.assets, key)
            part = os.path.splitext(os.path.basename(path))[0]
            for tid, node in h.nodes.items():
                if ARRIVAL.search(node.name):
                    entries.append({"kind": "arrival", "name": node.name, "position": position(h, tid), "part": part, "active": h.active_in_hierarchy(tid)})
            for tid, found in self.assets.behaviours(h, frozenset(KINDS)).items():
                for cls, f in found:
                    entry = self.entry(key, h, tid, cls, f)
                    if entry is not None:
                        entry["part"] = part
                        entries.append(entry)
        return entries

    def entry(self, key: str, h: Hierarchy, tid: int, cls: str, f: dict) -> dict | None:
        kind = KINDS[cls]
        node = h.nodes[tid]
        e = {"kind": kind, "name": node.name, "position": position(h, tid), "active": h.active_in_hierarchy(tid), "path": h.path(tid)}
        props: dict = {}
        if kind == "door":
            # A switched-off one is a prefab's leftover the game never uses (the farmhouse's
            # basement hatch still has one to Mystery Lake): the trigger beside it is the way.
            if not f.get("m_SceneToLoad") or not f.get("m_Enabled", 1):
                return None
            props = {"target": f["m_SceneToLoad"], "arrival": f.get("m_ExitPointName", ""),
                     "label": loc(f.get("m_SceneLocationLocIDToShow")) if isinstance(f.get("m_SceneLocationLocIDToShow"), dict) else f.get("m_SceneLocationLocIDToShow", ""),
                     "transition": loc(f.get("m_LocalizedTransitionType")), "contact": bool(f.get("m_TransitionOnContact"))}
        elif kind == "mapdetail":
            props = {"icon": f.get("m_IconType", 0), "loc": f.get("m_LocID", ""), "sprite": f.get("m_SpriteName", ""),
                     "interact": bool(f.get("m_RequiresInteraction"))}
        elif kind == "stove":
            props = {"loc": loc(f.get("m_DefaultHoverText"))}
        elif kind == "container":
            props = {"loc": loc(f.get("m_LocalizedDisplayName")), "corpse": bool(f.get("m_IsCorpse")), "chance": f.get("m_SpawnChance", 100.0)}
        elif kind == "gear":
            props = {"loc": self.gear_loc(key, f)}
        elif kind == "collectible":
            props = {"type": f.get("m_Type", 0), "text": f.get("m_NarrativeTextLocID", "")}
        elif kind == "cairn":
            props = {"number": f.get("m_JournalEntryNumber", 0)}
        elif kind == "plant":
            props = {"gear": self.object_name(key, f.get("m_GearPrefab")) or "", "loc": self.prefab_gear_loc(key, f.get("m_GearPrefab")),
                     "chance": f.get("m_SpawnChance", 100.0)}
        elif kind == "spawn":
            guids = [s["m_Normal"]["m_AssetGUID"] for s in f.get("m_SpawnList", []) if s.get("m_Normal", {}).get("m_AssetGUID")]
            prefabs = [os.path.splitext(os.path.basename(p))[0] for g in guids if (p := self.game.guid_path(g))]
            props = {"animal": f.get("m_AiSubTypeSpawned", 0), "prefabs": prefabs, "radius": f.get("m_Radius", 0.0), "chance": f.get("m_ChanceActive", 100.0)}
        elif kind == "carcass":
            props = {"loc": loc(f.get("m_LocalizedDisplayName")), "chance": f.get("m_SpawnChance", 100.0)}
        elif kind == "vista":
            props = {"loc": f.get("m_LocationLocID", "") if isinstance(f.get("m_LocationLocID"), str) else ""}
        e["props"] = props
        return e


def reachable(read: dict[str, list[dict]], start: list[str]) -> list[str]:
    """The scenes of `read` a game reaches from `start` through doors, in the order it
    reaches them."""
    order, seen = [], set()
    queue = deque(s for s in start if s in read)
    seen.update(queue)
    while queue:
        scene = queue.popleft()
        order.append(scene)
        for e in read[scene]:
            target = e["props"]["target"] if e["kind"] == "door" else None
            if target in read and target not in seen:
                seen.add(target)
                queue.append(target)
    return order


def _read_set(args: tuple[Game, SceneSet]) -> tuple[str, list[dict]]:
    game, scene = args
    return scene.name, SceneReader(game, scene).read()


def export_scenes(game: Game, sets: dict[str, SceneSet], start: list[str], workers: int = 6, log=print) -> dict[str, list[dict]]:
    """Every entry of every scene Survival reaches from `start`, by scene name. Every scene
    set is read (`workers` at a time), then only those reached are kept: Survival's sets
    include ones no door leads to (the empty prepper caches some story chapters use)."""
    read: dict[str, list[dict]] = {}
    with ProcessPoolExecutor(workers) as pool:
        for name, entries in pool.map(_read_set, ((game, s) for s in sets.values())):
            read[name] = entries
            log(f"  {name}: {len(entries)} entries")
    order = reachable(read, start)
    for name in sorted(set(read) - set(order)):
        log(f"  {name}: no door leads there, left out")
    return {name: read[name] for name in order}
