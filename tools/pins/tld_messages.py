"""Translate The Long Dark's pack labels with the game's own text.

The map's names and pins' texts are the game's English (`tools/mapgen/tld.py`,
`tools/pins/tld.py`). This finds each in the game's localization and writes what the game
says in the app's other languages, as `bun run messages <file>` takes it. Names the tools
put together are put together the same way from translated parts: "Cave (Ash Canyon –
Timberwolf Mountain)", "Trailer B", "Exit to Mystery Lake". A note's text is the first 140
characters of its first line, in every language.

Usage:
    python -I tools/pins/tld_messages.py --game "<The Long Dark folder>" --out messages.json

What it can't find is listed, for translating by hand (a category's name, say).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))

# The app's languages, as the game's localization names them.
LANGUAGES = {"es": "Spanish (Spain)", "pt-BR": "Portuguese (Brazil)", "ru": "Russian", "zh-CN": "Simplified Chinese"}
SNIPPET = 140
# Words the tools add that the game doesn't have: a scene's name in words ("Lake Cabin D"),
# and how exits are named. `{}` is the place.
OURS: dict[str, dict[str, str]] = {
    "Exit to {}": {"es": "Salida a {}", "pt-BR": "Saída para {}", "ru": "Выход: {}", "zh-CN": "通往{}的出口"},
    "To {}": {"es": "A {}", "pt-BR": "Para {}", "ru": "Путь: {}", "zh-CN": "前往{}"},
    "fresh water": {"es": "agua dulce", "pt-BR": "água doce", "ru": "пресная вода", "zh-CN": "淡水"},
    "salt water": {"es": "agua salada", "pt-BR": "água salgada", "ru": "солёная вода", "zh-CN": "咸水"},
    "Lake Cabin": {"es": "Cabaña del lago", "pt-BR": "Cabana do lago", "ru": "Озёрная хижина", "zh-CN": "湖边小屋"},
    "Coastal House": {"es": "Casa costera", "pt-BR": "Casa costeira", "ru": "Прибрежный дом", "zh-CN": "海岸房屋"},
    "Milton House": {"es": "Casa de Milton", "pt-BR": "Casa de Milton", "ru": "Дом в Милтоне", "zh-CN": "米尔顿房屋"},
    "Ash Cabin": {"es": "Cabaña del cañón", "pt-BR": "Cabana do cânion", "ru": "Хижина в каньоне", "zh-CN": "灰烬峡谷小屋"},
    "Ash Wood Cabin": {"es": "Cabaña de madera del cañón", "pt-BR": "Cabana de madeira do cânion", "ru": "Деревянная хижина в каньоне", "zh-CN": "灰烬峡谷木屋"},
    "Wood Cabin": {"es": "Cabaña de madera", "pt-BR": "Cabana de madeira", "ru": "Деревянная хижина", "zh-CN": "木屋"},
}
# "Cave (Ash Canyon – Timberwolf Mountain)", "Ice Fishing Hole (fresh water)".
WITH_PLACES = re.compile(r"^(.+) \((.+)\)$")
# "Trailer B", "Milton House F2".
WITH_LETTER = re.compile(r"^(.+) ([A-Z]\d*)$")
EXIT = re.compile(r"^(Exit to|To) (.+)$")
# Description lines the app words itself (`describe` in `src/i18n/pins.ts`).
WORDED_BY_THE_APP = re.compile(r"^Journal entry \d+$|^Spawn area, ")


def plain(text: str) -> str:
    return text.replace("\u2019", "'").strip()


class Translator:
    def __init__(self, tables: dict[str, dict[str, str]]):
        self.tables = tables
        # English text and a note's beginning, to the keys that say it.
        self.keys: dict[str, list[str]] = {}
        self.snippets: dict[str, list[str]] = {}
        for key, text in tables["en"].items():
            if text:
                self.keys.setdefault(plain(text), []).append(key)
                self.snippets.setdefault(self.snippet(text), []).append(key)

    @staticmethod
    def snippet(text: str) -> str:
        return plain(text).split("\n")[0][:SNIPPET]

    def said(self, keys: list[str], shape) -> dict[str, str] | None:
        """What the first key with a text in every language says there."""
        for key in keys:
            out = {lang: shape(self.tables[lang].get(key, "")) for lang in LANGUAGES}
            if all(out.values()):
                return out
        return None

    def __call__(self, text: str) -> dict[str, str] | None:
        if text in OURS:
            return OURS[text]
        if text in self.keys:
            return self.said(self.keys[text], plain)
        if m := EXIT.match(text):
            place = self(m.group(2))
            return place and {lang: OURS[m.group(1) + " {}"][lang].format(place[lang]) for lang in LANGUAGES}
        if m := WITH_PLACES.match(text):
            base, places = self(m.group(1)), [self(p) for p in m.group(2).split(" – ")]
            if base and all(places):
                return {lang: f"{base[lang]} ({' – '.join(p[lang] for p in places)})" for lang in LANGUAGES}
        if m := WITH_LETTER.match(text):
            base = self(m.group(1))
            return base and {lang: f"{base[lang]} {m.group(2)}" for lang in LANGUAGES}
        if text in self.snippets:
            return self.said(self.snippets[text], self.snippet)
        return None


def labels(pack: str) -> list[str]:
    """Every text of the pack the app translates (as `packData.test.ts` gathers them)."""
    with open(os.path.join(pack, "game.json"), encoding="utf-8") as f:
        game = json.load(f)
    with open(os.path.join(pack, "pins.json"), encoding="utf-8") as f:
        pins = json.load(f)["pins"]
    out = [game.get("checklistName")]
    out += [item["name"] for item in [*game["categories"], *game["maps"], *game.get("groups", []), *game.get("biomes", [])]]
    out += [category.get("note") for category in game["categories"]]
    out += [t for entry in game.get("checklist", []) for t in (entry["name"], entry.get("note"))]
    out += [t for m in game["maps"] for a in m.get("areas", []) for t in (a["name"], a.get("travelWarning"))]
    for pin in pins:
        out.append(pin["name"])
        out += [line for line in pin.get("description", "").split("\n") if not WORDED_BY_THE_APP.match(line)]
    return list(dict.fromkeys(t for t in out if t and re.search("[A-Za-z]", t)))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--game", required=True, help="The Long Dark's folder")
    ap.add_argument("--pack", default=os.path.join(REPO, "games", "the-long-dark"))
    ap.add_argument("--out", required=True, help="messages to add, for `bun run messages`")
    args = ap.parse_args()

    # Reading the game needs UnityPy; translating doesn't, so the tests run without it.
    sys.path.insert(0, os.path.join(REPO, "tools", "mapgen"))
    import tld_game

    tables = {"en": tld_game.load_strings(args.game), **{lang: tld_game.load_strings(args.game, name) for lang, name in LANGUAGES.items()}}
    with open(os.path.join(REPO, "apps", "overlay", "src", "i18n", "es.json"), encoding="utf-8") as f:
        known = json.load(f)
    translate = Translator(tables)
    out, missing = {}, []
    for text in labels(args.pack):
        if text in known:
            continue
        found = translate(text)
        if found:
            out[text] = found
        else:
            missing.append(text)
    with open(args.out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print(f"wrote {len(out)} messages; {len(missing)} to translate by hand")
    for text in missing:
        print(f"  {text}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
