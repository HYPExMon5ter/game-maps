"""Reading Unity scenes and asset bundles for map rendering: cross-file references,
world transforms, renderers, meshes (decoded with numpy) and material colors.

Game-agnostic; game scripts (e.g. `sunkenland.py`) decide which objects to render.
Everything is read with UnityPy typetrees, so it works for any Unity version UnityPy
supports, as long as the files carry type trees (scenes and bundles always do for
built-in classes such as Transform, MeshFilter, Mesh and Material).
"""
from __future__ import annotations

import base64
import json
import ntpath
import os
import struct
from dataclasses import dataclass, field

import numpy as np
import UnityPy
from PIL import Image
from UnityPy.helpers.ResourceReader import get_resource_data

# Vertex attribute channels (Unity 2018.1+ `VertexAttribute` order).
CH_POSITION, CH_NORMAL, CH_UV0, CH_WEIGHTS, CH_BONES = 0, 1, 4, 12, 13
# `VertexAttributeFormat` -> (numpy dtype, normalize divisor or None).
VERTEX_FORMATS = {
    0: (np.float32, None),
    1: (np.float16, None),
    2: (np.uint8, 255.0),
    3: (np.int8, 127.0),
    4: (np.uint16, 65535.0),
    5: (np.int16, 32767.0),
    6: (np.uint8, None),
    7: (np.int8, None),
    8: (np.uint16, None),
    9: (np.int16, None),
    10: (np.uint32, None),
    11: (np.int32, None),
}
TOPOLOGY_TRIANGLES = 0


def file_key(path: str) -> str:
    """Normalized name a serialized file is referenced by (`externals` paths are
    `sharedassets0.assets`, `archive:/CAB-x/CAB-x`, `Library/unity default resources`, …)."""
    return ntpath.basename(path.replace("/", "\\")).lower()


class Assets:
    """Loaded serialized files with PPtr resolution across them."""

    def __init__(self):
        self.files: dict[str, object] = {}  # key -> SerializedFile
        self.objects: dict[str, dict[int, object]] = {}
        self._externals: dict[str, list[str]] = {}
        self._tt: dict[tuple[str, int], dict] = {}
        self._generator = None
        self._nodes_cache: dict[tuple[str, str], object] = {}
        self._scripts: dict[tuple[str, int], tuple[str, str]] = {}

    def use_game_scripts(self, game_dir: str) -> None:
        """Enables reading MonoBehaviours (script fields) using the game's managed
        assemblies (Mono) or IL2CPP metadata, via TypeTreeGeneratorAPI."""
        from UnityPy.helpers.TypeTreeGenerator import TypeTreeGenerator

        version = next(iter(self.files.values())).unity_version
        self._generator = TypeTreeGenerator(version)
        self._generator.load_local_game(game_dir)

    def script(self, owner: str, behaviour: dict) -> tuple[str, str] | None:
        """(assembly, full class name) of a MonoBehaviour typetree (base fields)."""
        ref = self.resolve(owner, behaviour.get("m_Script", {}))
        if not ref:
            return None
        if ref not in self._scripts:
            s = self.tt(ref)
            name = f"{s['m_Namespace']}.{s['m_ClassName']}" if s.get("m_Namespace") else s["m_ClassName"]
            self._scripts[ref] = (s["m_AssemblyName"], name)
        return self._scripts[ref]

    def behaviour(self, ref: tuple[str, int], only: set[str] | frozenset[str] | None = None) -> tuple[str, dict] | None:
        """(class name, full typetree including script fields) of a MonoBehaviour."""
        key = ("mb", ref)
        if key in self._tt:
            return self._tt[key]
        raw = self.obj(ref).read(check_read=False)
        info = self.script(ref[0], {"m_Script": {"m_FileID": raw.m_Script.m_FileID, "m_PathID": raw.m_Script.m_PathID}})
        if not info:
            self._tt[key] = None
            return None
        if only is not None and info[1] not in only:
            return (info[1], None)
        result = None
        if self._generator is not None:
            try:
                nodes = self._nodes_cache.get(info)
                if nodes is None:
                    nodes = self._generator.get_nodes_up(info[0], info[1])
                    self._nodes_cache[info] = nodes
                result = (info[1], self.obj(ref).read_typetree(nodes))
            except Exception:
                result = (info[1], None)
        else:
            result = (info[1], None)
        self._tt[key] = result
        return result

    def load(self, *paths: str) -> list[str]:
        """Loads files or bundles; returns the keys of the serialized files added."""
        added = []
        for path in paths:
            env = UnityPy.load(path)
            for sf in _serialized_files(env):
                key = file_key(sf.name)
                if key in self.files:
                    continue
                self.files[key] = sf
                self.objects[key] = dict(sf.objects)
                self._externals[key] = [file_key(e.path) for e in sf.externals]
                added.append(key)
        return added

    def externals(self, key: str) -> list[str]:
        """Keys of the files a loaded file refers to."""
        return self._externals[key]

    def resolve(self, owner: str, pptr: dict) -> tuple[str, int] | None:
        """(file key, path id) a PPtr in `owner` points to, if that file is loaded."""
        fid, pid = pptr.get("m_FileID", 0), pptr.get("m_PathID", 0)
        if not pid:
            return None
        if fid == 0:
            key = owner
        else:
            externals = self._externals[owner]
            if fid - 1 >= len(externals):
                return None
            key = externals[fid - 1]
        return (key, pid) if pid in self.objects.get(key, {}) else None

    def obj(self, ref: tuple[str, int]):
        return self.objects[ref[0]][ref[1]]

    def tt(self, ref: tuple[str, int]) -> dict:
        """Typetree of an object, cached."""
        if ref not in self._tt:
            self._tt[ref] = self.obj(ref).read_typetree()
        return self._tt[ref]

    def deref(self, owner: str, pptr: dict) -> tuple[tuple[str, int], dict] | None:
        ref = self.resolve(owner, pptr)
        return (ref, self.tt(ref)) if ref else None


def _serialized_files(env):
    from UnityPy.files import SerializedFile

    out = []

    def walk(f):
        if isinstance(f, SerializedFile):
            out.append(f)
        for child in (getattr(f, "files", None) or {}).values():
            walk(child)

    for f in env.files.values():
        walk(f)
    return out


# --- transforms --------------------------------------------------------------------


def trs_matrix(pos, rot, scale) -> np.ndarray:
    """4x4 matrix from Unity position (x,y,z), rotation quaternion (x,y,z,w), scale."""
    x, y, z, w = rot
    r = np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ],
        dtype=np.float64,
    )
    m = np.eye(4)
    m[:3, :3] = r * np.asarray(scale, dtype=np.float64)[None, :]
    m[:3, 3] = pos
    return m


def local_matrix(t: dict) -> np.ndarray:
    p, r, s = t["m_LocalPosition"], t["m_LocalRotation"], t["m_LocalScale"]
    return trs_matrix((p["x"], p["y"], p["z"]), (r["x"], r["y"], r["z"], r["w"]), (s["x"], s["y"], s["z"]))


@dataclass
class Node:
    """A GameObject with its transform, inside one serialized file."""

    file: str
    go: int
    transform: int
    name: str
    active: bool
    layer: int
    parent: int | None
    children: list[int]
    components: list[tuple[str, int]]  # (class name, path id) in the same file


class Hierarchy:
    """GameObject/Transform tree of one serialized file (a scene or a bundle CAB)."""

    def __init__(self, assets: Assets, key: str):
        self.assets, self.key = assets, key
        self.nodes: dict[int, Node] = {}  # by transform path id
        self.by_go: dict[int, int] = {}
        objs = assets.objects[key]
        transforms = {pid: o for pid, o in objs.items() if o.type.name in ("Transform", "RectTransform")}
        for pid, o in transforms.items():
            t = assets.tt((key, pid))
            go_id = t["m_GameObject"]["m_PathID"]
            go = assets.tt((key, go_id)) if go_id in objs else {"m_Name": "", "m_IsActive": 1, "m_Layer": 0, "m_Component": []}
            comps = []
            for c in go.get("m_Component", []):
                cid = c["component"]["m_PathID"]
                if cid in objs:
                    comps.append((objs[cid].type.name, cid))
            parent = t["m_Father"]["m_PathID"] or None
            self.nodes[pid] = Node(
                key, go_id, pid, go["m_Name"], bool(go["m_IsActive"]), go["m_Layer"], parent if parent in transforms else None,
                [c["m_PathID"] for c in t["m_Children"]], comps,
            )
            self.by_go[go_id] = pid
        self._world: dict[int, np.ndarray] = {}

    def local(self, tid: int) -> np.ndarray:
        return local_matrix(self.assets.tt((self.key, tid)))

    def world(self, tid: int, root: np.ndarray | None = None) -> np.ndarray:
        """World matrix; `root` replaces the matrix above this file's roots (prefabs
        placed under a scene parent)."""
        if tid in self._world:
            m = self._world[tid]
        else:
            n = self.nodes[tid]
            parent = self.world(n.parent) if n.parent else np.eye(4)
            m = parent @ self.local(tid)
            self._world[tid] = m
        return root @ m if root is not None else m

    def path(self, tid: int) -> str:
        names = []
        while tid:
            n = self.nodes[tid]
            names.append(n.name)
            tid = n.parent
        return "/".join(reversed(names))

    def active_in_hierarchy(self, tid: int) -> bool:
        while tid:
            n = self.nodes[tid]
            if not n.active:
                return False
            tid = n.parent
        return True

    def descendants(self, tid: int, active_only: bool = False):
        """`tid` and everything below it; with `active_only`, inactive subtrees are skipped."""
        stack = [tid]
        while stack:
            t = stack.pop()
            if active_only and not self.nodes[t].active:
                continue
            yield t
            stack.extend(c for c in self.nodes[t].children if c in self.nodes)

    def component(self, tid: int, class_name: str) -> dict | None:
        for cname, cid in self.nodes[tid].components:
            if cname == class_name:
                return self.assets.tt((self.key, cid))
        return None

    def roots(self):
        return [t for t, n in self.nodes.items() if n.parent is None]


# --- renderers -----------------------------------------------------------------------


@dataclass
class Renderer:
    mesh: tuple[str, int]
    materials: list[tuple[str, int] | None]
    matrix: np.ndarray
    path: str = ""
    layer: int = 0
    parts: slice = field(default_factory=lambda: slice(None))

    def geometry(self, mesh: MeshData) -> tuple[np.ndarray, list[np.ndarray]]:
        """World vertices and the submeshes owned by this renderer."""
        if self.parts.start is not None and np.array_equal(self.matrix, np.eye(4)):
            pos = mesh.positions
        else:
            pos = (mesh.positions.astype(np.float64) @ self.matrix[:3, :3].T + self.matrix[:3, 3]).astype(np.float32)
        return pos, mesh.submeshes[self.parts]


def lod_excluded_renderers(h: Hierarchy, tid: int, coarsest: bool = False) -> set[tuple[str, int]]:
    """Renderers in every LODGroup below `tid` that aren't in the group's LOD 0 (or, with
    `coarsest`, in its last one)."""
    out = set()
    for t in h.descendants(tid):
        g = h.component(t, "LODGroup")
        if not g or not g.get("m_LODs"):
            continue
        lods = g["m_LODs"][::-1] if coarsest else g["m_LODs"]
        for lod in lods[1:]:
            for r in lod["renderers"]:
                ref = h.assets.resolve(h.key, r["renderer"])
                if ref:
                    out.add(ref)
        for r in lods[0]["renderers"]:
            ref = h.assets.resolve(h.key, r["renderer"])
            out.discard(ref)
    return out


SHADOWS_ONLY = 3  # MeshRenderer.m_CastShadows: casts a shadow, isn't seen


def collect_renderers(h: Hierarchy, tid: int, root: np.ndarray | None = None, include_inactive: bool = False, coarsest: bool = False,
                      shadow_casters: bool = True) -> list[Renderer]:
    """Enabled MeshRenderers (with MeshFilters) below `tid`, LOD 0 only (or the last LOD, with
    `coarsest`); without `shadow_casters`, not those that only cast a shadow."""
    skip = lod_excluded_renderers(h, tid, coarsest)
    out = []
    for t in h.descendants(tid, active_only=not include_inactive):
        n = h.nodes[t]
        mr_id = next((cid for cname, cid in n.components if cname == "MeshRenderer"), None)
        mf = h.component(t, "MeshFilter")
        if mr_id is None or mf is None or (h.key, mr_id) in skip:
            continue
        mr = h.assets.tt((h.key, mr_id))
        if not mr.get("m_Enabled", 1) or (not shadow_casters and mr.get("m_CastShadows") == SHADOWS_ONLY):
            continue
        mesh = h.assets.resolve(h.key, mf["m_Mesh"])
        if not mesh:
            continue
        mats = [h.assets.resolve(h.key, m) for m in mr.get("m_Materials", [])]
        # A static batch already contains positions relative to the batch root
        # (world space for scene batches). Each renderer owns only its range.
        batch = mr.get("m_StaticBatchInfo") or {}
        count = batch.get("subMeshCount", 0)
        if count:
            first = batch["firstSubMesh"]
            parts = slice(first, first + count)
            ref = h.assets.resolve(h.key, mr["m_StaticBatchRoot"])
            matrix = h.world(ref[1], root) if ref else (root if root is not None else np.eye(4))
        else:
            parts = slice(None)
            matrix = h.world(t, root)
        out.append(Renderer(mesh, mats, matrix, h.path(t), n.layer, parts))
    return out


# --- meshes --------------------------------------------------------------------------


@dataclass
class MeshData:
    positions: np.ndarray  # (n, 3) float32
    uv: np.ndarray | None  # (n, 2) float32
    submeshes: list[np.ndarray] = field(default_factory=list)  # (m, 3) uint32 triangles each
    normals: np.ndarray | None = None  # (n, 3) float32, the mesh's own, if it has them


def _channels(assets: Assets, ref: tuple[str, int]):
    """A function reading one vertex channel of a Mesh as [vertices, dimension] float32, or
    None without it; None for a mesh without vertices."""
    m = assets.tt(ref)
    vd = m["m_VertexData"]
    count = vd["m_VertexCount"]
    if not count:
        return None
    data = vd.get("m_DataSize") or b""
    sd = m.get("m_StreamData") or {}
    if sd.get("path"):
        data = get_resource_data(sd["path"], assets.files[ref[0]], sd["offset"], sd["size"])
    if not isinstance(data, (bytes, bytearray, memoryview)):
        data = bytes(data)
    channels = vd["m_Channels"]

    # Stream layout: channels grouped by stream, streams packed and 16-byte aligned.
    stream_count = 1 + max(c["stream"] for c in channels)
    strides, offsets, off = [], [], 0
    for s in range(stream_count):
        stride = sum((c["dimension"] & 0xF) * np.dtype(VERTEX_FORMATS[c["format"]][0]).itemsize for c in channels if c["stream"] == s and c["dimension"])
        strides.append(stride)
        offsets.append(off)
        off = (off + count * stride + 15) & ~15

    def channel(i):
        c = channels[i] if i < len(channels) else None
        if not c or not (c["dimension"] & 0xF):
            return None
        dtype, norm = VERTEX_FORMATS[c["format"]]
        dim = c["dimension"] & 0xF
        stride = strides[c["stream"]]
        buf = np.frombuffer(data, dtype=np.uint8, count=count * stride, offset=offsets[c["stream"]]).reshape(count, stride)
        raw = buf[:, c["offset"] : c["offset"] + dim * np.dtype(dtype).itemsize].copy().view(dtype).reshape(count, dim)
        out = raw.astype(np.float32)
        return out / norm if norm else out

    return channel


def read_mesh(assets: Assets, ref: tuple[str, int]) -> MeshData | None:
    """Decodes a Mesh's positions, UV0 and triangle lists with numpy."""
    m = assets.tt(ref)
    if m.get("m_MeshCompression", 0):
        return _read_mesh_unitypy(assets, ref)
    channel = _channels(assets, ref)
    pos = channel(CH_POSITION) if channel else None
    if pos is None:
        return None
    count = len(pos)
    uv = channel(CH_UV0)
    index_dtype = np.uint16 if m.get("m_IndexFormat", 0) == 0 else np.uint32
    idx_buf = m["m_IndexBuffer"]
    if not isinstance(idx_buf, (bytes, bytearray, memoryview)):
        idx_buf = bytes(idx_buf)
    indices = np.frombuffer(idx_buf, dtype=index_dtype).astype(np.uint32)
    subs = []
    for sm in m["m_SubMeshes"]:
        if sm.get("topology", 0) != TOPOLOGY_TRIANGLES:
            subs.append(np.zeros((0, 3), np.uint32))
            continue
        first = sm["firstByte"] // np.dtype(index_dtype).itemsize
        tri = indices[first : first + sm["indexCount"]]
        tri = tri[: len(tri) // 3 * 3].reshape(-1, 3) + np.uint32(sm.get("baseVertex", 0))
        subs.append(tri[(tri < count).all(axis=1)])
    normals = channel(CH_NORMAL)
    return MeshData(pos[:, :3], uv[:, :2] if uv is not None else None, subs, normals[:, :3] if normals is not None else None)


def _read_mesh_unitypy(assets: Assets, ref) -> MeshData | None:
    from UnityPy.helpers.MeshHelper import MeshHandler

    mesh = assets.obj(ref).read()
    h = MeshHandler(mesh)
    h.process()
    if not h.m_Vertices:
        return None
    pos = np.asarray(h.m_Vertices, dtype=np.float32)[:, :3]
    uv = np.asarray(h.m_UV0, dtype=np.float32)[:, :2] if h.m_UV0 else None
    subs = [np.asarray(t, dtype=np.uint32).reshape(-1, 3) for t in h.get_triangles()]
    normals = np.asarray(h.m_Normals, dtype=np.float32)[:, :3] if h.m_Normals and len(h.m_Normals) == len(pos) else None
    return MeshData(pos, uv, subs, normals)


def read_skin(assets: Assets, ref: tuple[str, int]) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
    """How a Mesh follows its bones: each vertex's weights and the bones they're for
    ([vertices, k] each), and the matrix from the mesh to each bone ([bones, 4, 4])."""
    m = assets.tt(ref)
    if m.get("m_MeshCompression", 0):
        from UnityPy.helpers.MeshHelper import MeshHandler

        h = MeshHandler(assets.obj(ref).read())
        h.process()
        weights, bones = (None if not v else np.asarray(v, dtype=np.float32) for v in (h.m_BoneWeights, h.m_BoneIndices))
    else:
        channel = _channels(assets, ref)
        weights, bones = (channel(CH_WEIGHTS), channel(CH_BONES)) if channel else (None, None)
    if bones is None or not m["m_BindPose"]:
        return None
    if weights is None:  # one bone each
        weights = np.ones((len(bones), 1), np.float32)
    bind = np.array([[[b[f"e{i}{j}"] for j in range(4)] for i in range(4)] for b in m["m_BindPose"]])
    return weights, bones[:, : weights.shape[1]].astype(np.int64), bind


# --- materials -----------------------------------------------------------------------

# Texture/color property names that hold the base (albedo) color, most specific first.
BASE_TEXTURES = ("_BaseColorMap", "_BaseMap", "_MainTex", "_Albedo", "_AlbedoMap", "_Diffuse", "_DiffuseMap", "_MainTexture", "_Main_Albedo_Texture")
CUTOUT_TEXTURE = "_Alpha"
BASE_COLORS = ("_BaseColor", "_Color", "_MainColor", "_AlbedoColor", "_Tint")


@dataclass
class MaterialInfo:
    name: str
    shader: str
    color: tuple[float, float, float, float]
    texture: tuple[str, int] | None
    tiling: tuple[float, float, float, float]  # scale x, y, offset x, y
    transparent: bool
    alpha_clip: float | None
    two_sided: bool
    # A picture of its own that says what's cut out; None: the texture's alpha does.
    cutout: tuple[str, int] | None = None
    # Its float properties by name, for what a game's own shaders read.
    floats: dict = field(default_factory=dict)


def _props(lst) -> dict:
    out = {}
    for item in lst or []:
        if isinstance(item, (list, tuple)) and len(item) == 2:
            out[item[0]] = item[1]
        elif isinstance(item, dict) and "first" in item:
            out[item["first"]] = item["second"]
    return out


def read_material(assets: Assets, ref: tuple[str, int]) -> MaterialInfo:
    m = assets.tt(ref)
    props = m.get("m_SavedProperties", {})
    texs, colors, floats = _props(props.get("m_TexEnvs")), _props(props.get("m_Colors")), _props(props.get("m_Floats"))
    shader = ""
    sh = assets.deref(ref[0], m.get("m_Shader", {}))
    if sh:
        shader = sh[1].get("m_ParsedForm", {}).get("m_Name", "") or sh[1].get("m_Name", "")
    color = (1.0, 1.0, 1.0, 1.0)
    for name in BASE_COLORS:
        if name in colors:
            c = colors[name]
            color = (c["r"], c["g"], c["b"], c["a"])
            break
    texture, tiling = None, (1.0, 1.0, 0.0, 0.0)
    for name in BASE_TEXTURES:
        t = texs.get(name)
        if t:
            r = assets.resolve(ref[0], t["m_Texture"])
            if r:
                texture = r
                tiling = (t["m_Scale"]["x"], t["m_Scale"]["y"], t["m_Offset"]["x"], t["m_Offset"]["y"])
                break
    tags = m.get("stringTagMap") or m.get("m_StringTagMap")
    tags = _props(tags) if tags else {}
    render_queue = m.get("m_CustomRenderQueue", -1)
    transparent = floats.get("_SurfaceType", 0) >= 1 or tags.get("RenderType") == "Transparent" or render_queue >= 2950
    alpha_clip = floats.get("_AlphaCutoff", floats.get("_Cutoff", 0.5)) if floats.get("_AlphaCutoffEnable", floats.get("_AlphaClip", 0)) else None
    # HDRP's name for it, and URP's, where it's the side that's left out (0: neither).
    two_sided = floats.get("_DoubleSidedEnable", 0) >= 1 or floats.get("_Cull", 2) == 0
    cutout = None
    if alpha_clip is not None and CUTOUT_TEXTURE in texs:
        # These keep something else in the texture's alpha. Without the picture nothing is cut out.
        cutout = assets.resolve(ref[0], texs[CUTOUT_TEXTURE]["m_Texture"])
        alpha_clip = alpha_clip if cutout else None
    return MaterialInfo(m.get("m_Name", ""), shader, color, texture, tiling, transparent, alpha_clip, two_sided, cutout, floats)


def read_texture_rgba(assets: Assets, ref: tuple[str, int], size: int) -> np.ndarray | None:
    """A texture decoded and resized to `size`x`size` RGBA (uint8), with row 0 at v = 0: the
    bottom of the picture, as Unity's texture coordinates have it."""
    try:
        img = assets.obj(ref).read().image
    except Exception:
        return None
    if img is None:
        return None
    # Alpha is often how shiny a material is. It may have no say in the colour: where it's
    # close to zero, shrinking the two together leaves bright specks.
    channels = [channel.resize((size, size)) for channel in img.convert("RGBA").split()]
    return np.asarray(Image.merge("RGBA", channels), dtype=np.uint8)[::-1]


def addressables_catalog(path: str) -> tuple[dict[str, list[str]], list[str]]:
    """Decodes an Addressables `catalog.json`: string keys (asset GUIDs, addresses)
    to internal ids (asset paths, bundle paths), plus every internal id."""
    with open(path, encoding="utf-8") as f:
        c = json.load(f)
    keys = base64.b64decode(c["m_KeyDataString"])
    buckets = base64.b64decode(c["m_BucketDataString"])
    entries = base64.b64decode(c["m_EntryDataString"])

    def read_key(off: int):
        kind = keys[off]
        if kind in (0, 1):  # ASCII / UTF-16 string
            n = struct.unpack_from("<i", keys, off + 1)[0]
            raw = keys[off + 5 : off + 5 + n]
            return raw.decode("ascii" if kind == 0 else "utf-16-le")
        return None

    ids = c["m_InternalIds"]
    entry_count = struct.unpack_from("<i", entries, 0)[0]
    entry_ids = [struct.unpack_from("<7i", entries, 4 + i * 28)[0] for i in range(entry_count)]
    out: dict[str, list[str]] = {}
    off = 4
    for _ in range(struct.unpack_from("<i", buckets, 0)[0]):
        data_off, count = struct.unpack_from("<ii", buckets, off)
        off += 8
        members = struct.unpack_from(f"<{count}i", buckets, off)
        off += 4 * count
        key = read_key(data_off)
        if key is not None:
            out[key] = [ids[entry_ids[e]] for e in members]
    return out, ids


def bundle_files(directory: str, prefix: str) -> list[str]:
    return sorted(os.path.join(directory, f) for f in os.listdir(directory) if f.startswith(prefix) and f.endswith(".bundle"))
