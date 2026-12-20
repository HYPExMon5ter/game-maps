# The Long Dark guide: TLD-Companion against the game

Made by `tools/mapgen/tld_guide_check.py` from the game's files (Steam build 27218006) and TLD-Companion's `docs/app.js`. The game's files win: the guide (`tools/mapgen/tld_guide.py`) takes nothing from TLD-Companion. It doesn't use TLD-Companion's pictures either: the game's own inventory art is 512 px, TLD-Companion's is 256 at most, and the game's icons for skills and afflictions are 128 px from its HD UI atlas.

## Items

TLD-Companion has 506 items: 337 from the base game and 169 from Tales from the Far Territory. Its console names (`add <name>`) are the game's prefab names, so that's how they're matched. The guide has 475 items and 229 notes.

### In TLD-Companion, not a gear prefab in this build

None.

### In TLD-Companion, left out of the guide

These are in the game's files but not in a Survival game (switched off in every Survival difficulty, story only, or without a name in the game's text).

| Prefab | Its name |
|---|---|
| `GEAR_FilmBoxBW` | Black-and-white film |
| `GEAR_FilmBoxColour` | Colour film |
| `GEAR_FilmBoxSepia` | Sepia film |
| `GEAR_LangstonMineKey1` | Mine Office Key |

### Named differently

TLD-Companion's English name against the game's.

| Prefab | TLD-Companion | Game |
|---|---|---|
| `GEAR_BrokenArrow` | Broken Manufactured Arrow | Broken Arrow |

### Weights that differ

More than 0.005 kg apart (TLD-Companion's value against the game's base weight).

None.

### In the guide, not in TLD-Companion

| Prefab | Name |
|---|---|
| `GEAR_AccelerantGunpowder` | Gunpowder |
| `GEAR_AccelerantKerosene` | Accelerant |
| `GEAR_Accelerant_Vintage` | Vintage Accelerant |
| `GEAR_ArrowManufacturedHead` | Arrowhead |
| `GEAR_ArrowManufacturedShaft` | Arrow Shaft |
| `GEAR_BeefJerky_Vintage` | Farm Fresh Dried Beef |
| `GEAR_BookA` | Book |
| `GEAR_BookB` | Book |
| `GEAR_BookBopen` | Book |
| `GEAR_BookC` | Book |
| `GEAR_BookD` | Book |
| `GEAR_BookE` | Book |
| `GEAR_BookEopen` | Book |
| `GEAR_BookF` | Book |
| `GEAR_BookFopen` | Book |
| `GEAR_BookG` | Book |
| `GEAR_BookH` | Book |
| `GEAR_BookHopen` | Book |
| `GEAR_BookI` | Book |
| `GEAR_BookLabE_01` | Book |
| `GEAR_BookLabE_02` | Book |
| `GEAR_BookLabE_03` | Book |
| `GEAR_BookLabE_Open_01` | Book |
| `GEAR_BookManual` | Book |
| `GEAR_BottleAntibiotics_Vintage` | Vintage Antibiotics |
| `GEAR_BottleHydrogenPeroxide_Vintage` | Vintage Antiseptic |
| `GEAR_BottlePainKillers_Vintage` | Fever-Fix Painkiller |
| `GEAR_BrokenArrowManufactured` | Broken Manufactured Arrow |
| `GEAR_CandyBar_Vintage` | Choco-King Candy Bar |
| `GEAR_CannedBeansB` | Canned Corn |
| `GEAR_CannedPeasAndCarrots` | Canned Corn |
| `GEAR_CannedWhaleMeat` | Canned Whale Meat |
| `GEAR_CookedSoupWhale` | The Cauldron's Brine |
| `GEAR_CookedStewWhale` | Leviathan Stew |
| `GEAR_CougarCarcass` | Cougar Carcass |
| `GEAR_FishingBaitA` | Fishing Bait |
| `GEAR_FishingLine` | Line |
| `GEAR_GoldNugget` | Gold Nugget |
| `GEAR_HatchWheel` | Broken Hatch Wheel |
| `GEAR_HiddenWallCache` | Document Stash 1 |
| `GEAR_HiddenWallCache2` | Document Stash 2 |
| `GEAR_HiddenWallCache3` | Document Stash 3 |
| `GEAR_HiddenWallCache4` | Document Stash 4 |
| `GEAR_HomeMadeSoup` | Home-made Soup |
| `GEAR_JerrycanRusty` | Jerry Can |
| `GEAR_LampFuel` | Lantern Fuel |
| `GEAR_LampFuelFull` | Lantern Fuel |
| `GEAR_Leather` | Fresh Leather |
| `GEAR_MilitaryStim` | Military Stim |
| `GEAR_PinnacleCanPeaches_Vintage` | Sunshine Canned Peaches |
| `GEAR_ReclaimedWoodB` | Reclaimed Wood |
| `GEAR_SockClimbingVintage` | Vintage Climbing Socks |
| `GEAR_SprayPaintCanGlyphA` | Spray Paint - Glyph |
| `GEAR_SprayPaintCan_Vintage` | Vintage Spray Paint |
| `GEAR_SurvivalElevatorCrank` | Elevator Crank |
| `GEAR_SweaterIslanderA` | Islander Sweater |
| `GEAR_SweaterIslanderB` | Islander Sweater |
| `GEAR_SweaterIslanderC` | Islander Sweater |
| `GEAR_TimberwolfQuarter` | Wolf Quarter |
| `GEAR_TraderWyattBonesNote` | A skeleton and Note |
| `GEAR_TrainBrakePad` | Brake Shoe |
| `GEAR_UncookedBannock` | Bannock |
| `GEAR_UncookedBannockAcorn` | Acorn Bannock |
| `GEAR_UncookedBarPemmican` | Pemmican Bar |
| `GEAR_UncookedBroth` | Broth |
| `GEAR_UncookedFishcakes` | Coastal Fishcakes |
| `GEAR_UncookedOil` | Cooking Oil |
| `GEAR_UncookedPancake` | Pancakes |
| `GEAR_UncookedPancakeAcorn` | Acorn Pancakes |
| `GEAR_UncookedPancakePeach` | Lily's Pancakes |
| `GEAR_UncookedPieFishermans` | Dockworker's Pie |
| `GEAR_UncookedPieForagers` | Prepper's Pie |
| `GEAR_UncookedPieMeat` | Breyerhouse Pie |
| `GEAR_UncookedPiePeach` | Peach Pie |
| `GEAR_UncookedPiePredator` | Stalker's Pie |
| `GEAR_UncookedPiePtarmigan` | Ptarmigan Pie |
| `GEAR_UncookedPieRabbit` | Rabbit Pie |
| `GEAR_UncookedPieRoseHip` | Rose Hip Pie |
| `GEAR_UncookedPieVenison` | Venison Pie |
| `GEAR_UncookedPorridge` | Porridge |
| `GEAR_UncookedPorridgeFruit` | Camber Flight Porridge |
| `GEAR_UncookedSoupPotato` | Last Resort Soup |
| `GEAR_UncookedSoupPtarmigan` | Porter's Soup |
| `GEAR_UncookedSoupRabbit` | Vagabond Soup |
| `GEAR_UncookedSoupWhale` | The Cauldron's Brine |
| `GEAR_UncookedStewMeat` | Ranger Stew |
| `GEAR_UncookedStewPtarmigan` | Ptarmigan Stew |
| `GEAR_UncookedStewRabbit` | Rabbit Stew |
| `GEAR_UncookedStewTrout` | Trout Stew |
| `GEAR_UncookedStewVegetables` | Thomson Family Stew |
| `GEAR_UncookedStewVenison` | Venison Stew |
| `GEAR_UncookedStewWhale` | Leviathan Stew |
| `GEAR_Water1000ml` | Water Bottle |
| `GEAR_WhaleOilCan` | Whale Oil Can |
| `GEAR_WhaleOilHeater` | McLeod Ultra-Efficiency Whale Oil Heater |
| `GEAR_WhalersCoat` | Whaler's Coat |
| `GEAR_WolfCarcass` | Wolf Carcass |
| `GEAR_AirfieldCabinNote` | Page |
| `GEAR_AirfieldCargomasterNote` | Paper |
| `GEAR_AirfieldControlNote` | Note |
| `GEAR_AirfieldHangarNote` | Memo |
| `GEAR_AirfieldTowerNote` | Note |
| `GEAR_BackerNote1A` | A Note Left Behind |
| `GEAR_BackerNote1B` | A Note Left Behind |
| `GEAR_BackerNote1C` | A Note Left Behind |
| `GEAR_BackerNote2A` | A Note Left Behind |
| `GEAR_BackerNote2B` | A Note Left Behind |
| `GEAR_BackerNote2C` | A Note Left Behind |
| `GEAR_BackerNote3A` | A Note Left Behind |
| `GEAR_BackerNote3B` | A Note Left Behind |
| `GEAR_BackerNote3C` | A Note Left Behind |
| `GEAR_BackerNote4A` | A Note Left Behind |
| `GEAR_BackerNote4B` | A Note Left Behind |
| `GEAR_BackerNote4C` | A Note Left Behind |
| `GEAR_BlackrockAdminNote` | Page |
| `GEAR_BlackrockCodeNote` | Handwritten Note |
| `GEAR_BlackrockSecurityNote` | Note |
| `GEAR_BlackrockTowerNote` | Note |
| `GEAR_BunkerPapers1` | Wyatt's Lost Papers 1 |
| `GEAR_BunkerPapers2` | Wyatt's Lost Papers 2 |
| `GEAR_BunkerPapers3` | Wyatt's Lost Papers 3 |
| `GEAR_BunkerPapers4` | Sutherland’s Note |
| `GEAR_BunkerSchematic_A` | Bunker Schematic Fragment 1 |
| `GEAR_BunkerSchematic_B` | Bunker Schematic Fragment 2 |
| `GEAR_BunkerSchematic_C` | Bunker Schematic Fragment 3 |
| `GEAR_CanyonClimbersCaveNote` | Notebook Page |
| `GEAR_CanyonDeadClimberNote` | Notebook page |
| `GEAR_CanyonFishingHutJournal` | Diary Page |
| `GEAR_ClipBoardBunker_A` | Interview Transcript 14 |
| `GEAR_ClipBoardBunker_B` | Interview Transcript 4 |
| `GEAR_ClipBoardBunker_C` | Interview Transcript 12 |
| `GEAR_ClipBoardBunker_D` | Interview Transcript 17 |
| `GEAR_ClipBoardTale2_A` | Foreman's Site Report, Day 38 |
| `GEAR_ClipBoardTale2_B` | Foreman's Site Report, Day 45 |
| `GEAR_ClipBoardTale2_C` | Foreman's Site Report, Day 64 |
| `GEAR_ClipBoardTale2_D` | Foreman's Site Report, Day [illegible] |
| `GEAR_DarkwalkerDiary1` | Diary Page |
| `GEAR_DarkwalkerDiary10` | Diary Page |
| `GEAR_DarkwalkerDiary11` | On the Nature of Darkwalkers |
| `GEAR_DarkwalkerDiary2` | Diary Page |
| `GEAR_DarkwalkerDiary3` | Diary Page |
| `GEAR_DarkwalkerDiary4` | Diary Page |
| `GEAR_DarkwalkerDiary5` | Diary Page |
| `GEAR_DarkwalkerDiary6` | Diary Page |
| `GEAR_DarkwalkerDiary7` | Diary Page |
| `GEAR_DarkwalkerDiary8` | Diary Page |
| `GEAR_DarkwalkerDiary9` | Diary Page |
| `GEAR_DarkwalkerID` | ID: Naomi Moore |
| `GEAR_DeadmanNote1` | Memento Mori 1 |
| `GEAR_DeadmanNote2` | Memento Mori 2 |
| `GEAR_DeadmanNote3` | Memento Mori 3 |
| `GEAR_DeadmanNote4` | Memento Mori 4 |
| `GEAR_DeadmanNote5` | Memento Mori 5 |
| `GEAR_Ep5PWildsBoatStorageKey` | Rusty Key |
| `GEAR_IronRoadAnnaIslandMap1` | Anna Island Map 1 |
| `GEAR_IronRoadAnnaIslandMap2` | Anna Island Map 2 |
| `GEAR_IronRoadBoatMessagePlay` | "PLAY ME" |
| `GEAR_IronRoadChurchMap` | Map |
| `GEAR_IronRoadHIddenTrainLoreMcLeod` | Alice McLeod's Journal 01 |
| `GEAR_IronRoadTrainKey` | Train Key |
| `GEAR_IronRoadTrainMap` | Map |
| `GEAR_LangstonMineLockboxKey1` | Mine Lockbox Key |
| `GEAR_LogbookTale2_A01` | Security Chief's Log 31 |
| `GEAR_LogbookTale2_A02` | Security Chief's Log 32 |
| `GEAR_LogbookTale2_A03` | Security Chief's Log 33 |
| `GEAR_LogbookTale2_A04` | Security Chief's Log [illegible...] |
| `GEAR_Logbook_A01` | Security Chief's Log 6 |
| `GEAR_Logbook_A02` | Security Chief's Log 14 |
| `GEAR_Logbook_A03` | Security Chief's Log 23 |
| `GEAR_Logbook_A04` | Security Chief's Log 29 |
| `GEAR_MountainPassAvalancheNote` | Note |
| `GEAR_NaturalistNote1` | Naturalist Notebook 1 |
| `GEAR_NaturalistNote2` | Naturalist Notebook 2 |
| `GEAR_PostCard_AF_Cabin` | Polaroid |
| `GEAR_PostCard_AF_Plateau` | Polaroid |
| `GEAR_PostCard_MP1_ForwardCamp` | Polaroid |
| `GEAR_PostCard_MP2_Basement` | Polaroid |
| `GEAR_PostCard_MP3_HighPeak` | Polaroid |
| `GEAR_PostCard_MP4_Bunker` | Polaroid |
| `GEAR_RecipeCardSoupWhale` | The Cauldron's Brine |
| `GEAR_RecipeCardStewWhale` | Leviathan Stew |
| `GEAR_Tale1ChiefNote1` | Field 31 Operations Memo |
| `GEAR_Tale2_CorpseKey` | Mine Gate Key |
| `GEAR_Tale_03_PostCard_01` | Foreman's Polaroid 1 |
| `GEAR_Tale_03_PostCard_02` | Foreman's Polaroid 2 |
| `GEAR_Tale_03_PostCard_03` | Foreman's Polaroid 3 |
| `GEAR_Tale_03_PostCard_04` | Foreman's Polaroid 4 |
| `GEAR_TrainBrakeLever` | Train Lever |
| `GEAR_TrainThrottleLever` | Train Lever |
| `GEAR_WaxCylinder1` | Wax Cylinder 01 |
| `GEAR_WaxCylinder10` | Wax Cylinder 10 |
| `GEAR_WaxCylinder11` | Wax Cylinder 11 |
| `GEAR_WaxCylinder12` | Wax Cylinder 12 |
| `GEAR_WaxCylinder13` | Wax Cylinder 13 |
| `GEAR_WaxCylinder14` | Wax Cylinder 14 |
| `GEAR_WaxCylinder15` | Wax Cylinder 15 |
| `GEAR_WaxCylinder16` | Wax Cylinder 16 |
| `GEAR_WaxCylinder2` | Wax Cylinder 02 |
| `GEAR_WaxCylinder3` | Wax Cylinder 03 |
| `GEAR_WaxCylinder4` | Wax Cylinder 04 |
| `GEAR_WaxCylinder5` | Wax Cylinder 05 |
| `GEAR_WaxCylinder6` | Wax Cylinder 06 |
| `GEAR_WaxCylinder7` | Wax Cylinder 07 |
| `GEAR_WaxCylinder8` | Wax Cylinder 08 |
| `GEAR_WaxCylinder9` | Wax Cylinder 09 |

## Crafting

TLD-Companion has 85 blueprints, the game 90 (not counting furnishing, with the cooking pot's dishes), 87 of them in Survival. Matched by the blueprint's name.

### In TLD-Companion, not in the game's files

None.

### In the game's files, not in TLD-Companion

| Blueprint | Makes | In Survival |
|---|---|---|
| `BLUEPRINT_DISH_SoupWhale_A` | `GEAR_UncookedSoupWhale` | yes |
| `BLUEPRINT_DISH_StewWhale_A` | `GEAR_UncookedStewWhale` | yes |
| `BLUEPRINT_GEAR_BearSpear_A` | `GEAR_BearSpear` | no (story) |
| `BLUEPRINT_GEAR_NoiseMaker_A` | `GEAR_NoiseMaker` | no (story) |
| `BLUEPRINT_GEAR_SpearHead_A` | `GEAR_SpearHead` | no (story) |

### Values that differ

TLD-Companion's value against the game's, inputs by console name. Powders and liquids are in kg and litres, from the item that holds them. Where TLD-Companion's recipe is followed by cooking (`cooking_follows`), it counts the cooking's water as an input; the game's blueprint doesn't, the guide has it in the `cook` recipe.

| Blueprint | What | TLD-Companion | Game |
|---|---|---|---|
| `BLUEPRINT_GEAR_AcornShelled_Bbig` | `watersupplypotable` | 0.5 | - |
| `BLUEPRINT_GEAR_Torch_B` | `Lamp Oil` | 0.1 | - |
| `BLUEPRINT_GEAR_Torch_B` | `lampfuel` | - | 0.1 |
| `BLUEPRINT_GEAR_Travois` | `maplesaplingdried` | 2 | 4 |

## Furnishing

TLD-Companion lists 862 placeable objects, 44 of them with a recipe; the game has 45 furnishing blueprints. Matched by the object's prefab.

### Recipes in TLD-Companion, not in the game's files

None.

### Recipes in the game's files, not in TLD-Companion

| Prefab | Name |
|---|---|
| `DECO_FramedPhoto` | Framed Photo |

### Values that differ

None.

## Skills

TLD-Companion has 9 skills, the guide 9 (the game also has a Shotgun skill with no icon in its art, left out of the guide until it's in Survival).

Levels' points and benefit texts (the game's texts with its numbers filled in, against TLD-Companion's).

| Skill | What | TLD-Companion | Game |
|---|---|---|---|
| cooking | level 5 benefits | 25% Calories from any cooked food item / No calorie loss when smashing open cans / Cooking times reduced by 30% / Ready times increased by 20% | 25% Calories from any cooked food item / No calorie loss when smashing open cans / Cooking times reduced by 30% / Ready times increased by 20% / Never get Parasites or Food Poisoning. |

## Afflictions

TLD-Companion lists afflictions only for its console (29 entries, some of them switches such as bleeding damage); the guide has 53. Matched by English name.

| TLD-Companion | Its description | Game's |
|---|---|---|
| Bleeding damage | not an affliction the guide has |  |
| Minor broken rib | not an affliction the guide has |  |
| Electrical burns | not an affliction the guide has |  |
| Cabin Fever | You've been indoors so long you feel like the walls are closing in. | You've been indoors so long you feel like the walls are closing in. You will be unable to sleep indoors for 24 hours. |
| Chemical Poisoning | You are poisoned from an environmental hazard. The toxins have temporarily reduced your Condition. | You risk Poisoning by spending time inside a Chemical Hazard. |
| Hypothermia | Your body temperature was too low for too long. | Your body temperature was too low for too long. You will weaken until you stay above freezing for 12 hours. |

In the guide, not in TLD-Companion: Anxiety, Armoured, Burdened, Cabin Fever Risk, Cheated Death Penalty, Chemical Poisoning Risk, Dehydrated, Dehydration Risk, Energy Boost, Fatigue Reduced, Fear, Frostbite Risk, Headache, Heat Pack, Hypothermia Risk, Improved Rest, Nourished, Pain, Restore Condition, Scurvy, Scurvy Risk, Sprain Risk, Sure Footing, Toxic Fog, Unburdened, Warming Up, Weakened State.

## Console commands

Every command TLD-Companion offers or holds back, and whether this build's code has it: the console registers each command by name, so a name that's a string literal in `global-metadata.dat` is there, one that isn't is gone. Items (`add <name>`) are checked against the game's gear prefabs instead.

| Group | Card | Command | In the game's code |
|---|---|---|---|
| skills | Cooking | `skill_cooking_level` | yes |
| skills | Cooking | `skill_cooking` | yes |
| skills | Ice Fishing | `skill_icefishing_level` | yes |
| skills | Ice Fishing | `skill_icefishing` | yes |
| skills | Mending | `skill_clothingrepair_level` | yes |
| skills | Mending | `skill_clothingrepair` | yes |
| skills | Fire Starting | `skill_firestarting_level` | yes |
| skills | Fire Starting | `skill_firestarting` | yes |
| skills | Archery | `skill_archery_level` | yes |
| skills | Archery | `skill_archery` | yes |
| skills | Gunsmithing | `skill_gunsmithing_level` | yes |
| skills | Gunsmithing | `skill_gunsmithing` | yes |
| skills | Rifle Firearm | `skill_rifle_level` | yes |
| skills | Rifle Firearm | `skill_rifle` | yes |
| skills | Carcass Harvesting | `skill_carcassharvesting_level` | yes |
| skills | Carcass Harvesting | `skill_carcassharvesting` | yes |
| skills | Revolver Firearm | `skill_revolver_level` | yes |
| skills | Revolver Firearm | `skill_revolver` | yes |
| character | Warmth meter | `get_cold` | yes |
| character | Warmth meter | `set_cold` | yes |
| character | Fatigue reserve | `get_fatigue` | yes |
| character | Fatigue reserve | `set_fatigue` | yes |
| character | Hydration reserve | `get_thirst` | yes |
| character | Hydration reserve | `set_thirst` | yes |
| character | Calorie reserve | `get_hunger` | yes |
| character | Calorie reserve | `set_hunger` | yes |
| character | Condition | `get_condition` | yes |
| character | Condition | `set_condition` | yes |
| character | Sprint stamina | `get_stamina` | yes |
| afflictions | Blood Loss | `blood_loss` | yes |
| afflictions | Blood Loss | `blood_loss_cure` | yes |
| afflictions | Blood Loss | `blood_loss_no_damage` | yes |
| afflictions | Broken Rib | `brokenrib` | yes |
| afflictions | Broken Rib | `brokenrib_nofx` | yes |
| afflictions | Broken Rib | `brokenrib_cure` | yes |
| afflictions | Broken Rib | `brokenrib_minor` | yes |
| afflictions | Broken Rib | `brokenrib_minor_nofx` | yes |
| afflictions | Burns | `burns` | yes |
| afflictions | Burns | `burns_cure` | yes |
| afflictions | Burns | `burns_electric` | yes |
| afflictions | Burns | `burns_electric_cure` | yes |
| afflictions | Cabin Fever | `cabinfever` | yes |
| afflictions | Cabin Fever | `cabinfever_cure` | yes |
| afflictions | Chemical Poisoning | `chemhazard_add_affliction` | yes |
| afflictions | Chemical Poisoning | `chemhazard_cure_all` | yes |
| afflictions | Dysentery | `dysentery` | yes |
| afflictions | Dysentery | `dysentery_cure` | yes |
| afflictions | Food Poisoning | `food_poison` | yes |
| afflictions | Food Poisoning | `food_poison_cure` | yes |
| afflictions | Frostbite | `frostbite` | yes |
| afflictions | Frostbite | `frostbite_cure` | yes |
| afflictions | Hypothermia | `hypothermia` | yes |
| afflictions | Hypothermia | `hypothermia_cure` | yes |
| afflictions | Infection | `infection` | yes |
| afflictions | Infection | `infection_cure` | yes |
| afflictions | Infection | `infection_risk` | yes |
| afflictions | Infection | `infection_risk_cure` | yes |
| afflictions | Insomnia | `insomnia` | yes |
| afflictions | Insomnia | `insomnia_risk` | yes |
| afflictions | Intestinal Parasites | `parasites` | yes |
| afflictions | Intestinal Parasites | `parasites_cure` | yes |
| afflictions | Intestinal Parasites | `parasites_risk` | yes |
| afflictions | Severe Lacerations | `severe_lacerations` | yes |
| afflictions | Severe Lacerations | `severe_lacerations_cure` | yes |
| afflictions | Sprained Ankle | `sprain_ankle` | yes |
| afflictions | Sprained Ankle | `sprain_ankle_cure` | yes |
| afflictions | Sprained Ankle | `sprain_wrist` | yes |
| afflictions | Sprained Ankle | `sprain_wrist_cure` | yes |
| afflictions | Suffocation | `suffocating` | yes |
| afflictions | Misery afflictions | `brokenbody` | yes |
| afflictions | Misery afflictions | `weakconstitution` | yes |
| afflictions | Misery afflictions | `weakjoints` | yes |
| afflictions | Misery afflictions | `unsettledsleep` | yes |
| afflictions | Misery afflictions | `sourstomach` | yes |
| afflictions | Misery afflictions | `poorcirculation` | yes |
| afflictions | Well Fed | `well_fed` | yes |
| afflictions | All afflictions and buffs | `afflictions` | yes |
| afflictions | All afflictions and buffs | `afflictions_cure` | yes |
| afflictions | All afflictions and buffs | `buffs_add_all` | yes |
| afflictions | All afflictions and buffs | `buffs_lose_all` | yes |
| world | Weather | `set_weather` | yes |
| world | Weather | `lock_weather` | yes |
| world | Weather | `lock_weather_instant` | yes |
| world | Weather | `debug_weather` | yes |
| world | Weather | `next_weather` | yes |
| world | Weather | `next_weatherset` | yes |
| world | Weather | `random_weather` | yes |
| world | Aurora | `aurora` | yes |
| world | Aurora | `force_aurora` | yes |
| world | Aurora | `force_aurora_immediate` | yes |
| world | Wind | `set_wind` | yes |
| world | Wind | `set_wind_immediate` | yes |
| world | Fog scale | `fog_scale` | yes |
| world | Time controls | `timescale` | yes |
| world | Time controls | `timeaccelarate` | yes |
| world | Time controls | `pass_time` | yes |
| world | World age | `set_hours_played` | yes |
| map | Charcoal map | `map_reveal` | yes |
| map | Charcoal map | `survey` | yes |
| map | Charcoal map | `survey_clear` | yes |
| map | Charcoal map | `log_all_faithful_cartographer` | yes |
| world | Equipment kits | `bow` | yes |
| world | Equipment kits | `flaregun` | yes |
| world | Equipment kits | `revolver` | yes |
| world | Equipment kits | `rifle` | yes |
| world | Equipment kits | `camera` | yes |
| world | Game utilities | `save` | yes |
| world | Game utilities | `recipe_unlock_all` | yes |
| world | Game utilities | `lamp_infinite` | yes |
| world | Game utilities | `beachcombing_force_blizzard` | yes |
| world | Game utilities | `help` | yes |
| world | Game utilities | `quit` | yes |
| world | Scene loader | `scene` | yes |
| world | Spawn a travois | `spawn_travois` | yes |
| map | Position on the in-game map | `map_enablegps` | yes |
| character | Feats | `feat_nightwalker` | yes |
| character | Feats | `feat_settledmind` | yes |
| character | Feats | `feat_snowwalker` | yes |
| character | Feats | `feat_blizzardwalker` | yes |
| character | Feats | `feat_celestialnavigator` | yes |
| character | Feats | `feat_freerunner` | yes |
| character | Feats | `feat_booksmarts` | yes |
| character | Feats | `feat_experttrapper` | yes |
| character | Feats | `feat_coldfusion` | yes |
| character | Feats | `feat_straighttoheart` | yes |
| character | Feats | `feat_efficientmachine` | yes |
| character | Feats | `feat_firemaster` | yes |
| character | Steam achievements | `achievement_unlock` | yes |
| animals | Wolf | `spawn_wolf` | yes |
| animals | Wolf | `spawn_aurorawolf` | yes |
| animals | Wolf | `spawn_wolf_starving` | yes |
| animals | Timberwolf | `spawn_grey_wolf` | yes |
| animals | Timberwolf | `spawn_grey_wolf_aurora` | yes |
| animals | Bear | `spawn_bear` | yes |
| animals | Bear | `spawn_aurorabear` | yes |
| animals | Cougar | `spawn_cougar` | yes |
| animals | Cougar | `spawn_auroracougar` | yes |
| animals | Moose | `spawn_moose` | yes |
| animals | Deer | `spawn_stag` | yes |
| animals | Deer | `spawn_doe` | yes |
| animals | Rabbit | `spawn_rabbit` | yes |
| animals | Ptarmigan | `spawn_ptarmigan` | yes |

### Held back by TLD-Companion

| Command | Its reason | In the game's code |
|---|---|---|
| `set_stamina` | No exact current registration | **no** |
| `force_aurora_duration` | Duration unit / effect lifetime not validated | yes |
| `lock_wind` | Override unit and reliable disable path need consumer trace | yes |
| `feat_set_enabled` | Exact enum-list and active-save persistence contract requires further verification | yes |
| `feat_unlock_all` | Bulk progress includes legacy/special scope; withheld | yes |
| `challenge_complete_all` | Profile-wide challenge mutation; disposable-profile test deferred to Owner | yes |
| `badges_lock_all` | Destructive profile-wide badge reset; disposable-profile test deferred to Owner | yes |
| `xpmode` | Inventory replacement and Custom/Misery semantics require full overload trace and disposable-save test | yes |
| `bearspear` | Story-only equipment | yes |
| `spawn_bear_old` | Story/challenge scope | yes |
| `spawn_bear_challenge` | Story/challenge scope | yes |
| `spawn_wolf_starving_aurora` | No exact current registration | **no** |
| `spawn_cougar_aurora` | No exact current registration | **no** |
| `feat_settlemind` | Misspelled in inventory; actual registered token is feat_settledmind | **no** |
| `scene_name` | Not in ConsoleManager registration capture; builtin/mod registration unresolved | **no** |
| `scene_list` | Not in ConsoleManager registration capture; builtin/mod registration unresolved | **no** |
| `weather:toxic_fog` | Exact enum verified; only current Darkwalker WeatherSet resource found, ordinary Survival applicability not established. | not a command (a choice of one) |
| `feat_masterhunter` | Legacy feat retained in game data; current game localization says it cannot newly unlock through ordinary gameplay. Not admitted to the normal Survival selector. | yes |

### Maps

The scene loader's and the map commands' choices, checked against the game's scenes.

| Command | Value | Its name | In the game |
|---|---|---|---|
| `scene` | `LakeRegion` | Mystery Lake | yes |
| `scene` | `CoastalRegion` | Coastal Highway | yes |
| `scene` | `RuralRegion` | Pleasant Valley | yes |
| `scene` | `WhalingStationRegion` | Desolation Point | yes |
| `scene` | `CrashMountainRegion` | Timberwolf Mountain | yes |
| `scene` | `MarshRegion` | Forlorn Muskeg | yes |
| `scene` | `TracksRegion` | Broken Railroad | yes |
| `scene` | `MountainTownRegion` | Mountain Town | yes |
| `scene` | `RiverValleyRegion` | Hushed River Valley | yes |
| `scene` | `CanneryRegion` | Bleak Inlet | yes |
| `scene` | `AshCanyonRegion` | Ash Canyon | yes |
| `scene` | `BlackrockRegion` | Blackrock | yes |
| `scene` | `AirfieldRegion` | Forsaken Airfield | yes |
| `scene` | `HubRegion` | Transfer Pass | yes |
| `scene` | `MiningRegion` | Zone of Contamination | yes |
| `scene` | `MountainPassRegion` | Sundered Pass | yes |
| `scene` | `DamRiverTransitionZoneB` | Winding River | yes |
| `scene` | `RavineTransitionZone` | Ravine | yes |
| `scene` | `HighwayTransitionZone` | Crumbling Highway | yes |
| `scene` | `BlackrockTransitionZone` | Keeper’s Pass North | yes |
| `scene` | `CanyonRoadTransitionZone` | Keeper’s Pass South | yes |
| `scene` | `LongRailTransitionZone` | Far Range Branch Line | yes |
| `scene` | `PortRemnantRegion` | Port Remnant | yes |
| `map_unlock_region` | `LakeRegion` | Mystery Lake | yes |
| `map_unlock_region` | `CoastalRegion` | Coastal Highway | yes |
| `map_unlock_region` | `RuralRegion` | Pleasant Valley | yes |
| `map_unlock_region` | `WhalingStationRegion` | Desolation Point | yes |
| `map_unlock_region` | `CrashMountainRegion` | Timberwolf Mountain | yes |
| `map_unlock_region` | `MarshRegion` | Forlorn Muskeg | yes |
| `map_unlock_region` | `TracksRegion` | Broken Railroad | yes |
| `map_unlock_region` | `MountainTownRegion` | Mountain Town | yes |
| `map_unlock_region` | `RiverValleyRegion` | Hushed River Valley | yes |
| `map_unlock_region` | `CanneryRegion` | Bleak Inlet | yes |
| `map_unlock_region` | `AshCanyonRegion` | Ash Canyon | yes |
| `map_unlock_region` | `BlackrockRegion` | Blackrock | yes |
| `map_unlock_region` | `AirfieldRegion` | Forsaken Airfield | yes |
| `map_unlock_region` | `HubRegion` | Transfer Pass | yes |
| `map_unlock_region` | `MiningRegion` | Zone of Contamination | yes |
| `map_unlock_region` | `MountainPassRegion` | Sundered Pass | yes |
| `map_unlock_region` | `DamRiverTransitionZoneB` | Winding River | yes |
| `map_unlock_region` | `RavineTransitionZone` | Ravine | yes |
| `map_unlock_region` | `HighwayTransitionZone` | Crumbling Highway | yes |
| `map_unlock_region` | `BlackrockTransitionZone` | Keeper’s Pass North | yes |
| `map_unlock_region` | `CanyonRoadTransitionZone` | Keeper’s Pass South | yes |
| `map_unlock_region` | `LongRailTransitionZone` | Far Range Branch Line | yes |
| `map_unlock_region` | `PortRemnantRegion` | Port Remnant | yes |

### Items

503 item names; those with no gear prefab in this build:

None.
