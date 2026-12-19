"""Reading The Long Dark's files: Addressables bundles, scene sets, regions, localization.

Survival's scenes are Addressables (`tld_Data/StreamingAssets/aa`). Every scene comes as a
*scene set* (`TLD.Scenes.SceneSet`): a base scene plus additive and conditional scenes.
Survival loads the base, the additive ones and the conditional ones whose condition is one
a Survival experience mode loads with (`SCENELOAD_SANDBOX`, ...: read from the Pilgrim mode,
not written down here). Regions with their own map have a `RegionSpecification` with the
game's world-to-map transform (`m_WorldToMap`) and a region map prefab naming the map art.

Bundles hold their own type trees, so MonoBehaviours read with `Assets.tt` directly; what a
file refers to in another bundle is loaded on demand (`Game.resolve`).
"""
from __future__ import annotations

import json
import os
import sys
from dataclasses import dataclass, field

import UnityPy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from unity_world import Assets, Hierarchy, addressables_catalog, file_key  # noqa: E402

DATA = "tld_Data"
SURVIVAL_MODE = "Pilgrim"  # the experience mode whose scene load conditions are Survival's
SCENE_SETS = "Assets/ScriptableObjects/Scenes/Sets/"
REGION_MAPS = "Assets/Prefabs/Interface/RegionMaps/"
MAP_TEXTURES = "Assets/ArtAssets/UI/MapTextures/"
LOCALIZATION = os.path.join("StreamingAssets", "Bundles", "Windows", "ui", "localization")


@dataclass
class SceneSet:
    name: str  # the scene's name, as the game reports its active scene
    name_loc: str  # its display name's localization key
    outdoors: bool
    scenes: list[str]  # scene asset paths Survival loads, base first


@dataclass
class RegionMap:
    """A region's map art and the game's transform onto it."""

    scene: str
    center: tuple[float, float]  # world x, z at the middle of the map art
    radius: float  # metres from the middle to the left and right edges of the art
    angle: float  # degrees: map = R(angle) (world - center), R counter-clockwise from above
    background: str  # texture names (`map_bg_*`, `map_details_*`)
    details: str
    details_share: tuple[float, float]  # how much of the art's width and height the details cover


@dataclass
class Game:
    """The game's Addressables: which bundle holds each asset, scene and serialized file."""

    root: str
    containers: dict[str, str] = field(default_factory=dict)  # asset path -> bundle file
    scene_files: dict[str, str] = field(default_factory=dict)  # scene path -> serialized file key
    cabs: dict[str, str] = field(default_factory=dict)  # serialized file key -> bundle file
    catalog: dict[str, list[str]] = field(default_factory=dict)

    @property
    def platform(self) -> str:
        return os.path.join(self.root, DATA, "StreamingAssets", "aa", "StandaloneWindows64")

    @classmethod
    def open(cls, root: str, cache: str | None = None) -> Game:
        """Indexes the bundles (under a minute). `cache`: a file to keep the index in, reused
        while the game's catalog is the same."""
        game = cls(root)
        aa = os.path.join(root, DATA, "StreamingAssets", "aa")
        game.catalog, _ = addressables_catalog(os.path.join(aa, "catalog.json"))
        with open(os.path.join(aa, "catalog.hash"), encoding="utf-8") as f:
            version = f.read().strip()
        if cache and os.path.exists(cache):
            with open(cache, encoding="utf-8") as f:
                saved = json.load(f)
            if saved.get("catalog") == version:
                game.containers, game.scene_files, game.cabs = saved["containers"], saved["scene_files"], saved["cabs"]
                return game
        game._index()
        if cache:
            with open(cache, "w", encoding="utf-8") as f:
                json.dump({"catalog": version, "containers": game.containers, "scene_files": game.scene_files, "cabs": game.cabs}, f)
        return game

    def _index(self) -> None:
        game = self
        for name in sorted(os.listdir(game.platform)):
            if not name.endswith(".bundle"):
                continue
            env = UnityPy.load(os.path.join(game.platform, name))
            for f in env.files.values():
                for sub in getattr(f, "files", None) or {}:
                    game.cabs[file_key(sub)] = name
            for obj in env.objects:
                if obj.type.name == "AssetBundle":
                    data = obj.read_typetree()
                    for path, _ in data.get("m_Container", []):
                        game.containers.setdefault(path, name)
                    for path, cab in data.get("m_SceneHashes", []):
                        game.containers.setdefault(path, name)
                        game.scene_files[path] = file_key(cab)
                    break

    def assets(self) -> Loaded:
        """A fresh set of loaded files; bundles come in as they're needed."""
        return Loaded(self)

    def guid_path(self, guid: str) -> str | None:
        """The asset path an Addressables GUID stands for."""
        found = self.catalog.get(guid) or []
        return next((p for p in found if p.startswith("Assets/")), None)


class Loaded(Assets):
    """`Assets` that loads the bundle holding a referenced file the first time it's needed."""

    def __init__(self, game: Game):
        super().__init__()
        self.game = game

    def bundle(self, name: str) -> list[str]:
        return self.load(os.path.join(self.game.platform, name))

    def asset(self, path: str) -> str:
        """Loads the bundle with an asset path or scene; the serialized file key of a scene."""
        self.bundle(self.game.containers[path])
        return self.game.scene_files.get(path, "")

    def resolve(self, owner: str, pptr: dict):
        ref = super().resolve(owner, pptr)
        if ref is None and pptr.get("m_PathID") and pptr.get("m_FileID", 0) > 0:
            externals = self.externals(owner)
            index = pptr["m_FileID"] - 1
            if index < len(externals) and externals[index] not in self.files and externals[index] in self.game.cabs:
                self.bundle(self.game.cabs[externals[index]])
                ref = super().resolve(owner, pptr)
        return ref

    def class_name(self, ref: tuple[str, int]) -> str | None:
        """The script class of a MonoBehaviour, without reading its fields."""
        raw = self.obj(ref).read(check_read=False)
        script = self.script(ref[0], {"m_Script": {"m_FileID": raw.m_Script.m_FileID, "m_PathID": raw.m_Script.m_PathID}})
        return script[1] if script else None

    def behaviours(self, h: Hierarchy, wanted: set[str] | frozenset[str]) -> dict[int, list[tuple[str, dict]]]:
        """transform -> (class, fields) of each MonoBehaviour of a `wanted` class on it."""
        out: dict[int, list[tuple[str, dict]]] = {}
        for tid, node in h.nodes.items():
            for cname, cid in node.components:
                if cname != "MonoBehaviour":
                    continue
                cls = self.class_name((h.key, cid))
                if cls in wanted:
                    out.setdefault(tid, []).append((cls, self.tt((h.key, cid))))
        return out


def load_strings(root: str, language: str = "English") -> dict[str, str]:
    """Text by localization key, in a language as the game names it ("Russian")."""
    env = UnityPy.load(os.path.join(root, DATA, LOCALIZATION))
    table = env.container[language].read_typetree()
    return {e["m_Key"]: (e["m_Languages"][0] if e["m_Languages"] else "") for e in table["m_Entries"]}


def _monobehaviours(assets: Loaded, key: str):
    for pid, obj in assets.objects[key].items():
        if obj.type.name == "MonoBehaviour":
            yield (key, pid)


def survival_conditions(game: Game, assets: Loaded) -> set[tuple[str, int]]:
    """The scene load conditions of Survival's experience modes."""
    for path, bundle in game.containers.items():
        if path.startswith("Assets/ScriptableObjects/Scenes/Conditions/"):
            break
    else:
        raise RuntimeError("no scene load conditions in the game's files")
    for key in assets.bundle(bundle):
        for ref in _monobehaviours(assets, key):
            fields = assets.tt(ref)
            if fields.get("m_Name") == SURVIVAL_MODE and "m_LoadConditions" in fields:
                return {r for c in fields["m_LoadConditions"] if (r := assets.resolve(key, c))}
    raise RuntimeError(f"experience mode {SURVIVAL_MODE} not found")


def scene_sets(game: Game) -> dict[str, SceneSet]:
    """Every scene set, by scene name, with the scenes Survival loads for it."""
    assets = game.assets()
    conditions = survival_conditions(game, assets)
    out: dict[str, SceneSet] = {}
    for path in sorted(p for p in game.containers if p.startswith(SCENE_SETS) and p.endswith(".asset")):
        for key in assets.bundle(game.containers[path]):
            for ref in _monobehaviours(assets, key):
                f = assets.tt(ref)
                if "m_BaseScene" not in f or "m_SceneName" not in f:
                    continue
                guids = [f["m_BaseScene"]["m_AssetGUID"], *(s["m_AssetGUID"] for s in f["m_AdditiveScenes"])]
                guids += [c["m_Scene"]["m_AssetGUID"] for c in f["m_ConditionalScenes"] if assets.resolve(key, c["m_Condition"]) in conditions]
                scenes = [p for g in guids if (p := game.guid_path(g)) and p in game.scene_files]
                if scenes:
                    out[f["m_Name"]] = SceneSet(f["m_Name"], f["m_SceneName"]["m_LocalizationID"], bool(f["m_IsOutdoors"]), scenes)
    return out


def region_maps(game: Game) -> dict[str, RegionMap]:
    """The regions and transition zones with map art, by scene name."""
    assets = game.assets()
    prefabs: dict[str, tuple[str, int]] = {}
    out: dict[str, RegionMap] = {}
    bundles = {b for p, b in game.containers.items() if p.startswith("Assets/ScriptableObjects/Scenes/WorldMap")}
    for bundle in sorted(bundles):
        for key in assets.bundle(bundle):
            for ref in _monobehaviours(assets, key):
                f = assets.tt(ref)
                w = f.get("m_WorldToMap")
                guid = (f.get("m_RegionMap") or {}).get("m_AssetGUID")
                if not w or not guid:
                    continue
                prefab = game.guid_path(guid)
                if prefab is None:
                    continue
                art = region_art(game, assets, prefab, prefabs)
                if art is None:
                    continue
                r = w["m_RadiusOfScene"]
                out[f["m_Name"]] = RegionMap(
                    f["m_Name"], (w["m_CenterOfScene"]["x"], w["m_CenterOfScene"]["z"]), max(r["x"], r["z"]), w["m_Angle"], *art,
                )
    return out


def region_art(game: Game, assets: Loaded, prefab: str, cache: dict) -> tuple[str, str, tuple[float, float]] | None:
    """(background, details, details' share of the art) from a region map prefab: its
    `FogOfWar` names the textures, and the details' widget sits centred on the map's."""
    assets.asset(prefab)
    for k, objects in assets.objects.items():
        bundle = next((o for o in objects.values() if o.type.name == "AssetBundle"), None)
        if bundle is None:
            continue
        container = {p: i["asset"]["m_PathID"] for p, i in bundle.read_typetree()["m_Container"]}
        if prefab not in container:
            continue
        if k not in cache:
            cache[k] = Hierarchy(assets, k)
        h = cache[k]
        root = h.by_go[container[prefab]]
        fog, size = None, {}
        for tid in (root, *h.nodes[root].children):
            for cname, cid in h.nodes[tid].components:
                if cname != "MonoBehaviour":
                    continue
                f = assets.tt((k, cid))
                if "m_MapBackgroundFilename" in f:
                    fog = f
                if "mWidth" in f:
                    size[tid] = (f["mWidth"], f["mHeight"])
        if fog is None or root not in size:
            return None
        child = next((c for c in h.nodes[root].children if h.nodes[c].name == "RegionDetailMap" and c in size), None)
        share = (1.0, 1.0) if child is None else (size[child][0] / size[root][0], size[child][1] / size[root][1])
        return fog["m_MapBackgroundFilename"], fog["m_MapDetailsFilename"], share
    return None


def find_asset(assets: Loaded, path: str) -> tuple[str, int]:
    """The object an asset path names (its first, for a prefab: the root GameObject)."""
    assets.asset(path)
    for key, objects in assets.objects.items():
        bundle = next((o for o in objects.values() if o.type.name == "AssetBundle"), None)
        if bundle is None:
            continue
        for p, info in bundle.read_typetree()["m_Container"]:
            if p == path and info["asset"]["m_PathID"] in objects:
                return key, info["asset"]["m_PathID"]
    raise KeyError(path)


def read_asset(assets: Loaded, path: str):
    key, path_id = find_asset(assets, path)
    return assets.objects[key][path_id]


def prefab(assets: Loaded, path: str) -> tuple[Hierarchy, int]:
    """A prefab's hierarchy and its root transform."""
    key, go = find_asset(assets, path)
    h = Hierarchy(assets, key)
    return h, h.by_go[go]


def map_texture(assets: Loaded, name: str):
    """A map texture (`map_bg_LakeRegion`, ...) as a PIL image."""
    return read_asset(assets, f"{MAP_TEXTURES}{name}.png").read().image
