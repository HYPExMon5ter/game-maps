"""Tests for the Subnautica 2 map: python -I -m unittest discover -s tools/mapgen"""
import json
import os
import shutil
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mesh3d  # noqa: E402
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

    def piece(self, kind="sand", light=0.99, shade=255, playable=True):
        side = (24, 24)
        tint = [min(255, round(c * light * 255)) for c in subnautica2.CLASS_TINT[kind][:3]]
        return subnautica2.compose(
            np.full((*side, 3), tint, np.uint8), np.full(side, -62.0, np.float32),
            np.full((*side, 2), shade, np.uint8), np.full(side, playable), 0.2,
        )[12, 12]

    def test_light_and_shadow_reach_the_chart(self):
        flat = self.piece().sum()
        self.assertGreater(self.piece(light=1.1).sum(), flat)
        self.assertLess(self.piece(light=0.7).sum(), flat)
        self.assertLess(self.piece(shade=60).sum(), flat)

    def test_what_stands_on_the_seabed_stands_out_from_it(self):
        colors = [self.piece(kind) for kind in subnautica2.CLASS_TINT]
        for i, a in enumerate(colors):
            for b in colors[i + 1:]:
                self.assertGreater(np.abs(a - b).max(), 12)

    def test_outside_the_world_is_open_water(self):
        np.testing.assert_allclose(self.piece(playable=False), subnautica2.VOID_COLOR)

    def test_surfaces_are_told_apart_by_their_tint_whatever_the_light(self):
        kinds = list(subnautica2.CLASS_TINT)
        self.assertEqual(set(kinds), set(subnautica2.CLASS_COLOR))
        color = np.zeros((1, len(kinds) + 1, 3), dtype=np.uint8)
        for i, kind in enumerate(kinds):
            for light in (0.6, 1.1):
                color[0, i] = [round(c * light * 255) for c in subnautica2.CLASS_TINT[kind][:3]]
                found = {k for k, where in subnautica2.surface_classes(color).items() if where[0, i]}
                self.assertEqual(found, {kind})
        # Nothing drawn there at all.
        self.assertFalse(any(where[0, -1] for where in subnautica2.surface_classes(color).values()))

    def test_gaps_take_the_nearest_height(self):
        height = np.array([[1.0, np.nan, np.nan, 9.0]], dtype=np.float32)
        filled = subnautica2.fill_gaps(height, ~np.isnan(height))
        self.assertEqual(filled.tolist(), [[1.0, 1.0, 9.0, 9.0]])


class Seabed(unittest.TestCase):
    def test_goes_under_rocks_where_the_level_has_none(self):
        bare = np.full((8, 8), -50.0, np.float32)
        bare[3:5, 3:5] = np.nan
        full = np.full((8, 8), -50.0, np.float32)
        full[3:5, 3:5] = (-20.0, -60.0)
        ground = subnautica2.seabed(bare, full)
        np.testing.assert_allclose(ground[3, 3], -50.0, atol=1e-3)
        self.assertAlmostEqual(float(ground[3, 4]), -60.0 - subnautica2.UNDER_ROCKS)

    def test_has_a_gap_where_one_sheet_ends_over_another(self):
        east = np.arange(160, dtype=np.float32) * 0.2
        height = np.tile(-20.0 - 4 * east, (160, 1))  # steep, but one sheet
        self.assertFalse(subnautica2.sheet_ends(height, 0.2).any())
        height[:, 80:] -= 70.0
        ends = subnautica2.sheet_ends(height, 0.2)
        self.assertEqual(np.flatnonzero(ends[80]).tolist(), list(range(70, 91)))

    def test_specks_stay_on_flat_ground_and_go_from_steep_slopes(self):
        specks = np.random.default_rng(1).uniform(0, 200, (200, 200, 1)).repeat(3, axis=2).astype(np.float32)
        height = np.zeros((200, 200), np.float32)
        height[:, 100:] = -5.0 * np.arange(1, 101) * 0.2
        picture = mesh3d.without_streaks(specks.copy(), height, 0.2, subnautica2.STEEP, subnautica2.STEEP_BLUR)
        np.testing.assert_array_equal(picture[:, :90], specks[:, :90])
        self.assertLess(picture[20:180, 120:180].std(), 0.15 * specks.std())
        self.assertAlmostEqual(float(picture[20:180, 120:180].mean()), 100.0, delta=5.0)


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


class Paints(unittest.TestCase):
    def setUp(self):
        self.data = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.data)
        os.makedirs(os.path.join(self.data, "textures"))
        os.makedirs(os.path.join(self.data, "curves"))
        # Row 1 of the atlas runs from black to pure red (linear).
        atlas = np.zeros((2, 256, 4), np.float16)
        atlas[1, :, 0] = np.linspace(0, 1, 256)
        atlas.tofile(os.path.join(self.data, "curves", "Curve_Atlas.bin"))
        Image.new("RGB", (4, 4), (255, 255, 255)).save(os.path.join(self.data, "textures", "T_White_BCM.png"))
        Image.new("RGB", (4, 4), (128, 0, 0)).save(os.path.join(self.data, "textures", "T_Red_BCM.png"))
        plain = {"blend": "BLEND_Opaque", "colors": {}, "scalars": {}, "switches": {}}
        self.materials = [
            {**plain, "name": "MI_Coral", "shader": "M_LayerStandard", "textures": {"BCM BaseColor|Metallic Map": "T_White_BCM", "Curve_Base_Atlas": "Curve_Atlas"},
             "scalars": {"CurveAtlas Gradient": 1}, "switches": {"Use BaseColor Curve Atlas?": True}},
            {**plain, "name": "MI_Rock", "shader": "M_LayerStandard", "textures": {"PM_Diffuse": "T_Red_BCM"}, "colors": {"BaseColor Tint": [0.5, 1, 1, 1]}},
            {**plain, "name": "MI_Glass", "shader": "M_BaseBuilding_Glass", "blend": "BLEND_Translucent", "textures": {}},
            {**plain, "name": "MI_Shadow", "shader": "M_Basebuilding_InvisibleShadowCatcher", "textures": {}},
            {**plain, "name": "MI_Blank", "shader": "M_Blockout_Opaque_01", "textures": {}},
        ]
        with open(os.path.join(self.data, "materials.json"), "w") as f:
            json.dump({"materials": self.materials, "curves": {"Curve_Atlas": [256, 2]}, "linear": []}, f)

    def test_a_grey_texture_takes_its_colours_from_a_row_of_the_curve_atlas(self):
        np.testing.assert_allclose(subnautica2.Paints(self.data).color(0), [1, 0, 0], atol=1e-3)

    def test_a_colour_texture_is_tinted_in_linear_light(self):
        red = subnautica2.to_linear(np.array(128 / 255))
        np.testing.assert_allclose(subnautica2.Paints(self.data).color(1), [subnautica2.to_srgb(red * 0.5), 0, 0], atol=1e-3)

    def test_glass_and_shadow_casters_are_not_seen(self):
        paints = subnautica2.Paints(self.data)
        self.assertEqual([paints.seen(i) for i in (-1, 0, 2, 3)], [True, True, False, False])

    def test_parts_are_painted_with_the_games_colour_or_their_kinds(self):
        made = []

        class Models:
            def material(self, layer, tint, clip, share, solid):
                made.append((np.round(tint, 3).tolist(), share))
                return len(made) - 1

        faces = np.arange(12, dtype=np.uint32)
        mesh = {"parts": [{"material": 0, "indices": 3}, {"material": 2, "indices": 3}, {"material": 4, "indices": 3}, {"material": -1, "indices": 3}]}
        parts = subnautica2.painted(Models(), subnautica2.Paints(self.data), mesh, faces, "structure")
        # The glass goes; the blank one and the one without a material take the kind's colour.
        self.assertEqual([p[0].tolist() for p in parts], [[[2, 1, 0]], [[8, 7, 6]], [[11, 10, 9]]])
        kind = (np.round(np.asarray(subnautica2.STRUCTURE_COLOR) / 255, 3).tolist(), 0.75)
        self.assertEqual([made[i] for _, i in parts], [([1.0, 0.0, 0.0], subnautica2.PAINT_SHARE), kind, kind])

    def test_a_rare_paint_job_is_drawn_like_the_closest_common_one(self):
        red, pink, blue, navy = (np.array(c, np.float32) for c in ([1, 0, 0], [1, 0.3, 0.3], [0, 0, 1], [0, 0, 0.5]))
        many = subnautica2.VARIANT_COPIES
        # Blue has the most copies, red enough of its own; pink and navy have few.
        self.assertEqual(subnautica2.drawn_as([many, 3, many * 2, 1], [red, pink, blue, navy]), [0, 0, 2, 2])
        # The one with the most copies is always kept.
        self.assertEqual(subnautica2.drawn_as([2, 5], [red, blue]), [1, 1])

    def test_a_hue_shift_turns_about_grey(self):
        np.testing.assert_allclose(subnautica2.hue_shifted(np.array([1.0, 0.0, 0.0]), 1 / 3), [0, 1, 0], atol=1e-6)


if __name__ == "__main__":
    unittest.main()
