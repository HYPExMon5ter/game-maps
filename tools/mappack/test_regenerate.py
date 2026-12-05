import os
import shutil
import subprocess
import tempfile
import unittest

import publish
import regenerate


class DecideTest(unittest.TestCase):
    entry = {"gameBuild": "1"}
    steam = {"buildid": "2", "StateFlags": "4"}

    def decide(self, entry=entry, steam=steam, recipe=True, previous=None, retry=False, named=False):
        return regenerate.decide(entry, steam, recipe, previous or {}, "c1", retry, named)

    def test_only_published_installed_games_steam_is_done_with(self):
        self.assertEqual(self.decide(entry=None), "not published")
        self.assertEqual(self.decide(steam=None), "not installed")
        self.assertEqual(self.decide(steam={"buildid": "2", "StateFlags": "6"}), "updating")

    def test_a_game_on_the_maps_build_is_left_alone_unless_named(self):
        self.assertEqual(self.decide(entry={"gameBuild": "2"}), "up to date")
        self.assertEqual(self.decide(entry={"gameBuild": "2"}, named=True), "regenerate")
        self.assertEqual(self.decide(entry={"gameBuild": "2"}, recipe=False, named=True), "up to date")

    def test_an_out_of_date_game_is_regenerated_or_reported(self):
        self.assertEqual(self.decide(), "regenerate")
        self.assertEqual(self.decide(entry={}), "regenerate")  # a map that doesn't say its build
        self.assertEqual(self.decide(recipe=False), "manual")

    def test_a_failure_is_not_repeated_for_the_same_build_and_code(self):
        failed = {"build": "2", "commit": "c1", "outcome": "failed"}
        self.assertEqual(self.decide(previous=failed), "skip")
        self.assertEqual(self.decide(previous={**failed, "commit": "c2"}), "regenerate")
        self.assertEqual(self.decide(previous={**failed, "build": "1"}), "regenerate")
        self.assertEqual(self.decide(previous=failed, retry=True), "regenerate")
        self.assertEqual(self.decide(previous=failed, named=True), "regenerate")

    def test_a_game_left_to_a_person_is_reported_once_per_build(self):
        reported = {"build": "2", "commit": "c1", "outcome": "manual"}
        self.assertEqual(self.decide(previous=reported, recipe=False), "skip")
        self.assertEqual(self.decide(previous={**reported, "commit": "c2"}, recipe=False), "skip")
        self.assertEqual(self.decide(previous={**reported, "build": "1"}, recipe=False), "manual")
        self.assertEqual(self.decide(previous=reported), "regenerate")  # a recipe came since


class RecipeTest(unittest.TestCase):
    def test_every_recipe_fills_in_from_what_the_job_provides(self):
        values = dict.fromkeys(["python", "install", "data", "out", "mappings", "oodle"], "x")
        for game, recipe in regenerate.RECIPES.items():
            self.assertTrue(os.path.isfile(os.path.join(regenerate.GAMES_DIR, game, "game.json")), game)
            for _, command in recipe:
                self.assertNotIn("{", " ".join(regenerate.expand(command, values)))

    def test_a_failure_reads_as_its_last_lines(self):
        self.assertEqual(regenerate.last_lines("a\n\nb\n c \n\n", 2), "b / c")


class PullRequestTest(unittest.TestCase):
    """The pins go to a branch on top of origin/master, from a worktree of their own."""

    def git(self, cwd, *args):
        return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        origin, self.clone = os.path.join(self.tmp, "origin.git"), os.path.join(self.tmp, "clone")
        self.git(self.tmp, "init", "--bare", "-b", "master", origin)
        self.git(self.tmp, "clone", origin, self.clone)
        for args in (["config", "user.name", "Test"], ["config", "user.email", "test@example.com"], ["config", "commit.gpgsign", "false"]):
            self.git(self.clone, *args)
        os.makedirs(os.path.join(self.clone, "games", "g"))
        with open(os.path.join(self.clone, "games", "g", "pins.json"), "w") as f:
            f.write("old")
        self.git(self.clone, "add", ".")
        self.git(self.clone, "commit", "-m", "start")
        self.git(self.clone, "push", "origin", "master")
        self.saved = publish.ROOT, regenerate.WORK, regenerate.pull_request
        publish.ROOT, regenerate.WORK = self.clone, os.path.join(self.clone, "target")
        self.opened = []
        regenerate.pull_request = lambda tree, branch, title, body, repo: self.opened.append((branch, title)) or "https://example/pr/1"

    def tearDown(self):
        publish.ROOT, regenerate.WORK, regenerate.pull_request = self.saved
        shutil.rmtree(self.tmp, ignore_errors=True)

    def pins(self, text):
        path = os.path.join(self.tmp, "pins.json")
        with open(path, "w") as f:
            f.write(text)
        return path

    def test_changed_pins_go_to_a_pull_request(self):
        url = regenerate.open_pull_request("g", "Game", "42", "2026.1", self.pins("new"), "o/r")
        self.assertEqual(url, "https://example/pr/1")
        self.assertEqual(self.opened, [("maps/g-42", "Regenerate Game pins for Steam build 42")])
        self.assertEqual(self.git(self.clone, "show", "origin/maps/g-42:games/g/pins.json"), "new")
        self.assertEqual(self.git(self.clone, "log", "-1", "--format=%s", "origin/maps/g-42"), "Regenerate Game pins for Steam build 42")
        # The job's checkout is left as it was, with no worktree or branch left behind.
        with open(os.path.join(self.clone, "games", "g", "pins.json")) as f:
            self.assertEqual(f.read(), "old")
        self.assertEqual(self.git(self.clone, "branch", "--list", "maps/*"), "")
        self.assertEqual(len(self.git(self.clone, "worktree", "list").splitlines()), 1)

    def test_pins_master_has_need_none(self):
        self.assertIsNone(regenerate.open_pull_request("g", "Game", "42", "2026.1", self.pins("old"), "o/r"))
        self.assertEqual(self.opened, [])
        self.assertEqual(self.git(self.clone, "ls-remote", "--heads", "origin", "maps/*"), "")


if __name__ == "__main__":
    unittest.main()
