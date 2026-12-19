"""Tests for translating The Long Dark's labels: python -I -m unittest discover -s tools/pins"""
import unittest

import tld_messages

LANGUAGES = list(tld_messages.LANGUAGES)


def table(**texts):
    """Every language's table, each text marked with its language ("es:Cueva")."""
    out = {"en": texts}
    for lang in LANGUAGES:
        out[lang] = {key: f"{lang}:{text}" for key, text in texts.items()}
    return out


TABLES = table(GAMEPLAY_Cave="Cave", SCENENAME_Lake="Mystery Lake", SCENENAME_Ash="Ash Canyon", GAMEPLAY_Trailer="Trailer",
               NOTE_Long="Wes,\nMeet me at the dam. " + "x" * 200, GAMEPLAY_Odd="Odd\u2019s Hut ")


class Translate(unittest.TestCase):
    def setUp(self):
        self.translate = tld_messages.Translator(TABLES)

    def test_the_games_text_is_found_in_every_language(self):
        self.assertEqual(self.translate("Cave")["ru"], "ru:Cave")
        self.assertEqual(self.translate("Odd's Hut")["es"], "es:Odd's Hut")

    def test_names_put_together_are_put_together_from_their_parts(self):
        self.assertEqual(self.translate("Cave (Mystery Lake – Ash Canyon)")["es"], "es:Cave (es:Mystery Lake – es:Ash Canyon)")
        self.assertEqual(self.translate("Trailer B")["zh-CN"], "zh-CN:Trailer B")
        self.assertEqual(self.translate("Lake Cabin D")["pt-BR"], "Cabana do lago D")
        self.assertEqual(self.translate("Exit to Mystery Lake")["es"], "Salida a es:Mystery Lake")

    def test_a_note_is_its_first_line_cut_as_in_every_language(self):
        self.assertEqual(self.translate("Wes,")["ru"], "ru:Wes,")

    def test_what_isnt_the_games_is_left_for_translating_by_hand(self):
        self.assertIsNone(self.translate("Gear Spawns"))
        self.assertIsNone(self.translate("Cave (Nowhere)"))


if __name__ == "__main__":
    unittest.main()
