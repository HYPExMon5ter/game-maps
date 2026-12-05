import os
import tempfile
import unittest

import mappings


class AntiCheatTest(unittest.TestCase):
    def test_reads_the_apps_list(self):
        with open(mappings.GAMES_RS, encoding="utf-8") as f:
            files = mappings.anti_cheat_files(f.read())
        self.assertIn(("easyanticheat", "Easy Anti-Cheat"), files)
        self.assertIn(("battleye", "BattlEye"), files)

    def test_looks_from_the_exe_up_to_the_games_folder(self):
        files = [("easyanticheat", "Easy Anti-Cheat")]
        with tempfile.TemporaryDirectory() as tmp:
            exe = os.path.join(tmp, "common", "Game", "Project", "Binaries", "Win64", "game.exe")
            os.makedirs(os.path.dirname(exe))
            open(exe, "w").close()
            self.assertIsNone(mappings.anti_cheat(exe, files))
            os.makedirs(os.path.join(tmp, "common", "Game", "EasyAntiCheat"))
            self.assertEqual(mappings.anti_cheat(exe, files), "Easy Anti-Cheat")
            # Not above the game's own folder.
            os.rename(os.path.join(tmp, "common", "Game", "EasyAntiCheat"), os.path.join(tmp, "common", "EasyAntiCheat"))
            self.assertIsNone(mappings.anti_cheat(exe, files))


if __name__ == "__main__":
    unittest.main()
