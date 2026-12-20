"""Check TLD-Companion's data against The Long Dark's own files.

The guide (`tld_guide.py`) is made from the game's files only. TLD-Companion
(<https://github.com/XAHTEP-BNA/TLD-Companion>) covers the same ground, so this compares the
two and writes what differs to `docs/research/tld-guide-check.md`: items, recipes, furnishing,
skills, afflictions, and the console commands it lists, each checked against the game's code
(the command names are string literals in its IL2CPP metadata).

Usage, after `tld_guide.py` has run:
    python -I tools/mapgen/tld_guide_check.py --game "<The Long Dark folder>" --companion <TLD-Companion folder>
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

import il2cpp_metadata  # noqa: E402
import tld_companion  # noqa: E402
import tld_game  # noqa: E402

WEIGHT_TOLERANCE = 0.005  # kg: TLD-Companion rounds
# TLD-Companion's water input is a bottle of it; the guide's is the water itself.
SAME_INPUT = {"water500ml": "watersupplypotable"}


def token(gear_id: str) -> str:
    """The name the console's `add` takes for an item: its prefab without `GEAR_`, lowercased."""
    return gear_id.removeprefix("GEAR_").lower()


# --- TLD-Companion's data ------------------------------------------------------------------


class Companion:
    """TLD-Companion's data, found by shape (its bundle's variable names change per build)."""

    def __init__(self, folder: str):
        with open(os.path.join(folder, "docs", "app.js"), encoding="utf-8") as f:
            self.text = f.read()
        found = [v for _, v in tld_companion.literals(self.text, min_size=500)]
        # Its item list (the largest of the lists of items: a smaller one holds a few extras).
        self.items = max((v for v in found if isinstance(v, list) and v and isinstance(v[0], dict) and "source_id" in v[0] and "command" in v[0]),
                         key=len)
        self.by_entity = {e["entity_id"]: e for e in self.items}
        # Each item's card sections (`[{id, rows: [...]}]`), where its recipes are.
        self.details = next(v for v in found if isinstance(v, dict) and set(v) & set(self.by_entity)
                            and all(isinstance(x, list) for x in v.values()) and any(s.get("rows") for x in v.values() for s in x))
        self.furnishing = next(v for v in found if isinstance(v, dict) and {"objects", "cards"} <= set(v))["objects"]
        self.console = next(v for v in found if isinstance(v, dict) and {"cards", "blocked"} <= set(v))
        self.scenes = next(v for v in found if isinstance(v, dict) and "command.world.scene_loader" in v)
        self.animals = [a for v in found for a in walk(v) if isinstance(a, dict) and "variants" in a and "name_en" in a
                        and all(isinstance(x, dict) and "command" in x for x in a["variants"])]

    def name(self, e: dict, lang: str = "en") -> str:
        return (e["localizations"]["name"].get(lang) or {}).get("text", "")

    def weight(self, e: dict) -> float | None:
        return next((m["value"] for m in e["normalized_mechanics"] if m["stat_key"] == "stat.weight"), None)

    def source(self, e: dict) -> str:
        """`base` or `tftft`."""
        m = re.search(r"@(\w+)", e["raw_record_id"])
        return m.group(1) if m else "base"

    def recipes(self) -> dict[str, dict]:
        """Blueprint name -> its recipe row, with `makes`: the item whose card shows it."""
        out = {}
        for entity, sections in self.details.items():
            for section in sections:
                for row in section.get("rows", []):
                    if row.get("kind") == "recipe" and row.get("name"):
                        maker = self.by_entity.get(entity)
                        out[row["name"]] = {**row, "makes": self.name(maker) if maker else ""}
        return out

    def tokens(self) -> set[str]:
        """Every console command it offers."""
        out = {f["token"] for c in self.console["cards"] for f in c.get("forms", [])}
        out |= {f["token"] for c in self.console["cards"] for v in c.get("variants", []) for f in v.get("forms", [])}
        out |= {v["command"] for a in self.animals for v in a["variants"]}
        return out


def walk(v):
    yield v
    if isinstance(v, dict):
        for x in v.values():
            yield from walk(x)
    elif isinstance(v, list):
        for x in v:
            yield from walk(x)


# --- the comparison ------------------------------------------------------------------------


class Check:
    def __init__(self, companion: Companion, guide: dict, en: dict[str, str], raw: dict, literals: set[str], scenes: set[str],
                 tftft: bool = True):
        """`tftft`: whether Tales from the Far Territory is installed; without it its items
        and regions can't be checked, and are told apart."""
        self.c, self.guide, self.en, self.raw = companion, guide, en, raw
        self.literals, self.scenes, self.tftft = literals, scenes, tftft
        self.items = {e["id"]: e for e in guide["items"]}
        self.notes = {e["id"]: e for e in guide["notes"]}
        self.gear_by_token = {token(g): g for g in raw["gear"]}
        self.lines: list[str] = []

    def text(self, key: str | None) -> str:
        return self.en.get(key or "", "")

    def out(self, *lines: str) -> None:
        self.lines.extend(lines)

    def table(self, head: list[str], rows: list[list]) -> None:
        if not rows:
            self.out("None.", "")
            return
        self.out("| " + " | ".join(head) + " |", "|" + "---|" * len(head))
        for r in rows:
            self.out("| " + " | ".join(str(x).replace("|", "\\|").replace("\n", " / ") for x in r) + " |")
        self.out("")

    def items_section(self) -> None:
        c = self.c
        base = [e for e in c.items if c.source(e) == "base"]
        tftft = [e for e in c.items if c.source(e) == "tftft"]
        self.out("## Items", "",
                 f"TLD-Companion has {len(c.items)} items: {len(base)} from the base game and {len(tftft)} from Tales from the Far "
                 f"Territory. Its console names (`add <name>`) are the game's prefab names, so that's how they're matched. "
                 f"The guide has {len(self.items)} items and {len(self.notes)} notes.", "")
        gone, outside, renamed, weights = [], [], [], []
        seen = set()
        for e in base + (tftft if self.tftft else []):
            t = e["command"]["console_token"]
            gid = self.gear_by_token.get(t)
            if not gid:
                gone.append([f"`{t}`", c.name(e)])
                continue
            seen.add(gid)
            entry = self.items.get(gid) or self.notes.get(gid)
            if not entry:
                outside.append([f"`{gid}`", c.name(e)])
                continue
            name = self.text(entry.get("name") or entry.get("title"))
            if name and name.strip() != c.name(e).strip():
                renamed.append([f"`{gid}`", c.name(e), name])
            w = c.weight(e)
            ours = entry.get("weightKg")
            if w is not None and isinstance(ours, (int, float)) and abs(w - ours) > WEIGHT_TOLERANCE:
                weights.append([f"`{gid}`", w, ours])
        self.out("### In TLD-Companion, not a gear prefab in this build", "")
        self.table(["Console name", "Its name"], gone)
        self.out("### In TLD-Companion, left out of the guide", "",
                 "These are in the game's files but not in a Survival game (switched off in every Survival difficulty, story only, "
                 "or without a name in the game's text)"
                 + ("." if self.tftft else ", or their data is in Tales from the Far Territory, which this install doesn't have."), "")
        self.table(["Prefab", "Its name"], outside)
        self.out("### Named differently", "", "TLD-Companion's English name against the game's.", "")
        self.table(["Prefab", "TLD-Companion", "Game"], renamed)
        self.out("### Weights that differ", "", f"More than {WEIGHT_TOLERANCE} kg apart (TLD-Companion's value against the game's base weight).", "")
        self.table(["Prefab", "TLD-Companion (kg)", "Game (kg)"], weights)
        missing = [[f"`{g}`", self.text(e["name"])] for g, e in sorted(self.items.items()) if g not in seen]
        missing += [[f"`{g}`", self.text(e.get("title"))] for g, e in sorted(self.notes.items()) if g not in seen]
        self.out("### In the guide, not in TLD-Companion", "")
        self.table(["Prefab", "Name"], missing)
        if not self.tftft:
            self.out("### Tales from the Far Territory", "",
                     f"Not installed here (`tld_dlc/TFTFT` is missing), so none of TLD-Companion's {len(tftft)} items from it can be "
                     "checked and the guide has none of them.", "")

    def recipes_section(self) -> None:
        theirs = self.c.recipes()
        # A cooking pot's recipe (`RECIPE_`) goes by its dish's blueprint, as TLD-Companion has it.
        ours, recipe_of = {}, {}
        for b, v in self.raw["blueprints"].items():
            if "decoration" in v:
                continue
            if v.get("dish"):
                ours[v["m_DishBlueprint"]], recipe_of[v["m_DishBlueprint"]] = v["dish"], b
            else:
                ours[b] = v
        guide = {r["id"]: r for r in self.guide["recipes"] if r["kind"] == "craft" or r["id"] in recipe_of.values()}
        guide = {b: guide[recipe_of.get(b, b)] for b in ours if recipe_of.get(b, b) in guide}
        self.out("## Crafting", "",
                 f"TLD-Companion has {len(theirs)} blueprints, the game {len(ours)} (not counting furnishing, with the cooking "
                 f"pot's dishes), {len(guide)} of them in Survival. Matched by the blueprint's name.", "")
        only_theirs = sorted(set(theirs) - set(ours))
        self.out("### In TLD-Companion, not in the game's files", "",
                 *([] if self.tftft else ["The `DISH_` blueprints are Tales from the Far Territory's cooking pot recipes; the others "
                                          "are its gear.", ""]))
        self.table(["Blueprint", "Makes"], [[f"`{b}`", theirs[b]["makes"]] for b in only_theirs])
        self.out("### In the game's files, not in TLD-Companion", "")
        self.table(["Blueprint", "Makes", "In Survival"], [[f"`{b}`", f"`{ours[b].get('m_CraftedResultGear')}`", "yes" if b in guide else "no (story)"]
                                                          for b in sorted(set(ours) - set(theirs))])
        diffs = []
        for b in sorted(set(ours) & set(theirs)):
            t, o = theirs[b], ours[b]
            if t.get("duration_minutes") != o["m_DurationMinutes"]:
                diffs.append([f"`{b}`", "minutes", t.get("duration_minutes"), o["m_DurationMinutes"]])
            if t.get("output_count") != o["m_CraftedResultCount"]:
                diffs.append([f"`{b}`", "makes", t.get("output_count"), o["m_CraftedResultCount"]])
            if bool(t.get("requires_light")) != bool(o["m_RequiresLight"]):
                diffs.append([f"`{b}`", "needs light", t.get("requires_light"), bool(o["m_RequiresLight"])])
            if bool(t.get("requires_fire")) != bool(o["m_RequiresLitFire"]):
                diffs.append([f"`{b}`", "needs a lit fire", t.get("requires_fire"), bool(o["m_RequiresLitFire"])])
            # Inputs by console name; one TLD-Companion has no item for goes by its English name.
            by_name = {self.text(e["name"]).lower(): token(g) for g, e in self.items.items()}
            theirs_in = {}
            for m in t.get("materials", []):
                e = self.c.by_entity.get(m.get("entity_id"))
                label = m.get("labels", {}).get("en") or f"{m.get('entity_id')} ({m['quantity'].get('unit')})"
                name = e["command"]["console_token"] if e else by_name.get(label.lower(), label)
                theirs_in[SAME_INPUT.get(name, name)] = m["quantity"]["value"]
            if b in guide:  # the guide's inputs: a powder or liquid is the item that holds it
                ours_in = {token(i["item"]): i.get("count", i.get("kg", i.get("liters"))) for i in guide[b]["inputs"]}
            else:
                ours_in = {token(n["m_Item"]): n["m_Count"] for n in o["m_RequiredGear"] if n.get("m_Item")}
            for k in sorted(set(theirs_in) | set(ours_in)):
                a, g = theirs_in.get(k), ours_in.get(k)
                if a is None or g is None or abs(float(a) - float(g)) > 1e-6:
                    diffs.append([f"`{b}`", f"`{k}`", a if a is not None else "-", g if g is not None else "-"])
        self.out("### Values that differ", "",
                 "TLD-Companion's value against the game's, inputs by console name. Powders and liquids are in kg and litres, "
                 "from the item that holds them. Where TLD-Companion's recipe is followed by cooking (`cooking_follows`), it "
                 "counts the cooking's water as an input; the game's blueprint doesn't, the guide has it in the `cook` recipe.", "")
        self.table(["Blueprint", "What", "TLD-Companion", "Game"], diffs)

    def furnishing_section(self) -> None:
        theirs = {o["prefab"]: o for o in self.c.furnishing if o.get("recipe")}
        ours = {r["output"]["decoration"]: r for r in self.guide["recipes"] if r["kind"] == "furnish"}
        names = {d["id"]: self.text(d.get("name")) for d in self.guide["decorations"]}
        self.out("## Furnishing", "",
                 f"TLD-Companion lists {len(self.c.furnishing)} placeable objects, {len(theirs)} of them with a recipe; the game has "
                 f"{len(ours)} furnishing blueprints. Matched by the object's prefab.", "")
        self.out("### Recipes in TLD-Companion, not in the game's files", "")
        self.table(["Prefab", "Its name"], [[f"`{p}`", theirs[p]["en"]] for p in sorted(set(theirs) - set(ours))])
        self.out("### Recipes in the game's files, not in TLD-Companion", "")
        self.table(["Prefab", "Name"], [[f"`{p}`", names.get(p, "")] for p in sorted(set(ours) - set(theirs))])
        diffs = []
        for p in sorted(set(ours) & set(theirs)):
            t, o = theirs[p]["recipe"], ours[p]
            if t.get("minutes") != o["minutes"]:
                diffs.append([f"`{p}`", "minutes", t.get("minutes"), o["minutes"]])
            if t.get("output_count", 1) != o["output"]["count"]:
                diffs.append([f"`{p}`", "makes", t.get("output_count"), o["output"]["count"]])
            if theirs[p]["en"] != names.get(p):
                diffs.append([f"`{p}`", "name", theirs[p]["en"], names.get(p)])
            theirs_in = sorted((i["en"], float(i["quantity"])) for i in t.get("ingredients", []))
            ours_in = sorted((self.text(self.items[i["item"]]["name"]) if i["item"] in self.items else i["item"],
                              float(i.get("count", i.get("kg", i.get("liters", 0))))) for i in o["inputs"])
            if theirs_in != ours_in:
                diffs.append([f"`{p}`", "ingredients", ", ".join(f"{n} ×{num(q)}" for n, q in theirs_in), ", ".join(f"{n} ×{num(q)}" for n, q in ours_in)])
        self.out("### Values that differ", "")
        self.table(["Prefab", "What", "TLD-Companion", "Game"], diffs)

    def skills_section(self) -> None:
        theirs = {c["forms"][0]["token"].removeprefix("skill_").removesuffix("_level"): c for c in self.c.console["cards"] if c.get("kind") == "skill"}
        ours = {s["id"].lower(): s for s in self.guide["skills"]}
        self.out("## Skills", "", f"TLD-Companion has {len(theirs)} skills, the guide {len(ours)} (the game also has a Shotgun skill with no "
                 "icon in its art, left out of the guide until it's in Survival).", "")
        diffs = []
        for sid in sorted(set(theirs) | set(ours)):
            t, o = theirs.get(sid), ours.get(sid)
            if not t or not o:
                diffs.append([sid, "skill", "yes" if t else "-", "yes" if o else "-"])
                continue
            for tl, ol in zip(t["levels"], o["levels"]):
                if tl["xp"] != ol["points"]:
                    diffs.append([sid, f"level {tl['level']} points", tl["xp"], ol["points"]])
                ours_text = "\n".join(self.text(b) for b in ol.get("benefits", []))
                if norm(tl["benefit"]["en"]) != norm(ours_text):
                    diffs.append([sid, f"level {tl['level']} benefits", tl["benefit"]["en"], ours_text])
        self.out("Levels' points and benefit texts (the game's texts with its numbers filled in, against TLD-Companion's).", "")
        self.table(["Skill", "What", "TLD-Companion", "Game"], diffs)

    def afflictions_section(self) -> None:
        theirs = [v for c in self.c.console["cards"] if c.get("kind") == "affliction" for v in c.get("variants", [])]
        ours = {self.text(a["name"]): a for a in self.guide["afflictions"]}
        self.out("## Afflictions", "",
                 f"TLD-Companion lists afflictions only for its console ({len(theirs)} entries, some of them switches such as "
                 f"bleeding damage); the guide has {len(ours)}. Matched by English name.", "")
        rows = []
        for v in theirs:
            name = v["name"]["en"]
            a = ours.get(name)
            if not a:
                rows.append([name, "not an affliction the guide has", ""])
            elif norm(v["description"]["en"]) and norm(v["description"]["en"]) != norm(self.text(a.get("description"))):
                rows.append([name, v["description"]["en"], self.text(a.get("description"))])
        self.table(["TLD-Companion", "Its description", "Game's"], rows)
        missing = sorted(set(ours) - {v["name"]["en"] for v in theirs})
        self.out("In the guide, not in TLD-Companion: " + (", ".join(missing) or "none") + ".", "")

    def console_section(self) -> None:
        self.out("## Console commands", "",
                 "Every command TLD-Companion offers or holds back, and whether this build's code has it: the console registers each "
                 "command by name, so a name that's a string literal in `global-metadata.dat` is there, one that isn't is gone. "
                 "Items (`add <name>`) are checked against the game's gear prefabs instead.", "")
        rows: dict[tuple[str, str], list] = {}

        def add(group: str, card: str, command: str) -> None:
            rows.setdefault((card, command), [group, card, f"`{command}`", "yes" if command in self.literals else "**no**"])

        for c in self.c.console["cards"]:
            forms = [f["token"] for f in c.get("forms", [])] + [f["token"] for v in c.get("variants", []) for f in v.get("forms", [])]
            for t in forms + [e["token"] for e in c.get("entries", []) if e.get("token")]:  # feats and achievements are entries
                add(c["category"], c["name"]["en"], t)
        for a in self.c.animals:
            for v in a["variants"]:
                add("animals", a["name_en"], v["command"])
        self.table(["Group", "Card", "Command", "In the game's code"], list(rows.values()))
        self.out("### Held back by TLD-Companion", "")
        self.table(["Command", "Its reason", "In the game's code"],
                   [[f"`{b['token']}`", b["reason"], "not a command (a choice of one)" if ":" in b["token"] else
                     "yes" if b["token"] in self.literals else "**no**"] for b in self.c.console["blocked"]])
        scene_rows = []
        for key, card in self.c.scenes.items():
            for form in card.get("forms", []):
                for field in form.get("fields", []):
                    for o in field.get("options", []):
                        if isinstance(o, dict) and "value" in o:
                            scene_rows.append([f"`{form['token']}`", f"`{o['value']}`", o.get("en", ""),
                                               "yes" if o["value"] in self.scenes or o["value"] in self.literals else "**no**"])
        self.out("### Maps", "", "The scene loader's and the map commands' choices, checked against the game's scenes."
                 + ("" if self.tftft else " The regions of Tales from the Far Territory aren't in this install, so they show as missing."), "")
        self.table(["Command", "Value", "Its name", "In the game"], scene_rows)
        items = {e["command"]["console_token"]: e for e in self.c.items}
        bad = [[f"`{t}`", self.c.name(e), self.c.source(e)] for t, e in sorted(items.items()) if t not in self.gear_by_token]
        self.out("### Items", "", f"{len(items)} item names; those with no gear prefab in this build:", "")
        self.table(["Name", "Its name", "Source"], bad)

    def write(self, path: str, game_build: str) -> None:
        self.out("# The Long Dark guide: TLD-Companion against the game", "",
                 f"Made by `tools/mapgen/tld_guide_check.py` from the game's files (Steam build {game_build}) and TLD-Companion's "
                 "`docs/app.js`. The game's files win: the guide (`tools/mapgen/tld_guide.py`) takes nothing from TLD-Companion. "
                 "It doesn't use TLD-Companion's pictures either: the game's own inventory art is 512 px, TLD-Companion's is 256 at "
                 "most, and the game's icons for skills and afflictions are 128 px from its HD UI atlas.", "")
        self.items_section()
        self.recipes_section()
        self.furnishing_section()
        self.skills_section()
        self.afflictions_section()
        self.console_section()
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(self.lines).rstrip() + "\n")


def norm(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "").replace(".", "")).strip().lower()


def num(v: float) -> float | int:
    return int(v) if v == int(v) else round(v, 3)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--game", required=True, help="The Long Dark's folder")
    ap.add_argument("--companion", required=True, help="TLD-Companion's folder")
    ap.add_argument("--out", default=os.path.join(REPO, "games", "the-long-dark"), help="the game's pack folder, with guide/ and build/")
    ap.add_argument("--doc", default=os.path.join(REPO, "docs", "research", "tld-guide-check.md"))
    args = ap.parse_args()

    version = tld_game.catalog_version(args.game)
    with open(os.path.join(args.out, "build", version, "guide-raw.json"), encoding="utf-8") as f:
        raw = json.load(f)
    with open(os.path.join(args.out, "guide", "guide.json"), encoding="utf-8") as f:
        guide = json.load(f)
    with open(os.path.join(args.out, "guide", "text", "en.json"), encoding="utf-8") as f:
        en = json.load(f)
    meta = il2cpp_metadata.Metadata.open(os.path.join(args.game, tld_game.DATA, "il2cpp_data", "Metadata", "global-metadata.dat"))
    game = tld_game.Game.open(args.game, os.path.join(args.out, "build", version, "index.json"))
    scenes = {os.path.splitext(os.path.basename(p))[0] for p in game.scene_files}
    check = Check(Companion(args.companion), guide, en, raw, set(meta.literals()), scenes, "TFTFT" in tld_game.dlc_folders(args.game))
    check.write(args.doc, guide.get("gameBuild", "?"))
    print(f"wrote {args.doc}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
