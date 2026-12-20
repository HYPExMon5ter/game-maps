"""Build The Long Dark's guide data from the game's files.

The guide is what the add-ons show (field guide, crafting and cooking, survival reference,
notes reader, console): every gear item a Survival game can have, the crafting, cooking and
furnishing recipes, the skills, afflictions and feats, and every note with its text. It's
the map pack part `guide` (`games/the-long-dark/guide/`, the shape is in
`docs/research/tld-companion-plan.md`):

    guide.json          the entries, every text by its key
    text/<lang>.json    the texts in each of the app's languages, from the game's own
                        localization (a few words of ours are in `OURS`)
    images/...          the game's own pictures, as webp

Usage:
    python -I tools/mapgen/tld_guide.py --game "<The Long Dark folder>" --out games/the-long-dark

Reading the prefabs takes a few minutes; it's kept in `--work` (default `<out>/build`) by the
game's catalog version, with the bundle index `tld.py` keeps there.

The game's numbers come from its assets and the names of its enums from its IL2CPP
metadata (`il2cpp_metadata.py`), so nothing here hard-codes what the game says. What can't be
read is said: the generator prints what it couldn't name or fill.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
from icons import trim_icon  # noqa: E402
from tld import gear_icon_path, gear_item  # noqa: E402

GUIDE_VERSION = 1
# The app's languages, as the game's localization names them.
LANGUAGES = {"en": "English", "zh-CN": "Simplified Chinese", "ru": "Russian", "es": "Spanish (Spain)", "pt-BR": "Portuguese (Brazil)"}
UNITS_PER = 1e9  # the game's fixed-point weights (per kg) and volumes (per litre)
# The difficulties of Survival (`ExperienceModeType`): an item switched off in all of them
# isn't in Survival; one switched off in some is marked with them.
SURVIVAL_MODES = ["Pilgrim", "Voyageur", "Stalker", "Interloper", "Misery"]
GEAR_ROOT = "Assets/Prefabs/Gear/"
SAFEHOUSE_ICONS = "Assets/ArtAssets/UI/SafehouseInventoryGridIcons/"
CRAFTING_ICONS = "Assets/ArtAssets/UI/CraftingIcons/"
HD_ATLAS = "Assets/ArtAssets/UI/Atlas/Base/Base Atlas_hd.prefab"
SKILL_IMAGES = "Assets/ArtAssets/UI/LogImages/"
# Items whose name in the game's data is another item's, left out rather than shown wrong.
# GEAR_CattailPlant (the cattail in the world) has the Technical Backpack's name and description;
# nothing makes it, no pin is of it, and what the player picks from a cattail is Cat Tail Stalk and
# Cat Tail Head.
WRONG_NAMES = {"GEAR_CattailPlant"}

# The map's pin categories whose pins are of an item lying there.
PIN_ITEM_CATEGORIES = {"gear", "plant"}
# Afflictions only the story has.
STORY_AFFLICTIONS = {"Affliction_Diabetis", "Affliction_HypothermiaRefugee", "Affliction_Concussion", "Affliction_SprainedWristMajor"}
# Afflictions that help rather than harm (risks end in `Risk`).
BENEFICIAL = {"ReducedFatigue", "ImprovedRest", "WarmingUp", "WellFed", "ConditionOverTimeBuff", "EnergyBoost", "SprainProtection",
              "DamageProtection", "CarryCapacityBuff", "FoodStatBuff", "ResistInsomniaBuff", "HeatPadBuff"}
# Pictures: longest side in pixels.
# The game's own words for groups of items (`<category>.<group>` or just the group).
SUBCATEGORY_TEXT = {"clothing.neck": "GAMEPLAY_Neck", "clothing.head": "GAMEPLAY_Head", "clothing.hands": "GAMEPLAY_Hands",
                    "clothing.chest": "GAMEPLAY_Torso", "clothing.legs": "GAMEPLAY_Legs", "clothing.feet": "GAMEPLAY_Feet",
                    "clothing.accessory": "GAMEPLAY_Accessories", "weapons": "GAMEPLAY_RadialWeapons", "lightsources": "GAMEPLAY_RadialLightSources",
                    "tools": "GAMEPLAY_RadialTools", "research": "GAMEPLAY_Books", "bedrolls": "GAMEPLAY_Bedroll"}
MIN_SUBCATEGORY = 3
IMAGE_SIZE = {"items": 256, "decorations": 256, "skills": 128, "skill-art": 512, "afflictions": 128, "feats": 256}
WEBP_QUALITY = 82

# The game's crafting stations (`CraftingLocation`) and the text that names them.
STATIONS = {"Anywhere": ("anywhere", "GAMEPLAY_CraftLocationAnywhere"), "Workbench": ("workbench", None), "Forge": ("forge", "GAMEPLAY_Forge"),
            "AmmoWorkbench": ("ammo_workbench", None), "Fire": ("fire", "GAMEPLAY_Fire"), "FurnitureWorkbench": ("furniture_workbench", None)}
# Inventory categories (`TLD.Gear.GearType`) and the inventory filter that names each.
CATEGORIES = {"Food": ("food", "GAMEPLAY_FilterFoodAndDrink"), "Clothing": ("clothing", "GAMEPLAY_FilterClothing"),
              "Material": ("material", "GAMEPLAY_FilterMaterial"), "Tool": ("tool", "GAMEPLAY_FilterTool"),
              "FirstAid": ("firstaid", "GAMEPLAY_FilterFirstAid"), "Firestarting": ("firestarting", "GAMEPLAY_FilterFirestarting"),
              "Other": ("other", "GAMEPLAY_FilterOther")}

# Words of ours, for what the game has no text for: `guide.<id>` keys.
OURS: dict[str, dict[str, str]] = {}


def ours(key: str, en: str, es: str, pt: str, ru: str, zh: str) -> None:
    OURS[f"guide.{key}"] = {"en": en, "es": es, "pt-BR": pt, "ru": ru, "zh-CN": zh}


ours("station.workbench", "Workbench", "Banco de trabajo", "Bancada", "Верстак", "工作台")
ours("station.ammo_workbench", "Ammunition workbench", "Banco de munición", "Bancada de munição", "Верстак для патронов", "弹药工作台")
ours("station.furniture_workbench", "Woodworking bench", "Banco de carpintería", "Bancada de marcenaria", "Столярный верстак", "木工台")
# Groups of items, from the folders the game keeps them in (where the game has no word).
ours("group.ammo", "Ammunition", "Munición", "Munição", "Боеприпасы", "弹药")
ours("group.arrowcomponents", "Arrow parts", "Piezas de flecha", "Partes de flecha", "Части стрел", "箭矢部件")
ours("group.carcasses", "Carcasses", "Cadáveres", "Carcaças", "Туши", "猎物尸体")
ours("group.face", "Face", "Cara", "Rosto", "Лицо", "面部")
ours("group.firestarters", "Fire starters", "Para encender fuego", "Para acender fogo", "Розжиг", "生火工具")
ours("group.firstaid", "First aid", "Primeros auxilios", "Primeiros socorros", "Первая помощь", "急救")
ours("group.food-fish", "Fish", "Pescado", "Peixe", "Рыба", "鱼")
ours("group.food-hotdrinks", "Hot drinks", "Bebidas calientes", "Bebidas quentes", "Горячие напитки", "热饮")
ours("group.food-recipes", "Dishes", "Platos", "Pratos", "Блюда", "菜肴")
ours("group.fuelsources", "Fuel", "Combustible", "Combustível", "Топливо", "燃料")
ours("group.liquids", "Liquids", "Líquidos", "Líquidos", "Жидкости", "液体")
ours("group.rawmaterials", "Raw materials", "Materias primas", "Matérias-primas", "Сырьё", "原材料")
ours("group.watersupply", "Water", "Agua", "Água", "Вода", "水")
ours("group.collectibles", "Collectibles", "Coleccionables", "Colecionáveis", "Коллекционные предметы", "收藏品")
# Stats the game has no label for.
ours("stat.weight", "Weight", "Peso", "Peso", "Вес", "重量")
ours("stat.decayIndoors", "Condition loss per day indoors", "Pérdida de estado al día en interiores", "Perda de condição por dia em ambientes fechados", "Износ в день в помещении", "室内每日状态损耗")
ours("stat.decayOutdoors", "Condition loss per day outdoors", "Pérdida de estado al día en exteriores", "Perda de condição por dia ao ar livre", "Износ в день на улице", "室外每日状态损耗")
ours("stat.decay", "Condition loss per day", "Pérdida de estado al día", "Perda de condição por dia", "Износ в день", "每日状态损耗")
ours("stat.wornDecayIndoors", "Wear per day worn indoors", "Desgaste al día puesto en interiores", "Desgaste por dia vestido em ambientes fechados", "Износ в день при носке в помещении", "室内穿着每日磨损")
ours("stat.wornDecayOutdoors", "Wear per day worn outdoors", "Desgaste al día puesto en exteriores", "Desgaste por dia vestido ao ar livre", "Износ в день при носке на улице", "室外穿着每日磨损")
ours("stat.caloriesPerKg", "Calories per kg", "Calorías por kg", "Calorias por kg", "Калорий на кг", "每千克卡路里")
ours("stat.foodPoisoning", "Food poisoning risk", "Riesgo de intoxicación", "Risco de intoxicação alimentar", "Риск пищевого отравления", "食物中毒风险")
ours("stat.vitaminC", "Vitamin C", "Vitamina C", "Vitamina C", "Витамин C", "维生素C")
ours("stat.hydration", "Hydration", "Hidratación", "Hidratação", "Утоление жажды", "补水")
ours("stat.warmthWet", "Warmth when wet", "Calor mojado", "Calor quando molhado", "Тепло во влажном состоянии", "潮湿时保暖")
ours("stat.layers", "Layers", "Capas", "Camadas", "Слои", "层数")
ours("stat.dryTime", "Drying per hour by a fire", "Secado por hora junto al fuego", "Secagem por hora perto do fogo", "Высыхание в час у огня", "火边每小时干燥")
ours("stat.burnTime", "Burn time", "Tiempo de combustión", "Tempo de queima", "Время горения", "燃烧时间")
ours("stat.heat", "Heat", "Calor", "Calor", "Тепло", "热量")
ours("stat.fireStartChance", "Fire starting chance", "Probabilidad de encender fuego", "Chance de acender fogo", "Шанс разжечь огонь", "生火几率")
ours("stat.fireStartTime", "Fire starting time", "Tiempo para encender fuego", "Tempo para acender fogo", "Время разжигания", "生火时间")
ours("stat.tinder", "Tinder", "Yesca", "Isca", "Трут", "引火物")
ours("stat.usesPerItem", "Wear per use", "Desgaste por uso", "Desgaste por uso", "Износ за использование", "每次使用损耗")
ours("stat.conditionGain", "Condition restored", "Estado recuperado", "Condição recuperada", "Восстановление состояния", "恢复状态")
ours("stat.antibiotics", "Treats infection", "Trata la infección", "Trata infecção", "Лечит инфекцию", "治疗感染")
ours("stat.painkiller", "Kills pain", "Calma el dolor", "Alivia a dor", "Снимает боль", "止痛")
ours("stat.bandage", "Stops bleeding", "Detiene la hemorragia", "Estanca o sangramento", "Останавливает кровотечение", "止血")
ours("stat.sutures", "Closes wounds", "Cierra heridas", "Fecha feridas", "Зашивает раны", "缝合伤口")
ours("stat.sprains", "Steadies sprains", "Estabiliza esguinces", "Estabiliza entorses", "Фиксирует растяжения", "固定扭伤")
ours("stat.cleansWounds", "Cleans wounds", "Limpia heridas", "Limpa feridas", "Очищает раны", "清洁伤口")
ours("stat.damage", "Damage", "Daño", "Dano", "Урон", "伤害")
ours("stat.clipSize", "Magazine", "Cargador", "Carregador", "Магазин", "弹匣容量")
ours("stat.struggleDamage", "Struggle damage", "Daño en forcejeo", "Dano em luta", "Урон в схватке", "搏斗伤害")
ours("stat.craftTime", "Crafting and repair time", "Tiempo de fabricación y reparación", "Tempo de fabricação e reparo", "Время изготовления и ремонта", "制作和修理时间")
ours("stat.craftSkill", "Crafting and repair chance", "Probabilidad de fabricación y reparación", "Chance de fabricação e reparo", "Шанс изготовления и ремонта", "制作和修理几率")
ours("stat.harvestTime", "Harvest time per kg of meat", "Tiempo de despiece por kg de carne", "Tempo de coleta por kg de carne", "Время разделки на кг мяса", "每千克肉的切割时间")
ours("stat.capacity", "Capacity", "Capacidad", "Capacidade", "Вместимость", "容量")
ours("stat.lightTime", "Light time", "Duración de la luz", "Duração da luz", "Время свечения", "照明时间")
ours("stat.fuelPerHour", "Fuel per hour", "Combustible por hora", "Combustível por hora", "Расход топлива в час", "每小时燃料")
ours("stat.researchHours", "Hours to read", "Horas de lectura", "Horas de leitura", "Часов на чтение", "阅读时长")
ours("stat.skillPoints", "Skill points", "Puntos de habilidad", "Pontos de habilidade", "Очки навыка", "技能点")
ours("stat.bedWarmth", "Warmth while sleeping", "Calor al dormir", "Calor ao dormir", "Тепло во сне", "睡眠时保暖")
ours("stat.carryBonus", "Carry capacity", "Capacidad de carga", "Capacidade de carga", "Грузоподъёмность", "负重能力")
ours("stat.catchChance", "Catch chance", "Probabilidad de captura", "Chance de captura", "Шанс улова", "捕获几率")
ours("stat.wolfFlee", "Wolves flee more often", "Los lobos huyen más", "Lobos fogem mais", "Волки чаще убегают", "狼更易逃跑")
ours("stat.fishingHoleTime", "Time to clear a fishing hole", "Tiempo para abrir un agujero de pesca", "Tempo para abrir um buraco de pesca", "Время расчистки лунки", "清理冰洞时间")
ours("stat.purifies", "Purifies water", "Potabiliza agua", "Purifica água", "Очищает воду", "净化水")
ours("stat.becomes", "Cures into", "Se cura en", "Cura em", "Превращается в", "风干后变为")
# Affliction details.
ours("affliction.duration", "Lasts", "Dura", "Dura", "Длительность", "持续时间")
ours("affliction.restHours", "Rest needed", "Descanso necesario", "Descanso necessário", "Нужен отдых", "需要休息")
ours("affliction.conditionLoss", "Condition loss per hour", "Pérdida de estado por hora", "Perda de condição por hora", "Потеря состояния в час", "每小时状态损失")


# --- texts ---------------------------------------------------------------------------------


PLACEHOLDER = re.compile(r"\{([^{}]+)\}")


class Texts:
    """The game's texts in every language, and which of them the guide uses."""

    def __init__(self, tables: dict[str, dict[str, str]]):
        self.tables = tables
        self.used: dict[str, dict[str, str]] = {}
        self.unfilled: set[str] = set()

    def key(self, key: str | None) -> str | None:
        """`key` if the game has text for it (in English at least), else None."""
        if not key:
            return None
        if key in OURS:
            self.used[key] = OURS[key]
            return key
        if self.tables["en"].get(key, "").strip():
            self.used[key] = {lang: self.tables[lang].get(key) or self.tables["en"][key] for lang in LANGUAGES}
            return key
        return None

    def first(self, *keys: str | None) -> str | None:
        return next((k for k in map(self.key, keys) if k), None)

    def filled(self, key: str | None, values: dict[str, str], suffix: str) -> str | None:
        """A text of the game's with its `{placeholders}` filled in, as the game would show it,
        under a key of its own (`<key>#<suffix>`)."""
        if not self.key(key):
            return None
        out = {}
        for lang, text in self.used[key].items():
            def fill(m, lang=lang):
                name = m.group(1)
                if name in values:
                    return values[name]
                self.unfilled.add(f"{key}: {{{name}}}")
                return m.group(0)
            out[lang] = PLACEHOLDER.sub(fill, text)
        if all(out[lang] == self.used[key][lang] for lang in out):
            return key
        filled = f"{key}#{suffix}"
        self.used[filled] = out
        return filled

    def tables_out(self) -> dict[str, dict[str, str]]:
        return {lang: {k: v[lang].replace("\r\n", "\n").strip() for k, v in sorted(self.used.items())} for lang in LANGUAGES}


# --- numbers -------------------------------------------------------------------------------


def num(v: float, digits: int = 2) -> float | int:
    r = round(float(v), digits)
    return int(r) if r == int(r) else r


def pct(v: float) -> str:
    return f"{num(v)}%"


def comp(item: dict, cls: str) -> dict | None:
    c = item["components"].get(cls)
    return c if c and c.get("m_Enabled", 1) else None


# --- items ---------------------------------------------------------------------------------


def is_dummy(gid: str, data: dict) -> bool:
    """A stand-in the game uses in place of an item: marked as one, or named as one without the
    mark (`GEAR_CookingPotDummy`, a second Cooking Pot nothing makes and no pin is of)."""
    return bool(data.get("m_GearDummyType")) or gid.endswith("Dummy")


def stat(texts: Texts, sid: str, value=None, unit: str | None = None, label: str | None = None) -> dict:
    out = {"id": sid, "label": texts.first(label, f"guide.stat.{sid}")}
    if value is not None:
        out["value"] = num(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else value
    if unit:
        out["unit"] = unit
    return out


def item_stats(item: dict, texts: Texts) -> list[dict]:
    """What the game shows of an item, read from its components (units: see the docs)."""
    data, s = item["data"], []

    def add(sid, value=None, unit=None, label=None, keep_zero=False):
        if value is None or (value == 0 and not keep_zero) or value is False:
            return
        s.append(stat(texts, sid, None if value is True else value, unit, label))

    food, cloth = comp(item, "FoodItem"), comp(item, "ClothingItem")
    if food:
        add("calories", food["m_CaloriesTotal"], "cal", "GAMEPLAY_Calories")
        if fw := comp(item, "FoodWeight"):
            add("caloriesPerKg", fw["m_CaloriesPerKG"], "cal/kg")
        add("hydration", food.get("m_ReduceThirst"), "%")
        vitamin = sum(n.get("m_Amount", 0) for n in food.get("m_Nutrients") or [] if isinstance(n, dict))
        add("vitaminC", vitamin)
        add("foodPoisoning", food["m_ChanceFoodPoisoning"] if food.get("m_IsRawMeat") else 0, "%")
        add("decayIndoors", food["m_DailyHPDecayInside"], "%/day")
        add("decayOutdoors", food["m_DailyHPDecayOutside"], "%/day")
    if cloth:
        add("warmth", cloth["m_Warmth"], "C", "GAMEPLAY_Warmth", keep_zero=True)
        add("warmthWet", cloth["m_WarmthWhenWet"], "C")
        add("windproof", cloth["m_Windproof"], "C", "GAMEPLAY_Windproofness", keep_zero=True)
        add("waterproof", cloth["m_Waterproofness"] * 100, "%", "GAMEPLAY_Waterproofness", keep_zero=True)
        add("protection", cloth["m_Toughness"], "%", "GAMEPLAY_ClothingProtection", keep_zero=True)
        add("mobility", -cloth["m_SprintBarReductionPercent"], "%", "GAMEPLAY_Mobility", keep_zero=True)
        add("wornDecayIndoors", cloth["m_DailyHPDecayWhenWornInside"], "%/day")
        add("wornDecayOutdoors", cloth["m_DailyHPDecayWhenWornOutside"], "%/day")
        add("dryTime", cloth["m_DryPercentPerHour"], "%/h")
    if not food and not cloth:
        add("decay", data.get("m_DailyHPDecay"), "%/day")
    if fuel := comp(item, "FuelSourceItem"):
        add("burnTime", fuel["m_BurnDurationHours"] * 60, "min")
        add("heat", fuel["m_HeatIncrease"], "C")
        add("fireStartChance", fuel["m_FireStartSkillModifier"], "%")
        add("tinder", bool(fuel.get("m_IsTinder")))
    if fs := comp(item, "FireStarterItem"):
        add("fireStartChance", fs["m_FireStartSkillModifier"], "%")
        add("fireStartTime", fs["m_FireStartDurationModifier"], "s")
        add("usesPerItem", fs["m_ConditionDegradeOnUse"], "%")
    if aid := comp(item, "FirstAidItem"):
        add("conditionGain", aid["m_HPIncrease"], "%")
        add("antibiotics", bool(aid["m_ProvidesAntibiotics"]))
        add("painkiller", bool(aid["m_KillsPain"]))
        add("bandage", bool(aid["m_AppliesBandage"]))
        add("sutures", bool(aid["m_AppliesSutures"]))
        add("sprains", bool(aid["m_StabalizesSprains"]))
        add("cleansWounds", bool(aid["m_CleansWounds"]))
    if gun := comp(item, "GunItem"):
        add("damage", gun["m_DamageHP"], "hp")
        add("clipSize", gun["m_ClipSize"])
    if arrow := comp(item, "ArrowItem"):
        add("damage", arrow["m_VictimDamage"], "hp")
    if spear := comp(item, "BearSpearItem"):
        add("damage", spear["m_DamageDealt"], "hp")
    if sb := comp(item, "StruggleBonus"):
        add("struggleDamage", sb["m_DamageScalePercent"], "x")
    if tools := comp(item, "ToolsItem"):
        add("craftTime", tools["m_CraftingAndRepairTimeModifier"], "x")
        add("craftSkill", tools["m_CraftingAndRepairSkillModifier"], "%")
    if bh := comp(item, "BodyHarvestItem"):
        add("harvestTime", bh["m_HarvestMeatMinutesPerKG"], "min")
    if deg := comp(item, "DegradeOnUse"):
        add("usesPerItem", deg["m_DegradeHP"], "%")
    if ice := comp(item, "IceFishingHoleClearItem"):
        add("fishingHoleTime", ice["m_NumGameMinutesToClear"], "min")
    if liquid := comp(item, "LiquidItem"):
        add("capacity", (liquid.get("m_LiquidCapacity") or 0) / UNITS_PER, "L")
    if water := comp(item, "WaterSupply"):
        add("capacity", water["m_VolumeInLiters"], "L")
    if flask := comp(item, "TLD.Gear.InsulatedFlask"):
        add("capacity", (flask.get("m_Capacity") or 0) / UNITS_PER, "L")
    if pot := comp(item, "CookingPotItem"):
        add("capacity", (pot.get("m_WaterCapacity") or 0) / UNITS_PER, "L")
    for cls, field in (("TorchItem", "m_BurnLifetimeMinutes"), ("FlareItem", "m_BurnLifetimeMinutes")):
        if light := comp(item, cls):
            add("lightTime", light[field], "min")
    if lamp := comp(item, "TLD.Gear.KeroseneLampItem"):
        add("capacity", lamp["m_MaxFuel"] / UNITS_PER, "L")
        add("fuelPerHour", lamp["m_FuelBurnPerHour"] / UNITS_PER, "L/h")
    if research := comp(item, "ResearchItem"):
        add("researchHours", research["m_TimeRequirementHours"], "h")
        add("skillPoints", research["m_SkillPoints"])
    if bed := comp(item, "Bed"):
        add("bedWarmth", bed["m_WarmthBonusCelsius"], "C")
    if carry := comp(item, "CarryingCapacityBuff"):
        values = carry.get("m_CarryingCapacityBuffValues") or {}
        add("carryBonus", (values.get("m_MaxCarryCapacityBuff") or 0) / UNITS_PER if isinstance(values, dict) else 0, "kg")
    if lure := comp(item, "TLD.Gameplay.Fishing.LureItem"):
        add("catchChance", lure["m_CatchModifier"], "%")
    if wolf := comp(item, "WolfIntimidationBuff"):
        add("wolfFlee", wolf["m_IncreaseFleePercentagePoints"], "%")
    if purify := comp(item, "PurifyWater"):
        add("purifies", purify["m_LitersPurify"], "L")
    return s


def survival_modes(item: dict, modes: dict[int, str]) -> tuple[bool, list[str]]:
    """(in Survival at all, the difficulties that leave it out)."""
    off = set()
    if d := comp(item, "DisableObjectForXPMode"):
        off |= {modes.get(m) for m in d.get("m_XPModesToDisable") or []}
    if e := comp(item, "EnableObjectForXPMode"):
        on = {modes.get(m) for m in e.get("m_XPModesToEnable") or []}
        off |= set(SURVIVAL_MODES) - on
    if t := comp(item, "ToolsItem"):
        if t.get("m_AppearInStoryOnly"):
            off |= set(SURVIVAL_MODES)
    missing = [m for m in SURVIVAL_MODES if m in off]
    return len(missing) < len(SURVIVAL_MODES), missing


# --- the guide -----------------------------------------------------------------------------


class Guide:
    def __init__(self, raw: dict, texts: Texts, enums: dict[str, dict[int, str]], pins: list[dict]):
        self.raw, self.texts, self.enums = raw, texts, enums
        self.gear: dict[str, dict] = {k: v for k, v in raw["gear"].items() if "data" in v}
        self.data_items: dict[str, str] = raw.get("dataItems", {})
        self.images: dict[str, tuple[str, tuple[str, ...]]] = {}  # guide image path -> (kind, sources)
        self.warnings: list[str] = []
        pin_names: dict[str, set[str]] = defaultdict(set)
        # Loot and plants the map has no picture for (books, spray paint, cured hides, lichen):
        # their pins carry only the item's English name.
        self.unpictured: set[str] = set()
        for pin in pins:
            if (icon := pin.get("icon") or "").startswith("game:item-"):
                pin_names[icon.removeprefix("game:item-")].add(pin["name"])
            elif not icon and pin.get("category") in PIN_ITEM_CATEGORIES:
                self.unpictured.add(pin["name"])
        self.pin_names = pin_names
        self.items: dict[str, dict] = {}
        # The item that holds each powder and liquid (`POWDER_Gunpowder` -> the gunpowder can),
        # the bare liquid first (water is `GEAR_WaterSupplyPotable`, not a bottle of it). A
        # drink holds its own: the cooking pot's broth, which stews are made with.
        self.holders: dict[str, str] = {}
        def bare(item: dict) -> bool:
            return (c := comp(item, "WaterSupply")) is not None and not c.get("m_VolumeInLiters")

        for gid, item in sorted(self.gear.items(), key=lambda kv: (not bare(kv[1]), len(kv[0]), kv[0])):
            for cls, field in (("TLD.Gear.PowderItem", "m_Type"), ("LiquidItem", "m_LiquidType"), ("WaterSupply", "m_LiquidType"),
                               ("TLD.Gear.DrinkItem", "m_LiquidType")):
                if (c := comp(item, cls)) and c.get(field):
                    self.holders.setdefault(c[field], gid)

    def item_id(self, name: str | None) -> str | None:
        """An item's id from what a reference named (a prefab, or its `GearItemData`)."""
        if not name:
            return None
        name = self.data_items.get(name, name)
        return name if name in self.gear else None

    def image(self, kind: str, name: str, *sources: str) -> str:
        """The guide's path of a picture, made from the first of `sources` the game has."""
        path = f"images/{kind}/{name}.webp"
        self.images[path] = (kind, sources)
        return path

    def item_image(self, gid: str) -> str:
        """An item's inventory picture: the one its icon data names, else by the item's id in
        the inventory, safehouse or crafting art, else by its name's key in the inventory art
        (the gold nugget's is `ico_GearItem__Ep4GoldNugget`, after `GAMEPLAY_Ep4GoldNugget`)."""
        name = gear_item(gid)
        data = self.gear[gid]["data"]
        sources = [f"icondata:{data['m_Name']}"] if data.get("m_IconData") else []
        sources += [gear_icon_path(gid), f"{SAFEHOUSE_ICONS}ico_GearItem__{name}.png", f"{CRAFTING_ICONS}ico_CraftItem__{name}.png"]
        if (key := data.get("m_LocalizedName") or "").startswith("GAMEPLAY_"):
            sources.append(gear_icon_path(key.removeprefix("GAMEPLAY_")))
        return self.image("items", gid, *sources)

    # items

    def build_items(self) -> list[dict]:
        types = self.enums["GearType"]
        modes = self.enums["ExperienceModeType"]
        story = self.story_only()
        out = {}
        for gid, item in sorted(self.gear.items()):
            data = item["data"]
            if comp(item, "NarrativeCollectibleItem") or is_dummy(gid, data) or gid.startswith(story) or gid in WRONG_NAMES:
                continue
            in_survival, missing = survival_modes(item, modes)
            name = self.texts.key(data.get("m_LocalizedName"))
            if not in_survival or not name:
                continue
            flags = data.get("m_Type") or 0
            gtype = next((types[b] for b in sorted(types) if flags & b), "Other")
            category, _ = CATEGORIES[gtype]
            entry = {
                "id": gid,
                "name": name,
                "description": self.texts.key(data.get("m_LocalizedDescription")),
                "category": category,
                "subcategory": self.subcategory(item, category),
                "weightKg": num((data.get("m_BaseWeight") or 0) / UNITS_PER, 3),
                "stats": item_stats(item, self.texts),
            }
            if powder := comp(item, "TLD.Gear.PowderItem"):  # a can weighs what's in it too
                entry["weightKg"] = num(entry["weightKg"] + powder["m_Weight"] / UNITS_PER, 3)
            if fw := comp(item, "FoodWeight"):
                entry["weightKg"] = [num(fw["m_MinWeight"] / UNITS_PER, 3), num(fw["m_MaxWeight"] / UNITS_PER, 3)] \
                    if isinstance(fw["m_MinWeight"], (int, float)) else entry["weightKg"]
            entry["image"] = self.item_image(gid)
            if pins := sorted(self.pin_names.get(gear_item(gid), ())):
                entry["pinNames"] = pins
            if missing:
                entry["notIn"] = missing
            entry.update(self.item_extras(item))
            out[gid] = {k: v for k, v in entry.items() if v not in (None, [], {})}
        # A group of one or two isn't worth a heading: those items sit in their category.
        sizes = defaultdict(int)
        for e in out.values():
            sizes[e.get("subcategory")] += 1
        for e in out.values():
            if sizes[e.get("subcategory")] < MIN_SUBCATEGORY and not e.get("subcategory", "").startswith("clothing."):
                e.pop("subcategory", None)
        self.items = out
        self.group_variants()
        self.name_unpictured_pins()
        return list(out.values())

    def name_unpictured_pins(self) -> None:
        """Pins without a picture are the item of their name, where one card has that name."""
        by_name: dict[str, list[str]] = defaultdict(list)
        for gid, e in self.items.items():
            if "variantOf" not in e:
                by_name[self.texts.used[e["name"]]["en"]].append(gid)
        for name in sorted(self.unpictured):
            ids = by_name.get(name, [])
            if len(ids) == 1:
                e = self.items[ids[0]]
                e["pinNames"] = sorted({*e.get("pinNames", ()), name})
            else:
                self.warnings.append(f"pins named {name!r} are of {len(ids)} items")

    def subcategory(self, item: dict, category: str) -> str | None:
        """Clothing by where it's worn, as the game's clothing screen has it; the rest by the
        folder the game keeps it in, where that says more than the category."""
        if cloth := comp(item, "ClothingItem"):
            if region := self.enums["ClothingRegion"].get(cloth["m_Region"]):
                return f"clothing.{region.lower()}"
        parts = os.path.dirname(item["path"][len(GEAR_ROOT):]).split("/")
        name = "-".join(p.lower() for p in parts[:2] if p) if parts[0] == "Food" else parts[0].lower()
        if name in ("misc", "mission", "", category, f"{category}s", "food"):
            return None
        return f"{category}.{name}"

    def story_only(self) -> tuple[str, ...]:
        """Items only the story makes: what only story blueprints craft, with nothing of it
        lying around in Survival (no pins). Their broken and story forms share the prefix
        (`GEAR_BearSpear`, `GEAR_BearSpearBroken`, `GEAR_BearSpearStory`)."""
        story: dict[str, bool] = {}
        for b in self.raw["blueprints"].values():
            if gid := self.item_id(b.get("m_CraftedResultGear")):
                story[gid] = story.get(gid, True) and bool(b.get("m_AppearsInStoryOnly"))
        return tuple(sorted(g for g, only in story.items() if only and not self.pin_names.get(gear_item(g))))

    def item_extras(self, item: dict) -> dict:
        """What can be done with an item besides using it: harvest it, repair it, let it cure."""
        extras = {}
        if h := comp(item, "Harvest"):
            yields = [{"item": i, "count": n} for g, n in zip(h.get("m_YieldGear") or [], h.get("m_YieldGearUnits") or [])
                      if (i := self.item_id(g))]
            if yields:
                extras["harvest"] = {"minutes": h["m_DurationMinutes"], "yields": yields,
                                     "tools": [t for g in h.get("m_RequiredTools") or [] if (t := self.item_id(g))]}
        if r := comp(item, "Repairable"):
            needs = [{"item": i, "count": n} for g, n in zip(r.get("m_RequiredGear") or [], r.get("m_RequiredGearUnits") or [])
                     if (i := self.item_id(g))]
            extras["repair"] = {"minutes": r["m_DurationMinutes"], "inputs": needs, "condition": num(r["m_ConditionIncrease"]),
                                "tools": [t for g in r.get("m_RepairToolChoices") or [] if (t := self.item_id(g))]}
        if e := comp(item, "EvolveItem"):
            if into := self.item_id(e.get("m_GearItemToBecome")):
                extras["becomes"] = {"item": into, "days": num(e["m_TimeToEvolveGameDays"]), "indoors": bool(e.get("m_RequireIndoors"))}
        if research := comp(item, "ResearchItem"):
            skill = self.enums["SkillType"].get(research["m_SkillType"])
            if skill:
                extras["skill"] = skill
        return extras

    def group_variants(self) -> None:
        """Items the game names the same are one card: the first by id carries the others."""
        by_name: dict[tuple[str, str], list[str]] = defaultdict(list)
        for gid, e in self.items.items():
            by_name[(e["name"], e["category"])].append(gid)
        for ids in by_name.values():
            if len(ids) < 2:
                continue
            ids.sort(key=lambda i: (len(i), i))
            self.items[ids[0]]["variants"] = ids[1:]
            for other in ids[1:]:
                self.items[other]["variantOf"] = ids[0]

    def categories(self) -> list[dict]:
        out = {}
        for gtype, (cid, key) in CATEGORIES.items():
            if any(e["category"] == cid for e in self.items.values()):
                out[cid] = {"id": cid, "name": self.texts.key(key)}
        for e in sorted(self.items.values(), key=lambda e: e.get("subcategory", "")):
            if (sub := e.get("subcategory")) and sub not in out:
                group = sub.split(".", 1)[1]
                out[sub] = {"id": sub, "name": self.texts.first(SUBCATEGORY_TEXT.get(sub), SUBCATEGORY_TEXT.get(group), f"guide.group.{group}"),
                            "parent": e["category"]}
                if not out[sub]["name"]:
                    self.warnings.append(f"no name for the group {sub}")
        return list(out.values())

    # recipes

    def station(self, location: int) -> str:
        name = self.enums["CraftingLocation"].get(location, "Anywhere")
        return STATIONS.get(name, ("anywhere", None))[0]

    def difficulties(self) -> list[dict]:
        """The Survival difficulties `notIn` names, with the game's names for them."""
        return [{"id": m, "name": self.texts.key(f"GAMEPLAY_{m}") or m} for m in SURVIVAL_MODES]

    def stations(self) -> list[dict]:
        out = []
        for name, (sid, key) in STATIONS.items():
            out.append({"id": sid, "name": self.texts.first(key, f"guide.station.{sid}")})
        return out

    def in_survival(self, blueprint: dict) -> bool:
        off = {self.enums["ExperienceModeType"].get(m) for m in blueprint.get("m_XPModesToDisable") or []}
        return not blueprint.get("m_AppearsInStoryOnly") and not all(m in off for m in SURVIVAL_MODES)

    def inputs(self, bid: str, b: dict) -> list[dict]:
        """What a blueprint takes."""
        inputs = []
        for need in b.get("m_RequiredGear") or []:
            # By count, or (a dish's meat, fruit or vegetables) by weight.
            if item := self.item_id(need.get("m_Item")):
                if self.enums["Units"].get(need.get("m_Units", 0)) == "Kilograms":
                    inputs.append({"item": item, "kg": num(need["m_Weight"] / UNITS_PER, 3)})
                else:
                    inputs.append({"item": item, "count": need["m_Count"]})
            else:
                self.warnings.append(f"{bid}: input {need.get('m_Item')} isn't an item")
        # Powders and liquids are measured, from the item that holds them.
        for powder in b.get("m_RequiredPowder") or []:
            if item := self.holders.get(powder["m_Powder"]):
                inputs.append({"item": item, "kg": num(powder["m_Quantity"] / UNITS_PER, 3)})
            else:
                self.warnings.append(f"{bid}: no item holds {powder['m_Powder']}")
        for liquid in b.get("m_RequiredLiquid") or []:
            if item := self.holders.get(liquid["m_Liquid"]):
                inputs.append({"item": item, "liters": num(liquid["m_Volume"] / UNITS_PER, 3)})
            else:
                self.warnings.append(f"{bid}: no item holds {liquid['m_Liquid']}")
        return inputs

    def build_recipes(self) -> tuple[list[dict], list[dict]]:
        skills = self.enums["SkillType"]
        recipes, decorations = [], {}
        for bid, b in sorted(self.raw["blueprints"].items()):
            if "m_DishBlueprint" in b or not self.in_survival(b):  # a cooking pot's: `dishes`
                continue
            inputs = self.inputs(bid, b)
            tools = [t for t in [self.item_id(b.get("m_RequiredTool")), *map(self.item_id, b.get("m_OptionalTools") or [])] if t]
            requires = {}
            if b.get("m_RequiresLight"):
                requires["light"] = True
            if b.get("m_RequiresLitFire"):
                requires["litFire"] = True
            if b.get("m_Locked") and not b.get("m_IgnoreLockInSurvival"):
                requires["unlock"] = True
            if (skill := skills.get(b.get("m_AppliedSkill", -1))) and skill != "None":
                requires["skill"] = skill
            recipe = {"id": bid, "kind": "craft", "inputs": inputs, "tools": tools, "station": self.station(b["m_RequiredCraftingLocation"]),
                      "minutes": b["m_DurationMinutes"]}
            if deco := b.get("decoration"):
                did = deco.get("prefab") or bid
                recipe["kind"] = "furnish"
                recipe["output"] = {"decoration": did, "count": b.get("m_CraftedResultCount") or 1}
                decorations[did] = self.decoration(did, deco, b)
            elif out := self.item_id(b.get("m_CraftedResultGear")):
                recipe["output"] = {"item": out, "count": b.get("m_CraftedResultCount") or 1}
            else:
                self.warnings.append(f"{bid}: makes {b.get('m_CraftedResultGear')}, not an item")
                continue
            if (improved := skills.get(b.get("m_ImprovedSkill", -1))) and improved != "None":
                recipe["improvesSkill"] = improved
            if requires:
                recipe["requires"] = requires
            recipes.append(recipe)
        recipes += self.dishes() + self.cooking()
        return recipes, list(decorations.values())

    def dishes(self) -> list[dict]:
        """The cooking pot's recipes (Tales from the Far Territory): what goes into the pot or
        skillet over a lit fire for the uncooked dish, which then cooks like any food
        (`cooking`), from the Cooking level each asks. Most are learned in the game first
        (`UnlockType` other than `Unlocked`)."""
        skills, unlocks = self.enums["SkillType"], self.enums["UnlockType"]
        out = []
        for rid, r in sorted(self.raw["blueprints"].items()):
            dish = r.get("dish")
            if "m_DishBlueprint" not in r or not r.get("m_Enabled", 1):
                continue
            if dish is None or not self.in_survival(dish):
                if dish is None:
                    self.warnings.append(f"{rid}: no dish blueprint")
                continue
            made = self.item_id(dish.get("m_CraftedResultGear"))
            if not made:
                self.warnings.append(f"{rid}: makes {dish.get('m_CraftedResultGear')}, not an item")
                continue
            requires: dict = {"litFire": True} if dish.get("m_RequiresLitFire") else {}
            if unlocks.get(r.get("m_UnlockRule", 0)) != "Unlocked":
                requires["unlock"] = True
            if (skill := skills.get(dish.get("m_AppliedSkill", -1))) and skill != "None":
                requires["skill"] = skill
                requires["skillLevel"] = r.get("m_RequiredSkillLevel") or 1
            recipe = {"id": rid, "kind": "cook", "inputs": self.inputs(rid, dish),
                      "tools": [t for t in map(self.item_id, r.get("m_AllowedCookingPots") or []) if t],
                      "minutes": dish["m_DurationMinutes"], "output": {"item": made, "count": dish.get("m_CraftedResultCount") or 1}}
            if (improved := skills.get(dish.get("m_ImprovedSkill", -1))) and improved != "None":
                recipe["improvesSkill"] = improved
            if requires:
                recipe["requires"] = requires
            out.append(recipe)
        return out

    def decoration(self, did: str, deco: dict, blueprint: dict) -> dict:
        entry = {"id": did, "name": self.texts.key(deco.get("m_DisplayName")), "description": self.texts.key(deco.get("m_Description")),
                 "category": (self.enums["DecorationCategory"].get(deco.get("m_Category")) or "").lower() or None,
                 "weightKg": num((deco.get("m_Weight") or 0) / UNITS_PER, 3)}
        if icons := [i for i in (deco.get("m_IconReference"), blueprint.get("m_CraftingIcon")) if i]:
            entry["image"] = self.image("decorations", did, *icons)
        return {k: v for k, v in entry.items() if v not in (None, "")}

    def cooking(self) -> list[dict]:
        out = []
        for gid in sorted(self.items):
            cook = comp(self.gear[gid], "Cookable")
            if not cook or not (into := self.item_id(cook.get("m_CookedPrefab"))) or into == gid:
                continue
            recipe = {"id": f"cook:{gid}", "kind": "cook", "inputs": [{"item": gid, "count": cook.get("m_NumUnitsRequired") or 1}],
                      "output": {"item": into, "count": 1}, "tools": [], "station": "fire", "minutes": num(cook["m_CookTimeMinutes"])}
            if (water := (cook.get("m_PotableWaterRequired") or 0) / UNITS_PER) and (holder := self.holders.get("LIQUID_WaterPotable")):
                recipe["inputs"].append({"item": holder, "liters": num(water, 3)})
            if cook.get("m_ReadyTimeMinutes"):
                recipe["readyMinutes"] = num(cook["m_ReadyTimeMinutes"])
            out.append(recipe)
        return out

    # skills

    def build_skills(self, sprites: dict[str, str]) -> list[dict]:
        skills = self.raw["skills"]
        manager = skills.get("SkillsManager", {})
        tier_names = manager.get("m_TierNames") or []
        out = []
        for cls, s in sorted(skills.items(), key=lambda kv: kv[1].get("m_SkillType", 99) if isinstance(kv[1], dict) else 99):
            if not cls.startswith("Skill_"):
                continue
            sid = self.enums["SkillType"].get(s["m_SkillType"], cls[6:])
            icon = s.get("m_SkillIcon")
            if icon not in sprites:  # a skill whose art isn't in the game: not in Survival yet
                self.warnings.append(f"skill {sid}: no icon {icon} in the game's atlas, left out")
                continue
            levels = []
            for i, points in enumerate(s.get("m_TierPoints") or []):
                values = skill_values(s, i, self.texts)
                benefit = (s.get("m_TierLocalizedBenefits") or [None] * 5)[i]
                levels.append({"level": i + 1, "points": points,
                               "name": self.texts.key(tier_names[i]) if i < len(tier_names) else None,
                               "benefits": [k for k in [self.texts.filled(benefit, values, f"{sid}{i + 1}")] if k],
                               "description": self.texts.key((s.get("m_TierLocalizedDescriptions") or [None] * 5)[i])})
            entry = {"id": sid, "name": self.texts.key(s["m_LocalizedDisplayName"]),
                     "description": self.texts.first(f"GAMEPLAY_{sid}Description", f"{s['m_LocalizedDisplayName']}Description"),
                     "icon": self.image("skills", sid, f"sprite:{icon}"),
                     "levels": [{k: v for k, v in level.items() if v is not None} for level in levels]}
            if art := s.get("m_SkillImage"):
                entry["art"] = self.image("skill-art", sid, f"{SKILL_IMAGES}{art}.png")
            out.append({k: v for k, v in entry.items() if v})
        return out

    # feats

    def build_feats(self) -> list[dict]:
        out = []
        for cls, f in sorted(self.raw["feats"].items(), key=lambda kv: kv[1]["m_FeatType"]):
            fid = self.enums["FeatType"].get(f["m_FeatType"], cls[5:])
            values = feat_values(fid, f)
            entry = {"id": fid, "name": self.texts.key(f["m_LocalizedDisplayName"]),
                     "description": self.texts.filled(f.get("m_LocalizedDescription"), values, fid),
                     "requirement": self.texts.filled(f.get("m_LocalizedShortDescription"), values, fid),
                     "benefit": self.texts.filled(f.get("m_LocalizedBonusDescription"), values, fid)}
            if badge := f.get("m_UnlockedBadge"):
                entry["icon"] = self.image("feats", fid, badge)
            if not entry["name"]:
                self.warnings.append(f"feat {fid} has no name, left out")
                continue
            out.append({k: v for k, v in entry.items() if v})
        return out

    # afflictions

    def build_afflictions(self, sprites: dict[str, str]) -> list[dict]:
        types = self.enums["AfflictionType"]
        systems = self.raw["systems"]
        out = []
        for name, a in sorted(self.raw["afflictions"].items()):
            if name in STORY_AFFLICTIONS:
                continue
            aid = types.get(a["m_AfflictionType"], name.removeprefix("Affliction_"))
            system = systems.get(aid) or systems.get(name.removeprefix("Affliction_")) or {}
            title = self.texts.first(a.get("m_DisplayNameLocId"), system.get("m_LocalizedDisplayName"))
            if not title:
                self.warnings.append(f"affliction {name} has no name, left out")
                continue
            # The game names most of an affliction's texts after its name's key, or after its
            # type (`GAMEPLAY_CabinFeverDesc`, `GAMEPLAY_AfflictionToxicFogCause`).
            stems = list(dict.fromkeys([a.get("m_DisplayNameLocId") or title, f"GAMEPLAY_{aid}", f"GAMEPLAY_Affliction{aid}"]))
            values = affliction_values(system)
            description = next((k for k in (a.get("m_DescriptionLocId"), system.get("m_LocalizedDescription"), *system_texts(system, "Description"),
                                             *(s + end for s in stems for end in ("Description", "Desc"))) if self.texts.key(k)), None)
            treatment = [a.get("m_TreatmentLocId"), a.get("m_TreatmentDescriptionLocId")]
            if not any(map(self.texts.key, treatment)):
                treatment = system_texts(system, "Treatment") + [s + "Treatment" for s in stems]
            causes = [s + "Cause" for s in stems] + system_texts(system, "Cause")
            entry = {
                "id": aid,
                "name": title,
                "kind": "risk" if aid.endswith("Risk") else "beneficial" if aid in BENEFICIAL else "affliction",
                "description": self.texts.filled(description, values, aid),
                "causes": list(dict.fromkeys(k for k in map(self.texts.key, causes) if k)),
                "treatment": list(dict.fromkeys(k for k in (self.texts.filled(t, values, aid) for t in treatment) if k)),
                "remedies": self.remedies(a.get("m_Remedies"), a, system),
                "alternateRemedies": self.remedies(a.get("m_AlternateRemedies"), a, system),
                "stats": affliction_stats(a, system, self.texts),
            }
            if (icon := a.get("m_IconName")) and icon in sprites:
                entry["icon"] = self.image("afflictions", icon, f"sprite:{icon}")
            out.append({k: v for k, v in entry.items() if v not in (None, [], "")})
        return out

    def remedies(self, slots: dict | None, affliction: dict, system: dict) -> list[dict]:
        """What treats an affliction; water is measured in litres, the way the game asks for it."""
        out = []
        for slot in (slots or {}).values():
            if not (item := self.item_id(slot.get("item"))):
                continue
            water = system.get("m_LitersCleanWaterForCure") or affliction.get("m_WaterRequired")
            if item == self.holders.get("LIQUID_WaterPotable") and water:
                out.append({"item": item, "liters": num(water / UNITS_PER, 3)})
            else:
                out.append({"item": item, "count": slot["count"]})
        return out

    # notes

    def build_notes(self) -> list[dict]:
        kinds = self.enums["CollectibleType"]
        modes = self.enums["ExperienceModeType"]
        out = []
        for gid, item in sorted(self.gear.items()):
            note = comp(item, "NarrativeCollectibleItem")
            if not note or gid.startswith(self.story_only()):
                continue
            in_survival, _ = survival_modes(item, modes)
            text = self.texts.key(note.get("m_NarrativeTextLocID"))
            if not in_survival or not text:
                continue
            entry = {"id": gid, "title": self.texts.key(item["data"].get("m_LocalizedName")), "text": text, "item": gid,
                     "type": (kinds.get(note.get("m_Type")) or "").lower() or None,
                     "image": self.item_image(gid)}
            if note.get("m_JournalEntryNumber"):
                entry["journalEntry"] = note["m_JournalEntryNumber"]
            if pins := sorted(self.pin_names.get(gear_item(gid), ())):
                entry["pinNames"] = pins
            out.append({k: v for k, v in entry.items() if v is not None})
        return out


# What each skill's benefit texts' placeholders are, from its component (per level).
SKILL_PLACEHOLDERS = {
    "roll-bonus": "m_BaseSuccessChance:", "duration-bonus": ("m_DurationPercentIncrease", "m_MeatTimePercentDecrease"),
    "speed-bonus": "m_StartPercentIncrease", "meat-bonus": "m_MeatTimePercentDecrease", "frozen-threshold": "m_FrozenThresholdPercent",
    "hidegut-bonus": "m_HideGutTimePercentDecrease", "cal-bonus": "m_CaloriePercentBonus",
    "time-bonus": ("m_CookingTimeReducePercent", "m_ReduceFishingTimePercent", "m_RepairTimePercentDecrease"),
    "ready-bonus": "m_ReadyTimeIncreasePercent", "chancebreak": "m_LineBreakOnCatchChance", "weight-bonus": "m_IncreaseFishWeightPercent",
    "crit-bonus": "m_CriticalHitChanceIncrease", "repair-bonus": "m_ConditionRepairBonus", "accuracy-bonus": "m_AccuracyRangeIncrease",
    "damage-bonus": "m_DamageIncrease", "degrade-bonus": "m_ConditionDegradeOnUseReduction", "sway-bonus": "m_SwayReduction",
    "bleed-bonus": "m_BleedOutTimeReduction", "bleedout-bonus": "m_BleedOutTimeReduction", "cond-bonus": "m_ItemConditionPercentIncrease",
    "sewing-bonus": "m_SewingToolDegradeDecrease", "recoil-bonus": "m_RecoilCompensation", "struggle-bonus": "m_StruggleBonus",
    "stability-bonus": "m_StabilityBonus", "range-bonus": "m_EffectiveRange:",
}


def skill_values(skill: dict, level: int, texts: Texts) -> dict[str, str]:
    """The values a skill's benefit texts take at a level (0-based), as the game shows them:
    a percentage with its sign; a field named with `:` is a bare number."""
    out = {}
    for name, fields in SKILL_PLACEHOLDERS.items():
        for field in (fields,) if isinstance(fields, str) else fields:
            bare = field.endswith(":")
            values = skill.get(field.rstrip(":"))
            if isinstance(values, list) and level < len(values):
                out[name] = str(num(values[level])) if bare else pct(values[level])
                break
    tiers = skill.get("m_SkillTiers")
    if isinstance(tiers, list) and level < len(tiers):
        out["craft-condition"] = pct(tiers[level]["m_CraftedAmmoCondition"])
        out["harvest-success"] = pct(tiers[level]["m_HarvestAmmoSuccessChance"])
    aim = skill.get("m_AimAssistTierText")
    if isinstance(aim, list) and level < len(aim):
        key = texts.key(aim[level])
        out["aim-bonus"] = texts.used[key]["en"] if key else ""
    return out


# Each feat's numbers, by the placeholder its texts use.
FEAT_PLACEHOLDERS = {
    "BookSmarts": {"hours": "m_NumHoursRequired", "bonus": "m_PercentBenefit%"},
    "ColdFusion": {"days": "m_NumDaysRequired", "bonus": "m_TemperatureCelsiusBenefit°C"},
    "EfficientMachine": {"days": "m_NumDaysRequired", "bonus": "m_CalorieReductionBenefit%"},
    "FireMaster": {"count": "m_NumFiresRequired", "number": "m_DefaultFireStartingSkillLevel"},
    "FreeRunner": {"distance": "m_NumKilometersRequired km", "bonus": "m_CalorieReductionBenefit%"},
    "SnowWalker": {"distance": "m_NumKilometersRequired km", "bonus": "m_StaminaRechargeFasterPercent%"},
    "ExpertTrapper": {"number": "m_NumSnaredRabbitsRequired", "bonus": "m_ChanceIncreaseToCatchRabbitsPercent%"},
    "StraightToHeart": {"number": "m_ItemConsumedCountRequired", "bonus": "m_EffectiveLengthIncreasePercent%"},
    "BlizzardWalker": {"days": "m_BlizzardDaysOutsideCountRequired", "bonus": "m_WalkingSpeedInWindReductionPercent%"},
    "NightWalker": {"bonus": "m_FatigueScaleNightMultiplier"},
    "MasterHunter": {"bonus": "m_AiSightRangeScale%"},
    "SettledMind": {"bonus": "m_ReadSpeedBoostPercent%"},
    "CelestialNavigator": {"bonus": "m_WalkingSpeedBoostPercent%"},
}


def feat_values(fid: str, feat: dict) -> dict[str, str]:
    out = {}
    for name, spec in FEAT_PLACEHOLDERS.get(fid, {}).items():
        m = re.match(r"(m_\w+)(.*)", spec)
        if m and m.group(1) in feat:
            out[name] = f"{num(feat[m.group(1)])}{m.group(2)}"
    return out


def system_texts(system: dict, part: str) -> list[str]:
    """The text keys an affliction's system names in its fields (`m_SufocatingDescription`...)."""
    return [v for f, v in system.items() if part in f and isinstance(v, str)]


def affliction_values(system: dict) -> dict[str, str]:
    """`{time-val}` in a treatment: the hours the game waits for a cure."""
    for field in ("m_NumHoursWarmForCure", "m_NumHoursToPreventIndoorRest", "m_NumHoursRestForCure"):
        if isinstance(system.get(field), (int, float)):
            return {"time-val": str(num(system[field]))}
    return {}


def affliction_stats(a: dict, system: dict, texts: Texts) -> list[dict]:
    s = []
    lo, hi = system.get("m_DurationHoursMin"), system.get("m_DurationHoursMax")
    if isinstance(lo, (int, float)) and isinstance(hi, (int, float)) and 0 < hi < 1000:
        s.append({"id": "duration", "label": texts.key("guide.affliction.duration"), "value": [num(lo), num(hi)], "unit": "h"})
    rest = a.get("m_RestHoursRequired") or system.get("m_NumHoursRestForCure")
    if rest:
        s.append({"id": "restHours", "label": texts.key("guide.affliction.restHours"), "value": num(rest), "unit": "h"})
    if drain := system.get("m_HPDrainPerHour"):
        s.append({"id": "conditionLoss", "label": texts.key("guide.affliction.conditionLoss"), "value": num(drain), "unit": "%/h"})
    return s


def build(raw: dict, texts: Texts, enums: dict[str, dict[int, str]], pins: list[dict], sprites: dict[str, str], build_id: dict) -> tuple[dict, Guide]:
    g = Guide(raw, texts, enums, pins)
    items = g.build_items()
    recipes, decorations = g.build_recipes()
    guide = {
        "version": GUIDE_VERSION,
        **build_id,
        "items": items,
        "recipes": recipes,
        "decorations": decorations,
        "stations": g.stations(),
        "difficulties": g.difficulties(),
        "skills": g.build_skills(sprites),
        "afflictions": g.build_afflictions(sprites),
        "feats": g.build_feats(),
        "notes": g.build_notes(),
        "categories": g.categories(),
    }
    g.warnings += [f"unfilled placeholder {u}" for u in sorted(texts.unfilled)]
    return guide, g


# --- reading the game ---------------------------------------------------------------------

ENUMS = ["GearType", "ExperienceModeType", "SkillType", "CraftingLocation", "AfflictionType", "FeatType", "CollectibleType",
         "DecorationCategory", "ClothingRegion", "UnlockType", "Units"]


def read_enums(root: str) -> dict[str, dict[int, str]]:
    import il2cpp_metadata
    import tld_game

    meta = il2cpp_metadata.Metadata.open(os.path.join(root, tld_game.DATA, "il2cpp_data", "Metadata", "global-metadata.dat"))
    return {name: meta.enum(name, "TLD.Gear" if name == "GearType" else None) for name in ENUMS}


def build_id(root: str) -> dict:
    """The Steam build and the game's own version."""
    out = {}
    manifest = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(root))), "appmanifest_305620.acf")
    if os.path.exists(manifest):
        with open(manifest, encoding="utf-8") as f:
            if m := re.search(r'"buildid"\s+"(\d+)"', f.read()):
                out["gameBuild"] = m.group(1)
    version = os.path.join(root, "tld_Data", "StreamingAssets", "version.txt")
    if os.path.exists(version):
        with open(version, encoding="utf-8") as f:
            out["gameVersion"] = f.read().strip()
    return out


def hd_sprites(game) -> tuple[dict[str, tuple[int, int, int, int]], object]:
    """The game's HD UI atlas: sprite name -> (x, y, w, h) on its texture, and the texture."""
    import tld_game

    assets = game.assets()
    h, root = tld_game.prefab(assets, HD_ATLAS)
    for _, f in assets.behaviours(h, {"UIAtlas"}).get(root, []):
        material = assets.resolve(h.key, f["material"])
        textures = dict(assets.tt(material)["m_SavedProperties"]["m_TexEnvs"])
        texture = assets.obj(assets.resolve(material[0], textures["_MainTex"]["m_Texture"])).read().image
        return {s["name"]: (s["x"], s["y"], s["width"], s["height"]) for s in f["mSprites"]}, texture
    raise RuntimeError("no UI atlas in the game's files")


def write_images(game, images: dict[str, tuple[str, tuple[str, ...]]], out: str, log=print) -> tuple[int, list[str], dict[str, str]]:
    """Each picture from the first of its sources the game has: an asset path, `sprite:<name>`
    (the HD UI atlas) or `icondata:<GearItemData_...>` (the icon an item's data points at, as the
    game picks it; some icon data is kept inside the item data's file, with no path of its own).
    A picture the same as one written already isn't written again: the third value maps its path
    to that one's (every book's cover is the same)."""
    from PIL import Image

    rects, sheet = hd_sprites(game)
    assets = game.assets()
    # The art's names aren't always cased like the items' (`ico_GearItem__BearSkinBedroll`).
    paths = {p.lower(): p for p in game.containers}
    item_data = {p.rsplit("/", 1)[1].removesuffix(".asset"): p for p in game.containers if "/GearItemData_" in p}
    found: dict[str, tuple[str, int]] = {}  # asset path -> object, from the bundles loaded so far
    indexed: set[str] = set()

    def obj(source: str) -> tuple[str, int]:
        if source not in found:  # loading a bundle reads it again, even one already loaded
            assets.asset(source)
        for key, objects in assets.objects.items():
            if key in indexed:
                continue
            indexed.add(key)
            if bundle := next((o for o in objects.values() if o.type.name == "AssetBundle"), None):
                for p, info in bundle.read_typetree()["m_Container"]:
                    found.setdefault(p, (key, info["asset"]["m_PathID"]))
        return found[source]

    def picture(source: str):
        if source.startswith("sprite:"):
            if source[7:] not in rects:
                return None
            x, y, w, h = rects[source[7:]]
            return sheet.crop((x, y, x + w, y + h))
        if source.startswith("icondata:"):
            if not (path := item_data.get(source[9:])):
                return None
            data = obj(path)
            pptr = assets.tt(data).get("m_IconData")
            if not (ref := assets.resolve(data[0], pptr) if pptr else None):
                return None
            fields = assets.tt(ref)
            icon = fields.get("m_Icon") or fields.get("m_Default")  # one picture, or one per condition
            target = assets.resolve(ref[0], icon) if icon else None
            return assets.obj(target).read().image if target else None
        source = paths.get(source.lower())
        return assets.obj(obj(source)).read().image if source else None

    written, missing = 0, []
    same: dict[str, str] = {}
    first: dict[bytes, str] = {}  # a picture's pixels' digest -> the path it's written at
    for path, (kind, sources) in sorted(images.items()):
        image = next((p for p in map(picture, sources) if p is not None), None)
        if image is None:
            missing.append(f"{path} ({', '.join(sources)})")
            continue
        # Icons are trimmed and squared the way the map's are; the skills' art is a scene, kept whole.
        image = image.convert("RGBA") if kind == "skill-art" else trim_icon(image)
        size = IMAGE_SIZE[kind]
        if max(image.size) > size:
            image.thumbnail((size, size), Image.LANCZOS)
        digest = hashlib.sha256(f"{image.mode}{image.size}".encode() + image.tobytes()).digest()
        if digest in first:
            same[path] = first[digest]
            continue
        first[digest] = path
        target = os.path.join(out, path)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        image.save(target, "WEBP", quality=WEBP_QUALITY)
        written += 1
        if written % 100 == 0:
            log(f"  {written}/{len(images)} pictures")
    return written, missing, same


def share_images(guide: dict, same: dict[str, str]) -> None:
    """Entries whose picture is the same as another's point at that one."""
    for section in ("items", "notes", "decorations", "skills", "afflictions", "feats"):
        for e in guide.get(section, []):
            for k in ("image", "icon", "art"):
                if e.get(k) in same:
                    e[k] = same[e[k]]


def drop_missing_images(guide: dict, missing: set[str]) -> dict[str, str]:
    """Entries whose picture the game doesn't have go without one; a variant has its main
    card's instead. Returns the variants' picture paths that did, with the main card's id."""
    images = {e["id"]: e.get("image") for e in guide["items"]}
    borrowed = {}
    for section in ("items", "notes", "decorations", "skills", "afflictions", "feats"):
        for e in guide.get(section, []):
            for k in ("image", "icon", "art"):
                if (path := e.get(k)) in missing:
                    del e[k]
                    if k == "image" and (main := images.get(e.get("variantOf"))) not in (None, *missing):
                        e[k] = main
                        borrowed[path] = e["variantOf"]
    return borrowed


def folder_size(path: str) -> int:
    return sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(path) for f in fs)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--game", required=True, help="The Long Dark's folder")
    ap.add_argument("--out", default=os.path.join(REPO, "games", "the-long-dark"), help="the game's pack folder")
    ap.add_argument("--work", help="where slow steps keep what they made (default build/ in --out)")
    ap.add_argument("--pins", help="the pack's pins, for each item's pin names (default pins.json in --out)")
    args = ap.parse_args()

    import tld_game
    import tld_guide_read

    version = tld_game.catalog_version(args.game)
    work = os.path.join(args.work or os.path.join(args.out, "build"), version)
    os.makedirs(work, exist_ok=True)
    game = tld_game.Game.open(args.game, os.path.join(work, "index.json"))
    print(f"DLCs: {', '.join(game.dlcs) or 'none'}")
    raw_path = os.path.join(work, "guide-raw.json")
    raw = None
    if os.path.exists(raw_path):
        with open(raw_path, encoding="utf-8") as f:
            raw = json.load(f)
        if raw.get("version") != tld_guide_read.RAW_VERSION:
            raw = None
    if raw is None:
        raw = tld_guide_read.read(game)
        with open(raw_path, "w", encoding="utf-8") as f:
            json.dump(raw, f, ensure_ascii=False)

    tables = {lang: tld_game.load_strings(args.game, name) for lang, name in LANGUAGES.items()}
    texts = Texts(tables)
    enums = read_enums(args.game)
    with open(args.pins or os.path.join(args.out, "pins.json"), encoding="utf-8") as f:
        pins = json.load(f)["pins"]
    rects, _ = hd_sprites(game)
    guide, g = build(raw, texts, enums, pins, rects, build_id(args.game))

    out = os.path.join(args.out, "guide")
    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(os.path.join(out, "text"))
    written, missing, same = write_images(game, g.images, out)
    borrowed = drop_missing_images(guide, {m.split(" ")[0] for m in missing})
    share_images(guide, same)
    with open(os.path.join(out, "guide.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(guide, f, ensure_ascii=False, indent=1)
        f.write("\n")
    for lang, table in texts.tables_out().items():
        with open(os.path.join(out, "text", f"{lang}.json"), "w", encoding="utf-8", newline="\n") as f:
            json.dump(table, f, ensure_ascii=False, indent=0)
            f.write("\n")

    kinds = defaultdict(int)
    for r in guide["recipes"]:
        kinds[r["kind"]] += 1
    print(f"{len(guide['items'])} items, recipes {dict(kinds)}, {len(guide['decorations'])} decorations, {len(guide['skills'])} skills, "
          f"{len(guide['afflictions'])} afflictions, {len(guide['feats'])} feats, {len(guide['notes'])} notes, "
          f"{len(texts.used)} texts, {written} pictures; {folder_size(out) / 1e6:.1f} MB")
    for w in g.warnings:
        print(f"  {w}")
    for m in missing:
        if main := borrowed.get(m.split(" ")[0]):
            print(f"  no picture of its own, shows {main}'s: {m}")
        else:
            print(f"  no picture: {m}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
