"""Tests for the Subnautica 2 pin builder: python -I -m unittest discover -s tools/pins"""
import unittest

import subnautica2


def asset(cls, **props):
    return {"cls": cls, "props": props}


def actor(cls, at=(0.0, 0.0, 0.0), props=None, parts=None, label=None):
    return {"cls": cls, "label": label, "at": list(at), "props": props or {}, "parts": parts or {}}


def carries(*references):
    """A class whose asset data lists `references`."""
    return {"parts": {"UWEAssetUserData_0": {"cls": "UWEAssetUserData", "props": {f"DataAssets[{i}]": r for i, r in enumerate(references)}}}}


WORLD = {
    "actors": [],
    "locations": [],
    "assets": {
        "/Game/Data/DA_Titanium_ItemType.DA_Titanium_ItemType": asset("UWEItemType", Name="Titanium"),
        "/Game/Data/DA_Titanium_ScanData.DA_Titanium_ScanData": asset("UWEScanData", Name="Titanium", ScanObjectType="EScanObjectType::Inorganic"),
        "/Game/Data/DA_TitaniumDeposit.DA_TitaniumDeposit": asset("UWEResonatableData", ResourceNodeName="Titanium Deposit"),
        "/Game/Data/DA_Tadpole_ScanData.DA_Tadpole_ScanData": asset("UWEScanData", Name="Tadpole Fragment", NumRequired=3, ScanObjectType="EScanObjectType::Tech"),
        "/Game/Data/DA_Seafrog_ScanData.DA_Seafrog_ScanData": asset("UWEScanData", Name="Seafrog Chassis Fragment (PH)", ScanObjectType="EScanObjectType::Tech"),
        "/Game/Data/DA_Tunic_ScanData.DA_Tunic_ScanData": asset("UWEScanData", Name="Oxygen Tunic", ScanObjectType="EScanObjectType::Organic"),
        "/Game/Data/DA_AirTankRecipe.DA_AirTankRecipe": asset("UWECraftingRecipe", Name="High Capacity Air Tank"),
        "/Game/Data/DA_MoonPool_ItemBrushData.DA_MoonPool_ItemBrushData": asset("SN2ItemBrushActionData", AllowedInside=True),
        "/Game/Data/DA_Spotlight_ScanData.DA_Spotlight_ScanData": asset("UWEScanData", Name="Spotlight", ScanObjectType="EScanObjectType::Tech", **{"ConsolationItemPrize[0].Value": 1}),
        "/Game/Data/DA_Harp_ScanData.DA_Harp_ScanData": asset("UWEScanData", Name="Leviathan Harp", ScanObjectType="EScanObjectType::Tech"),
        "/Game/Data/DA_Pouch_ItemType.DA_Pouch_ItemType": asset("UWEItemType", Name="Acidic Raion Pouch"),
        "/Game/Data/DA_Sac_ItemType.DA_Sac_ItemType": asset("UWEItemType", Name="Medical Gel Sac"),
        "/Game/Data/DA_Clathrate_ScanData.DA_Clathrate_ScanData": asset("UWEScanData", Name="Methane Clathrate", ScanObjectType="EScanObjectType::Inorganic"),
        "/Game/Data/DA_Curio_ScanData.DA_Curio_ScanData": asset("UWEScanData", Name="Collector Curio", ScanObjectType="EScanObjectType::Organic"),
    },
    "classes": {
        "BP_ResourceDeposit_Titanium_C": carries("UWEResonatableData'DA_TitaniumDeposit' @ /Game/Data/DA_TitaniumDeposit", "UWEScanData'DA_Titanium_ScanData' @ /Game/Data/DA_Titanium_ScanData"),
        "BP_ResourceNode_Titanium_C": carries("UWEScanData'DA_Titanium_ScanData' @ /Game/Data/DA_Titanium_ScanData"),
        "BP_WorldPopSpawnedTitanium_C": carries("UWEItemType'DA_Titanium_ItemType' @ /Game/Data/DA_Titanium_ItemType"),
        "BP_Scannable_BaseClass_C": {"parts": {}},
        "BP_Tadpole_Fragment_01_C": {"parent": "BP_Scannable_BaseClass_C", **carries("UWEScanData'DA_Tadpole_ScanData' @ /Game/Data/DA_Tadpole_ScanData")},
        "BP_Tadpole_Seafrog_Fragment_C": carries("UWEScanData'DA_Seafrog_ScanData' @ /Game/Data/DA_Seafrog_ScanData"),
        "BP_OxygenPlant_C": carries("UWEScanData'DA_Tunic_ScanData' @ /Game/Data/DA_Tunic_ScanData"),
        "BP_Kelp_Scannable_C": carries("UWEScanData'DA_Tunic_ScanData' @ /Game/Data/DA_Tunic_ScanData"),
        "BP_Lighting_Spotlight_C": carries("UWEScanData'DA_Spotlight_ScanData' @ /Game/Data/DA_Spotlight_ScanData"),
        "BP_AxumHarp_C": carries("UWEScanData'DA_Harp_ScanData' @ /Game/Data/DA_Harp_ScanData"),
        "BP_AcidAnemoneFruit_C": carries("UWEItemType'DA_Pouch_ItemType' @ /Game/Data/DA_Pouch_ItemType"),
        "BP_AcidAnemone_MedigelSac_C": carries("UWEItemType'DA_Sac_ItemType' @ /Game/Data/DA_Sac_ItemType"),
        "BP_AcidAnemone_C": {"parts": {
            "Seed_0": {"cls": "UWESeedComponent", "props": {"SeedClass": "soft @ /Game/Blueprints/Resources/BP_AcidAnemoneFruit.BP_AcidAnemoneFruit_C"}},
            "Seed_1": {"cls": "UWESeedComponent", "props": {"SeedClass": "soft @ /Game/Blueprints/Resources/BP_AcidAnemoneFruit.BP_AcidAnemoneFruit_C"}},
            "Seed_2": {"cls": "UWESeedComponent", "props": {"SeedClass": "soft @ /Game/Blueprints/Resources/BP_AcidAnemone_MedigelSac.BP_AcidAnemone_MedigelSac_C"}},
        }},
        "BP_Mega_Methane_Clathrate_C": {"path": "/Game/Blueprints/Resources/MegaResources/BP_Mega_Methane_Clathrate.BP_Mega_Methane_Clathrate_C", **carries("UWEScanData'DA_Clathrate_ScanData' @ /Game/Data/DA_Clathrate_ScanData")},
        "BP_MethaneClathrateSpawner_C": {"parts": {"Seed": {"cls": "UWESeedComponent", "props": {"SeedClass": "soft @ /Game/Blueprints/Resources/MegaResources/BP_Mega_Methane_Clathrate.BP_Mega_Methane_Clathrate_C"}}}},
        "BP_MembraneSpawner_C": {"parts": {"Seed": {"cls": "UWESeedComponent", "props": {"SeedClass": "soft @ /Game/Blueprints/World/BP_Membrane.BP_Membrane_C"}}}},
        "BP_CollectorCurio_C": {"path": "/Game/Blueprints/Resources/MegaResources/BP_CollectorCurio.BP_CollectorCurio_C", **carries("UWEScanData'DA_Curio_ScanData' @ /Game/Data/DA_Curio_ScanData")},
    },
}


def world(actors=(), locations=()):
    return subnautica2.World({**WORLD, "actors": list(actors), "locations": list(locations)})


def classify(a):
    return subnautica2.classify(world([a]), a)


class Coordinates(unittest.TestCase):
    def test_east_is_unreal_x_and_north_is_minus_y(self):
        self.assertEqual(subnautica2.to_agent(100.0, 200.0, -300.0), {"x": 1.0, "y": -3.0, "z": -2.0})

    def test_inside_the_worlds_edge(self):
        square = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)]
        self.assertTrue(subnautica2.inside(square, 5.0, 5.0))
        self.assertFalse(subnautica2.inside(square, 15.0, 5.0))
        self.assertTrue(subnautica2.inside(None, 15.0, 5.0))


class Names(unittest.TestCase):
    def test_code_names_become_words(self):
        self.assertEqual(subnautica2.words("BasicBattery"), "Basic Battery")
        self.assertEqual(subnautica2.words("Nook10"), "Nook 10")
        self.assertEqual(subnautica2.words("Half_RoundRoom"), "Half Round Room")

    def test_places_lose_their_region(self):
        self.assertEqual(subnautica2.place_name("CoralGardens_Shallows_HourglassCave"), "Hourglass Cave")
        self.assertEqual(subnautica2.place_name("DA_Location_CoralGardens_Graveyard_Nook1"), "Nook 1")
        self.assertEqual(subnautica2.place_name("CG_Shallows_Nook12"), "Nook 12")


class Categories(unittest.TestCase):
    def test_resources_by_how_they_are_gathered(self):
        self.assertEqual(classify(actor("BP_ResourceDeposit_Titanium_C")), ("deposit", "Titanium Deposit", None))
        self.assertEqual(classify(actor("BP_ResourceNode_Titanium_C")), ("node", "Titanium Node", None))
        self.assertEqual(classify(actor("BP_WorldPopSpawnedTitanium_C")), ("loose", "Titanium", None))

    def test_fragments_are_what_the_scanner_files_as_technology(self):
        self.assertEqual(classify(actor("BP_Tadpole_Fragment_01_C")), ("fragment", "Tadpole Fragment", "Scan 3 to unlock"))
        # Placeholder marks in a name aren't part of it.
        self.assertEqual(classify(actor("BP_Tadpole_Seafrog_Fragment_C")), ("fragment", "Seafrog Chassis Fragment", None))
        # A scannable plant isn't a blueprint.
        self.assertIsNone(classify(actor("BP_Kelp_Scannable_C")))
        # Whatever it's called, what the scanner pays for once it's known is one.
        self.assertEqual(classify(actor("BP_Lighting_Spotlight_C")), ("fragment", "Spotlight", None))

    def test_technology_that_is_no_blueprint_is_a_databank_scan(self):
        self.assertEqual(classify(actor("BP_AxumHarp_C")), ("scan", "Leviathan Harp", None))

    def test_what_grows_back_is_named_by_what_it_grows(self):
        self.assertEqual(classify(actor("BP_AcidAnemone_C")), ("regrowing", "Acidic Raion Pouch, Medical Gel Sac", None))
        # With no item of its own, by what the scanner calls it.
        self.assertEqual(classify(actor("BP_MethaneClathrateSpawner_C")), ("regrowing", "Methane Clathrate", None))
        # Growing nothing with a name isn't growing a resource.
        self.assertIsNone(classify(actor("BP_MembraneSpawner_C")))

    def test_resources_carried_by_hand_take_the_scanners_name(self):
        self.assertEqual(classify(actor("BP_CollectorCurio_C")), ("loose", "Collector Curio", None))

    def test_great_jaws_young_and_grown(self):
        self.assertEqual(classify(actor("BP_Clamthulu_C")), ("great-jaw", "Great Jaw", None))
        self.assertEqual(classify(actor("BP_BabyClamthulu_01_Static_C")), ("great-jaw", "Great Jaw", None))
        self.assertIsNone(classify(actor("BP_ClamthuluMembraneSpawner_C")))

    def test_oxygen_sources_are_named_as_the_scanner_names_them(self):
        self.assertEqual(classify(actor("BP_OxygenPlant_C")), ("oxygen", "Oxygen Tunic", None))
        self.assertEqual(classify(actor("BP_AirFissure_C")), ("oxygen", "Air Fissure", None))

    def test_black_boxes_and_signals_take_their_text(self):
        box = actor("BP_Blackbox_Clickable_01a_C", parts={"Text": {"cls": "BPC_ProximityTextComponent_C", "props": {"VisibleText": "Blackbox - Mel (unknown attacker)"}}})
        self.assertEqual(classify(box), ("black-box", "Mel (unknown attacker)", None))
        self.assertEqual(classify(actor("BP_NarrativeSignal_C", props={"SignalText": "Camp One"})), ("signal", "Camp One", None))
        self.assertIsNone(classify(actor("BP_NarrativeSignal_C", props={"SignalText": "Placeholder Big Sub Construction Site"})))
        self.assertIsNone(classify(actor("BP_Blackbox_Clickable_01a_C")))
        asked = actor("BP_Blackbox_Clickable_01a_C", parts={"Text": {"cls": "BPC_ProximityTextComponent_C", "props": {"VisibleText": "Investigate Blackbox - Quaker"}}})
        self.assertEqual(classify(asked), ("black-box", "Quaker", None))

    def test_audio_logs_take_their_text(self):
        log = actor("BP_Nrtv_QuartzChip_AxumRecorderPH_C", parts={"Text": {"cls": "BPC_ProximityTextComponent_C", "props": {"VisibleText": 'Nahema - "Day one"'}}})
        self.assertEqual(classify(log), ("log", 'Nahema - "Day one"', None))
        self.assertIsNone(classify(actor("BP_Nrtv_QuartzChip_C")))

    def test_data_cards_say_what_they_unlock(self):
        card = actor(
            "BP_RecipeGainDataCard_Button_C",
            props={
                "AssetToUnlock[0]": "UWECraftingRecipe'DA_AirTankRecipe' @ /Game/Data/DA_AirTankRecipe",
                "AssetToUnlock[1]": "SN2ItemBrushActionData'DA_MoonPool_ItemBrushData' @ /Game/Data/DA_MoonPool_ItemBrushData",
            },
        )
        self.assertEqual(classify(card), ("data-card", "High Capacity Air Tank, Moon Pool", None))
        self.assertIsNone(classify(actor("BP_RecipeGainDataCard_Button_C")))

    def test_scanner_station_signals_by_their_tag(self):
        signal = actor("BP_ScannerStationSignal_C", parts={"S": {"cls": "SN2BaseScannerStationSignalComponent", "props": {"ExplicitTags[0]": "ScannerStation.Signals.CicadaWreck"}}})
        self.assertEqual(classify(signal), ("wreck", "Cicada Wreck", None))
        resource = actor("BP_ScannerStationSignal_C", parts={"S": {"cls": "SN2BaseScannerStationSignalComponent", "props": {"ExplicitTags[0]": "ScannerStation.Signals.ResourceTags.NecroleiCyst"}}})
        self.assertIsNone(classify(resource))

    def test_crates_say_what_is_inside(self):
        crate = actor("BP_SupplyCrate_C", props={"CrateItem": "BlueprintGeneratedClass'BP_BasicBattery_C' @ /Game/Blueprints/Items/BP_BasicBattery"})
        self.assertEqual(classify(crate), ("crate", "Supply Crate", "Basic Battery"))

    def test_scenery_gets_no_pin(self):
        self.assertIsNone(classify(actor("BP_CoralClump_01b_C")))


class Build(unittest.TestCase):
    EDGE = actor("BP_EdgeOfWorld_C", parts={"Spline": {"cls": "UWESplineComponent", "props": {"@spline": [[0, 0, 0], [1000, 0, 0], [1000, 1000, 0], [0, 1000, 0]]}}})

    def test_only_what_is_inside_the_worlds_edge(self):
        pins = subnautica2.build(world([self.EDGE, actor("BP_AirFissure_C", at=(500, 500, -2000)), actor("BP_AirFissure_C", at=(5000, 500, -2000))]))
        self.assertEqual([(p["category"], p["position"]) for p in pins], [("oxygen", {"x": 5.0, "y": -20.0, "z": -5.0})])

    def test_caves_come_from_the_named_places(self):
        places = [
            {"name": "CoralGardens_Shallows_HourglassCave", "at": [100, 100, -500]},
            {"name": "Graveyard_DeepCave_LightingView", "at": [100, 200, -500]},
            {"name": "CoralGardens_Plateaus_Lighting1", "at": [100, 300, -500]},
            {"name": "Scorpius_Lesath_BigCave", "at": [9000, 300, -500]},
        ]
        pins = subnautica2.build(world([self.EDGE], places))
        self.assertEqual([(p["category"], p["name"]) for p in pins], [("cave", "Hourglass Cave")])

    def test_two_of_a_kind_a_step_apart_are_two_pins_with_ids_of_their_own(self):
        pins = subnautica2.build(world([actor("BP_AirFissure_C", at=(100, 100, 0)), actor("BP_AirFissure_C", at=(160, 100, 0)), actor("BP_AirFissure_C", at=(101, 100, 0))]))
        self.assertEqual(len(pins), 2)
        self.assertEqual(len({p["id"] for p in pins}), 2)


if __name__ == "__main__":
    unittest.main()
