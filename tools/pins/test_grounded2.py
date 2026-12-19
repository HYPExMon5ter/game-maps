"""Tests for the Grounded 2 pin builder: python -I -m unittest discover -s tools/pins"""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import grounded2

ITEMS = {
    "TechChip_Ominent_Hedge": {"name": "Hedge Optical Disk", "type": "EItemType::PartyKeyItem", "keyItem": "KeyItem.Stuff"},
    "WorkAssignmentsNote": {"name": "Work Assignments", "type": "EItemType::PartyKeyItem", "keyItem": "KeyItem.Ominent"},
    "KeyIceCart": {"name": "Frostbitten Key", "type": "EItemType::PartyKeyItem", "keyItem": "KeyItem.Stuff"},
    "BurglBody": {"name": "Robot Body", "type": "EItemType::PartyKeyItem", "keyItem": "KeyItem.Stuff"},
    "RecipeStatueKoi": {"name": "Koi Figurine", "type": "EItemType::PartyKeyItem", "keyItem": "KeyItem.Stuff"},
    "UpgradeWeapon1": {"name": "Brittle Quartzite Shard", "type": "EItemType::General"},
    "ORCChip": {"name": "O.R.C. Receiver", "type": "EItemType::General"},
    "WarhammerSpicyUnique": {"name": "Boom Stick", "type": "EItemType::General"},
    "SlimeMold": {"name": "Slime Mold Stalk", "type": "EItemType::General"},
    "QuartzShard": {"name": "Quartzite", "type": "EItemType::General"},
    "OminentRanger": {"name": "Ranger Token", "type": "EItemType::General"},
    "Web": {"name": "Spider Web", "type": "EItemType::General"},
}


def lod(lod_class, x=0.0, y=0.0, z=0.0, **props):
    return {"kind": "lod", "name": lod_class, "position": {"x": x, "y": y, "z": z}, "active": True, "props": {"lod": lod_class, **props}}


class PlacePictures(unittest.TestCase):
    def test_shared_reward_uses_the_game_photo_and_brush_without_reclassifying_pins(self):
        data = {
            "pois": [{"name": "Point", "category": "PointOfInterest.Wonder", "reward": row, "x": x, "y": 0, "z": 0}
                     for x, row in [(100, "Lab"), (200, "Lab"), (300, "Unknown")]],
            "places": {"Lab": {"photo": "POI_Lab", "icon": "T_UI_MapMarker_Lab"}},
            "landmarks": [],
        }
        out = grounded2.Pins()
        grounded2.add_level(out, data)
        self.assertEqual([p.get("photo") for p in out.pins], ["POI_Lab", "POI_Lab", None])
        self.assertEqual(out.pins[0]["category"], "landmark")
        self.assertEqual(out.pins[0]["icon"], "game:T_UI_MapMarker_Lab")
        with TemporaryDirectory() as root:
            source, pack = Path(root), Path(root) / "pack"
            for asset in ("icons/T_UI_MapMarker_Lab.png", "previews/POI_Lab.webp"):
                (source / asset).parent.mkdir()
                (source / asset).write_bytes(b"test")
            grounded2.copy_art(grounded2.pin_pack(out.pins, data), {}, str(source), str(pack))
            self.assertEqual([p.name for p in (pack / "previews").iterdir()], ["POI_Lab.webp"])
            self.assertEqual(json.loads((pack / "icons/game/index.json").read_text()), ["T_UI_MapMarker_Lab"])
            with self.assertRaises(ValueError):
                grounded2.copy_art({"pins": [{"photo": "../escape"}]}, {}, str(source), str(pack))


class Coordinates(unittest.TestCase):
    def test_unreal_centimeters_become_agent_meters(self):
        # Unreal X forward, Y right, Z up -> agent x = Y, y = Z, z = X.
        self.assertEqual(grounded2.to_agent(100.0, 200.0, 300.0), {"x": 2.0, "y": 3.0, "z": 1.0})

    def test_a_point_of_interest_inside_the_ground_is_stood_on_and_keeps_its_id(self):
        data = {"pois": [{"name": "Snackbar Anthill", "category": "PointOfInterest.Wonder", "x": 100, "y": 200, "z": -2700}], "landmarks": []}
        out = grounded2.Pins()
        grounded2.add_level(out, data)
        placed = {"x": 2.0, "y": -27.0, "z": 1.0}
        self.assertEqual(out.pins[0]["position"], {**placed, "y": grounded2.STANDING_HEIGHTS["Snackbar Anthill"]})
        self.assertEqual(out.pins[0]["id"], grounded2.pin_id("landmark", "Snackbar Anthill", placed))


class Categories(unittest.TestCase):
    def test_items(self):
        cases = {
            "TechChip_Ominent_Hedge": "disk",
            "WorkAssignmentsNote": "note",
            "KeyIceCart": "key",
            "BurglBody": "key",
            "RecipeStatueKoi": "recipe",
            "UpgradeWeapon1": "upgrade",
            "ORCChip": "orc",
            "WarhammerSpicyUnique": "unique",
            "OminentRanger": "unique",
            "Taming_EggAnt": "egg",
            "SlimeMold": None,
        }
        for row, want in cases.items():
            with self.subTest(row=row):
                self.assertEqual(grounded2.item_category(row, ITEMS.get(row)), want)

    def test_eggs_without_names_are_named_by_their_row(self):
        self.assertEqual(grounded2.egg_name("Taming_EggBlackAnt"), "Black Ant Egg")


class Export(unittest.TestCase):
    def build(self, entries, characters=None):
        pins = grounded2.Pins()
        grounded2.add_export(pins, {"items": ITEMS, "characters": characters or {}}, entries)
        return pins.pins

    def test_resource_nodes_are_named_by_what_they_drop(self):
        pins = self.build([lod("HarvestNodeLODActor", drops="QuartzShard,SlimeMold", resource_finder="1")])
        self.assertEqual([(p["category"], p["name"]) for p in pins], [("resource", "Quartzite")])
        self.assertEqual(pins[0]["description"], "Drops Quartzite, Slime Mold Stalk")

    def test_kinds_known_by_their_lite_data(self):
        pins = self.build([
            lod("HarvestNodeLODActor", lite="LD_Milk_Nugget_Personal"),
            lod("HarvestNodeLODActor", x=5, lite="LD_World_BASE_Buried_Item"),
            lod("LootBagLODActor", x=10, lite="LD_BASE_OminentDeadBody"),
            lod("ScienceCollectableLODActor", x=15),
            lod("HarvestNodeLODActor", x=20, lite="LD_Bombable_Rock"),
        ])
        self.assertEqual(sorted(p["category"] for p in pins), ["body", "dig", "milk", "science"])

    def test_only_one_of_a_kind_creatures_are_bosses(self):
        characters = {"1": "Papa Toe Biter", "2": "Aphid", "3": "O.R.C. Wasp"}
        pins = self.build([
            lod("CreatureLODActor", name_id="1"),
            lod("CreatureLODActor", x=5, name_id="2"),
            lod("CreatureLODActor", x=50, name_id="2"),
            lod("CreatureLODActor", x=90, name_id="3"),
        ], characters)
        self.assertEqual([(p["category"], p["name"]) for p in pins], [("boss", "Papa Toe Biter")])

    def test_milk_molars_are_of_the_kind_that_spawns_there(self):
        data = {
            "items": ITEMS, "characters": {},
            # Unreal centimeters: X forward, Y right, Z up.
            "molars": {"Personal": [[0, 0, 0]], "Party": [[0, 1000, 0]], "Buggies": [[0, 2000, 0]]},
            "molarIcons": {"Party": "T_UI_MapMarker_MilkMolar_Gold"},
        }
        pins = grounded2.Pins()
        grounded2.add_export(pins, data, [
            # The export may tell the kinds apart, or know them all as the first one.
            lod("HarvestNodeLODActor", x=0.2, lite="LD_Milk_Nugget_Personal"),
            lod("HarvestNodeLODActor", x=10.5, y=-2.0, lite="LD_Milk_Nugget_Personal"),
            lod("HarvestNodeLODActor", x=20.0, lite="LD_Milk_Nugget_Buggies"),
            lod("HarvestNodeLODActor", x=900.0, lite="LD_Milk_Nugget_Personal"),
        ])
        self.assertEqual([p["name"] for p in pins.pins], ["Milk Molar", "Mega Milk Molar", "Moldy Milk Molar", "Milk Molar"])
        self.assertEqual(pins.pins[1]["icon"], "game:T_UI_MapMarker_MilkMolar_Gold")
        # What players marked as found goes by the id it had under its first name.
        self.assertEqual(pins.pins[1]["id"], grounded2.pin_id("milk", "Milk Nugget", pins.pins[1]["position"]))

    def test_bosses_and_creatures_show_their_bestiary_card(self):
        data = {"items": ITEMS, "characters": {"1": "Papa Toe Biter"}, "creatureIcons": {"1": "card-Papa", "7": "card-Aphid"}}
        pins = grounded2.Pins()
        grounded2.add_export(pins, data, [lod("CreatureLODActor", name_id="1")])
        self.assertEqual(pins.pins[0]["icon"], "game:card-Papa")
        with TemporaryDirectory() as root:
            source, out = Path(root) / "source", Path(root) / "out"
            (source / "icons").mkdir(parents=True)
            for card in ("card-Papa", "card-Aphid"):
                (source / "icons" / f"{card}.png").write_bytes(b"png")
            grounded2.copy_art({"pins": []}, data["creatureIcons"], str(source), str(out))
            self.assertEqual(json.loads((out / "icons" / "creatures.json").read_text()), {"1": "game:card-Papa", "7": "game:card-Aphid"})
            self.assertTrue((out / "icons" / "game" / "card-Aphid.png").is_file())

    def test_the_frame_of_the_games_markers_is_packed(self):
        with TemporaryDirectory() as temp:
            source, out = Path(temp, "source"), Path(temp, "out")
            (source / "icons").mkdir(parents=True)
            (source / "icons" / "T_UI_LoserWeeper.png").write_bytes(b"art")
            out.mkdir()
            pack = grounded2.pin_pack([], {"markerArt": {"flags": {}, "palette": [], "frame": "T_UI_LoserWeeper"}})
            grounded2.copy_art(pack, {}, str(source), str(out))
            self.assertTrue((out / "icons" / "game" / "T_UI_LoserWeeper.png").is_file())

    def test_players_show_their_characters_portrait(self):
        art = {"flags": {"PlayerWaypoint": ["T_UI_PlayerIcon_Max", "T_UI_PlayerIcon_Willow", None]}, "colors": []}
        self.assertEqual(grounded2.pin_pack([], {"markerArt": art})["playerIcons"], {"Max": "game:T_UI_PlayerIcon_Max", "Willow": "game:T_UI_PlayerIcon_Willow"})

    def test_the_same_object_from_two_exports_is_one_pin(self):
        pins = self.build([lod("ScienceCollectableLODActor", x=1.0), lod("ScienceCollectableLODActor", x=1.1)])
        self.assertEqual(len(pins), 1)

    def test_two_of_a_kind_within_a_meter_have_ids_of_their_own(self):
        pins = grounded2.Pins()
        pins.add("upgrade", "Brittle Marble Shard", {"x": 1.0, "y": 0.0, "z": 0.0})
        pins.add("upgrade", "Brittle Marble Shard", {"x": 1.4, "y": 0.2, "z": 0.0})
        pins.add("upgrade", "Brittle Marble Shard", {"x": 0.6, "y": 0.0, "z": 0.4})
        first = grounded2.pin_id("upgrade", "Brittle Marble Shard", {"x": 1.0, "y": 0.0, "z": 0.0})
        # The first keeps the id it always had, so what players marked on it stands.
        self.assertEqual([p["id"] for p in pins.pins], [first, f"{first}#2", f"{first}#3"])


class Placements(unittest.TestCase):
    def test_foliage_and_ground_loot_keep_separate_ids_and_game_item_rows(self):
        data = {"items": ITEMS, "resources": {"UpgradeWeapon1": [[200, 100, 300]]},
                "icons": {"UpgradeWeapon1": "ICO_Quartzite"}, "characters": {}}
        pins = grounded2.Pins()
        grounded2.add_export(pins, data, [lod("ItemLODActor", x=1, y=3, z=2, item="UpgradeWeapon1")])
        original = pins.pins[0]["id"]
        grounded2.add_placements(pins, data)
        self.assertEqual([p["category"] for p in pins.pins], ["upgrade", "resource"])
        self.assertEqual(pins.pins[0]["id"], original)
        node = pins.pins[1]
        self.assertEqual(node["position"], {"x": 1, "y": 3, "z": 2})
        self.assertEqual(node["resourceRow"], "UpgradeWeapon1")
        self.assertEqual(node["icon"], "game:item-ICO_Quartzite")

    def test_survey_node_also_reported_by_the_live_export_is_not_duplicated(self):
        data = {"items": ITEMS, "resources": {"Web": [[0, 0, 0]]}, "characters": {}}
        pins = grounded2.Pins()
        grounded2.add_export(pins, data, [lod("HarvestNodeLODActor", drops="Unknown,Web,SlimeMold")])
        grounded2.add_placements(pins, data)
        self.assertEqual(len(pins.pins), 1)
        self.assertEqual(pins.pins[0]["resourceRow"], "Web")
        self.assertEqual(pins.pins[0]["description"], "Drops Spider Web, Slime Mold Stalk")


class Containers(unittest.TestCase):
    def build(self, *containers, bodies=(), **data):
        pins = grounded2.Pins()
        data = {"items": ITEMS, "characters": {}, "containers": [
            {"template": template, "loot": loot, "x": 0, "y": x * 100, "z": 0} for template, x, loot in containers], **data}
        grounded2.add_export(pins, data, [lod("LootBagLODActor", x=x, lite="LD_BASE_OminentDeadBody") for x in bodies])
        grounded2.add_containers(pins, data)
        return pins.pins

    def test_finds_in_a_chest_get_pins_that_say_what_else_is_there(self):
        chest, gear = self.build(("Ominent_Chest_V_Burrow", 1, {"WarhammerSpicyUnique": 1, "UpgradeWeapon1": 2, "Web": 1}))
        self.assertEqual((chest["category"], chest["name"]), ("cache", "Ominent Chest"))
        self.assertEqual(chest["description"], "Contains: Boom Stick, Brittle Quartzite Shard ×2, Spider Web")
        self.assertEqual((gear["category"], gear["name"]), ("unique", "Boom Stick"))
        self.assertEqual(gear["description"], "Masked Stranger gear\nInside an Ominent chest\nAlso there: Brittle Quartzite Shard ×2, Spider Web")

    def test_a_body_keeps_the_pin_it_has_and_its_finds_are_at_that_pin(self):
        body, key = self.build(("DeadBody_IceCart", 10, {"KeyIceCart": 1, "Web": 2}), bodies=[11])
        self.assertEqual(body["id"], grounded2.pin_id("body", "Ominent Scientist", {"x": 11, "y": 0, "z": 0}))
        self.assertEqual(body["description"], "Contains: Frostbitten Key, Spider Web ×2")
        self.assertEqual(key["position"], body["position"])
        self.assertEqual(key["description"], "On a dead Ominent scientist\nAlso there: Spider Web ×2")

    def test_a_body_the_export_lacks_is_an_error_rather_than_a_missing_find(self):
        with self.assertRaises(ValueError):
            self.build(("DeadBody_IceCart", 10, {"KeyIceCart": 1}), bodies=[90])

    def test_a_buried_disk_shows_the_symbol_of_the_games_map(self):
        chest, disk = self.build(("World_Buried_OminentChest_Floppy", 1, {"TechChip_Ominent_Hedge": 1}),
                                 itemSymbols={"TechChip_Ominent_Hedge": "T_UI_BChip_D"}, icons={"TechChip_Ominent_Hedge": "ICO_Disk"})
        self.assertEqual((chest["category"], chest["name"]), ("dig", "Buried Chest"))
        self.assertEqual((disk["icon"], disk["description"]), ("game:T_UI_BChip_D", "Inside a buried chest"))

    def test_chance_loot_is_what_a_container_may_hold(self):
        chest = self.build(("Ominent_Chest_V_Burrow", 1, {"Web": 1}))[0]
        self.assertEqual(chest["description"], "Contains: Spider Web")
        pins = grounded2.Pins()
        grounded2.add_containers(pins, {"items": ITEMS, "containers": [{"template": "Ominent_Chest_V", "loot": {}, "chance": {"UpgradeWeapon1": 3}, "x": 0, "y": 0, "z": 0}]})
        self.assertEqual(pins.pins[0]["description"], "May hold: Brittle Quartzite Shard ×3")

    def test_a_chest_takes_the_place_of_the_loot_bag_the_export_has_there(self):
        pins = grounded2.Pins()
        data = {"items": ITEMS, "characters": {}, "containers": [{"template": "Ominent_Chest_V_Burrow", "loot": {"Web": 1}, "x": 0, "y": 100, "z": 0}]}
        grounded2.add_export(pins, data, [lod("LootBagLODActor", x=1, lite="LD_LootBag"), lod("LootBagLODActor", x=40, lite="LD_LootBag")])
        grounded2.add_containers(pins, data)
        self.assertEqual(sorted((p["name"], p["position"]["x"]) for p in pins.pins), [("Loot Bag", 40), ("Ominent Chest", 1)])

    def test_a_buried_thing_may_hold_what_its_spawn_point_gives(self):
        pins = grounded2.Pins()
        data = {"items": ITEMS, "characters": {}, "buried": {
            "Buried_Random": {"loot": {"Web": 5}, "chance": {"SlimeMold": 4}, "points": [[0, 200, 0]]},
            "Buried_Chest": {"loot": {}, "chance": {"UpgradeWeapon1": 3}, "points": [[0, 500, 0]]},
        }}
        grounded2.add_export(pins, data, [lod("HarvestNodeLODActor", x=x, lite="LD_World_BASE_Buried_Item") for x in (2, 5.5, 30)])
        grounded2.add_buried(pins, data)
        self.assertEqual([p.get("description") for p in sorted(pins.pins, key=lambda p: p["position"]["x"])],
                         ["Contains: Spider Web ×5\nMay hold: Slime Mold Stalk ×4", "May hold: Brittle Quartzite Shard ×3", None])

    def test_the_items_pins_list_have_their_inventory_icons_by_name(self):
        pins = [{"description": "Contains: Spider Web ×2, Mystery\nMay hold: Quartzite ×3"}, {"description": "Drops Spider Web"}]
        data = {"items": ITEMS, "icons": {"Web": "ICO_Web", "QuartzShard": "ICO_Quartz", "SlimeMold": "ICO_Slime"}}
        self.assertEqual(grounded2.listed_icons(pins, data), {"Quartzite": "ICO_Quartz", "Spider Web": "ICO_Web"})

    def test_gum_is_no_pin_of_its_own_and_other_spawns_are_left_to_the_export(self):
        pins = self.build(("Gum_Node_Weapon", 1, {"WarhammerSpicyUnique": 1}), ("Spiderweb_Sticky_Base", 5, {"Web": 1}),
                          ("World_Key", 9, {"KeyIceCart": 1}))
        self.assertEqual([p["name"] for p in pins], ["Boom Stick"])


class Level(unittest.TestCase):
    def test_points_of_interest_and_landmarks(self):
        pins = grounded2.Pins()
        grounded2.add_level(pins, {
            "pois": [
                {"name": "Calculator", "category": "PointOfInterest.Wonder", "x": 0, "y": 0, "z": 0},
                {"name": "Ranger Outpost: Fire Pit", "category": "PointOfInterest.FieldStation", "x": 100, "y": 0, "z": 0},
                {"name": None, "category": "PointOfInterest.Wonder", "x": 200, "y": 0, "z": 0},
            ],
            "landmarks": [{"cls": "BP_Teleporter_C", "x": 300, "y": 0, "z": 0}, {"cls": "BP_PlayerFallBackRespawn_C", "x": 400, "y": 0, "z": 0}],
        })
        self.assertEqual(sorted((p["category"], p["name"]) for p in pins.pins), [("landmark", "Calculator"), ("outpost", "Ranger Outpost: Fire Pit"), ("teleporter", "Teleporter")])


if __name__ == "__main__":
    unittest.main()
