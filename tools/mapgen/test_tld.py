"""The Long Dark's atlas: its transform, the layout, scene names and regions, floor plan cuts."""
import itertools
import json
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tld  # noqa: E402
import tld_atlas as atlas  # noqa: E402
import tld_floorplan as floorplan  # noqa: E402

ATLAS_JSON = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "games", "the-long-dark", "atlas.json")


class Transform(unittest.TestCase):
    def test_rotation_is_counter_clockwise_seen_from_above(self):
        east, north = atlas.rotate(1.0, 0.0, 90.0)
        self.assertAlmostEqual(east, 0.0)
        self.assertAlmostEqual(north, 1.0)
        east, north = atlas.rotate(1.0, 0.0, -90.0)
        self.assertAlmostEqual(north, -1.0)

    def test_a_scene_is_turned_then_moved(self):
        scene = {"offset": [1000, -500], "rotation": -90}
        east, north = atlas.to_atlas(scene, 10.0, 20.0)
        self.assertAlmostEqual(east, 1020.0)
        self.assertAlmostEqual(north, -510.0)
        self.assertEqual(atlas.to_atlas({"offset": [3, 4]}, 1.0, 2.0), (4.0, 6.0))

    def test_a_regions_art_is_centred_where_its_centre_goes(self):
        region = atlas.Region("R", (100.0, 50.0), (2000.0, 1000.0), 180.0, (0.0, 0.0))
        rect = atlas.region_rect(region, (500.0, 500.0))
        self.assertAlmostEqual((rect.min_east + rect.max_east) / 2, 400.0)
        self.assertAlmostEqual((rect.min_north + rect.max_north) / 2, 450.0)
        self.assertAlmostEqual(rect.width, 2000.0)
        self.assertAlmostEqual(rect.height, 1000.0)


def sample_layout():
    regions = [
        atlas.Region("A", (0.0, 0.0), (2000.0, 2000.0), 0.0, (0.0, 0.0)),
        atlas.Region("B", (300.0, -200.0), (1500.0, 1500.0), -90.0, (500.0, 0.0)),  # starts on top of A
        atlas.Region("C", (0.0, 0.0), (1000.0, 500.0), 15.0, (0.0, 2500.0)),
    ]
    interiors = [atlas.Interior(f"I{i}", "A" if i % 2 else "B", atlas.Rect(-5.0 - i, -3.0, 10.0 + 3 * i, 8.0 + i)) for i in range(12)]
    return regions, interiors


class Layout(unittest.TestCase):
    def test_nothing_overlaps_and_regions_keep_their_gap(self):
        regions, interiors = sample_layout()
        slots = atlas.layout(regions, interiors)
        rects = {r.scene: atlas.region_rect(r, slots[r.scene]["offset"]) for r in regions}
        rects.update({i.scene: atlas.scene_rect(slots[i.scene], i.bounds) for i in interiors})
        for (a, ra), (b, rb) in itertools.combinations(rects.items(), 2):
            self.assertFalse(ra.overlaps(rb), f"{a} and {b} overlap")
        for a, b in itertools.combinations(regions, 2):
            self.assertFalse(rects[a.scene].overlaps(rects[b.scene], atlas.REGION_GAP - 1), f"{a.scene} and {b.scene} are too close")

    def test_interiors_sit_below_their_region_and_keep_their_own_orientation(self):
        regions, interiors = sample_layout()
        slots = atlas.layout(regions, interiors)
        for item in interiors:
            region = next(r for r in regions if r.scene == item.region)
            art = atlas.region_rect(region, slots[region.scene]["offset"])
            here = atlas.scene_rect(slots[item.scene], item.bounds)
            self.assertEqual(slots[item.scene]["rotation"], 0.0)
            self.assertLess(here.max_north, art.min_north)
            self.assertGreaterEqual(here.min_east, art.min_east)

    def test_the_same_input_lays_out_the_same(self):
        self.assertEqual(atlas.layout(*sample_layout()), atlas.layout(*sample_layout()))
        self.assertEqual(atlas.layout(*sample_layout())["A"]["rotation"], 0.0)
        self.assertEqual(atlas.layout(*sample_layout())["B"]["rotation"], -90.0)


def world(scenes: dict, regions: tuple[str, ...]) -> dict:
    """A world export with these scenes: name -> (display name key, doors to)."""
    return {
        "scenes": {name: {"nameLoc": loc, "outdoors": name in regions, "entries": [
            {"kind": "door", "name": "Door", "position": [0, 0, 0], "props": {"target": t, "arrival": ""}} for t in doors]}
            for name, (loc, doors) in scenes.items()},
        "regions": {r: {} for r in regions},
        "strings": {"LAKE": "Mystery Lake", "MARSH": "Forlorn Muskeg", "CAVE": "Cave", "CABIN": "Cabin", "BASEMENT": "Basement",
                    "OFFICE": "Camp Office"},
    }


SAMPLE = world({
    "LakeRegion": ("LAKE", ["CampOffice", "LakeCabinA", "LakeCabinA", "LakeCaveA", "MarshCaveB", "LakeCabinB"]),
    "MarshRegion": ("MARSH", ["MarshCaveB", "MarshCaveB", "MarshCaveC", "LakeCabinB", "LakeCabinB"]),
    "CampOffice": ("OFFICE", ["LakeRegion", "OfficeBasement"]),
    "OfficeBasement": ("BASEMENT", ["CampOffice"]),
    "LakeCabinA": ("CABIN", ["LakeRegion"]),
    "LakeCabinB": ("CABIN", ["LakeRegion"]),
    "LakeCaveA": ("CAVE", ["LakeRegion"]),
    "MarshCaveB": ("CAVE", ["MarshRegion"]),
    "MarshCaveC": ("CAVE", ["MarshRegion"]),
}, ("LakeRegion", "MarshRegion"))


class Scenes(unittest.TestCase):
    def test_an_interior_is_in_the_region_with_most_doors_into_it(self):
        regions = tld.interior_regions(SAMPLE)
        self.assertEqual(regions["CampOffice"], "LakeRegion")
        self.assertEqual(regions["MarshCaveB"], "MarshRegion")
        self.assertEqual(regions["LakeCabinB"], "MarshRegion")
        # Only the office leads into its basement.
        self.assertEqual(regions["OfficeBasement"], "LakeRegion")

    def test_names_are_unique_and_the_games_where_they_can_be(self):
        names = tld.scene_names(SAMPLE, tld.interior_regions(SAMPLE))
        self.assertEqual(len(set(names.values())), len(names))
        self.assertEqual(names["LakeRegion"], "Mystery Lake")
        self.assertEqual(names["CampOffice"], "Camp Office")
        self.assertEqual(names["OfficeBasement"], "Basement")
        self.assertEqual(names["LakeCaveA"], "Cave (Mystery Lake)")
        self.assertEqual(names["MarshCaveB"], "Cave (Mystery Lake – Forlorn Muskeg)")
        self.assertEqual(names["MarshCaveC"], "Cave (Forlorn Muskeg)")
        self.assertEqual(names["LakeCabinA"], "Cabin (Mystery Lake)")
        self.assertEqual(names["LakeCabinB"], "Cabin (Mystery Lake – Forlorn Muskeg)")

    def test_names_fall_back_to_the_scenes_letter_then_its_words(self):
        sample = world({
            "LakeRegion": ("LAKE", ["LakeCaveA", "LakeCaveB", "AshCaveB"]),
            "LakeCaveA": ("CAVE", []), "LakeCaveB": ("CAVE", []), "AshCaveB": ("CAVE", []),
        }, ("LakeRegion",))
        names = tld.scene_names(sample, tld.interior_regions(sample))
        self.assertEqual(names["LakeCaveA"], "Cave A")
        self.assertEqual(names["LakeCaveB"], "Lake Cave B")
        self.assertEqual(names["AshCaveB"], "Ash Cave B")

    def test_gear_pictures_are_named_by_item(self):
        self.assertEqual(tld.gear_item("GEAR_Hatchet (3)"), "Hatchet")
        self.assertEqual(tld.gear_item("GEAR_FlareA_2"), "FlareA")
        self.assertEqual(tld.gear_icon("GEAR_Hatchet"), "item-Hatchet")
        self.assertTrue(tld.gear_icon_path("GEAR_Knife").endswith("/ico_GearItem__Knife.png"))


class Plans(unittest.TestCase):
    def test_a_building_is_cut_a_storey_above_its_floor(self):
        cut = floorplan.cut_heights(floorplan.BUILDING, 1.0, np.zeros((1, 3), np.float32), (0.0, 0.0), (2, 3))
        np.testing.assert_allclose(cut, np.full((2, 3), 1.0 + floorplan.STOREY))

    def test_a_cave_is_cut_above_where_a_player_stands_nearby(self):
        standing = np.array([[0.5, 0.0, 0.5], [9.5, 20.0, 0.5]], np.float32)
        cut = floorplan.cut_heights(floorplan.CAVE, 0.0, standing, (0.0, 0.0), (1, 10))
        self.assertAlmostEqual(float(cut[0, 0]), 20.0 + floorplan.CAVE_HEADROOM)  # the higher of the two nearest
        standing = np.array([[0.5, 0.0, 0.5], [9.5, 20.0, 0.5], [1.5, 0.0, 0.5], [2.5, 0.0, 0.5]], np.float32)
        cut = floorplan.cut_heights(floorplan.CAVE, 0.0, standing, (0.0, 0.0), (1, 10))
        self.assertAlmostEqual(float(cut[0, 0]), floorplan.CAVE_HEADROOM)
        self.assertAlmostEqual(float(cut[0, 9]), 20.0 + floorplan.CAVE_HEADROOM)

    def test_triangles_facing_down_are_told_apart(self):
        pos = np.array([[0, 0, 0], [0, 0, 1], [1, 0, 0]], np.float32)
        tri = np.array([[0, 1, 2]], np.uint32)
        up = floorplan.normals(pos, tri, False)[0, 1]
        self.assertGreater(up, 0.9)
        self.assertLess(floorplan.normals(pos, tri, True)[0, 1], -0.9)


class Pack(unittest.TestCase):
    """The atlas in the repository, as the agent and the app read it."""

    def setUp(self):
        with open(ATLAS_JSON, encoding="utf-8") as f:
            self.scenes = json.load(f)["scenes"]

    def test_every_scene_has_a_unique_name_and_its_area(self):
        names = [s["name"] for s in self.scenes.values()]
        self.assertEqual(len(names), len(set(names)))
        for key, scene in self.scenes.items():
            self.assertIn(scene["kind"], ("region", "interior"))
            self.assertEqual(len(scene["bounds"]), 4, key)
            if scene["kind"] == "interior":
                self.assertEqual(self.scenes[scene["region"]]["kind"], "region", key)

    def test_no_two_areas_overlap(self):
        boxes = {k: atlas.Rect(*s["bounds"]) for k, s in self.scenes.items()}
        for (a, ra), (b, rb) in itertools.combinations(boxes.items(), 2):
            self.assertFalse(ra.overlaps(rb), f"{a} and {b} overlap")


if __name__ == "__main__":
    unittest.main()
