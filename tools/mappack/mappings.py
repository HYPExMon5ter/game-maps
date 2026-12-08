"""Type mappings (.usmap) of an Unreal game, taken from the running game without a person.

Unreal games save their packages without property names, so the extract tools need the
game's type mappings. A development build of the agent writes them to
`%TEMP%\\game-maps-unreal.usmap` when it loads into a game whose executable is newer than
that file (`crates/agent/src/unreal.rs`, `dump_types`). This starts the game from Steam,
loads that agent at the main menu, waits for the file and closes the game again. No save
is loaded, and nothing in the game's folder is touched.

Mappings are kept per Steam build (`target/regenerate/mappings/<game>-<build>.usmap`):
an update can change the game's types, which only the running game can tell.

    python -I tools/mappack/mappings.py subnautica-2     # prints the mappings' path
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from publish import GAMES_DIR, NO_WINDOW, ROOT, app_state  # noqa: E402

STORE = os.path.join(ROOT, "target", "regenerate", "mappings")
AGENT = os.path.join(ROOT, "target", "debug", "game_maps_agent.dll")
AGENT_LOG = os.path.join(tempfile.gettempdir(), "game-maps-agent.log")
TEMP_MAPPINGS = os.path.join(tempfile.gettempdir(), "game-maps-unreal.usmap")
# The app's list of anti-cheat files, read from its source so the two can't drift apart.
GAMES_RS = os.path.join(ROOT, "apps", "overlay", "src-tauri", "src", "games.rs")

GAME_START_TIMEOUT = 5 * 60
# After the window is up. The app waits 3 s, as earlier can hang a game's startup. The
# first start after an update takes longer (Subnautica 2's first start after its
# December 3 update still wasn't far enough along 20 s after its window came up, and the
# agent couldn't find the engine), and the mappings need the engine.
MENU_WAIT = 60
# Writing the mappings takes seconds in a release-sized game, minutes in a big one.
DUMP_TIMEOUT = 15 * 60


class CaptureError(Exception):
    pass


def anti_cheat_files(source: str) -> list[tuple[str, str]]:
    """`ANTI_CHEAT_FILES` from games.rs: (start of a lowercase file name, product)."""
    table = re.search(r"const ANTI_CHEAT_FILES[^=]*=\s*&\[(.*?)\];", source, re.S)
    if not table:
        raise CaptureError("games.rs has no ANTI_CHEAT_FILES table")
    return re.findall(r'\("([^"]+)",\s*"([^"]+)"\)', table.group(1))


def anti_cheat(exe: str, files: list[tuple[str, str]]) -> str | None:
    """The anti-cheat a game comes with, looked for as the app does (`games::anti_cheat_for`):
    beside the exe and in every folder above it up to the game's own, in Steam's `common`."""
    folders = []
    folder = os.path.dirname(exe)
    while True:
        folders.append(folder)
        parent = os.path.dirname(folder)
        if os.path.basename(parent).lower() == "common" or parent == folder:
            break
        folder = parent
    if os.path.basename(os.path.dirname(folders[-1])).lower() != "common":
        folders = folders[:1]  # outside a Steam library: the exe's folder only
    for folder in folders:
        for name in os.listdir(folder):
            product = next((p for start, p in files if name.lower().startswith(start)), None)
            if product:
                return product
    return None


def running(process: str) -> list[int]:
    """Pids of the processes with this executable name."""
    out = subprocess.run(["tasklist", "/FO", "CSV", "/NH", "/FI", f"IMAGENAME eq {process}"], capture_output=True, text=True, creationflags=NO_WINDOW).stdout
    return [int(row[1]) for row in (line.split('","') for line in out.splitlines()) if len(row) > 1 and row[0].strip('"').lower() == process.lower()]


# The capture is Windows only, like the games; the rest of this module (and the tests that
# import it) also has to load on the Linux machines CI runs on.
if sys.platform == "win32":
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = wt.HANDLE
    kernel32.VirtualAllocEx.restype = ctypes.c_void_p
    kernel32.VirtualAllocEx.argtypes = [wt.HANDLE, ctypes.c_void_p, ctypes.c_size_t, wt.DWORD, wt.DWORD]
    kernel32.WriteProcessMemory.argtypes = [wt.HANDLE, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p]
    kernel32.GetModuleHandleW.restype = wt.HMODULE
    kernel32.GetProcAddress.restype = ctypes.c_void_p
    kernel32.GetProcAddress.argtypes = [wt.HMODULE, ctypes.c_char_p]
    kernel32.CreateRemoteThread.restype = wt.HANDLE
    kernel32.CreateRemoteThread.argtypes = [wt.HANDLE, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p, wt.DWORD, ctypes.c_void_p]
    kernel32.VirtualFreeEx.argtypes = [wt.HANDLE, ctypes.c_void_p, ctypes.c_size_t, wt.DWORD]
    kernel32.TerminateProcess.argtypes = [wt.HANDLE, wt.UINT]


def has_window(pid: int) -> bool:
    """Whether the process shows a top-level window."""
    found = []

    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def visit(hwnd, _):
        owner = wt.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            found.append(hwnd)
        return True

    user32.EnumWindows(visit, 0)
    return bool(found)


def inject(pid: int, dll: str) -> None:
    """Loads `dll` into the process, the way the app does (`injector::inject`): LoadLibraryW
    on a thread of the game's."""
    PROCESS_ALL = 0x0002 | 0x0400 | 0x0008 | 0x0020 | 0x0010  # create thread, query, vm op/write/read
    process = kernel32.OpenProcess(PROCESS_ALL, False, pid)
    if not process:
        raise CaptureError(f"could not open the game's process: {ctypes.WinError(ctypes.get_last_error())}")
    try:
        path = ctypes.create_unicode_buffer(dll)
        size = ctypes.sizeof(path)
        remote = kernel32.VirtualAllocEx(process, None, size, 0x3000, 0x04)  # commit | reserve, read/write
        if not remote:
            raise CaptureError(f"could not load the agent: {ctypes.WinError(ctypes.get_last_error())}")
        if not kernel32.WriteProcessMemory(process, remote, path, size, None):
            err = ctypes.WinError(ctypes.get_last_error())
            kernel32.VirtualFreeEx(process, remote, 0, 0x8000)
            raise CaptureError(f"could not write agent path: {err}")
        # kernel32 is mapped at the same address in every process of a boot session.
        load_library = kernel32.GetProcAddress(kernel32.GetModuleHandleW("kernel32.dll"), b"LoadLibraryW")
        thread = kernel32.CreateRemoteThread(process, None, 0, load_library, remote, 0, None)
        if not thread:
            err = ctypes.WinError(ctypes.get_last_error())
            kernel32.VirtualFreeEx(process, remote, 0, 0x8000)
            raise CaptureError(f"could not load the agent: {err}")
        try:
            if kernel32.WaitForSingleObject(thread, 15_000) != 0:
                raise CaptureError("the game did not load the agent in time")  # the path stays allocated: the thread may still read it
            code = wt.DWORD()
            kernel32.GetExitCodeThread(thread, ctypes.byref(code))
            if code.value == 0:
                raise CaptureError("the game did not load the agent")
            kernel32.VirtualFreeEx(process, remote, 0, 0x8000)  # release
        finally:
            kernel32.CloseHandle(thread)
    finally:
        kernel32.CloseHandle(process)


def terminate(pid: int) -> None:
    process = kernel32.OpenProcess(0x0001 | 0x00100000, False, pid)  # terminate, synchronize
    if process:
        kernel32.TerminateProcess(process, 1)
        kernel32.WaitForSingleObject(process, 30_000)
        kernel32.CloseHandle(process)


def stage_agent() -> str:
    """A copy of the development agent, built first, named by its content (as the app
    stages it): the game keeps the file it loaded locked until it exits."""
    subprocess.run(["cargo", "build", "-p", "game-maps-agent"], cwd=ROOT, check=True, capture_output=True, text=True, creationflags=NO_WINDOW)
    with open(AGENT, "rb") as f:
        data = f.read()
    staged = os.path.join(STORE, "agent", f"game_maps_agent-{hashlib.sha256(data).hexdigest()[:16]}.dll")
    if not os.path.exists(staged):
        os.makedirs(os.path.dirname(staged), exist_ok=True)
        with open(staged, "wb") as f:
            f.write(data)
    return staged


def wait_for(what: str, timeout: float, check):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(2)
    raise CaptureError(f"timed out waiting for {what}")


def capture(game: str) -> str:
    """The type mappings of a game's installed build: the ones kept for it, or new ones
    from the running game."""
    game_dir = os.path.join(GAMES_DIR, game)
    with open(os.path.join(game_dir, "game.json"), encoding="utf-8") as f:
        definition = json.load(f)
    state = app_state(game_dir)
    if state is None:
        raise CaptureError(f"{definition['name']} isn't installed")
    kept = os.path.join(STORE, f"{game}-{state['buildid']}.usmap")
    if os.path.exists(kept):
        return kept
    process = definition["process"]
    if running(process):
        raise CaptureError(f"{definition['name']} is running; its type mappings are taken from a game this job starts")
    with open(GAMES_RS, encoding="utf-8") as f:
        files = anti_cheat_files(f.read())
    install = os.path.join(state["library"], "common", state["installdir"])
    exe = next((os.path.join(d, process) for d, _, names in os.walk(install) if process in names), None)
    if not exe:
        raise CaptureError(f"{process} isn't in {install}")
    product = anti_cheat(exe, files)
    if product:
        raise CaptureError(f"{definition['name']} now comes with {product}: the agent isn't loaded into it")

    agent = stage_agent()
    # The agent writes mappings only when its file is older than the game, and the file is
    # shared by every Unreal game: remove it so this game's are written.
    if os.path.exists(TEMP_MAPPINGS):
        os.remove(TEMP_MAPPINGS)
    print(f"  starting {definition['name']} for its type mappings")
    os.startfile(f"steam://rungameid/{definition['steamAppId']}")
    pid = None
    try:
        pid = wait_for(f"{definition['name']} to start", GAME_START_TIMEOUT, lambda: next(iter(running(process)), None))
        wait_for(f"{definition['name']}'s window", GAME_START_TIMEOUT, lambda: has_window(pid))
        time.sleep(MENU_WAIT)
        # Record current log size before injecting so an earlier session that happened to
        # share the same Windows PID never triggers a false match.
        log_offset = os.path.getsize(AGENT_LOG) if os.path.exists(AGENT_LOG) else 0
        inject(pid, agent)

        def written():
            if not os.path.exists(AGENT_LOG):
                return None
            with open(AGENT_LOG, encoding="utf-8", errors="replace") as f:
                size = os.fstat(f.fileno()).st_size
                if size >= log_offset:
                    f.seek(log_offset)
                line = next((line for line in f if f"[pid {pid}]" in line and any(s in line for s in ("type mappings to", "another agent", "not usable"))), None)
            if line and "not usable" in line:
                raise CaptureError(f"the agent couldn't load into {definition['name']} ({line.split('] ', 2)[-1].strip()}); if --retry says the same, the agent needs fixing for this build")
            if line and "another agent" in line:
                raise CaptureError(f"Game Maps loaded its own agent into {definition['name']} first: close the app, or set the game to connect manually, while the job runs")
            if line and "Ok(" not in line:
                raise CaptureError(f"the agent could not write the mappings: {line.strip()}")
            return line

        wait_for("the agent to write the type mappings", DUMP_TIMEOUT, written)
    finally:
        if pid is not None:
            terminate(pid)
    os.makedirs(STORE, exist_ok=True)
    shutil.copyfile(TEMP_MAPPINGS, kept)
    print(f"  type mappings for build {state['buildid']}: {os.path.getsize(kept) / 1e6:.1f} MB")
    return kept


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    try:
        print(capture(sys.argv[1]))
    except (CaptureError, subprocess.CalledProcessError) as e:
        sys.exit(str(e))
