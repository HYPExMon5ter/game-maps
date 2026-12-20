"""The Long Dark's guide data: reading TLD-Companion's bundle, the IL2CPP metadata's numbers,
and building items, recipes, skills, feats and afflictions from the game's raw data."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import il2cpp_metadata  # noqa: E402
import tld_companion  # noqa: E402
import tld_guide  # noqa: E402

LANGS = list(tld_guide.LANGUAGES)
ENUMS = {
    "GearType": {1: "Food", 2: "Clothing", 4: "Material", 8: "Tool", 16: "FirstAid", 32: "Firestarting", 64: "Other"},
    "ExperienceModeType": {0: "Pilgrim", 1: "Voyageur", 2: "Stalker", 3: "Story", 9: "Interloper", 10: "Custom", 13: "FourDaysOfNight", 18: "Misery"},
    "SkillType": {-1: "None", 0: "Firestarting", 3: "Cooking"},
    "CraftingLocation": {0: "Anywhere", 1: "Workbench", 4: "Fire", 5: "FurnitureWorkbench"},
    "AfflictionType": {9: "Hypothermia"},
    "FeatType": {0: "BookSmarts"},
    "CollectibleType": {1: "Note"},
    "DecorationCategory": {1: "Furniture"},
    "ClothingRegion": {2: "Head", 4: "Chest"},
    "UnlockType": {0: "Unlocked", 1: "CodeUnlock"},
    "Units": {0: "Count", 1: "Kilograms"},
}


def texts(**en):
    """Texts in every language: English as given, the rest marked with the language."""
    return tld_guide.Texts({lang: {k: (v if lang == "en" else f"{lang}:{v}") for k, v in en.items()} for lang in LANGS})


def gear(gid, path, name, components, weight=1_000_000_000, kind=8, **data):
    return {"path": f"Assets/Prefabs/Gear/{path}/{gid}.prefab", "name": gid,
            "data": {"m_Name": f"GearItemData_{gid[5:]}", "m_Type": kind, "m_BaseWeight": weight, "m_LocalizedName": name,
                     "m_LocalizedDescription": f"{name}Description", "m_GearDummyType": 0, **data},
            "components": {"GearItem": {"m_Enabled": 1}, **components}}


class Companion(unittest.TestCase):
    def test_reads_minified_literals(self):
        text = 'var a=1;let xy={id:`x`,n:-1.5,ok:!0,no:!1,u:void 0,"q":"a\\nb",l:[1,2,{k:null}]},z=f(1);'
        found = dict(tld_companion.literals(text, min_size=0))
        self.assertEqual(found["xy"], {"id": "x", "n": -1.5, "ok": True, "no": False, "u": None, "q": "a\nb", "l": [1, 2, {"k": None}]})

    def test_skips_code(self):
        found = dict(tld_companion.literals("a={f:function(){return 1}};b={t:`${x}`};c={ok:1}", min_size=0))
        self.assertEqual(found, {"c": {"ok": 1}})

    def test_reads_json_parse(self):
        found = tld_companion.literals('x=JSON.parse(`{"a":[1,"b"]}`)', min_size=0)
        self.assertIn(("JSON", {"a": [1, "b"]}), found)


class Metadata(unittest.TestCase):
    def test_compressed_ints(self):
        self.assertEqual(il2cpp_metadata.compressed_uint(bytes([0x7F]), 0), (0x7F, 1))
        self.assertEqual(il2cpp_metadata.compressed_uint(bytes([0x81, 0x00]), 0), (0x100, 2))
        self.assertEqual(il2cpp_metadata.compressed_uint(bytes([0xC0, 0x01, 0x00, 0x00]), 0), (0x10000, 4))
        # Signed: the low bit is the sign, and negatives start at -1.
        self.assertEqual(il2cpp_metadata.compressed_int(bytes([0x02]), 0), 1)
        self.assertEqual(il2cpp_metadata.compressed_int(bytes([0x01]), 0), -1)
        self.assertEqual(il2cpp_metadata.compressed_int(bytes([0x03]), 0), -2)
        self.assertEqual(il2cpp_metadata.compressed_int(bytes([0x00]), 0), 0)


class Texts(unittest.TestCase):
    def test_only_keys_with_text(self):
        t = texts(A="Axe", Empty="  ")
        self.assertEqual(t.key("A"), "A")
        self.assertIsNone(t.key("Empty"))
        self.assertIsNone(t.key("Missing"))
        self.assertEqual(t.first("Missing", "A"), "A")
        self.assertEqual(t.tables_out()["ru"], {"A": "ru:Axe"})

    def test_placeholders_are_filled_in_every_language(self):
        t = texts(Benefit="{cal-bonus} Calories")
        key = t.filled("Benefit", {"cal-bonus": "10%"}, "Cooking2")
        self.assertEqual(key, "Benefit#Cooking2")
        out = t.tables_out()
        self.assertEqual(out["en"][key], "10% Calories")
        self.assertEqual(out["ru"][key], "ru:10% Calories")
        self.assertEqual(t.unfilled, set())

    def test_a_text_without_placeholders_keeps_its_key(self):
        t = texts(Plain="Base Skill")
        self.assertEqual(t.filled("Plain", {"x": "1"}, "s"), "Plain")

    def test_unknown_placeholders_are_reported(self):
        t = texts(T="Wait {hours} hours")
        t.filled("T", {}, "x")
        self.assertEqual(t.unfilled, {"T: {hours}"})

    def test_our_words_have_every_language(self):
        for key, words in tld_guide.OURS.items():
            self.assertEqual(sorted(words), sorted(LANGS), key)
            self.assertTrue(all(w.strip() for w in words.values()), key)


class Values(unittest.TestCase):
    def test_skill_values_per_level(self):
        skill = {"m_CaloriePercentBonus": [0, 10, 15], "m_BaseSuccessChance": [40, 55, 65], "m_CookingTimeReducePercent": [0, 0, 10]}
        values = tld_guide.skill_values(skill, 1, texts())
        self.assertEqual(values["cal-bonus"], "10%")
        self.assertEqual(values["roll-bonus"], "55")  # the text adds its own %
        self.assertEqual(values["time-bonus"], "0%")

    def test_feat_values(self):
        self.assertEqual(tld_guide.feat_values("BookSmarts", {"m_NumHoursRequired": 250, "m_PercentBenefit": 10.0}),
                         {"hours": "250", "bonus": "10%"})

    def test_survival_modes(self):
        modes = ENUMS["ExperienceModeType"]
        item = {"components": {"DisableObjectForXPMode": {"m_Enabled": 1, "m_XPModesToDisable": [9, 18]}}}
        self.assertEqual(tld_guide.survival_modes(item, modes), (True, ["Interloper", "Misery"]))
        story = {"components": {"DisableObjectForXPMode": {"m_Enabled": 1, "m_XPModesToDisable": [0, 1, 2, 9, 18]}}}
        self.assertFalse(tld_guide.survival_modes(story, modes)[0])
        only = {"components": {"EnableObjectForXPMode": {"m_Enabled": 1, "m_XPModesToEnable": [0, 1]}}}
        self.assertEqual(tld_guide.survival_modes(only, modes), (True, ["Stalker", "Interloper", "Misery"]))
        event = {"components": {"DisableObjectForXPMode": {"m_Enabled": 1, "m_XPModesToDisable": [13]}}}
        self.assertEqual(tld_guide.survival_modes(event, modes), (True, []))


class Build(unittest.TestCase):
    def setUp(self):
        self.texts = texts(Hatchet="Hatchet", HatchetDescription="Chops", Hat="Toque", HatDescription="Warm", Venison="Venison",
                           VenisonDescription="Raw", Steak="Steak", SteakDescription="Cooked", Stick="Stick", StickDescription="Wood",
                           Water="Water", WaterDescription="Wet", Torch="Torch", TorchDescription="Light", Bench="Bench",
                           Fuel="Fuel", FuelDescription="Burns", Story="Story knife", StoryDescription="Only in the story",
                           GAMEPLAY_FilterTool="Tool", GAMEPLAY_FilterClothing="Clothing", GAMEPLAY_FilterFoodAndDrink="Food",
                           GAMEPLAY_FilterMaterial="Material", GAMEPLAY_Head="Head", GAMEPLAY_Warmth="Warmth", GAMEPLAY_Calories="Calories")
        self.raw = {
            "gear": {
                "GEAR_Hatchet": gear("GEAR_Hatchet", "Tools", "Hatchet", {"DegradeOnUse": {"m_Enabled": 1, "m_DegradeHP": 2.0}}, 1_500_000_000),
                "GEAR_Hatchet_2": gear("GEAR_Hatchet_2", "Tools", "Hatchet", {}, 1_500_000_000),
                "GEAR_Toque": gear("GEAR_Toque", "Clothing/Head", "Hat", {"ClothingItem": {
                    "m_Enabled": 1, "m_Region": 2, "m_Warmth": 1.0, "m_WarmthWhenWet": 0.5, "m_Windproof": 0.0, "m_Waterproofness": 0.1,
                    "m_Toughness": 1.0, "m_SprintBarReductionPercent": 0.0, "m_DailyHPDecayWhenWornInside": 0.1,
                    "m_DailyHPDecayWhenWornOutside": 0.2, "m_DryPercentPerHour": 25.0}}, 200_000_000, kind=2),
                "GEAR_RawMeatDeer": gear("GEAR_RawMeatDeer", "Food", "Venison", {
                    "FoodItem": {"m_Enabled": 1, "m_CaloriesTotal": 900.0, "m_ReduceThirst": 0.0, "m_Nutrients": [], "m_IsRawMeat": 1,
                                 "m_ChanceFoodPoisoning": 75.0, "m_DailyHPDecayInside": 1.0, "m_DailyHPDecayOutside": 0.1},
                    "Cookable": {"m_Enabled": 1, "m_CookedPrefab": "GEAR_CookedMeatDeer", "m_CookTimeMinutes": 56.25, "m_ReadyTimeMinutes": 34.0,
                                 "m_PotableWaterRequired": 0, "m_NumUnitsRequired": 1}}, kind=1),
                "GEAR_CookedMeatDeer": gear("GEAR_CookedMeatDeer", "Food", "Steak", {}, kind=1),
                "GEAR_Stick": gear("GEAR_Stick", "RawMaterials", "Stick", {}, kind=4),
                "GEAR_WaterSupplyPotable": gear("GEAR_WaterSupplyPotable", "WaterSupply", "Water", {
                    "WaterSupply": {"m_Enabled": 1, "m_LiquidType": "LIQUID_WaterPotable", "m_VolumeInLiters": 0}}, 0, kind=1),
                "GEAR_LampFuel": gear("GEAR_LampFuel", "Liquids", "Fuel", {
                    "LiquidItem": {"m_Enabled": 1, "m_LiquidType": "LIQUID_Kerosene", "m_LiquidCapacity": 500_000_000}}, kind=64),
                "GEAR_Torch": gear("GEAR_Torch", "Tools", "Torch", {}),
                "GEAR_StoryKnife": gear("GEAR_StoryKnife", "Tools", "Story", {"ToolsItem": {"m_Enabled": 1, "m_AppearInStoryOnly": 1}}),
                "GEAR_NoText": gear("GEAR_NoText", "Tools", "Nothing", {}),
                "GEAR_Broken": {"path": "Assets/Prefabs/Gear/Food/GEAR_Broken.prefab", "name": "GEAR_Broken", "components": {}},
            },
            "dataItems": {"GearItemData_Stick": "GEAR_Stick"},
            "blueprints": {
                "BLUEPRINT_GEAR_Torch_B": {
                    "m_XPModesToDisable": [], "m_RequiredGear": [{"m_Item": "GearItemData_Stick", "m_Count": 3}], "m_RequiredPowder": [],
                    "m_RequiredLiquid": [{"m_Liquid": "LIQUID_Kerosene", "m_Volume": 100_000_000}], "m_RequiredTool": None,
                    "m_OptionalTools": ["GEAR_Hatchet"], "m_CraftedResultGear": "GEAR_Torch", "m_CraftedResultCount": 1,
                    "m_DurationMinutes": 15, "m_RequiresLight": 0, "m_RequiresLitFire": 1, "m_Locked": 1, "m_IgnoreLockInSurvival": 1,
                    "m_AppearsInStoryOnly": 0, "m_AppliedSkill": -1, "m_ImprovedSkill": -1, "m_RequiredCraftingLocation": 4},
                "BLUEPRINT_DECO_Bench": {
                    "m_XPModesToDisable": [], "m_RequiredGear": [{"m_Item": "GEAR_Stick", "m_Count": 10}], "m_RequiredPowder": [],
                    "m_RequiredLiquid": [], "m_RequiredTool": "GEAR_Hatchet", "m_OptionalTools": [], "m_CraftedResultGear": None,
                    "m_CraftedResultCount": 1, "m_DurationMinutes": 480, "m_RequiresLight": 1, "m_RequiresLitFire": 0, "m_Locked": 0,
                    "m_IgnoreLockInSurvival": 0, "m_AppearsInStoryOnly": 0, "m_AppliedSkill": -1, "m_ImprovedSkill": -1,
                    "m_RequiredCraftingLocation": 5, "m_CraftingIcon": "Assets/ArtAssets/UI/CraftingIcons/ico_CraftItem__Bench.png",
                    "decoration": {"prefab": "OBJ_Bench_Prefab", "m_DisplayName": "Bench", "m_Category": 1, "m_Weight": 2_000_000_000}},
                "BLUEPRINT_GEAR_StoryKnife": {
                    "m_XPModesToDisable": [], "m_RequiredGear": [], "m_RequiredPowder": [], "m_RequiredLiquid": [], "m_RequiredTool": None,
                    "m_OptionalTools": [], "m_CraftedResultGear": "GEAR_StoryKnife", "m_CraftedResultCount": 1, "m_DurationMinutes": 5,
                    "m_RequiresLight": 0, "m_RequiresLitFire": 0, "m_Locked": 0, "m_IgnoreLockInSurvival": 0, "m_AppearsInStoryOnly": 1,
                    "m_AppliedSkill": -1, "m_ImprovedSkill": -1, "m_RequiredCraftingLocation": 0},
            },
            "skills": {}, "feats": {}, "afflictions": {}, "systems": {},
        }
        pins = [{"name": "Hatchet", "icon": "game:item-Hatchet"}, {"name": "Hatchet (2)", "icon": "game:item-Hatchet"},
                {"name": "Somewhere", "icon": "game:icoMap_x"}]
        self.guide = tld_guide.Guide(self.raw, self.texts, ENUMS, pins)
        self.items = {e["id"]: e for e in self.guide.build_items()}

    def test_difficulties_have_the_games_names(self):
        self.texts = texts(GAMEPLAY_Pilgrim="Pilgrim")
        guide = tld_guide.Guide(self.raw, self.texts, ENUMS, [])
        self.assertEqual(guide.difficulties()[0], {"id": "Pilgrim", "name": "GAMEPLAY_Pilgrim"})
        self.assertEqual(guide.difficulties()[1], {"id": "Voyageur", "name": "Voyageur"})

    def test_items_with_another_items_name_are_left_out(self):
        self.raw["gear"]["GEAR_CattailPlant"] = gear("GEAR_CattailPlant", "Food", "Hat", {}, kind=1)
        guide = tld_guide.Guide(self.raw, self.texts, ENUMS, [])
        self.assertNotIn("GEAR_CattailPlant", {e["id"] for e in guide.build_items()})

    def test_dummies_are_left_out(self):
        self.raw["gear"]["GEAR_HatchetDummy"] = gear("GEAR_HatchetDummy", "Tools", "Hatchet", {})
        self.raw["gear"]["GEAR_Marked"] = gear("GEAR_Marked", "Tools", "Hatchet", {}, m_GearDummyType=1)
        guide = tld_guide.Guide(self.raw, self.texts, ENUMS, [])
        ids = {e["id"] for e in guide.build_items()}
        self.assertNotIn("GEAR_HatchetDummy", ids)
        self.assertNotIn("GEAR_Marked", ids)

    def test_item_pictures_end_with_the_art_named_after_the_name(self):
        self.raw["gear"]["GEAR_GoldNugget"] = gear("GEAR_GoldNugget", "Mission", "GAMEPLAY_Ep4GoldNugget", {},
                                                   m_IconData="GearIcon_GoldNugget")
        guide = tld_guide.Guide(self.raw, self.texts, ENUMS, [])
        guide.item_image("GEAR_GoldNugget")
        _, sources = guide.images["images/items/GEAR_GoldNugget.webp"]
        self.assertEqual(sources[0], "icondata:GearItemData_GoldNugget")
        self.assertEqual(sources[1], "Assets/ArtAssets/UI/InventoryGridIcons/ico_GearItem__GoldNugget.png")
        self.assertEqual(sources[-1], "Assets/ArtAssets/UI/InventoryGridIcons/ico_GearItem__Ep4GoldNugget.png")

    def test_pins_without_a_picture_are_the_item_of_their_name(self):
        pins = [{"name": "Stick", "category": "gear"}, {"name": "Toque", "category": "plant"},
                {"name": "Hatchet", "category": "gear"}, {"name": "Steak", "category": "landmark"}, {"name": "Unknown", "category": "gear"}]
        guide = tld_guide.Guide(self.raw, self.texts, ENUMS, pins)
        items = {e["id"]: e for e in guide.build_items()}
        self.assertEqual(items["GEAR_Stick"]["pinNames"], ["Stick"])
        self.assertEqual(items["GEAR_Toque"]["pinNames"], ["Toque"])
        # The card, not its variant; a landmark's name is no item's.
        self.assertEqual(items["GEAR_Hatchet"]["pinNames"], ["Hatchet"])
        self.assertNotIn("pinNames", items["GEAR_Hatchet_2"])
        self.assertNotIn("pinNames", items["GEAR_CookedMeatDeer"])
        self.assertIn("pins named 'Unknown' are of 0 items", guide.warnings)

    def test_items_in_survival_only(self):
        self.assertNotIn("GEAR_StoryKnife", self.items)
        self.assertNotIn("GEAR_NoText", self.items)
        self.assertNotIn("GEAR_Broken", self.items)
        self.assertIn("GEAR_Toque", self.items)

    def test_an_item(self):
        hatchet = self.items["GEAR_Hatchet"]
        self.assertEqual(hatchet["name"], "Hatchet")
        self.assertEqual(hatchet["category"], "tool")
        self.assertEqual(hatchet["weightKg"], 1.5)
        self.assertEqual(hatchet["image"], "images/items/GEAR_Hatchet.webp")
        self.assertEqual(hatchet["pinNames"], ["Hatchet", "Hatchet (2)"])
        self.assertEqual([(s["id"], s["value"], s["unit"]) for s in hatchet["stats"]], [("usesPerItem", 2, "%")])

    def test_variants_share_a_card(self):
        self.assertEqual(self.items["GEAR_Hatchet"]["variants"], ["GEAR_Hatchet_2"])
        self.assertEqual(self.items["GEAR_Hatchet_2"]["variantOf"], "GEAR_Hatchet")

    def test_clothing_is_grouped_by_where_its_worn(self):
        toque = self.items["GEAR_Toque"]
        self.assertEqual(toque["subcategory"], "clothing.head")
        stats = {s["id"]: s for s in toque["stats"]}
        self.assertEqual(stats["warmth"]["label"], "GAMEPLAY_Warmth")
        self.assertEqual(stats["waterproof"]["value"], 10)
        self.assertEqual(stats["windproof"]["value"], 0)  # clothing shows its zeros
        categories = {c["id"]: c for c in self.guide.categories()}
        self.assertEqual(categories["clothing.head"], {"id": "clothing.head", "name": "GAMEPLAY_Head", "parent": "clothing"})

    def test_recipes(self):
        recipes, decorations = self.guide.build_recipes()
        by_id = {r["id"]: r for r in recipes}
        self.assertNotIn("BLUEPRINT_GEAR_StoryKnife", by_id)
        torch = by_id["BLUEPRINT_GEAR_Torch_B"]
        self.assertEqual(torch["kind"], "craft")
        self.assertEqual(torch["inputs"], [{"item": "GEAR_Stick", "count": 3}, {"item": "GEAR_LampFuel", "liters": 0.1}])
        self.assertEqual(torch["tools"], ["GEAR_Hatchet"])
        self.assertEqual(torch["station"], "fire")
        self.assertEqual(torch["requires"], {"litFire": True})
        bench = by_id["BLUEPRINT_DECO_Bench"]
        self.assertEqual(bench["kind"], "furnish")
        self.assertEqual(bench["output"], {"decoration": "OBJ_Bench_Prefab", "count": 1})
        self.assertEqual(bench["station"], "furniture_workbench")
        self.assertEqual(decorations, [{"id": "OBJ_Bench_Prefab", "name": "Bench", "category": "furniture", "weightKg": 2,
                                        "image": "images/decorations/OBJ_Bench_Prefab.webp"}])
        cook = by_id["cook:GEAR_RawMeatDeer"]
        self.assertEqual(cook["output"], {"item": "GEAR_CookedMeatDeer", "count": 1})
        self.assertEqual((cook["minutes"], cook["readyMinutes"], cook["station"]), (56.25, 34, "fire"))

    def test_a_cooking_pots_recipe_makes_its_dish_uncooked(self):
        self.texts = texts(Stew="Venison Stew", StewDescription="Uncooked", Pot="Cooking Pot", PotDescription="Holds a stew",
                           Broth="Broth", BrothDescription="Warm")
        self.raw["gear"]["GEAR_UncookedStewVenison"] = gear("GEAR_UncookedStewVenison", "Food", "Stew", {}, kind=1)
        # The broth a stew needs is a drink, holding its own liquid.
        self.raw["gear"]["GEAR_Broth"] = gear("GEAR_Broth", "Food", "Broth", {
            "TLD.Gear.DrinkItem": {"m_Enabled": 1, "m_LiquidType": "LIQUID_Broth"}}, kind=1)
        self.raw["gear"]["GEAR_CookingPot"] = gear("GEAR_CookingPot", "Tools", "Pot", {})
        self.raw["dataItems"]["GearItemData_CookingPot"] = "GEAR_CookingPot"
        # Its meat by weight, its stick by count.
        dish = {"m_XPModesToDisable": [], "m_RequiredGear": [{"m_Item": "GEAR_RawMeatDeer", "m_Count": 0, "m_Weight": 500_000_000, "m_Units": 1},
                                                             {"m_Item": "GEAR_Stick", "m_Count": 1, "m_Weight": 0, "m_Units": 0}],
                "m_RequiredPowder": [],
                "m_RequiredLiquid": [{"m_Liquid": "LIQUID_Broth", "m_Volume": 200_000_000}], "m_RequiredTool": None,
                "m_OptionalTools": [], "m_CraftedResultGear": "GEAR_UncookedStewVenison", "m_CraftedResultCount": 1,
                "m_DurationMinutes": 20, "m_RequiresLight": 0, "m_RequiresLitFire": 1, "m_Locked": 0, "m_IgnoreLockInSurvival": 1,
                "m_AppearsInStoryOnly": 0, "m_AppliedSkill": 3, "m_ImprovedSkill": 3, "m_RequiredCraftingLocation": 0}
        self.raw["blueprints"]["RECIPE_StewVenison"] = {
            "m_Enabled": 1, "m_RecipeName": "Stew", "m_UnlockRule": 1, "m_RequiredSkillLevel": 4,
            "m_AllowedCookingPots": ["GearItemData_CookingPot", None], "m_DishBlueprint": "BLUEPRINT_DISH_StewVenison_A", "dish": dish}
        guide = tld_guide.Guide(self.raw, self.texts, ENUMS, [])
        guide.build_items()
        by_id = {r["id"]: r for r in guide.build_recipes()[0]}
        self.assertEqual(by_id["RECIPE_StewVenison"], {
            "id": "RECIPE_StewVenison", "kind": "cook", "minutes": 20, "tools": ["GEAR_CookingPot"],
            "inputs": [{"item": "GEAR_RawMeatDeer", "kg": 0.5}, {"item": "GEAR_Stick", "count": 1}, {"item": "GEAR_Broth", "liters": 0.2}],
            "output": {"item": "GEAR_UncookedStewVenison", "count": 1}, "improvesSkill": "Cooking",
            "requires": {"litFire": True, "unlock": True, "skill": "Cooking", "skillLevel": 4}})
        # Its dish's blueprint isn't a recipe of its own.
        self.assertNotIn("BLUEPRINT_DISH_StewVenison_A", by_id)

    def test_food_stats(self):
        stats = {s["id"]: s["value"] for s in self.items["GEAR_RawMeatDeer"]["stats"]}
        self.assertEqual(stats["calories"], 900)
        self.assertEqual(stats["foodPoisoning"], 75)
        self.assertNotIn("hydration", stats)


class Pictures(unittest.TestCase):
    def test_entries_with_the_same_picture_share_it(self):
        guide = {"items": [{"id": "GEAR_BookA", "image": "images/items/GEAR_BookA.webp"},
                           {"id": "GEAR_BookB", "image": "images/items/GEAR_BookB.webp", "variantOf": "GEAR_BookA"}],
                 "skills": [{"id": "Archery", "icon": "images/skills/Archery.webp"}]}
        tld_guide.share_images(guide, {"images/items/GEAR_BookB.webp": "images/items/GEAR_BookA.webp"})
        self.assertEqual([e["image"] for e in guide["items"]], ["images/items/GEAR_BookA.webp"] * 2)
        self.assertEqual(guide["skills"][0]["icon"], "images/skills/Archery.webp")

    def test_a_variant_without_a_picture_shows_its_cards(self):
        guide = {"items": [{"id": "GEAR_Arrow", "image": "images/items/GEAR_Arrow.webp"},
                           {"id": "GEAR_Arrow_2", "image": "images/items/GEAR_Arrow_2.webp", "variantOf": "GEAR_Arrow"},
                           {"id": "GEAR_Lever", "image": "images/items/GEAR_Lever.webp"}]}
        borrowed = tld_guide.drop_missing_images(guide, {"images/items/GEAR_Arrow_2.webp", "images/items/GEAR_Lever.webp"})
        self.assertEqual(borrowed, {"images/items/GEAR_Arrow_2.webp": "GEAR_Arrow"})
        self.assertEqual(guide["items"][1]["image"], "images/items/GEAR_Arrow.webp")
        self.assertNotIn("image", guide["items"][2])


if __name__ == "__main__":
    unittest.main()
