"""Reading what The Long Dark's guide is made of out of the game's files.

`read` gathers, as plain JSON, everything `tld_guide.py` builds the guide from:

- every gear prefab (`Assets/Prefabs/Gear/**/GEAR_*.prefab`): its `GearItemData` and the
  components on its root (`FoodItem`, `ClothingItem`, `FuelSourceItem`...), with the
  references between items named by the prefab they point to;
- the blueprints the recipe book loads (Addressables label `Blueprint`), with the
  decoration a furnishing blueprint makes, and the cooking pot's recipes with the blueprint
  of their dish;
- the skills and feats (`SCRIPT_PlayerSystems`), the affliction definitions and the
  condition and first aid systems that hold the afflictions' numbers.

It takes a few minutes, so `tld_guide.py` keeps the result in its work folder by the
game's catalog version.
"""
from __future__ import annotations

import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tld_game  # noqa: E402

# Raise when what `read` gathers changes, so a kept copy is read again.
RAW_VERSION = 2

GEAR_PREFABS = "Assets/Prefabs/Gear/"
BLUEPRINT_LABEL = "Blueprint"
AFFLICTIONS = "Assets/Prefabs/Scripts/Afflictions/"
PLAYER_SYSTEMS = "Assets/Prefabs/Scripts/SCRIPT_PlayerSystems.prefab"
FEATS = "Assets/Prefabs/Feats/"
SYSTEMS = ["Assets/Prefabs/Scripts/SCRIPT_FirstAidSystems.prefab", "Assets/Prefabs/Scripts/SCRIPT_ConditionSystems.prefab"]
# Fields that point at art, sound, panels and the like: never followed.
SKIP = re.compile(r"Audio|Event|Sound|Mesh|Material|Renderer|Panel|Particle|Light|Texture|Collider|Rigidbody|HUD|FX|Effect"
                  r"|Transform|Sprite|Animator|Camera|Shader|Timeline|Prefab(Male|Female)|Mask|Inventory$|^m_Map$|^m_Log$"
                  r"|^m_Rest$|PlacementHelper|LineRenderer|Gradient|Intensity|Obj(Unopened|Opened|CookingReady)$|Model|Root$"
                  r"|^m_GameObject$|^m_Script$|TagDatabase|^m_Actions|Radial|FirstPerson|Fuse|Wick|Splash|Smoke")


def _is_pptr(v) -> bool:
    return isinstance(v, dict) and set(v) == {"m_FileID", "m_PathID"}


class Reader:
    def __init__(self, game: tld_game.Game, log=print):
        self.game, self.log = game, log
        self.assets = game.assets()
        self._names: dict[tuple[str, int], str | None] = {}
        self.data_items: dict[str, str] = {}  # GearItemData name -> prefab name

    # --- names of what a reference points at ---

    def name(self, owner: str, pptr: dict) -> str | None:
        """The prefab (or asset) a reference points at, by name: a gear component or
        GameObject is named by its GameObject (`GEAR_Hatchet`), an asset by itself."""
        if not pptr.get("m_PathID"):
            return None
        try:
            ref = self.assets.resolve(owner, pptr)
        except Exception:  # a file the bundles don't have
            return None
        if ref is None:
            return None
        if ref in self._names:
            return self._names[ref]
        obj = self.assets.obj(ref)
        name = None
        if obj.type.name == "GameObject":
            name = obj.read_typetree()["m_Name"]
        elif obj.type.name == "MonoBehaviour":
            fields = self.assets.tt(ref)
            name = fields.get("m_Name") or None
            if not name and (go := fields.get("m_GameObject")) and go.get("m_PathID"):
                go_ref = self.assets.resolve(ref[0], go)
                if go_ref is not None:
                    name = self.assets.obj(go_ref).read_typetree()["m_Name"]
        self._names[ref] = name
        return name

    def plain(self, owner: str, value, key: str = ""):
        """A typetree with its references named and art, sound and UI left out."""
        if _is_pptr(value):
            return None if SKIP.search(key) else self.name(owner, value)
        if isinstance(value, dict):
            if "m_LocalizationID" in value and len(value) == 1:
                return value["m_LocalizationID"]
            if "m_Units" in value and len(value) == 1:
                return value["m_Units"]
            if "m_AssetGUID" in value:
                return self.game.guid_path(value["m_AssetGUID"]) if value["m_AssetGUID"] else None
            if "WwiseObjectReference" in value or "m_PanelReference" in value:
                return None
            out = {}
            for k, v in value.items():
                if SKIP.search(k) and (_is_pptr(v) or isinstance(v, (dict, list))):
                    continue
                out[k] = self.plain(owner, v, k)
            return out
        if isinstance(value, list):
            if SKIP.search(key):
                return []
            return [self.plain(owner, v, key) for v in value]
        return value

    def behaviour(self, ref: tuple[str, int]) -> tuple[str | None, dict]:
        cls = self.assets.class_name(ref)
        fields = self.assets.tt(ref)
        out = self.plain(ref[0], {k: v for k, v in fields.items() if k not in ("m_GameObject", "m_Script", "m_Name")})
        return cls, out

    # --- gear ---

    def gear(self) -> dict[str, dict]:
        paths = sorted(p for p in self.game.containers
                       if p.startswith(GEAR_PREFABS) and p.endswith(".prefab") and os.path.basename(p).startswith("GEAR_"))
        out: dict[str, dict] = {}
        started = time.time()
        for i, path in enumerate(paths):
            if i and i % 100 == 0:
                self.log(f"  gear {i}/{len(paths)} ({time.time() - started:.0f} s)")
            h, root = tld_game.prefab(self.assets, path)
            item = {"path": path, "name": h.nodes[root].name, "components": {}}
            for cname, cid in h.nodes[root].components:
                if cname != "MonoBehaviour":
                    continue
                ref = (h.key, cid)
                cls, fields = self.behaviour(ref)
                if cls == "GearItem":
                    raw = self.assets.tt(ref)
                    data_ref = self.assets.resolve(h.key, raw["m_GearItemData"]) if raw["m_GearItemData"].get("m_PathID") else None
                    if data_ref is not None:
                        _, data = self.behaviour(data_ref)
                        data["m_Name"] = self.assets.tt(data_ref)["m_Name"]
                        item["data"] = data
                        self.data_items[data["m_Name"]] = item["name"]
                    fields = {k: v for k, v in fields.items() if not (k.startswith("m_") and v is None)}
                if cls:
                    item["components"].setdefault(cls, fields)
            out[os.path.splitext(os.path.basename(path))[0].strip()] = item
        return out

    # --- blueprints ---

    def blueprints(self) -> dict[str, dict]:
        out = {}
        for path in sorted(self.game.catalog.get(BLUEPRINT_LABEL, [])):
            key, pid = tld_game.find_asset(self.assets, path)
            _, fields = self.behaviour((key, pid))
            raw = self.assets.tt((key, pid))
            deco = raw.get("m_CraftedResultDecoration") or {}
            if deco.get("m_PathID"):
                ref = self.assets.resolve(key, deco)
                if ref is not None:
                    _, fields["decoration"] = self.behaviour(ref)
                    fields["decoration"]["prefab"] = self.name(key, deco)
            # A cooking pot's recipe (Tales from the Far Territory) names the blueprint of its dish.
            dish = raw.get("m_DishBlueprint") or {}
            if dish.get("m_PathID") and (ref := self.assets.resolve(key, dish)) is not None:
                _, fields["dish"] = self.behaviour(ref)
            out[self.assets.tt((key, pid))["m_Name"]] = fields
        return out

    # --- skills, feats, afflictions ---

    def scripts(self, path: str, wanted, root_only: bool = False) -> dict[str, dict]:
        """`{class: fields}` of the MonoBehaviours in a prefab's file (or on its root) whose
        class `wanted` accepts."""
        h, root = tld_game.prefab(self.assets, path)
        out = {}
        for node in [h.nodes[root]] if root_only else h.nodes.values():
            for cname, cid in node.components:
                if cname != "MonoBehaviour":
                    continue
                cls = self.assets.class_name((h.key, cid))
                if cls and cls not in out and wanted(cls):
                    out[cls] = self.behaviour((h.key, cid))[1]
        return out

    def afflictions(self) -> dict[str, dict]:
        out = {}
        for path in sorted(p for p in self.game.containers if p.startswith(AFFLICTIONS) and p.endswith(".asset")):
            key, pid = tld_game.find_asset(self.assets, path)
            cls, fields = self.behaviour((key, pid))
            if cls != "AfflictionDefinition":
                continue
            raw = self.assets.tt((key, pid))
            for slot in ("m_Remedies", "m_AlternateRemedies"):
                for name, remedy in raw[slot].items():
                    # A remedy definition (`Remedy_HeavyBandage`) names the gear it uses.
                    ref = self.assets.resolve(key, remedy["m_RemedyDefinition"]) if remedy["m_RemedyDefinition"].get("m_PathID") else None
                    item = self.name(ref[0], self.assets.tt(ref)["m_GearItemPrefab"]) if ref else None
                    fields[slot][name] = {"count": remedy["m_NumRequired"], "item": item}
            out[raw["m_Name"]] = fields
        return out


def read(game: tld_game.Game, log=print) -> dict:
    r = Reader(game, log)
    log("reading gear prefabs")
    gear = r.gear()
    log("reading blueprints, skills, feats and afflictions")
    feats = r.scripts(PLAYER_SYSTEMS, lambda c: c.startswith("Feat_"))
    for path in sorted(p for p in game.containers if p.startswith(FEATS) and p.endswith(".prefab")):
        feats.update({c: f for c, f in r.scripts(path, lambda c: c.startswith("Feat_")).items() if c not in feats})
    systems = {}
    for path in SYSTEMS:
        systems.update(r.scripts(path, lambda c: True, root_only=True))
    return {
        "version": RAW_VERSION,
        "gear": gear,
        "dataItems": r.data_items,
        "blueprints": r.blueprints(),
        "skills": r.scripts(PLAYER_SYSTEMS, lambda c: c.startswith("Skill_") or c == "SkillsManager"),
        "feats": feats,
        "afflictions": r.afflictions(),
        "systems": systems,
    }
