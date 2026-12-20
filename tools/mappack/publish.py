"""Publish map data so every installed Game Maps picks it up automatically.

A map pack is everything under games/<id>/ that is generated from the game (tiles,
icons, pins), zipped. The app ships game.json itself. Packs live on the `maps` GitHub
release (a pre-release, so it never becomes the app's "latest" release), next to
maps.json, which lists the current pack per game. Installed apps check it every 30
minutes and whenever a game starts, and install new packs on their own.

Usage (needs the GitHub CLI, logged in):
    python -I tools/mappack/publish.py sons-of-the-forest
    python -I tools/mappack/publish.py --all
    python -I tools/mappack/publish.py --source-root target/verified grounded-2 --dry-run
    python -I tools/mappack/publish.py sons-of-the-forest --dry-run   # build and check, upload nothing

Packs are built reproducibly, so a game whose map data hasn't changed is skipped
(users don't re-download identical maps). Use --force to publish anyway.

Each pack records the Steam build it was made from, so the app can tell players when the
game has moved on, and its pin counts. Before anything is uploaded, a pack is checked
against what's published and what the released app knows, and any of these stops it
(--force publishes anyway):
- a category lost more than 30% of its pins (a generator broken by a game update),
- a part of the published pack is missing (a folder such as nav/ or a zoom level, or an
  optional part): the checkout's data is incomplete or older,
- its pins use a category, or its biomes an id or name, that the latest app release's
  game.json doesn't have: players would get pins they can't hide. Release the app first.

A map's optional parts (EXTRAS: `3d/`, the 3D view's data, and `guide/`, the data of a
game's guide add-ons) are left out of its pack and published as packs of their own
(`<game>-<part>-<version>.zip`, listed under the game's `extras` in maps.json). The app
downloads one only when the player asks for it, so the map stays small for everyone else.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
GAMES_DIR = os.path.join(ROOT, "games")
DEFAULT_REPO = "HYPExMon5ter/game-maps"
RELEASE_TAG = "maps"
MANIFEST = "maps.json"
# Shipped with the app, or only used during development.
EXCLUDE = {"game.json", "preview.png", "preview-caves.png"}
# Generator inputs that one tools/mapgen step leaves for another, and the marker icons drawn for
# the game (`markers/`, made into the pack's `icons/` by tools/mapgen/markers.py).
EXCLUDE_DIRS = ("build/", "markers/")
# Optional parts of a map: folders published as packs of their own (see the docstring).
EXTRAS = ("3d", "guide")
# Already compressed; storing them avoids wasted CPU for no gain.
STORED_EXTENSIONS = {".webp", ".png", ".jpg", ".jpeg"}
# Fixed entry timestamp, so identical files always produce an identical zip.
ZIP_DATE = (1980, 1, 1, 0, 0, 0)
# Commands run without a console window of their own (the scheduled job has none).
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def pack_files(game_dir: str, extra: str | None = None) -> list[tuple[str, str]]:
    """(absolute path, archive name) for every file that belongs in the map's pack, or
    in the pack of one of its optional parts."""
    files = []
    for dirpath, _, names in os.walk(game_dir):
        for name in names:
            path = os.path.join(dirpath, name)
            rel = os.path.relpath(path, game_dir).replace(os.sep, "/")
            if rel in EXCLUDE or rel.startswith(EXCLUDE_DIRS):
                continue
            part = next((e for e in EXTRAS if rel.startswith(e + "/")), None)
            if part == extra:
                files.append((path, rel))
    files.sort(key=lambda f: f[1])
    return files


def has_pack_source(folder: str) -> bool:
    return os.path.isdir(os.path.join(folder, "tiles")) or os.path.isfile(os.path.join(folder, "icons", "kinds.json"))


MARKER_REF = re.compile(r"game:(?:item-)?marker-[A-Za-z0-9_-]+")


def marker_refs(markers: object) -> set[str]:
    """Every picture a marker set (`icons/markers.json`) names, which must all be its own."""
    if not isinstance(markers, dict) or not isinstance(markers.get("categories"), dict):
        raise ValueError("invalid marker set")
    refs = list(markers["categories"].values())
    refs += [markers[k] for k in ("player", "friend") if k in markers]
    players = markers.get("players", [])
    if not isinstance(players, list) or not all(isinstance(p, dict) and isinstance(p.get("name"), str) for p in players):
        raise ValueError("invalid marker set: players")
    refs += [p.get("icon") for p in players]
    pointing = markers.get("pointing", [])
    if not all(isinstance(ref, str) and MARKER_REF.fullmatch(ref) for ref in [*refs, *pointing]):
        raise ValueError("invalid marker references")
    if not set(pointing) <= set(refs):
        raise ValueError("the marker set turns a picture it doesn't use")
    return set(refs)


def check_world_icons(folder: str, files: list[tuple[str, str]]) -> None:
    """A generated world's pack must be self-contained art, never a player's world."""
    def read(path):
        with open(os.path.join(folder, path), encoding="utf-8") as f:
            return json.load(f)

    try:
        if not read("game.json").get("worldMaps"):
            raise ValueError("only generated worlds support icon-only packs")
        lists = {name: read(name) for name in ("icons/kinds.json", "icons/creatures.json")}
        index = read("icons/game/index.json")
        for icons in lists.values():
            if not isinstance(icons, dict) or not icons or not all(
                name.strip() and isinstance(ref, str) and re.fullmatch(r"game:(item|creature)-[A-Za-z0-9_-]+", ref)
                for name, ref in icons.items()
            ):
                raise ValueError("invalid icon references")
        icons = {ref.removeprefix("game:") for refs in lists.values() for ref in refs.values()}
        # The game's own marker for each category and for people (tools/mapgen/markers.py).
        markers = read("icons/markers.json") if os.path.isfile(os.path.join(folder, "icons", "markers.json")) else None
        if markers is not None:
            refs = marker_refs(markers)
            icons |= {ref.removeprefix("game:") for ref in refs}
            lists["icons/markers.json"] = markers
        if sorted(icons) != index:
            raise ValueError("the pictures do not match the icon index")
        expected = {*lists, "icons/game/index.json"} | {f"icons/game/{name}.png" for name in icons}
        if {rel for _, rel in files} != expected:
            raise ValueError("missing or unexpected files in the artwork")
        for path, rel in files:
            if rel.endswith(".png"):
                with open(path, "rb") as f:
                    if f.read(8) != b"\x89PNG\r\n\x1a\n":
                        raise ValueError(f"{rel} is not a PNG")
    except (OSError, ValueError) as e:
        raise SystemExit(f"{folder}: invalid icon pack: {e}") from e


def build_pack(game_dir: str, out_path: str, extra: str | None = None) -> dict:
    files = pack_files(game_dir, extra)
    if extra is None and os.path.isfile(os.path.join(game_dir, "icons", "kinds.json")):
        check_world_icons(game_dir, files)
    elif extra is None and not any(rel.startswith("tiles/") for _, rel in files):
        raise SystemExit(f"{game_dir} has no tiles/; generate them with tools/mapgen first")
    # Written to the file itself and hashed afterwards: zipfile lays entries out differently
    # in something it can't seek in, which would make every unchanged pack look new.
    with zipfile.ZipFile(out_path, "w") as zf:
        for path, rel in files:
            ext = os.path.splitext(rel)[1].lower()
            info = zipfile.ZipInfo(rel, date_time=ZIP_DATE)
            info.compress_type = zipfile.ZIP_STORED if ext in STORED_EXTENSIONS else zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            with open(path, "rb") as f:
                zf.writestr(info, f.read())
    with open(out_path, "rb") as f:
        digest = hashlib.file_digest(f, "sha256")
    return {"sha256": digest.hexdigest(), "size": os.path.getsize(out_path), "files": len(files)}


# A category that loses more than this share of its pins stops the publish.
MAX_PIN_DROP = 0.3
STEAM_LIBRARIES = (r"D:\SteamLibrary\steamapps", r"C:\Program Files (x86)\Steam\steamapps")
# Where Steam lists every library it has, wherever the games were installed.
STEAM_LIBRARY_LIST = r"C:\Program Files (x86)\Steam\steamapps\libraryfolders.vdf"


def listed_libraries(vdf: str) -> list[str]:
    """The `steamapps` folders of the libraries in a `libraryfolders.vdf`."""
    folders = []
    for line in vdf.splitlines():
        parts = [p for p in line.split('"') if p.strip()]
        if len(parts) >= 2 and parts[0] == "path":
            folders.append(os.path.join(parts[1].replace("\\\\", "\\"), "steamapps"))
    return folders


def steam_libraries() -> list[str]:
    """Where to look for installed games: `STEAM_LIBRARIES` if set, else the usual places and what Steam lists."""
    if os.environ.get("STEAM_LIBRARIES"):
        return os.environ["STEAM_LIBRARIES"].split(os.pathsep)
    libraries = list(STEAM_LIBRARIES)
    try:
        with open(STEAM_LIBRARY_LIST, encoding="utf-8") as f:
            libraries += [folder for folder in listed_libraries(f.read()) if folder not in libraries]
    except OSError:
        pass
    return libraries


def app_state(game_dir: str) -> dict[str, str] | None:
    """The top-level fields of a game's Steam appmanifest (`buildid`, `StateFlags`,
    `installdir`...), plus `library`: the steamapps folder it's in. None if it isn't
    installed here."""
    with open(os.path.join(game_dir, "game.json"), encoding="utf-8") as f:
        app_id = json.load(f).get("steamAppId")
    for library in steam_libraries():
        path = os.path.join(library, f"appmanifest_{app_id}.acf")
        if os.path.exists(path):
            fields = {"library": library}
            with open(path, encoding="utf-8") as f:
                for line in f:
                    parts = [p for p in line.split('"') if p.strip()]
                    if len(parts) >= 2:
                        fields.setdefault(parts[0], parts[1])
            return fields
    return None


def game_build(game_dir: str) -> str | None:
    """The installed Steam build of a game, from its appmanifest. None if it isn't installed here."""
    return (app_state(game_dir) or {}).get("buildid")


def pin_counts(game_dir: str) -> dict[str, int]:
    """Pins per category. Installed icon packs carry no world data."""
    if os.path.isfile(os.path.join(game_dir, "icons", "kinds.json")):
        return {}
    with open(os.path.join(game_dir, "pins.json"), encoding="utf-8") as f:
        pins = json.load(f).get("pins", [])
    counts: dict[str, int] = {}
    for pin in pins:
        counts[pin["category"]] = counts.get(pin["category"], 0) + 1
    return counts


def lost_pins(before: dict[str, int], after: dict[str, int]) -> list[str]:
    """Categories that shrank too much to be a real change to the game."""
    return [f"{c}: {n} -> {after.get(c, 0)}" for c, n in sorted(before.items()) if after.get(c, 0) < n * (1 - MAX_PIN_DROP)]


def parts(names: list[str]) -> set[str]:
    """What a pack is made of, to tell when one comes out without something: its top-level
    files, and its folders down to the second level (`nav`, `tiles/3`, `tiles/caves`)."""
    found = set()
    for name in names:
        folders = name.split("/")[:-1]
        if not folders:
            found.add(name)
        for depth in range(1, min(len(folders), 2) + 1):
            found.add("/".join(folders[:depth]))
    return found


def published_parts(url: str) -> set[str]:
    """The parts of a published pack (see `parts`), from the pack itself."""
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "pack.zip")
        with urllib.request.urlopen(url, timeout=60) as response, open(path, "wb") as f:
            while chunk := response.read(1 << 20):
                f.write(chunk)
        with zipfile.ZipFile(path) as zf:
            return parts(zf.namelist())


def released_definition(game: str) -> dict | None:
    """The game's `game.json` as the latest app release has it (from the newest `v*` tag),
    which is what players have. None if no release has the game yet."""
    tags = git("tag", "--list", "v*", "--sort=-v:refname").stdout.split()
    if not tags:
        raise SystemExit("no app release tag (v*) in this checkout, so the released app's categories can't be checked; run `git fetch --tags`")
    shown = git("show", f"{tags[0]}:games/{game}/game.json")
    return json.loads(shown.stdout) if shown.returncode == 0 else None


def unknown_to_app(definition: dict, game_dir: str) -> list[str]:
    """What the map uses that the released app's `game.json` doesn't have: pin categories,
    and biome ids or names (`biomes.json`). The app shows a pin in an unknown category as a
    plain pin that can't be hidden."""
    problems = []
    known = {c["id"] for c in definition.get("categories", [])}
    for category in sorted(set(pin_counts(game_dir)) - known):
        problems.append(f"category {category!r} isn't in the released app")
    biomes_path = os.path.join(game_dir, "biomes.json")
    if os.path.exists(biomes_path):
        with open(biomes_path, encoding="utf-8") as f:
            biomes = json.load(f).get("biomes", {})
        names = {str(b["id"]): b["name"] for b in definition.get("biomes", [])}
        for biome_id, biome in sorted(biomes.items()):
            if names.get(biome_id) != biome.get("name"):
                problems.append(f"biome {biome_id} {biome.get('name')!r} isn't in the released app (it has {names.get(biome_id)!r})")
    return problems


def map_needs_publish(current: dict | None, sha256: str, build: str | None, force: bool, regenerated: bool) -> bool:
    """Whether the map pack goes out. An unchanged pack goes out again only when it was just
    regenerated from a game that has updated since: under a new version, so installed apps
    take it and record the build they now match (that's what clears their warning)."""
    if force or not current or current.get("sha256") != sha256:
        return True
    return regenerated and build is not None and current.get("gameBuild") != build


def gh(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(["gh", *args], check=check, capture_output=True, text=True, creationflags=NO_WINDOW)


def git(*args: str, check: bool = False) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", ROOT, *args], check=check, capture_output=True, text=True, creationflags=NO_WINDOW)


def parse_manifest(text: str) -> dict:
    """maps.json as published. Anything else stops the run: publishing on top of a manifest
    that couldn't be read would drop every other game from it."""
    try:
        manifest = json.loads(text)
    except json.JSONDecodeError as e:
        raise SystemExit(f"the published {MANIFEST} is not valid JSON ({e}); nothing was uploaded")
    if not isinstance(manifest, dict) or not isinstance(manifest.get("packs"), dict):
        raise SystemExit(f"the published {MANIFEST} has no list of packs; nothing was uploaded")
    return manifest


def fetch_manifest(repo: str) -> dict:
    """Current maps.json, creating the `maps` release on first use. Empty only when there
    is none yet: a manifest that's there but can't be fetched stops the run."""
    assets = gh("release", "view", RELEASE_TAG, "--repo", repo, "--json", "assets", "--jq", ".assets[].name", check=False)
    if assets.returncode != 0:
        if "release not found" not in assets.stderr.lower():
            raise SystemExit(f"could not look up the '{RELEASE_TAG}' release on {repo}: {assets.stderr.strip()}")
        print(f"creating release '{RELEASE_TAG}' on {repo}")
        gh("release", "create", RELEASE_TAG, "--repo", repo, "--prerelease", "--title", "Map data",
           "--notes", "Map data downloaded automatically by the Game Maps app. Managed by tools/mappack/publish.py.")
        return {"packs": {}}
    if MANIFEST not in assets.stdout.split():
        return {"packs": {}}
    res = gh("release", "download", RELEASE_TAG, "--repo", repo, "--pattern", MANIFEST, "--output", "-", check=False)
    if res.returncode != 0:
        raise SystemExit(f"could not download the published {MANIFEST}: {res.stderr.strip()}; nothing was uploaded")
    return parse_manifest(res.stdout)


def manifest_url(repo: str) -> str:
    return f"https://github.com/{repo}/releases/download/{RELEASE_TAG}/{MANIFEST}"


def public_manifest(repo: str) -> dict:
    """maps.json as apps download it: read-only, no login needed."""
    try:
        with urllib.request.urlopen(manifest_url(repo), timeout=30) as response:
            return parse_manifest(response.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return {"packs": {}}
        raise SystemExit(f"could not download the published {MANIFEST}: {e}")
    except urllib.error.URLError as e:
        raise SystemExit(f"could not download the published {MANIFEST}: {e.reason}")


def upload_manifest(repo: str, manifest: dict) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, MANIFEST)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=2)
        gh("release", "upload", RELEASE_TAG, path, "--repo", repo, "--clobber")


def prune_old_packs(repo: str, game: str, keep: set[str]) -> None:
    """Deletes a game's older pack zips. The one replaced last is kept, so apps that
    were mid-download when the manifest changed can still finish."""
    extras_pat = "|".join(re.escape(e) for e in EXTRAS)
    pattern = re.compile(rf"^{re.escape(game)}-(?:(?:{extras_pat})-)?\d+(?:\.\d+)*\.zip$")
    names = gh("release", "view", RELEASE_TAG, "--repo", repo, "--json", "assets", "--jq", ".assets[].name").stdout.split()
    for name in names:
        if pattern.match(name) and name not in keep:
            gh("release", "delete-asset", RELEASE_TAG, name, "--repo", repo, "--yes")
            print(f"  removed old pack {name}")


def published(repo: str, zip_path: str, info: dict) -> dict:
    """Uploads a pack; returns its manifest fields."""
    gh("release", "upload", RELEASE_TAG, zip_path, "--repo", repo, "--clobber")
    name = os.path.basename(zip_path)
    return {"url": f"https://github.com/{repo}/releases/download/{RELEASE_TAG}/{name}", "sha256": info["sha256"], "size": info["size"]}


def zip_name(entry: dict | None) -> set[str]:
    return {entry["url"].rsplit("/", 1)[-1]} if entry else set()


def all_games() -> list[str]:
    return sorted(d for d in os.listdir(GAMES_DIR) if os.path.isfile(os.path.join(GAMES_DIR, d, "game.json")))


def publish_game(game: str, game_dir: str, manifest: dict, version: str, repo: str, *, force: bool = False,
                 regenerated: bool = False, dry_run: bool = False) -> bool:
    """Builds a game's packs from `game_dir`, checks them, and publishes what changed.
    Returns whether anything was (or, in a dry run, would be) published. A check that fails
    raises SystemExit before anything is uploaded.

    `regenerated`: the data was just made from the installed game, so an unchanged pack is
    published again when that game's build has moved on (see `map_needs_publish`)."""
    out_dir = os.path.join(ROOT, "target", "mappacks")
    os.makedirs(out_dir, exist_ok=True)
    zip_path = os.path.join(out_dir, f"{game}-{version}.zip")
    info = build_pack(game_dir, zip_path)
    print(f"{game}: {info['files']} files, {info['size'] / 1e6:.1f} MB")
    extras = {}
    for extra in EXTRAS:
        if pack_files(game_dir, extra):
            path = os.path.join(out_dir, f"{game}-{extra}-{version}.zip")
            extras[extra] = (path, build_pack(game_dir, path, extra))
            print(f"  {extra}: {extras[extra][1]['files']} files, {extras[extra][1]['size'] / 1e6:.1f} MB")

    current = manifest["packs"].get(game)
    counts = pin_counts(game_dir)
    problems = [f"pins went missing: {lost}" for lost in lost_pins((current or {}).get("pinCounts", {}), counts)]
    if current:
        if current.get("sha256") != info["sha256"]:
            with zipfile.ZipFile(zip_path) as zf:
                missing = published_parts(current["url"]) - parts(zf.namelist())
            problems += [f"the published pack has {part}, this one doesn't" for part in sorted(missing)]
        problems += [f"the published pack has the optional part {extra}, this one doesn't" for extra in sorted(set(current.get("extras", {})) - set(extras))]
    definition = released_definition(game)
    if definition is not None:
        problems += unknown_to_app(definition, game_dir)
    if problems and not force:
        raise SystemExit(f"{game}: not published (--force to publish anyway):\n  " + "\n  ".join(problems))

    build = game_build(game_dir)
    if build is None:
        # Published all the same (the map may be right), but it has to be seen: without a
        # build the app can't warn that the game has updated since.
        print(f"  WARNING: {game} isn't installed in a Steam library that was found, so its pack says nothing about the game version it was made from. Set STEAM_LIBRARIES to its steamapps folder.", file=sys.stderr)
    upload = (lambda path, extra_info: {}) if dry_run else (lambda path, extra_info: published(repo, path, extra_info))
    verb = "would publish" if dry_run else "published"
    entry = dict(current or {})
    changed = False
    if map_needs_publish(current, info["sha256"], build, force, regenerated):
        unchanged = bool(current) and current.get("sha256") == info["sha256"]
        entry.update(version=version, **upload(zip_path, info), gameBuild=build, pinCounts=counts)
        changed = True
        print(f"  map: {verb} version {version}" + (f" (unchanged, for game build {build})" if unchanged and not force else ""))
    else:
        print("  map: unchanged since the last publish, skipped")
    old_extras = (current or {}).get("extras", {})
    entry["extras"] = {}
    for extra, (path, extra_info) in extras.items():
        old = old_extras.get(extra)
        if old and old.get("sha256") == extra_info["sha256"] and not force:
            entry["extras"][extra] = old
            print(f"  {extra}: unchanged since the last publish, skipped")
            continue
        entry["extras"][extra] = {"version": version, **upload(path, extra_info)}
        changed = True
        print(f"  {extra}: {verb} version {version}")
    if not entry["extras"]:
        del entry["extras"]
    changed |= set(entry.get("extras", {})) != set(old_extras)
    if not changed or dry_run:
        if dry_run:
            for path in [zip_path] + [p for p, _ in extras.values()]:
                print(f"  built {path}")
        return changed
    manifest["packs"][game] = entry
    upload_manifest(repo, manifest)
    # The ones replaced last are kept, so apps that were mid-download can finish, plus
    # every zip referenced by any game in the manifest.
    keep = zip_name(entry) | zip_name(current)
    for pack in manifest["packs"].values():
        keep |= zip_name(pack)
        for ex in pack.get("extras", {}).values():
            keep |= zip_name(ex)
    for extra in set(entry.get("extras", {})) | set(old_extras):
        keep |= zip_name(entry.get("extras", {}).get(extra)) | zip_name(old_extras.get(extra))
    prune_old_packs(repo, game, keep)
    return True


def source_games(root: str, requested: list[str], include_all: bool) -> list[tuple[str, str]]:
    """Resolve every source before uploading anything. Staged data must belong to
    a known game and carry the same definition that ships in this checkout."""
    known = all_games()
    if include_all:
        requested = [g for g in known if has_pack_source(os.path.join(root, g))]
    if not requested:
        raise SystemExit(f"no maps found in {root}")
    sources = []
    for game in dict.fromkeys(requested):
        if game not in known:
            raise SystemExit(f"unknown game: {game} (known: {', '.join(known)})")
        folder = os.path.join(root, game)
        if not has_pack_source(folder):
            raise SystemExit(f"{folder} has no tiles/; generate them with tools/mapgen first")
        definition = os.path.join(folder, "game.json")
        if not os.path.isfile(definition):
            raise SystemExit(f"{folder} is missing game.json")
        with open(definition, encoding="utf-8") as staged, open(os.path.join(GAMES_DIR, game, "game.json"), encoding="utf-8") as bundled:
            game_definition = json.load(staged)
            if game_definition != json.load(bundled):
                raise SystemExit(f"{folder}/game.json differs from the bundled definition")
        if game_definition.get("worldMaps"):
            check_world_icons(folder, pack_files(folder))
        sources.append((game, folder))
    return sources


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("games", nargs="*", help="game ids (folders under games/)")
    ap.add_argument("--all", action="store_true", help="publish every game that has map data")
    ap.add_argument("--source-root", default=GAMES_DIR, type=os.path.abspath,
                    help="directory with verified <game-id>/ subfolders (default: games/)")
    ap.add_argument("--repo", default=DEFAULT_REPO)
    ap.add_argument("--force", action="store_true", help="publish even if the map data is unchanged or a check fails")
    ap.add_argument("--dry-run", action="store_true", help="build and check packs without uploading")
    args = ap.parse_args()

    if not args.all and not args.games:
        ap.error(f"name a game ({', '.join(all_games())}) or pass --all")
    games = source_games(args.source_root, args.games, args.all)

    manifest = public_manifest(args.repo) if args.dry_run else fetch_manifest(args.repo)
    version = dt.datetime.now(dt.timezone.utc).strftime("%Y.%m.%d.%H%M%S")
    for game, folder in games:
        publish_game(game, folder, manifest, version, args.repo, force=args.force, dry_run=args.dry_run)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as e:
        sys.exit(f"gh {' '.join(e.cmd[1:])} failed:\n{e.stderr}")
