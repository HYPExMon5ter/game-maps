"""Regenerates and publishes the maps a game update has left behind, with no one there.

Meant to run on a schedule on the machine the games are installed on (see
docs/releasing.md, "Updating maps automatically"). For each game with a published map pack
whose installed Steam build differs from the one the pack was made from:

1. Runs the game's generators (`RECIPES`) into a folder of its own,
   `target/regenerate/<game>/out`, never into games/<game>/, whose generated data differs
   per checkout and may be older or incomplete. Unreal games' type mappings are taken from
   the game first (`mappings.py`).
2. Publishes the result with publish.py's checks: pins lost, a part of the published pack
   missing, categories or biomes the released app doesn't know. A result identical to the
   published pack goes out again too (the update changed nothing on the map), so installed
   apps record the new build and stop warning players.
3. When pins.json changed, opens a pull request with it, so the repository catches up.

A game whose pins need an in-game export has no recipe: the job only says it's out of date.
Whatever fails publishes nothing and says why, in a Windows notification and in
`target/regenerate/regenerate.log` (each game's generator output is in
`target/regenerate/<game>/generate.log`). A game that failed isn't tried again for the same
build until the code changes (a new commit) or --retry is given. Nothing runs while one of
the games is running.

Run it from a checkout of its own with the map tools' virtual environment (docs/development.md,
"Map data"):

    .venv/Scripts/python -I tools/mappack/regenerate.py                 # out-of-date maps
    .venv/Scripts/python -I tools/mappack/regenerate.py enshrouded --dry-run   # regenerate and check one, upload nothing
    .venv/Scripts/pythonw -I tools/mappack/regenerate.py --update       # the scheduled task: moves to origin/master first
"""
from __future__ import annotations

import argparse
import datetime as dt
import glob
import json
import os
import shutil
import subprocess
import sys
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mappings  # noqa: E402
import publish  # noqa: E402
from publish import DEFAULT_REPO, GAMES_DIR, NO_WINDOW, ROOT  # noqa: E402

WORK = os.path.join(ROOT, "target", "regenerate")
LOG = os.path.join(WORK, "regenerate.log")
STATE = os.path.join(WORK, "state.json")
# A generator that runs longer than this is taken to be stuck.
STEP_TIMEOUT = 2 * 60 * 60
# Steam's StateFlags for a game that's fully installed (not waiting for or in an update).
STEAM_FULLY_INSTALLED = "4"

# How each game's map data is made from the installed game, step by step: {python} is the
# map tools' Python, {install} the game's folder, {data} a scratch folder, {out} the map
# folder that gets published, {mappings} the game's type mappings, {oodle} an Oodle library.
# The 3D view's models are packed by a script of the app's, which needs its packages.
PACKER = ("model packer", ["bun", "install", "--frozen-lockfile", "--cwd", "apps/overlay"])


def markers(game: str) -> tuple[str, list[str]]:
    """The game's marker set, last: it uses the icons the steps before exported. Its drawn
    icons are rasterized by a script of the app's, which needs its packages (`PACKER`)."""
    return ("markers", ["{python}", "-I", "tools/mapgen/markers.py", game, "--game", "{install}", "--out", "{out}"])


RECIPES: dict[str, list[tuple[str, list[str]]]] = {
    "valheim": [
        PACKER,
        ("icons", ["{python}", "-I", "tools/mapgen/world_icons.py", "valheim", "--game", "{install}", "--out", "{out}"]),
        markers("valheim"),
    ],
    "stranded-deep": [
        PACKER,
        ("icons", ["{python}", "-I", "tools/mapgen/world_icons.py", "stranded-deep", "--game", "{install}", "--out", "{out}"]),
        markers("stranded-deep"),
    ],
    "sunkenland": [
        PACKER,
        ("world export", ["{python}", "-I", "tools/mapgen/sunkenland.py", "--game", "{install}", "--export-world", "{data}/world.json"]),
        ("map", ["{python}", "-I", "tools/mapgen/sunkenland.py", "--game", "{install}", "--out", "{out}", "--locations", "{data}/world.json"]),
        ("pins", ["{python}", "-I", "tools/pins/sunkenland.py", "--out", "{out}", "{data}/world.json"]),
        markers("sunkenland"),
    ],
    "enshrouded": [
        PACKER,
        ("extract", ["cargo", "run", "--release", "--manifest-path", "tools/mapgen/enshrouded-extract/Cargo.toml", "--", "--game", "{install}", "export", "--out", "{data}"]),
        ("map", ["{python}", "-I", "tools/mapgen/enshrouded.py", "--data", "{data}", "--out", "{out}"]),
        ("pins", ["{python}", "-I", "tools/pins/enshrouded.py", "--out", "{out}", "{data}/world.json"]),
        markers("enshrouded"),
    ],
    "subnautica-2": [
        PACKER,
        ("extract", ["dotnet", "run", "-c", "Release", "--project", "tools/mapgen/subnautica2-extract", "--", "--game", "{install}", "--mappings", "{mappings}", "--oodle", "{oodle}", "--out", "{data}"]),
        ("map", ["{python}", "-I", "tools/mapgen/subnautica2.py", "--data", "{data}", "--out", "{out}"]),
        ("pins", ["{python}", "-I", "tools/pins/subnautica2.py", "--out", "{out}", "{data}/world.json"]),
        markers("subnautica-2"),
    ],
    # The layout stays the agent's (atlas.json) and the app's (game.json's projection): a
    # game update that adds a scene stops the map step until both are released anew.
    "the-long-dark": [
        PACKER,
        ("world export", ["{python}", "-I", "tools/mapgen/tld.py", "--game", "{install}", "--work", "{data}/build", "--export-world", "{data}/world.json"]),
        ("map", ["{python}", "-I", "tools/mapgen/tld.py", "--game", "{install}", "--work", "{data}/build", "--out", "{out}", "--layout", "games/the-long-dark/atlas.json"]),
        ("pins", ["{python}", "-I", "tools/pins/tld.py", "--out", "{out}", "{data}/world.json"]),
        markers("the-long-dark"),
    ],
}


class Failed(Exception):
    """A game's map can't be published this time; the message says why."""


def decide(entry: dict | None, steam: dict | None, has_recipe: bool, previous: dict, commit: str, retry: bool, named: bool) -> str:
    """What to do about one game: "not published", "not installed", "updating" (Steam is
    busy with it), "up to date", "skip" (it already failed for this build and code, or was
    reported for this build), "manual" (out of date, and its pins need an in-game export)
    or "regenerate". A game named on the command line is regenerated even when it's up to
    date."""
    if entry is None:
        return "not published"
    if steam is None:
        return "not installed"
    if steam.get("StateFlags") != STEAM_FULLY_INSTALLED:
        return "updating"
    if steam.get("buildid") == entry.get("gameBuild") and not (named and has_recipe):
        return "up to date"
    if previous.get("build") == steam["buildid"] and not (retry or named):
        if previous.get("outcome") == "failed" and previous.get("commit") == commit:
            return "skip"
        if previous.get("outcome") == "manual" and not has_recipe:
            return "skip"
    return "regenerate" if has_recipe else "manual"


def expand(command: list[str], values: dict[str, str]) -> list[str]:
    return [arg.format(**values) for arg in command]


def last_lines(text: str, count: int = 3) -> str:
    return " / ".join([line.strip() for line in text.splitlines() if line.strip()][-count:])


def find_oodle() -> str | None:
    """An Oodle library from any installed game (Unreal games link theirs into the exe, so
    another game's has to do)."""
    for library in publish.steam_libraries():
        for pattern in ("*/oo2core_*_win64.dll", "*/*/oo2core_*_win64.dll"):
            found = sorted(glob.glob(os.path.join(library, "common", pattern)))
            if found:
                return found[-1]
    return None


def running_games() -> list[str]:
    processes = subprocess.run(["tasklist", "/FO", "CSV", "/NH"], capture_output=True, text=True, creationflags=NO_WINDOW).stdout.lower()
    names = []
    for game in publish.all_games():
        with open(os.path.join(GAMES_DIR, game, "game.json"), encoding="utf-8") as f:
            definition = json.load(f)
        if f'"{definition["process"].lower()}"' in processes:
            names.append(definition["name"])
    return names


def notify(title: str, text: str) -> None:
    """A Windows notification. Windows PowerShell (not pwsh) has the WinRT types for it."""
    script = (
        "$m = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime];"
        "$x = $m::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);"
        "$t = $x.GetElementsByTagName('text');"
        "$t.Item(0).AppendChild($x.CreateTextNode($env:TOAST_TITLE)) > $null;"
        "$t.Item(1).AppendChild($x.CreateTextNode($env:TOAST_TEXT)) > $null;"
        "$m::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe')"
        ".Show([Windows.UI.Notifications.ToastNotification]::new($x))"
    )
    env = {**os.environ, "TOAST_TITLE": title, "TOAST_TEXT": text}
    result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], env=env, capture_output=True, text=True, creationflags=NO_WINDOW)
    if result.returncode != 0:
        print(f"could not show a notification: {result.stderr.strip()}")


def generate(game: str, definition: dict, steam: dict, oodle: str | None, usmap: str | None) -> str:
    """Runs a game's recipe into a fresh map folder; returns that folder."""
    folder = os.path.join(WORK, game)
    out, data = os.path.join(folder, "out"), os.path.join(folder, "data")
    for path in (out, data):
        if os.path.exists(path):
            shutil.rmtree(path)
        os.makedirs(path)
    # game.json says which Steam app the map is for; publish.py doesn't pack it.
    shutil.copyfile(os.path.join(GAMES_DIR, game, "game.json"), os.path.join(out, "game.json"))
    values = {
        "python": os.path.join(os.path.dirname(sys.executable), "python.exe"),
        "install": os.path.join(steam["library"], "common", steam["installdir"]),
        "data": data,
        "out": out,
    }
    recipe = RECIPES[game]
    if usmap:
        values["mappings"] = usmap
    elif any("{mappings}" in arg for _, command in recipe for arg in command):
        try:
            values["mappings"] = mappings.capture(game)
        except subprocess.CalledProcessError as e:
            raise Failed(f"the development agent didn't build: {last_lines(e.stderr)}")
        except mappings.CaptureError as e:
            raise Failed(f"no type mappings: {e}")
    if any("{oodle}" in arg for _, command in recipe for arg in command):
        if oodle is None:
            raise Failed("no Oodle library (oo2core_*_win64.dll) in any installed game; pass --oodle")
        values["oodle"] = oodle
    with open(os.path.join(folder, "generate.log"), "w", encoding="utf-8") as log:
        for step, command in recipe:
            command = expand(command, values)
            print(f"  {step}: {' '.join(command)}")
            log.write(f"$ {' '.join(command)}\n")
            log.flush()
            try:
                result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=STEP_TIMEOUT, creationflags=NO_WINDOW)
            except subprocess.TimeoutExpired as e:
                partial = (e.stdout or "") + (e.stderr or "")
                if isinstance(partial, bytes):
                    partial = partial.decode("utf-8", errors="replace")
                if partial:
                    log.write(partial + "\n")
                    log.flush()
                raise Failed(f"{definition['name']} {step} took over {STEP_TIMEOUT // 3600} hours")
            except OSError as e:
                raise Failed(f"{step} could not start: {e}")
            log.write(result.stdout + result.stderr + "\n")
            log.flush()
            if result.returncode != 0:
                raise Failed(f"{step} failed: {last_lines(result.stdout + result.stderr)}")
    return out


def run(cwd: str, *args: str) -> str:
    return subprocess.run(list(args), cwd=cwd, check=True, capture_output=True, text=True, creationflags=NO_WINDOW).stdout.strip()


def pull_request(tree: str, branch: str, title: str, body: str, repo: str) -> str:
    """The URL of the pull request for a pushed branch, opened unless it's open already."""
    existing = subprocess.run(["gh", "pr", "view", branch, "--repo", repo, "--json", "url", "--jq", ".url"], cwd=tree, capture_output=True, text=True, creationflags=NO_WINDOW)
    if existing.returncode == 0 and existing.stdout.strip():
        return existing.stdout.strip()
    return run(tree, "gh", "pr", "create", "--repo", repo, "--base", "master", "--head", branch, "--title", title, "--body", body)


def open_pull_request(game: str, name: str, build: str, version: str, pins: str, repo: str) -> str | None:
    """Opens a pull request with the published pins.json on top of origin/master, from a
    worktree of its own, so the checkout the job runs in is left alone. None if master
    already has these pins."""
    branch = f"maps/{game}-{build}"
    tree = os.path.join(WORK, "pull-request")
    # What a run that was cut off left behind.
    publish.git("worktree", "remove", "--force", tree)
    shutil.rmtree(tree, ignore_errors=True)
    publish.git("worktree", "prune")
    publish.git("fetch", "origin", "master", check=True)
    publish.git("worktree", "add", "-B", branch, tree, "origin/master", check=True)
    try:
        shutil.copyfile(pins, os.path.join(tree, "games", game, "pins.json"))
        if not run(tree, "git", "status", "--porcelain"):
            return None
        subject = f"Regenerate {name} pins for Steam build {build}"
        body = (f"{name} updated to Steam build {build}. Map pack {version} was published from these pins "
                "by tools/mappack/regenerate.py; this brings the repository's copy up to date.")
        run(tree, "git", "commit", "-m", subject, "-m", body, "--", f"games/{game}/pins.json")
        # Forced: a run again for the same build (after --retry) replaces what it pushed.
        run(tree, "git", "push", "--force", "-u", "origin", branch)
        return pull_request(tree, branch, subject, body, repo)
    finally:
        publish.git("worktree", "remove", "--force", tree)
        publish.git("branch", "-D", branch)


def regenerate(game: str, definition: dict, steam: dict, args) -> str:
    """Regenerates and publishes one game's map; returns what happened, for the notification."""
    name, build = definition["name"], steam["buildid"]
    print(f"{name}: game build {build}, regenerating")
    out = generate(game, definition, steam, args.oodle or find_oodle(), args.mappings)
    manifest = publish.public_manifest(args.repo) if args.dry_run else publish.fetch_manifest(args.repo)
    version = dt.datetime.now(dt.timezone.utc).strftime("%Y.%m.%d.%H%M%S")
    try:
        changed = publish.publish_game(game, out, manifest, version, args.repo, regenerated=True, dry_run=args.dry_run)
    except SystemExit as e:
        raise Failed(str(e.code))
    except subprocess.CalledProcessError as e:
        raise Failed(f"gh {' '.join(e.cmd[1:])} failed: {last_lines(e.stderr)}")
    if changed:
        result = f"{'Would publish' if args.dry_run else 'Published'} a map for game build {build}."
    else:
        result = f"The map for game build {build} is the one published."
    if definition.get("worldMaps"):
        return result  # Only inventory art ships. World pins are local to the player.
    repo_pins = os.path.join(GAMES_DIR, game, "pins.json")
    if not os.path.exists(repo_pins):
        pins_changed = True
    else:
        with open(os.path.join(out, "pins.json"), "rb") as a, open(repo_pins, "rb") as b:
            pins_changed = a.read() != b.read()
    if args.dry_run:
        return result + (" Its pins changed: a pull request would be opened." if pins_changed else "")
    if changed and pins_changed:
        try:
            url = open_pull_request(game, name, build, version, os.path.join(out, "pins.json"), args.repo)
        except subprocess.CalledProcessError as e:
            return result + f" Its pins changed, but the pull request failed ({last_lines(e.stderr or '')}): commit {out}\\pins.json yourself."
        if url:
            result += f" Its pins changed: {url}"
    return result


def load_state() -> dict:
    try:
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_state(state: dict) -> None:
    os.makedirs(WORK, exist_ok=True)
    with open(STATE, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=1)


def regenerate_all(args) -> None:
    playing = running_games()
    if playing:
        print(f"{', '.join(playing)} running: nothing done, to keep out of the way")
        return
    manifest = publish.public_manifest(args.repo)
    commit = publish.git("rev-parse", "HEAD", check=True).stdout.strip()
    state = load_state()
    games = args.games or publish.all_games()
    for game in games:
        game_dir = os.path.join(GAMES_DIR, game)
        with open(os.path.join(game_dir, "game.json"), encoding="utf-8") as f:
            definition = json.load(f)
        if definition.get("worldMaps") and game not in RECIPES:
            continue
        steam = publish.app_state(game_dir)
        entry = manifest["packs"].get(game)
        action = decide(entry, steam, game in RECIPES, state.get(game, {}), commit, args.retry, bool(args.games))
        name = definition["name"]
        if action != "regenerate":
            print(f"{name}: {action}" + (f" (game build {steam['buildid']}, map {entry.get('gameBuild')})" if action in ("manual", "skip", "updating") else ""))
            if action == "manual" and not args.dry_run:
                notify(f"{name} map is out of date", f"The game is on build {steam['buildid']}. Its pins need the in-game export: see docs/development.md, Map data.")
                state[game] = {"build": steam["buildid"], "commit": commit, "outcome": "manual"}
                save_state(state)
            continue
        try:
            result = regenerate(game, definition, steam, args)
        except Failed as e:
            print(f"{name}: NOT PUBLISHED: {e}")
            if not args.dry_run:
                notify(f"{name} map not published", f"{e} (log: {LOG})")
                state[game] = {"build": steam["buildid"], "commit": commit, "outcome": "failed"}
                save_state(state)
            continue
        print(f"{name}: {result}")
        if not args.dry_run:
            notify(f"{name} map updated", result)
            state[game] = {"build": steam["buildid"], "commit": commit, "outcome": "published"}
            save_state(state)


class Tee:
    """Writes what the job prints to the log as well (pythonw has no console)."""

    def __init__(self, *streams):
        self.streams = [s for s in streams if s is not None]

    def write(self, text):
        for s in self.streams:
            s.write(text)
            s.flush()

    def flush(self):
        for s in self.streams:
            s.flush()


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("games", nargs="*", help="only these games, regenerated even if they're up to date or failed for this build")
    ap.add_argument("--dry-run", action="store_true", help="regenerate and check, but upload nothing, open no pull request and notify no one")
    ap.add_argument("--retry", action="store_true", help="try games again that failed for this build and code")
    ap.add_argument("--update", action="store_true", help="move this checkout to origin/master first (it must have no changes)")
    ap.add_argument("--oodle", help="an oo2core_*_win64.dll for Unreal games' files (default: one from any installed game)")
    ap.add_argument("--mappings", help="type mappings (.usmap) to read the named Unreal game with, instead of taking them from the game")
    ap.add_argument("--repo", default=DEFAULT_REPO)
    args = ap.parse_args()
    unknown = [g for g in args.games if g not in publish.all_games()]
    if unknown:
        ap.error(f"unknown game: {', '.join(unknown)}")
    if args.mappings and len(args.games) != 1:
        ap.error("--mappings is for one named game")

    os.makedirs(WORK, exist_ok=True)
    log = open(LOG, "a", encoding="utf-8")
    sys.stdout, sys.stderr = Tee(sys.stdout, log), Tee(sys.stderr, log)
    print(f"--- {dt.datetime.now():%Y-%m-%d %H:%M:%S}" + (" (dry run)" if args.dry_run else ""))
    try:
        if args.update:
            publish.git("fetch", "--tags", "origin", check=True)
            publish.git("switch", "--detach", "origin/master", check=True)
            # The rest runs as the code that was just checked out.
            argv = [a for a in sys.argv[1:] if a != "--update"]
            sys.stdout, sys.stderr = sys.__stdout__, sys.__stderr__
            log.close()
            sys.exit(subprocess.run([sys.executable, "-I", os.path.abspath(__file__), *argv], creationflags=NO_WINDOW).returncode)
        regenerate_all(args)
    except Exception as e:  # noqa: BLE001 - whatever went wrong has to reach the owner
        traceback.print_exc()
        detail = last_lines(e.stderr) if isinstance(e, subprocess.CalledProcessError) and e.stderr else str(e)
        notify("Map job failed", f"{detail} (log: {LOG})")
        sys.exit(1)


if __name__ == "__main__":
    main()
