import hashlib
import json
import os
import tempfile
import shutil
import unittest
import zipfile

import publish


class SourceGamesTest(unittest.TestCase):
    def test_uses_only_verified_directories_and_skips_unknown_folders(self):
        with tempfile.TemporaryDirectory() as root:
            game = publish.all_games()[0]
            stage = os.path.join(root, game)
            os.makedirs(os.path.join(stage, "tiles"))
            os.makedirs(os.path.join(root, "other", "tiles"))
            with self.assertRaisesRegex(SystemExit, "missing game.json"):
                publish.source_games(root, [game], False)
            with open(os.path.join(stage, "game.json"), "w", encoding="utf-8") as f:
                json.dump({"id": "wrong"}, f)
            with self.assertRaisesRegex(SystemExit, "differs"):
                publish.source_games(root, [game], False)
            shutil.copyfile(os.path.join(publish.GAMES_DIR, game, "game.json"), os.path.join(stage, "game.json"))
            self.assertEqual(publish.source_games(root, [], True), [(game, stage)])
            self.assertEqual(publish.source_games(root, [game, game], False), [(game, stage)])
            with self.assertRaisesRegex(SystemExit, "unknown game"):
                publish.source_games(root, [game, "../other"], False)
            with self.assertRaisesRegex(SystemExit, "no tiles"):
                publish.source_games(root, [game, publish.all_games()[1]], False)

    def test_generated_world_pack_contains_only_referenced_art(self):
        with tempfile.TemporaryDirectory() as root:
            game = "valheim"
            stage = os.path.join(root, game)
            icons = os.path.join(stage, "icons")
            folder = os.path.join(icons, "game")
            os.makedirs(folder)
            shutil.copyfile(os.path.join(publish.GAMES_DIR, game, "game.json"), os.path.join(stage, "game.json"))
            with open(os.path.join(icons, "kinds.json"), "w") as f:
                json.dump({"Copper": "game:item-copperore", "Eikthyr": "game:creature-Eikthyr"}, f)
            with open(os.path.join(icons, "creatures.json"), "w") as f:
                json.dump({"enemy_eikthyr": "game:creature-Eikthyr"}, f)
            with open(os.path.join(folder, "index.json"), "w") as f:
                json.dump(["creature-Eikthyr", "item-copperore"], f)
            with self.assertRaisesRegex(SystemExit, "missing or unexpected"):
                publish.source_games(root, [], True)
            for name in ("item-copperore", "creature-Eikthyr"):
                with open(os.path.join(folder, f"{name}.png"), "wb") as f:
                    f.write(b"\x89PNG\r\n\x1a\n")
            self.assertEqual(publish.source_games(root, [], True), [(game, stage)])
            self.assertEqual(publish.pin_counts(stage), {})
            archive = os.path.join(root, "pack.zip")
            info = publish.build_pack(stage, archive)
            self.assertEqual(info["files"], 5)
            with open(os.path.join(stage, "pins.json"), "w") as f:
                f.write("{}")
            with self.assertRaisesRegex(SystemExit, "missing or unexpected"):
                publish.build_pack(stage, archive)

    def test_generated_world_pack_may_carry_its_marker_set(self):
        with tempfile.TemporaryDirectory() as root:
            stage = os.path.join(root, "valheim")
            icons = os.path.join(stage, "icons")
            folder = os.path.join(icons, "game")
            os.makedirs(folder)
            shutil.copyfile(os.path.join(publish.GAMES_DIR, "valheim", "game.json"), os.path.join(stage, "game.json"))

            def write(path, value):
                with open(os.path.join(stage, path), "w") as f:
                    json.dump(value, f)

            write("icons/kinds.json", {"Copper": "game:item-copperore"})
            write("icons/creatures.json", {"enemy_eikthyr": "game:item-copperore"})
            markers = {"categories": {"boss": "game:marker-boss", "copper": "game:item-marker-copper"},
                       "player": "game:marker-player", "pointing": ["game:marker-player"]}
            write("icons/markers.json", markers)
            names = ["item-copperore", "item-marker-copper", "marker-boss", "marker-player"]
            write("icons/game/index.json", names)
            for name in names:
                with open(os.path.join(folder, f"{name}.png"), "wb") as f:
                    f.write(b"\x89PNG\r\n\x1a\n")
            self.assertEqual(publish.build_pack(stage, os.path.join(root, "pack.zip"))["files"], 8)

            for bad in ({**markers, "friend": "game:icoMap_cave"}, {**markers, "pointing": ["game:marker-boss-x"]},
                        {**markers, "categories": {**markers["categories"], "tin": "game:marker-tin"}}):
                write("icons/markers.json", bad)
                with self.assertRaises(SystemExit):
                    publish.build_pack(stage, os.path.join(root, "pack.zip"))

    def test_missing_source_never_falls_back_to_games(self):
        with tempfile.TemporaryDirectory() as root:
            with self.assertRaisesRegex(SystemExit, "no maps found"):
                publish.source_games(root, [], True)


class BuildPackTest(unittest.TestCase):
    def test_packs_generated_data_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = os.path.join(tmp, "game")
            os.makedirs(os.path.join(game, "tiles", "3", "3"))
            os.makedirs(os.path.join(game, "build"))
            os.makedirs(os.path.join(game, "markers"))
            for rel in ["game.json", "pins.json", "preview.png", "tiles/3/3/3.webp", "build/traversal.json", "markers/cave.svg"]:
                with open(os.path.join(game, rel), "wb") as f:
                    f.write(b"x")
            out = os.path.join(tmp, "pack.zip")

            info = publish.build_pack(game, out)

            with zipfile.ZipFile(out) as zf:
                self.assertEqual(sorted(zf.namelist()), ["pins.json", "tiles/3/3/3.webp"])
                self.assertEqual(zf.getinfo("tiles/3/3/3.webp").compress_type, zipfile.ZIP_STORED)
            with open(out, "rb") as f:
                self.assertEqual(info["sha256"], hashlib.sha256(f.read()).hexdigest())
            self.assertEqual(info["size"], os.path.getsize(out))

    def test_same_files_give_same_pack(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = os.path.join(tmp, "game")
            os.makedirs(os.path.join(game, "tiles"))
            tile = os.path.join(game, "tiles", "a.webp")
            with open(tile, "wb") as f:
                f.write(b"x")
            first = publish.build_pack(game, os.path.join(tmp, "1.zip"))
            os.utime(tile, (0, 1_000_000_000))  # a newer timestamp alone isn't a change
            second = publish.build_pack(game, os.path.join(tmp, "2.zip"))
            self.assertEqual(first["sha256"], second["sha256"])

            with open(tile, "wb") as f:
                f.write(b"y")
            third = publish.build_pack(game, os.path.join(tmp, "3.zip"))
            self.assertNotEqual(first["sha256"], third["sha256"])

    def test_optional_parts_get_packs_of_their_own(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = os.path.join(tmp, "game")
            for rel in ["pins.json", "tiles/a.webp", "3d/index.json", "3d/cave-a.bin", "nav/caves.json", "guide/guide.json", "guide/text/en.json"]:
                os.makedirs(os.path.dirname(os.path.join(game, rel)), exist_ok=True)
                with open(os.path.join(game, rel), "wb") as f:
                    f.write(b"x")
            map_zip, extra_zip = os.path.join(tmp, "map.zip"), os.path.join(tmp, "3d.zip")
            publish.build_pack(game, map_zip)
            publish.build_pack(game, extra_zip, "3d")
            with zipfile.ZipFile(map_zip) as zf:
                self.assertEqual(sorted(zf.namelist()), ["nav/caves.json", "pins.json", "tiles/a.webp"])
            with zipfile.ZipFile(extra_zip) as zf:
                self.assertEqual(sorted(zf.namelist()), ["3d/cave-a.bin", "3d/index.json"])
            guide_zip = os.path.join(tmp, "guide.zip")
            publish.build_pack(game, guide_zip, "guide")
            with zipfile.ZipFile(guide_zip) as zf:
                self.assertEqual(sorted(zf.namelist()), ["guide/guide.json", "guide/text/en.json"])
            self.assertEqual(publish.pack_files(os.path.join(tmp, "nothing"), "3d"), [])

    def test_requires_tiles(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit):
                publish.build_pack(tmp, os.path.join(tmp, "pack.zip"))


class SteamLibrariesTest(unittest.TestCase):
    def test_reads_the_libraries_steam_lists(self):
        vdf = '"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t\t"label"\t\t""\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"E:\\\\Games"\n\t}\n}\n'
        self.assertEqual(publish.listed_libraries(vdf), [os.path.join("C:\\Program Files (x86)\\Steam", "steamapps"), os.path.join("E:\\Games", "steamapps")])
        self.assertEqual(publish.listed_libraries(""), [])

    def test_finds_the_build_of_a_game_in_any_library(self):
        with tempfile.TemporaryDirectory() as tmp:
            game = os.path.join(tmp, "game")
            library = os.path.join(tmp, "library", "steamapps")
            os.makedirs(game)
            os.makedirs(library)
            with open(os.path.join(game, "game.json"), "w", encoding="utf-8") as f:
                f.write('{"steamAppId": 7}')
            with open(os.path.join(library, "appmanifest_7.acf"), "w", encoding="utf-8") as f:
                f.write('"AppState"\n{\n\t"buildid"\t\t"123"\n}\n')
            before = os.environ.get("STEAM_LIBRARIES")
            try:
                os.environ["STEAM_LIBRARIES"] = os.pathsep.join([os.path.join(tmp, "missing"), library])
                self.assertEqual(publish.game_build(game), "123")
                os.environ["STEAM_LIBRARIES"] = os.path.join(tmp, "missing")
                self.assertIsNone(publish.game_build(game))
            finally:
                if before is None:
                    del os.environ["STEAM_LIBRARIES"]
                else:
                    os.environ["STEAM_LIBRARIES"] = before


class PinGateTest(unittest.TestCase):
    def test_small_changes_pass(self):
        self.assertEqual(publish.lost_pins({"a": 100}, {"a": 95}), [])

    def test_a_lost_category_stops_the_publish(self):
        self.assertEqual(publish.lost_pins({"a": 100, "b": 10}, {"a": 100}), ["b: 10 -> 0"])

    def test_nothing_to_compare_with_passes(self):
        self.assertEqual(publish.lost_pins({}, {"a": 1}), [])


class Completed:
    def __init__(self, returncode=0, stdout="", stderr=""):
        self.returncode, self.stdout, self.stderr = returncode, stdout, stderr


class ManifestTest(unittest.TestCase):
    """The manifest lists every game: one that can't be read must stop the run, not start over."""

    def fetch(self, answers):
        calls = []

        def gh(*args, check=True):
            calls.append(args[:2])
            return answers[args[:2]]

        original, publish.gh = publish.gh, gh
        try:
            return publish.fetch_manifest("owner/repo"), calls
        finally:
            publish.gh = original

    def test_reads_the_published_manifest(self):
        manifest, _ = self.fetch({
            ("release", "view"): Completed(stdout="maps.json\nsotf-1.zip\n"),
            ("release", "download"): Completed(stdout='{"packs": {"sotf": {"version": "1"}}}'),
        })
        self.assertEqual(manifest, {"packs": {"sotf": {"version": "1"}}})

    def test_starts_empty_only_when_there_is_none(self):
        manifest, calls = self.fetch({("release", "view"): Completed(stdout="sotf-1.zip\n")})
        self.assertEqual(manifest, {"packs": {}})
        self.assertEqual(calls, [("release", "view")])

        manifest, calls = self.fetch({
            ("release", "view"): Completed(returncode=1, stderr="release not found"),
            ("release", "create"): Completed(),
        })
        self.assertEqual(manifest, {"packs": {}})
        self.assertIn(("release", "create"), calls)

    def test_a_failed_lookup_or_download_stops_the_publish(self):
        with self.assertRaises(SystemExit):
            self.fetch({("release", "view"): Completed(returncode=1, stderr="HTTP 502")})
        with self.assertRaises(SystemExit):
            self.fetch({
                ("release", "view"): Completed(stdout="maps.json\n"),
                ("release", "download"): Completed(returncode=1, stderr="connection reset"),
            })

    def test_a_manifest_that_is_not_one_stops_the_publish(self):
        for text in ["", "{broken", "[]", "{}", '{"packs": []}']:
            with self.assertRaises(SystemExit, msg=text):
                publish.parse_manifest(text)


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(data if isinstance(data, str) else json.dumps(data))


def pins(*categories):
    return {"version": 1, "pins": [{"id": str(i), "category": c} for i, c in enumerate(categories)]}


class PartsTest(unittest.TestCase):
    def test_parts_go_two_folders_deep(self):
        names = ["pins.json", "tiles/3/0/0.webp", "tiles/caves/3/0/0.webp", "nav/caves.json", "icons/a.png"]
        self.assertEqual(publish.parts(names), {"pins.json", "tiles", "tiles/3", "tiles/caves", "nav", "icons"})


class ReleasedAppTest(unittest.TestCase):
    def test_categories_and_biomes_the_app_does_not_know(self):
        with tempfile.TemporaryDirectory() as game:
            write(os.path.join(game, "pins.json"), pins("chest", "chest", "tar"))
            write(os.path.join(game, "biomes.json"), {"biomes": {"1": {"name": "Shallows"}, "2": {"name": "Tar Delta"}}})
            definition = {"categories": [{"id": "chest"}], "biomes": [{"id": 1, "name": "Shallows"}, {"id": 2, "name": "Tar Lakes"}]}
            problems = publish.unknown_to_app(definition, game)
            self.assertEqual(len(problems), 2)
            self.assertIn("'tar'", problems[0])
            self.assertIn("Tar Delta", problems[1])

            definition["categories"].append({"id": "tar"})
            definition["biomes"][1]["name"] = "Tar Delta"
            self.assertEqual(publish.unknown_to_app(definition, game), [])


class MapNeedsPublishTest(unittest.TestCase):
    current = {"sha256": "a", "gameBuild": "1"}

    def test_a_changed_pack_goes_out(self):
        self.assertTrue(publish.map_needs_publish(None, "a", "1", False, False))
        self.assertTrue(publish.map_needs_publish(self.current, "b", "1", False, False))

    def test_an_unchanged_pack_goes_out_again_only_when_regenerated_for_a_new_build(self):
        self.assertFalse(publish.map_needs_publish(self.current, "a", "2", False, False))
        self.assertFalse(publish.map_needs_publish(self.current, "a", "1", False, True))
        self.assertFalse(publish.map_needs_publish(self.current, "a", None, False, True))
        self.assertTrue(publish.map_needs_publish(self.current, "a", "2", False, True))


class PublishGameTest(unittest.TestCase):
    """publish_game against a fake release: what goes out, and what stops it."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.game = os.path.join(self.tmp.name, "game")
        write(os.path.join(self.game, "game.json"), {"steamAppId": 7})
        write(os.path.join(self.game, "pins.json"), pins("chest"))
        write(os.path.join(self.game, "tiles", "3", "0", "0.webp"), "x")
        self.uploads = []
        self.saved = {}
        fakes = {
            "ROOT": self.tmp.name,
            "published": lambda repo, path, info: self.uploads.append(os.path.basename(path)) or {"url": f"u/{os.path.basename(path)}", "sha256": info["sha256"], "size": info["size"]},
            "upload_manifest": lambda repo, manifest: self.uploads.append("maps.json"),
            "prune_old_packs": lambda repo, game, keep: None,
            "published_parts": lambda url: {"pins.json", "tiles", "tiles/3"},
            "released_definition": lambda game: {"categories": [{"id": "chest"}]},
            "game_build": lambda game_dir: "2",
        }
        for name, fake in fakes.items():
            self.saved[name] = getattr(publish, name)
            setattr(publish, name, fake)

    def tearDown(self):
        for name, original in self.saved.items():
            setattr(publish, name, original)
        self.tmp.cleanup()

    def sha(self):
        return publish.build_pack(self.game, os.path.join(self.tmp.name, "check.zip"))["sha256"]

    def manifest(self, **entry):
        return {"packs": {"g": {"version": "1", "url": "u/g-1.zip", "sha256": self.sha(), "gameBuild": "1", "pinCounts": {"chest": 1}, **entry}}}

    def test_an_unchanged_pack_is_restamped_when_regenerated(self):
        manifest = self.manifest()
        self.assertFalse(publish.publish_game("g", self.game, manifest, "9", "o/r"))
        self.assertEqual(self.uploads, [])

        self.assertTrue(publish.publish_game("g", self.game, manifest, "9", "o/r", regenerated=True))
        self.assertEqual(self.uploads, ["g-9.zip", "maps.json"])
        self.assertEqual((manifest["packs"]["g"]["version"], manifest["packs"]["g"]["gameBuild"]), ("9", "2"))

    def test_a_dry_run_uploads_nothing(self):
        manifest = self.manifest(sha256="old")
        self.assertTrue(publish.publish_game("g", self.game, manifest, "9", "o/r", dry_run=True))
        self.assertEqual(self.uploads, [])
        self.assertEqual(manifest["packs"]["g"]["version"], "1")

    def test_a_pack_missing_a_published_part_is_refused(self):
        publish.published_parts = lambda url: {"pins.json", "tiles", "tiles/3", "nav"}
        with self.assertRaises(SystemExit) as stopped:
            publish.publish_game("g", self.game, self.manifest(sha256="old"), "9", "o/r")
        self.assertIn("nav", str(stopped.exception.code))
        with self.assertRaises(SystemExit) as stopped:
            publish.published_parts = lambda url: {"pins.json", "tiles"}
            publish.publish_game("g", self.game, self.manifest(sha256="old", extras={"3d": {"url": "u/g-3d-1.zip"}}), "9", "o/r")
        self.assertIn("3d", str(stopped.exception.code))
        self.assertEqual(self.uploads, [])

    def test_a_category_the_released_app_lacks_is_refused(self):
        write(os.path.join(self.game, "pins.json"), pins("chest", "tar"))
        with self.assertRaises(SystemExit) as stopped:
            publish.publish_game("g", self.game, self.manifest(sha256="old"), "9", "o/r", dry_run=True)
        self.assertIn("tar", str(stopped.exception.code))
        # A game no release has yet can't confuse anyone's app.
        publish.released_definition = lambda game: None
        self.assertTrue(publish.publish_game("g", self.game, self.manifest(sha256="old"), "9", "o/r", dry_run=True))


if __name__ == "__main__":
    unittest.main()
