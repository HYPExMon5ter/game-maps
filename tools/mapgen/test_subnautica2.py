"""Tests for the Subnautica 2 map: python -I -m unittest discover -s tools/mapgen"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import subnautica2  # noqa: E402


class Coordinates(unittest.TestCase):
    def test_east_is_unreal_x_and_north_is_minus_y(self):
        # 1 m along X, 2 m along Y, 3 m down.
        self.assertEqual(subnautica2.to_map(np.array([[100.0, 200.0, -300.0]])).tolist(), [[1.0, -3.0, -2.0]])

    def test_a_copys_matrix_takes_its_mesh_to_the_map(self):
        # Turned a quarter about up (X axis along +Y), twice the size, at (1000, 2000, -500) cm.
        rows = [0.0, 2.0, 0.0, -2.0, 0.0, 0.0, 0.0, 0.0, 2.0, 1000.0, 2000.0, -500.0]
        m = subnautica2.map_matrices(np.array([rows]))[0]
        vertex = np.array([100.0, 0.0, 50.0, 1.0])
        # Unreal: 100 along the mesh's X is 200 along world Y; 50 up is 100 up.
        np.testing.assert_allclose(m @ vertex, subnautica2.to_map(np.array([1000.0, 2200.0, -400.0])), atol=1e-4)

    def test_projection_is_the_maps_square(self):
        p = subnautica2.projection()
        self.assertEqual((p["east"], p["north"], p["up"]), ("x", "z", "y"))
        self.assertEqual(p["maxEast"] - p["minEast"], p["maxNorth"] - p["minNorth"])


class Meshes(unittest.TestCase):
    def test_terrain_coral_and_structures_are_told_apart(self):
        self.assertEqual(subnautica2.mesh_class("SM_Rock_TufaPlatform_03a"), "rock")
        self.assertEqual(subnautica2.mesh_class("SM_CaveStyleA_Floor_Big_01a"), "rock")
        self.assertEqual(subnautica2.mesh_class("SM_CG_CoralDome_02a"), "coral")
        self.assertEqual(subnautica2.mesh_class("SM_ShipWreck_OuterShell_Structure_01a"), "structure")
        self.assertEqual(subnautica2.mesh_class("SM_Corridor_Straight_Wall_Mid_Exterior_A"), "structure")
        self.assertEqual(subnautica2.mesh_class("SM_FarmHouse_01a"), "structure")
        self.assertEqual(subnautica2.mesh_class("SM_Clamthulu_01_Shell_Base_R"), "coral")

    def test_tar_is_its_own_kind_wherever_it_lies(self):
        for name in ("SM_OR_TarLakeDiscLarge_01a", "SM_TarRiver_Scorpius_Tier01a", "SM_SP_TarFalllBottomThin_01a"):
            self.assertEqual(subnautica2.mesh_class(name), "tar", name)
        # What the Axum built to carry it is a structure.
        self.assertEqual(subnautica2.mesh_class("SM_Axum_TarChannel_03a"), "structure")

    def test_a_power_plant_is_not_a_plant(self):
        self.assertEqual(subnautica2.mesh_class("SM_Axum_PowerPlant_Arc"), "structure")
        self.assertIsNone(subnautica2.mesh_class("SM_PlantBushFeather_01b"))

    def test_plants_helpers_and_stand_ins_are_left_out(self):
        for name in ("SM_HangingKelp_01a", "SM_RuinsGrass_01a_Nanite", "SM_CG_CoralDomeGrowth_01a", "StaticMesh_L_Main_HLODLayer_Merged_12", "Cube", "SM_Resource_TitaniumNode_01a", "SM_Megajelly_01a", "SM_Clamthulu_01_Collision_Left", "SM_Arc_Collision_03"):
            self.assertIsNone(subnautica2.mesh_class(name), name)

    def test_grid_faces_cover_every_quad(self):
        faces = subnautica2.grid_faces(3)
        self.assertEqual(faces.shape, (8, 3))
        self.assertEqual(sorted(set(faces.reshape(-1).tolist())), list(range(9)))


class Chart(unittest.TestCase):
    def test_deeper_is_darker(self):
        shallow, deep = subnautica2.tint(np.array([5.0, 600.0]))
        self.assertGreater(shallow.sum(), deep.sum())

    def test_a_slope_facing_the_light_is_brighter(self):
        # Rising to the north-west (row 0 is north): its face looks south-east, away from the light.
        rows, cols = np.mgrid[0:16, 0:16].astype(np.float32)
        away = subnautica2.hillshade(-(rows + cols), 1.0)
        toward = subnautica2.hillshade(rows + cols, 1.0)
        self.assertLess(float(away.mean()), 1.0)
        self.assertGreater(float(toward.mean()), 1.0)
        np.testing.assert_allclose(subnautica2.hillshade(np.zeros((8, 8), dtype=np.float32), 1.0), 1.0, atol=1e-6)

    def test_surfaces_are_told_apart_by_their_tint_whatever_the_light(self):
        kinds = ("rock", "coral", "structure", "tar")
        self.assertEqual(set(kinds), set(subnautica2.CLASS_TINT))
        color = np.zeros((1, len(kinds) + 1, 3), dtype=np.uint8)
        for i, kind in enumerate(kinds):
            for light in (0.6, 1.1):
                color[0, i] = [round(c * light * 255) for c in subnautica2.CLASS_TINT[kind][:3]]
                coral, structure, tar = subnautica2.surface_classes(color)
                self.assertEqual((bool(coral[0, i]), bool(structure[0, i]), bool(tar[0, i])), (kind == "coral", kind == "structure", kind == "tar"))
        # Nothing drawn there at all.
        self.assertFalse(any(found[0, -1] for found in subnautica2.surface_classes(color)))

    def test_gaps_take_the_nearest_height(self):
        height = np.array([[1.0, np.nan, np.nan, 9.0]], dtype=np.float32)
        filled = subnautica2.fill_gaps(height, ~np.isnan(height))
        self.assertEqual(filled.tolist(), [[1.0, 1.0, 9.0, 9.0]])


def edge(points):
    return {"actors": [{"cls": "BP_EdgeOfWorld_C", "parts": {"Spline": {"cls": "UWESplineComponent", "props": {"@spline": points}}}, "props": {}}]}


def zone(region, at, extent, yaw=0.0):
    return {
        "cls": "UWEBoxWorldZone",
        "at": at,
        "rot": [0.0, yaw, 0.0],
        "scale": [1.0, 1.0, 1.0],
        "props": {"Region": f"soft @ /Game/Data/WorldPopulation2/Regions/{region}.{region}"},
        "parts": {"Box": {"cls": "BoxComponent", "props": {"BoxExtent": extent}}},
    }


class Regions(unittest.TestCase):
    def test_the_playable_part_is_inside_the_worlds_edge(self):
        # A square around the map's middle, in Unreal centimetres (X east, Y south).
        cx, cy = (subnautica2.MIN_EAST + subnautica2.MAX_EAST) * 50, -(subnautica2.MIN_NORTH + subnautica2.MAX_NORTH) * 50
        half = subnautica2.WORLD * 25
        mask = subnautica2.playable_mask(edge([[cx - half, cy - half, 0], [cx + half, cy - half, 0], [cx + half, cy + half, 0], [cx - half, cy + half, 0]]), 64)
        self.assertTrue(mask[32, 32])
        self.assertFalse(mask[2, 2])
        self.assertAlmostEqual(mask.mean(), 0.25, delta=0.03)
        self.assertTrue(subnautica2.playable_mask({"actors": []}, 8).all())

    def test_zones_name_their_region_and_follow_their_turn(self):
        east, north = subnautica2.MIN_EAST + 1000.0, subnautica2.MIN_NORTH + 1000.0
        world = {"actors": [zone("DA_CGShallows", [east * 100, -north * 100, -2000.0], [20000.0, 5000.0, 3000.0], yaw=90.0), zone("DA_Unknown", [0, 0, 0], [1, 1, 1])]}
        zones = subnautica2.region_zones(world)
        self.assertEqual([z["name"] for z in zones], ["Shallows"])
        # The one with no name is said, with what the game calls it.
        world["assets"] = {"/Game/Data/WorldPopulation2/Regions/DA_Unknown.DA_Unknown": {"cls": "UWEWorldRegionDataAsset", "props": {"DisplayName": "New Place"}}}
        self.assertEqual(subnautica2.unnamed_regions(world), {"DA_Unknown": "New Place"})
        size = int(subnautica2.WORLD / subnautica2.BIOME_CELL) * 2
        grid = subnautica2.region_grid(zones, ["Shallows"], np.ones((size, size), dtype=bool))
        cell = lambda e, n: grid[int((n - subnautica2.MIN_NORTH) / subnautica2.BIOME_CELL), int((e - subnautica2.MIN_EAST) / subnautica2.BIOME_CELL)]  # noqa: E731
        # Turned a quarter, the box's long side (200 m each way) runs north to south.
        self.assertEqual(cell(east, north + 150.0), 1)
        self.assertEqual(cell(east + 150.0, north), 0)
        self.assertEqual(cell(east + 40.0, north), 1)

    def test_outlines_are_in_world_metres(self):
        side = int(subnautica2.WORLD / subnautica2.BIOME_CELL)
        grid = np.zeros((side, side), dtype=np.uint8)
        grid[100:140, 200:260] = 3
        outline = subnautica2.biome_outlines(grid)[3]
        east, north = outline["label"]
        # The name sits inside the region, away from its edges.
        self.assertTrue(subnautica2.MIN_EAST + 210 * subnautica2.BIOME_CELL < east < subnautica2.MIN_EAST + 250 * subnautica2.BIOME_CELL)
        self.assertTrue(subnautica2.MIN_NORTH + 110 * subnautica2.BIOME_CELL < north < subnautica2.MIN_NORTH + 130 * subnautica2.BIOME_CELL)
        ring = np.array(outline["polygons"][0][0])
        self.assertGreater(ring[:, 0].min(), subnautica2.MIN_EAST + 190 * subnautica2.BIOME_CELL)
        self.assertLess(ring[:, 0].max(), subnautica2.MIN_EAST + 270 * subnautica2.BIOME_CELL)


if __name__ == "__main__":
    unittest.main()
