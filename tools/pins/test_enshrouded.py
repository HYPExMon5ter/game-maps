"""Tests for the Enshrouded pin builder: python -I -m unittest discover -s tools/pins"""
import array
import unittest

import enshrouded

FIXED = 2**32
TYPES = [
    {"id": 1, "icons": {"icon": "mapmarker_village"}},
    {"id": 2, "icons": {"icon": "mapmarker_tower"}},
    {"id": 3, "icons": {"icon": "mapmarker_tower_locked"}},
    {"id": 4, "icons": {"icon": "icon_goal"}},
]


def world(markers=None, placements=None, names=None, pickups=None, areas=None):
    return {
        "markerTypes": TYPES,
        "markerTemplates": markers or {},
        "placements": placements or {},
        "templateNames": names or {},
        "pickups": pickups or {},
        "bounds": {"playableAreas": areas or []},
    }


def marker(marker_type, label=None, **extra):
    return {"markerType": marker_type, "label": label, **extra}


class Markers(unittest.TestCase):
    def test_a_marker_is_a_pin_of_its_icons_category_named_by_its_label(self):
        w = world({"t": marker(1, "<location>Longkeep</location>")}, {"t": [[3641.4, 847.1, 1407.3]]})
        [p] = enshrouded.build(w)
        self.assertEqual((p["category"], p["name"]), ("location", "Longkeep"))
        self.assertEqual(p["position"], {"x": 3641.4, "y": 847.1, "z": 1407.3})

    def test_a_markers_height_is_left_to_the_ground_but_a_platforms_is_kept(self):
        w = world({"t": marker(1, "Longkeep"), "top": marker(2, "Revelwood")}, {"t": [[1, 2, 3]], "top": [[3806.5, 975.3, 3644.5]]})
        pins = {p["category"]: p for p in enshrouded.build(w)}
        self.assertTrue(pins["location"].get("snapToGround"))
        self.assertNotIn("snapToGround", pins["spire"])

    def test_markers_the_game_map_does_not_show_are_left_out(self):
        w = world({"t": marker(4, "Goal"), "u": marker(99, "Hidden")}, {"t": [[1, 1, 1]], "u": [[2, 2, 2]]})
        self.assertEqual(enshrouded.build(w), [])

    def test_a_climbed_spire_replaces_the_marker_shown_before(self):
        w = world(
            {"locked": marker(3, None), "top": marker(2, "Revelwood")},
            {"locked": [[3830.0, 855.0, 3646.0]], "top": [[3806.5, 975.3, 3644.5]]},
        )
        [p] = enshrouded.build(w)
        self.assertEqual((p["category"], p["name"]), ("spire", "Revelwood"))
        self.assertEqual(p["position"]["y"], 975.3)

    def test_a_spire_without_its_fast_travel_point_still_shows(self):
        w = world({"locked": marker(3, None)}, {"locked": [[100.0, 800.0, 100.0]]})
        [p] = enshrouded.build(w)
        self.assertEqual((p["category"], p["name"]), ("spire", "Ancient Spire"))

    def test_the_hollow_halls_area_is_left_out(self):
        area = {"flags": ["BigDungeon"], "areaMin": {"x": 0, "y": 0, "z": 0}, "areaMax": {"x": 100 * FIXED, "y": 100 * FIXED, "z": 100 * FIXED}}
        w = world({"t": marker(1, "Inside")}, {"t": [[50, 50, 50], [500, 50, 500]]}, areas=[area])
        self.assertEqual([p["position"]["x"] for p in enshrouded.build(w)], [500])

    def test_ids_are_stable(self):
        w = world({"t": marker(1, "A")}, {"t": [[1, 2, 3]]})
        self.assertEqual(enshrouded.build(w)[0]["id"], enshrouded.build(w)[0]["id"])


class Placed(unittest.TestCase):
    def test_collectibles_take_their_items_name(self):
        w = world(placements={"g": [[1, 2, 3]]}, names={"g": "LootPickup_Collections_Fossils_01_Ammonite_01"}, pickups={"g": "Big Ammonite"})
        [p] = enshrouded.build(w)
        self.assertEqual((p["category"], p["name"]), ("collectible", "Big Ammonite"))

    def test_pickup_art_matches_only_collectible_templates_without_changing_ids(self):
        w = world(placements={"g": [[1, 2, 3]], "c": [[3, 4, 5]]}, pickups={"g": "Big Ammonite"},
                  names={"g": "LootPickup_Collections_Fossils_01_Ammonite_01", "c": "LootChest_Random_gold"})
        before = enshrouded.build(w)
        w["pickupIcons"] = {"g": "item-Big_Ammonite", "c": "item-other"}
        pins = enshrouded.build(w)
        self.assertEqual([p["icon"] for p in pins if "icon" in p], ["game:item-Big_Ammonite"])
        self.assertEqual([p["id"] for p in before], [p["id"] for p in pins])
        w["pickupIcons"]["g"] = "item-../bogus"
        self.assertEqual(enshrouded.build(w), before)

    def test_chests_by_kind(self):
        w = world(placements={"g": [[1, 2, 3]], "s": [[4, 5, 6]], "w": [[7, 8, 9]]}, names={"g": "LootChest_Random_gold_fog", "s": "LootChest_Random_silver", "w": "LootChest_Random_wood"})
        self.assertEqual(sorted(p["category"] for p in enshrouded.build(w)), ["gold-chest", "silver-chest"])

    def test_a_chest_under_the_ground_is_underground(self):
        side = 4
        heights = array.array("H", [int(800 * 16)] * side * side)
        ground = enshrouded.Ground(heights.tobytes())
        w = world(placements={"a": [[100, 795, 100]], "b": [[200, 700, 200]]}, names={"a": "LootChest_Random_gold", "b": "LootChest_Random_gold"})
        layers = {p["position"]["y"]: p.get("layer") for p in enshrouded.build(w, ground)}
        self.assertEqual(layers, {795: None, 700: "caves"})

    def test_a_chest_at_a_cliffs_foot_is_on_the_surface(self):
        side = 8
        heights = array.array("H", [int(800 * 16)] * side * side)
        # The chest's own cell is a cliff top 40 m up (row 0 north; cells 1280 m): by that
        # cell alone the chest would be 42 m under the ground.
        heights[int((10240 - 2600) // 1280) * side + int(2600 // 1280)] = int(840 * 16)
        self.assertEqual(enshrouded.Ground(heights.tobytes()).at(2600, 2600), 840)
        ground = enshrouded.Ground(heights.tobytes())
        w = world(placements={"a": [[2600, 798, 2600]]}, names={"a": "LootChest_Random_gold"})
        [p] = enshrouded.build(w, ground)
        self.assertNotIn("layer", p, "2 m under the foot of the cliff, not 42 m under its top")


class Ground(unittest.TestCase):
    def test_row_zero_is_north(self):
        heights = array.array("H", [16 * 100, 16 * 100, 16 * 200, 16 * 200])
        g = enshrouded.Ground(heights.tobytes())
        self.assertEqual(g.at(1000, 9000), 100)
        self.assertEqual(g.at(1000, 1000), 200)


class Labels(unittest.TestCase):
    def test_markup_is_dropped(self):
        self.assertEqual(enshrouded.clean("<location><lorename>Lupa</lorename>'s Lair</location>"), "Lupa's Lair")
        self.assertIsNone(enshrouded.clean(""))


class Destinations(unittest.TestCase):
    SOURCE = 'const TYPES: [(u32, &str); 2] = [\n    (2, "Ancient Spire"),\n    (5, "Flame Altar"),\n];'

    def test_the_agent_table_reads(self):
        with open(enshrouded.AGENT_DESTINATIONS, encoding="utf8") as f:
            self.assertIn(2708501182, enshrouded.agent_destination_types(f.read()))

    def test_matching_types_pass(self):
        w = {"markerTypes": [{"id": 2, "isFastTravelDestination": True}, {"id": 5, "isFastTravelDestination": True}, {"id": 1}]}
        enshrouded.check_destinations(w, self.SOURCE)

    def test_a_changed_type_stops_the_build(self):
        w = {"markerTypes": [{"id": 2, "isFastTravelDestination": True}, {"id": 6, "isFastTravelDestination": True}]}
        with self.assertRaises(SystemExit):
            enshrouded.check_destinations(w, self.SOURCE)


if __name__ == "__main__":
    unittest.main()
