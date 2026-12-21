"""Tests for The Long Dark's pin builder: python -I -m unittest discover -s tools/pins"""
import copy
import math
import unittest

import tld


def entry(kind, name, x=0.0, y=0.0, z=0.0, path=None, **props):
    return {"kind": kind, "name": name, "position": [x, y, z], "path": path or name, "props": props}


def door(x, z, target, arrival):
    return entry("door", "InteriorLoadTrigger", x, 0.0, z, target=target, arrival=arrival, label="", transition="", contact=False)


def arrival(name, x, z):
    return entry("arrival", name, x, 0.0, z)


WORLD = {
    "scenes": {
        "LakeRegion": {"outdoors": True, "entries": [
            door(100, 200, "CampOffice", "CampOfficeEnterPoint"),
            arrival("CampOfficeExitPoint", 101, 198),
            door(400, 0, "TrailerA", "TrailerAEnterPoint"),
            door(600, 0, "TrailerA", "TrailerAEnterPoint"),  # an instanced interior: two doors, one inside
            arrival("TrailerAExitPoint", 598, 0),
            door(-900, 50, "MarshRegion", "MarshEntry"),
            arrival("LakeEntry", -890, 52),
            door(-500, -500, "PrepperCacheA", "PrepperCacheAEnterPoint"),  # the cache names another arrival
            entry("mapdetail", "Label", 120, 0, 210, icon=0, loc="LOC_CampOffice", sprite="icoMap_campOffice", interact=False),
            entry("mapdetail", "Label", 105, 0, 205, icon=1, loc="SCENENAME_Cabin", sprite="icoMap_cabin", interact=False),
            entry("mapdetail", "Cave", 50, 0, 50, icon=1, loc="GAMEPLAY_Cave", sprite="icoMap_cave", interact=False),
            entry("mapdetail", "Cattails", 7, 0, 7, icon=3, loc="", sprite="icoMap_cattails", interact=False),
            entry("gear", "GEAR_Hatchet", 10, 1, 10, loc="GAMEPLAY_Hatchet"),
            entry("gear", "GEAR_Hatchet (1)", 10.2, 1, 10.1, loc="GAMEPLAY_Hatchet"),  # a random variant of the same spot
            entry("gear", "GEAR_VisorNote1", 20, 1, 20, path="Notes/GEAR_VisorNote1", loc="GAMEPLAY_Note"),
            entry("collectible", "GEAR_VisorNote1", 20, 1, 20, path="Notes/GEAR_VisorNote1", type=1, text="NOTE_Text"),
            entry("spawn", "SPAWNREGION_Wolf", 300, 0, 300, animal=1, prefabs=["WILDLIFE_Wolf_grey"], radius=80.0, chance=50.0),
            entry("plant", "Harvestable", 30, 0, 30, gear="GEAR_RoseHip", loc="GAMEPLAY_RoseHip", chance=100.0),
        ]},
        "MarshRegion": {"outdoors": True, "entries": [
            door(2000, 10, "LakeRegion", "LakeEntry"),
            arrival("MarshEntry", 1995, 12),
        ]},
        "CampOffice": {"outdoors": False, "entries": [
            door(0, -5, "LakeRegion", "CampOfficeExitPoint"),
            arrival("CampOfficeEnterPoint", 0, -4),
            entry("bed", "INTERACTIVE_BedA", 3, 0, 3),
            entry("spawn", "SPAWNREGION_Wolf", 0, 0, 0, animal=1, prefabs=[], radius=10.0, chance=100.0),  # not inside
        ]},
        "TrailerA": {"outdoors": False, "entries": [
            door(1, 1, "LakeRegion", "TrailerAExitPoint"),
            arrival("TrailerAEnterPoint", 1, 2),
        ]},
        "PrepperCacheA": {"outdoors": False, "entries": [
            door(0, 0, "LakeRegion", "HatchRandomSelect_ExitPoint"),
            arrival("PrepperCacheEnterPoint", 0, 1),
        ]},
    },
    "strings": {"LOC_CampOffice": "Camp Office", "SCENENAME_Cabin": "Cabin", "GAMEPLAY_Cave": "Cave", "GAMEPLAY_Hatchet": "Hatchet",
                "GAMEPLAY_Note": "Note", "NOTE_Text": "Meet me at the dam.\nSecond line.", "GAMEPLAY_RoseHip": "Rose Hip"},
}

ATLAS = {"scenes": {
    "LakeRegion": {"name": "Mystery Lake", "kind": "region", "offset": [1000, 2000], "rotation": 0},
    "MarshRegion": {"name": "Forlorn Muskeg", "kind": "region", "offset": [0, 0], "rotation": -90},
    "CampOffice": {"name": "Camp Office", "kind": "interior", "region": "LakeRegion", "offset": [500, -300], "rotation": 0},
    "TrailerA": {"name": "Trailer A", "kind": "interior", "region": "LakeRegion", "offset": [600, -300], "rotation": 0},
    "PrepperCacheA": {"name": "Prepper Cache A", "kind": "interior", "region": "LakeRegion", "offset": [700, -300], "rotation": 0},
}}
for _scene in ATLAS["scenes"].values():
    _scene["bounds"] = [_scene["offset"][0] - 3000, _scene["offset"][1] - 3000, _scene["offset"][0] + 3000, _scene["offset"][1] + 3000]


def build(world=WORLD, atlas=ATLAS):
    return {p["id"]: p for p in tld.Pins(world, atlas).build()}


def find(pins, category, name):
    return [p for p in pins.values() if p["category"] == category and p["name"] == name]


class Placement(unittest.TestCase):
    def test_pins_are_placed_by_the_atlas(self):
        pins = build()
        [hatchet] = find(pins, "gear", "Hatchet")
        self.assertEqual(hatchet["position"], {"x": 1010.0, "y": 1.0, "z": 2010.0})
        [back] = find(pins, "exit", "To Mystery Lake")  # in Forlorn Muskeg, turned -90 degrees
        self.assertAlmostEqual(back["position"]["x"], 10.0)
        self.assertAlmostEqual(back["position"]["z"], -2000.0)
        self.assertTrue(all(p["layer"] == "surface" for p in pins.values()))

    def test_pins_are_raised_with_their_region(self):
        lifted = copy.deepcopy(ATLAS)
        lifted["scenes"]["LakeRegion"]["lift"] = -20.5
        [hatchet] = find(build(atlas=lifted), "gear", "Hatchet")
        self.assertEqual(hatchet["position"], {"x": 1010.0, "y": -19.5, "z": 2010.0})
        self.assertEqual(hatchet["id"], find(build(), "gear", "Hatchet")[0]["id"])  # the same pin

    def test_what_is_past_the_edge_of_its_map_goes_on_the_edge(self):
        tight = copy.deepcopy(ATLAS)
        tight["scenes"]["LakeRegion"]["bounds"] = [1000, 1000, 1005, 3000]
        [hatchet] = find(build(atlas=tight), "gear", "Hatchet")
        self.assertEqual((hatchet["position"]["x"], hatchet["position"]["z"]), (1005.0, 2010.0))

    def test_what_is_past_a_regions_outline_goes_just_inside_it(self):
        island = copy.deepcopy(ATLAS)
        island["scenes"]["LakeRegion"]["outline"] = [[1000, 1000], [1005, 1000], [1005, 3000], [1000, 3000]]
        [hatchet] = find(build(atlas=island), "gear", "Hatchet")
        self.assertAlmostEqual(hatchet["position"]["x"], 1003.0)
        self.assertAlmostEqual(hatchet["position"]["z"], 2010.0)
        island["scenes"]["LakeRegion"]["outline"] = [[900, 1900], [1100, 1900], [1100, 2100], [900, 2100]]
        [hatchet] = find(build(atlas=island), "gear", "Hatchet")  # inside it: where it is
        self.assertEqual((hatchet["position"]["x"], hatchet["position"]["z"]), (1010.0, 2010.0))

    def test_what_is_far_past_a_regions_outline_stays_where_it_is(self):
        # Where another region's part of the island lies over the region's ground, as Ash
        # Canyon's does over Crash Mountain's: the live position shows the player there.
        island = copy.deepcopy(ATLAS)
        island["scenes"]["LakeRegion"]["outline"] = [[1000, 1000], [1005, 1000], [1005, 1100], [1000, 1100]]
        island["scenes"]["MarshRegion"]["outline"] = [[900, 1900], [1100, 1900], [1100, 2100], [900, 2100]]
        [hatchet] = find(build(atlas=island), "gear", "Hatchet")
        self.assertEqual((hatchet["position"]["x"], hatchet["position"]["z"]), (1010.0, 2010.0))

    def test_what_is_far_past_a_regions_outline_in_no_other_region_goes_onto_its_edge(self):
        # Else it'd be in no region's part of the map at all.
        island = copy.deepcopy(ATLAS)
        island["scenes"]["LakeRegion"]["outline"] = [[1000, 1000], [1005, 1000], [1005, 1100], [1000, 1100]]
        [hatchet] = find(build(atlas=island), "gear", "Hatchet")
        self.assertTrue(tld.inside(island["scenes"]["LakeRegion"]["outline"], hatchet["position"]["x"], hatchet["position"]["z"]))

    def test_the_transform_is_the_atlas_tools(self):
        east, north = tld.to_atlas({"offset": [5, 7], "rotation": 90}, 1.0, 0.0)
        self.assertAlmostEqual(east, 5.0)
        self.assertAlmostEqual(north, 8.0)


class Ids(unittest.TestCase):
    def test_ids_say_what_and_where_in_the_scene(self):
        pins = build()
        self.assertIn("gear:LakeRegion:hatchet@10,10", pins)

    def test_random_variants_of_one_spot_are_one_pin(self):
        self.assertEqual(len(find(build(), "gear", "Hatchet")), 1)

    def test_ids_stay_when_the_layout_moves(self):
        moved = copy.deepcopy(ATLAS)
        for scene in moved["scenes"].values():
            scene["offset"] = [scene["offset"][0] + 777, scene["offset"][1] - 333]
        self.assertEqual(set(build()), set(build(atlas=moved)))


class Kinds(unittest.TestCase):
    def test_doors_say_where_they_lead(self):
        pins = build()
        self.assertEqual(len(find(pins, "building", "Camp Office")), 1)
        self.assertEqual(len(find(pins, "building", "Trailer A")), 2)
        self.assertEqual(len(find(pins, "exit", "To Forlorn Muskeg")), 1)
        self.assertEqual(len(find(pins, "exit", "Exit to Mystery Lake")), 3)
        self.assertEqual(len(find(pins, "prepper", "Prepper Cache Hatch")), 1)

    def test_the_games_labels(self):
        pins = build()
        self.assertEqual(len(find(pins, "landmark", "Camp Office")), 1)
        self.assertEqual(len(find(pins, "cave", "Cave")), 1)
        # A building's label beside its door, and what's pinned from the thing itself, aren't pins again.
        self.assertFalse(find(pins, "poi", "Cabin"))
        self.assertFalse([p for p in pins.values() if "attails" in p["name"]])

    def test_a_collectible_is_not_gear_too(self):
        pins = build()
        [note] = find(pins, "collectible", "Note")
        self.assertEqual(note["description"], "Meet me at the dam.")
        self.assertFalse(find(pins, "gear", "Note"))

    def test_wildlife_areas_outside_only(self):
        pins = build()
        [wolves] = find(pins, "wildlife", "Wolves")
        self.assertIn("50%", wolves["description"])
        self.assertEqual(len([p for p in pins.values() if p["category"] == "wildlife"]), 1)

    def test_plants_are_named_by_what_they_give(self):
        self.assertEqual(len(find(build(), "plant", "Rose Hip")), 1)


class Links(unittest.TestCase):
    def test_a_door_and_the_door_back_link_both_ways(self):
        pins = build()
        [outside] = find(pins, "building", "Camp Office")
        inside = pins[outside["link"]]
        self.assertEqual(inside["name"], "Exit to Mystery Lake")
        self.assertEqual(inside["link"], outside["id"])

    def test_region_exits_link_both_ways(self):
        pins = build()
        [lake] = find(pins, "exit", "To Forlorn Muskeg")
        marsh = pins[lake["link"]]
        self.assertEqual(marsh["link"], lake["id"])

    def test_every_door_of_an_instanced_interior_leads_in_and_the_way_out_to_one(self):
        pins = build()
        doors = find(pins, "building", "Trailer A")
        inside = {pins[d["link"]]["id"] for d in doors}
        self.assertEqual(len(inside), 1)
        way_out = pins[inside.pop()]
        self.assertIn(way_out["link"], {d["id"] for d in doors})
        self.assertEqual(pins[way_out["link"]]["position"]["x"], 1600.0)  # the one beside the arrival

    def test_an_arrival_the_scene_lacks_falls_back_to_the_only_door_back(self):
        pins = build()
        [hatch] = find(pins, "prepper", "Prepper Cache Hatch")
        self.assertEqual(pins[hatch["link"]]["name"], "Exit to Mystery Lake")

    def test_a_boats_door_is_named_for_the_boat_and_links_to_the_same_door_on_it(self):
        # Desolation Point's Fulmar: its storage door leads into the lighthouse's cave, where
        # the boat is moored, through an arrival the lighthouse doesn't have.
        world, atlas = copy.deepcopy(WORLD), copy.deepcopy(ATLAS)
        boat = "Boat/OBJ_Fulmar_Boat_Prefab/Hinge_A/StorageDoor_A"
        world["scenes"]["LakeRegion"]["entries"].append(
            entry("door", "StorageDoor_A", 50, 0, -50, path=boat, target="Lighthouse", arrival="LighthouseCave"))
        world["scenes"]["Lighthouse"] = {"outdoors": False, "entries": [
            entry("door", "ExteriorLoadTrigger", -2, 0, 74, target="LakeRegion", arrival="ReturnToLake"),
            entry("door", "StorageDoor_A", 1, 0, 69, path=f"Root/{boat}", target="LakeRegion", arrival="ReturnToLake"),
            arrival("LighthouseTopEnterPoint", 0, 0)]}
        world["strings"]["GAMEPLAY_FulmarBoatIcon"] = "The Fulmar"
        atlas["scenes"]["Lighthouse"] = {"name": "Lighthouse", "kind": "interior", "region": "LakeRegion", "offset": [800, -300], "rotation": 0,
                                         "bounds": [700, -400, 900, -200]}
        pins = build(world, atlas)
        [boat_door] = find(pins, "exit", "Door (The Fulmar)")
        self.assertEqual(pins[boat_door["link"]]["position"]["z"], -231.0)  # the boat's own door, not the cave mouth's
        self.assertFalse(find(pins, "building", "Lighthouse"))

    def test_links_point_at_pins(self):
        pins = build()
        for p in pins.values():
            if "link" in p:
                self.assertIn(p["link"], pins)
                self.assertFalse(math.isnan(p["position"]["x"]))


if __name__ == "__main__":
    unittest.main()
