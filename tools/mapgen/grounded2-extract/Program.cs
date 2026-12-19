// Reads what the Grounded 2 map pack needs from the game's packaged files:
//
//   map.png    the in-game map's painting (4096 x 4096)
//   data.json  the map's world bounds, points of interest with their names, the
//              landmarks, resource nodes, the level's named zones, what fixed chests, bodies
//              and buried things hold or may hold, item and creature names
//   icons/     inventory and map symbols for the pin builder
//   previews/  the inspection photos of the places in the level
//   terrain/   raw landscape height grids for the optional 3D map
//   models/    the models in the level, where they stand and their textures (see Models.cs and
//              LayeredPaint.cs);
//              `--models-only yes` writes just these
//
// Usage:
//   dotnet run -c Release -- --game <Grounded2 install> --mappings <.usmap> --oodle <oo2core_*_win64.dll> --out <dir>
//
// The game saves its packages without property names, so reading them needs type
// mappings: a development build of the agent writes them to %TEMP%\game-maps-unreal.usmap
// while the game runs (see docs/games/grounded-2.md). The packages are Oodle-compressed;
// any game's oo2core_*_win64.dll will do.

using System.Text.Json;
using CUE4Parse.Compression;
using CUE4Parse.FileProvider;
using CUE4Parse.MappingsProvider.Usmap;
using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Assets.Exports.Component;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse.UE4.Versions;
using CUE4Parse_Conversion.Textures;

var opts = ParseArgs(args);
string Opt(string name) => opts.TryGetValue(name, out var v) ? v : throw new ArgumentException($"--{name} is required");

OodleHelper.Initialize(Opt("oodle"));
var provider = new DefaultFileProvider(Path.Combine(Opt("game"), "Augusta", "Content", "Paks"), SearchOption.TopDirectoryOnly, new VersionContainer(EGame.GAME_Grounded2), StringComparer.OrdinalIgnoreCase);
provider.Initialize();
provider.MappingsContainer = new FileUsmapTypeMappingsProvider(Opt("mappings"));
provider.Mount();
var outDir = Opt("out");
Directory.CreateDirectory(outDir);

const string MapTexture = "Augusta/Content/_Augusta/UI/Images/Map/T_UI_AugustaMainMap";
const string AbyssTexture = "Augusta/Content/Releases/Release_0_5_0/UI/Images/T_UI_AugustaAbyss";
const string GameInstance = "Augusta/Content/_Augusta/Global/GameInstance/BP_SurvivalGameInstance_Augusta";
const string MapPanel = "Augusta/Content/UI/Map/UI_MapPanel";
const string MainLevel = "Augusta/Content/_Augusta/Levels/Augusta_Main/Augusta_Main";
const string CellFolder = "Augusta/Content/_Augusta/Levels/Augusta_Main/Augusta_Main/_Generated_/";

// Actors worth a pin that are placed in the level, by class.
string[] landmarkClasses =
[
    "BP_Teleporter_C", "BP_Teleporter_Anywhere_C", "BP_BurgleStation_C", "BP_ResourceAnalyzer_Augusta_C",
    "BP_CommArray_simple_C", "BP_PlayerFallBackRespawn_C", "BP_DivingSpiderNest_C", "BP_Burgle_Quest_Flag_C",
];

// String table ids are assigned in the game's code. These were read from the running
// game (OEITextLibrary.GetLocStringText) and checked against the tables' contents.
var tableIds = new Dictionary<int, string>
{
    [1] = "game/gui", [2] = "game/items", [9] = "game/characters", [56] = "game/pointsofinterest", [79] = "game/areas",
};
var strings = LoadStrings("enus");
var localized = new Dictionary<string, Dictionary<string, Dictionary<int, string>>>
{
    ["es"] = LoadStrings("eses"), ["pt-BR"] = LoadStrings("ptbr"), ["zh-CN"] = LoadStrings("zhch"),
};
var names = localized.Keys.ToDictionary(lang => lang, _ => new SortedDictionary<string, string>());
string? Text(JsonElement loc)
{
    if (loc.ValueKind != JsonValueKind.Object) return null;
    if (loc.TryGetProperty("DefaultText", out var inner)) loc = inner;
    if (!loc.TryGetProperty("StringTableID", out var t) || !loc.TryGetProperty("StringID", out var s)) return null;
    if (!tableIds.TryGetValue(t.GetInt32(), out var table) || !strings.TryGetValue(table, out var entries) || !entries.TryGetValue(s.GetInt32(), out var text)) return null;
    foreach (var (lang, tables) in localized)
        if (tables.TryGetValue(table, out var other) && other.TryGetValue(s.GetInt32(), out var translated) && !string.IsNullOrWhiteSpace(translated))
            names[lang][text] = translated;
    return text;
}

// --- map ------------------------------------------------------------------------------

void SaveTexture(string path, string file)
{
    var texture = provider.LoadPackageObject<UTexture2D>(path);
    using var bitmap = TextureDecoder.Decode(texture)!.ToSkBitmap();
    if (Path.GetFileName(file).StartsWith("ICO_", StringComparison.Ordinal))
    {
        File.WriteAllBytes(Path.Combine(outDir, file), ItemIcon.Png(bitmap) ?? throw new InvalidDataException($"{path} is empty"));
        return;
    }
    // Map symbols fill at most an 88 px badge. Keep the map paintings full size.
    var scale = Math.Min(1.0, 128.0 / Math.Max(bitmap.Width, bitmap.Height));
    using var icon = file.StartsWith("icons") && scale < 1
        ? bitmap.Resize(new SkiaSharp.SKImageInfo((int)Math.Round(bitmap.Width * scale), (int)Math.Round(bitmap.Height * scale)), SkiaSharp.SKFilterQuality.High)
        : null;
    // The inspection photos are opaque. Keep their native dimensions for the
    // expanded card, outside both the icon atlas and the application binary.
    var photo = file.EndsWith(".webp", StringComparison.Ordinal);
    using var image = (icon ?? bitmap).Encode(photo ? SkiaSharp.SKEncodedImageFormat.Webp : SkiaSharp.SKEncodedImageFormat.Png, photo ? 87 : 100);
    File.WriteAllBytes(Path.Combine(outDir, file), image.ToArray());
}
// A bestiary card is a tilted frame around the creature. Only the creature is recognizable
// at the size of a badge.
void SaveCard(string path, string file)
{
    using var card = TextureDecoder.Decode(provider.LoadPackageObject<UTexture2D>(path))!.ToSkBitmap();
    var side = card.Width * 80 / 128;
    using var creature = new SkiaSharp.SKBitmap(side, side);
    card.ExtractSubset(creature, SkiaSharp.SKRectI.Create((card.Width - side) / 2, card.Height * 26 / 128, side, side));
    using var image = creature.Encode(SkiaSharp.SKEncodedImageFormat.Png, 100);
    File.WriteAllBytes(Path.Combine(outDir, file), image.ToArray());
}
SaveTexture(MapTexture, "map.png");
SaveTexture(AbyssTexture, "abyss.png");

static object Bounds(JsonElement levelData) => new
{
    minX = levelData.GetProperty("MinBounds").GetProperty("X").GetDouble(),
    minY = levelData.GetProperty("MinBounds").GetProperty("Y").GetDouble(),
    maxX = levelData.GetProperty("MaxBounds").GetProperty("X").GetDouble(),
    maxY = levelData.GetProperty("MaxBounds").GetProperty("Y").GetDouble(),
};

// The map's world rectangle: the main level's entry in the map panel's level list.
var bounds = Json(provider.LoadPackage(MapPanel).GetExports()).EnumerateArray()
    .SelectMany(e => e.TryGetProperty("Properties", out var p) ? Descendants(p) : [])
    .First(o => o.ValueKind == JsonValueKind.Object && o.TryGetProperty("DevLevel", out var level) && level.GetProperty("AssetPathName").GetString()!.Contains("Augusta_Main") && o.TryGetProperty("MinBounds", out _));
var mapBounds = Bounds(bounds);
// The Abyss, the region under the park, has its own map: the game instance's level list
// entry tagged `Level.Abyss`.
static bool HasBounds(JsonElement o) => o.ValueKind == JsonValueKind.Object && o.TryGetProperty("MinBounds", out _);
var abyssEntry = Json(provider.LoadPackage(GameInstance).GetExports()).EnumerateArray()
    .SelectMany(e => e.TryGetProperty("Properties", out var p) ? Descendants(p) : [])
    .Where(o => Descendants(o).Any(d => d.ValueKind == JsonValueKind.String && d.GetString() == "Level.Abyss") && Descendants(o).Count(HasBounds) == 1)
    .OrderBy(o => Descendants(o).Count())
    .First();
var abyssBounds = Bounds(Descendants(abyssEntry).First(HasBounds));

// Each park or Abyss landscape consists of adjacent, upright height grids.
// A cell may contain several proxies, and underground pieces can overlap the
// surface. Keep the landscape identity and the full component transform.
var terrain = new List<object>();
var terrainDir = Path.Combine(outDir, "terrain");
Directory.CreateDirectory(terrainDir);
void ReadLandscape(UObject component, string landscape)
{
    if (!component.TryGetValue(out FPackageIndex attachment, "AttachParent") || attachment.Load<UObject>() is not { } root
        || !component.TryGetValue(out FPackageIndex source, "HeightmapTexture") || source.Load<UTexture2D>() is not { } texture)
        throw new InvalidDataException($"missing landscape data for {component.Name}");
    var origin = root.GetOrDefault<FVector>("RelativeLocation");
    var offset = component.GetOrDefault<FVector>("RelativeLocation");
    var scale = root.GetOrDefault<FVector>("RelativeScale3D");
    var side = component.GetOrDefault<int>("ComponentSizeQuads") + 1;
    if (scale.X != 100 || scale.Y != 100 || scale.Z != 100
        || root.TryGetValue(out FPackageIndex _, "AttachParent")
        || root.TryGetValue(out FRotator _, "RelativeRotation")
        || component.TryGetValue(out FRotator _, "RelativeRotation")
        || component.TryGetValue(out FVector _, "RelativeScale3D")
        || component.GetOrDefault<int>("NumSubsections") != 1)
        throw new InvalidDataException($"unexpected landscape transform for {component.Name}");
    using var bitmap = TextureDecoder.Decode(texture)!.ToSkBitmap();
    if (bitmap.Width != side || bitmap.Height != side)
        throw new InvalidDataException($"expected one {side}x{side} height grid per component");
    var bounds = Json(component).GetProperty("Properties").GetProperty("CachedLocalBox");
    // Local heightmap vertices are a metre apart. Unreal X points north and Y east.
    terrain.Add(new {
        landscape, side, north = origin.X / 100.0 + offset.X, east = origin.Y / 100.0 + offset.Y,
        up = origin.Z / 100.0 + offset.Z, low = bounds.GetProperty("Min").GetProperty("Z").GetDouble(),
        high = bounds.GetProperty("Max").GetProperty("Z").GetDouble(),
    });
    using var image = bitmap.Encode(SkiaSharp.SKEncodedImageFormat.Png, 100);
    File.WriteAllBytes(Path.Combine(terrainDir, $"{terrain.Count - 1}.png"), image.ToArray());
}

// --- points of interest and landmarks ---------------------------------------------------

// Mineral deposits and pinecones are instanced foliage, absent from the LOD actor
// export. Match the meshes used by the game's FT_RES assets, not decorative rocks.
var harvestMeshes = new Dictionary<string, string>
{
    ["SM_Rock_Bismuth_A"] = "UpgradeTier1", ["SM_Rock_Bismuth_B"] = "UpgradeTier2", ["SM_Rock_Bismuth_C"] = "UpgradeTier3",
    ["SM_ArmorStone_A_Large"] = "UpgradeArmor1", ["SM_Rock_Marble_B"] = "UpgradeArmor2", ["SM_Rock_Marble_C"] = "UpgradeArmor3",
    ["SM_Weapon_Stone_A_Large"] = "UpgradeWeapon1", ["SM_Rock_Quartzite_B"] = "UpgradeWeapon2", ["SM_Rock_Quartzite_C"] = "UpgradeWeapon3",
    ["SM_Pinecone_Combined_B"] = "PIneconePiece",
};
var resources = new SortedDictionary<string, List<double[]>>();
void AddResource(string row, JsonElement at, FVector origin = default)
{
    if (!resources.TryGetValue(row, out var positions)) resources[row] = positions = new();
    positions.Add([origin.X + at.GetProperty("X").GetDouble(), origin.Y + at.GetProperty("Y").GetDouble(), origin.Z + at.GetProperty("Z").GetDouble()]);
}

void ReadFoliage(UObject component)
{
    if (!component.TryGetValue(out FPackageIndex mesh, "StaticMesh") || mesh.IsNull || !harvestMeshes.TryGetValue(mesh.Name.ToString(), out var row)) return;
    var json = Json(component);
    if (!json.TryGetProperty("PerInstanceSMData", out var instances)) return; // empty streaming cell
    if (!component.TryGetValue(out FPackageIndex parent, "AttachParent") || parent.Load<UObject>() is not { } root)
        throw new InvalidDataException($"missing foliage origin for {row}");
    // These components are attached to a translated cell root with no rotation or
    // scaling. A changed layout needs a new transform, not plausible but shifted pins.
    if (new[] { "RelativeLocation", "RelativeRotation", "RelativeScale3D" }.Any(k => json.GetProperty("Properties").TryGetProperty(k, out _))
        || root.TryGetValue(out FPackageIndex _, "AttachParent")
        || root.TryGetValue(out FRotator rotation, "RelativeRotation") && !rotation.Equals(default(FRotator))
        || root.TryGetValue(out FVector scale, "RelativeScale3D") && (scale.X != 1 || scale.Y != 1 || scale.Z != 1))
        throw new InvalidDataException($"unexpected foliage transform for {row}");
    var origin = root.GetOrDefault<FVector>("RelativeLocation");
    foreach (var instance in instances.EnumerateArray())
        AddResource(row, instance.GetProperty("TransformData").GetProperty("Translation"), origin);
}

// The resource survey stores world-space positions by item row. Keep useful
// harvests here, excluding ubiquitous grass, fibre and large overlapping patches.
void ReadSurvey(UObject settings)
{
    var props = Json(settings).GetProperty("Properties");
    var foliage = props.GetProperty("BakedOfflineFoliages");
    string[] wanted = [
        "Pollen", "Clay", "DandelionPuff", "HedgeBerry", "BerryRed", "KoiFishScale", "Bone", "LilypadWax",
        "CharcoalChunk", "PupaHide", "Lint", "Burr", "WoodSplinter", "Rust", "PondMoss", "WaspPaper", "PineNeedle",
        "MilkweedTuft", "MilkweedFiber", "HideChrysalis", "PumpkinSeed", "PotatoBits", "PotatoEye", "CarrotBits",
        "FertilizerPebble", "GloomChunk", "SnakeScale", "CarrotFrond", "Horsetail", "PurpleJellyChunk",
    ];
    foreach (var entry in props.GetProperty("ResourcesToBakedOfflineFoliageIndices").EnumerateArray())
    {
        var row = entry.GetProperty("ResourceHandle").GetProperty("RowName").GetString()!;
        if (!wanted.Contains(row)) continue;
        foreach (var i in entry.GetProperty("AssociateBakedOfflineFoliagesIndices").EnumerateArray())
            foreach (var point in foliage[i.GetInt32()].GetProperty("WorldLocations").EnumerateArray())
                AddResource(row, point);
    }
}

// Milk Molars by the kind of spawn. The running game's light copy of one doesn't say
// whether it's the personal, the party or the buggy kind.
var molars = new SortedDictionary<string, List<double[]>>();
void ReadMolar(string spawn, JsonElement at)
{
    const string marker = "/SD_Augusta_Milk_Nugget_";
    var start = spawn.IndexOf(marker, StringComparison.Ordinal);
    if (start < 0) return;
    var kind = spawn[(start + marker.Length)..].Split('.')[0];
    if (!molars.TryGetValue(kind, out var positions)) molars[kind] = positions = new();
    positions.Add([at.GetProperty("X").GetDouble(), at.GetProperty("Y").GetDouble(), at.GetProperty("Z").GetDouble()]);
}

// What's in the chests, on the bodies and under the ground. Each is followed from its spawn
// template to what it holds: `loot`, what it's sure to hold, and `chance`, what it may hold
// besides: chance loot, loot that depends on how far the game is, and, where the template picks
// one of several blueprints, what only some of them hold. Each with the most there can be.
// The level places some once (`containers`). Buried things are spread over the spawn points of
// their group (`buried`, by template), and only some of the points get one.
const string FixedSpawns = "SG_Augusta_Once";
const string BuriedSpawns = "SG_Augusta_Buried";
var containers = new List<object>();
var buried = new SortedDictionary<string, (SortedDictionary<string, int> loot, SortedDictionary<string, int> chance, List<double[]> points)>(StringComparer.Ordinal);
JsonElement Package(string path) => Json(provider.LoadPackage("Augusta/Content/" + path["/Game/".Length..].Split('.')[0]).GetExports());
var templateLoot = new Dictionary<string, (SortedDictionary<string, int>, SortedDictionary<string, int>)>();
(SortedDictionary<string, int> loot, SortedDictionary<string, int> chance) TemplateLoot(string template)
{
    if (templateLoot.TryGetValue(template, out var known)) return known;
    var settings = Package(template).EnumerateArray().Single(e => e.GetProperty("Name").GetString()!.StartsWith("Default__")).GetProperty("Properties");
    var options = (settings.TryGetProperty("BlueprintPool", out var pool) ? pool.EnumerateArray() : [])
        .Select(blueprint =>
        {
            var (sure, maybe) = (new Dictionary<string, int>(), new Dictionary<string, int>());
            AddLoot(blueprint.GetProperty("AssetPathName").GetString()!, 1, true, sure, maybe, []);
            return (sure, maybe);
        }).ToList();
    var loot = new SortedDictionary<string, int>(StringComparer.Ordinal);
    var chance = new SortedDictionary<string, int>(StringComparer.Ordinal);
    if (options.Count > 0)
        foreach (var (row, count) in options[0].sure)
            if (options.All(o => o.sure.ContainsKey(row))) loot[row] = options.Min(o => o.sure[row]);
    foreach (var (sure, maybe) in options)
        foreach (var row in sure.Keys.Union(maybe.Keys).Where(row => !loot.ContainsKey(row)))
            chance[row] = Math.Max(chance.GetValueOrDefault(row), sure.GetValueOrDefault(row) + maybe.GetValueOrDefault(row));
    return templateLoot[template] = (loot, chance);
}
void AddLoot(string blueprint, int times, bool certain, Dictionary<string, int> sure, Dictionary<string, int> maybe, HashSet<string> above)
{
    if (!blueprint.StartsWith("/Game/", StringComparison.Ordinal) || !above.Add(blueprint)) return;
    foreach (var item in BlueprintLoot(blueprint))
    {
        var count = item.GetProperty("Count").GetInt32() * times;
        var odds = item.GetProperty("DropChance").GetDouble();
        if (odds <= 0 || count <= 0 || item.GetProperty("RequiredNewGamePlusTier").GetInt32() != 0) continue;
        var always = certain && odds >= 1 && !item.GetProperty("bCheckConditionals").GetBoolean();
        // Digging up a buried chest spawns the chest, which has loot of its own.
        if (item.GetProperty("Type").GetString() == "ELootType::Actor")
            AddLoot(item.GetProperty("ActorToSpawn").GetProperty("AssetPathName").GetString()!, count, always, sure, maybe, above);
        else if (item.GetProperty("ItemData").GetProperty("RowName").GetString() is { } row && row != "None")
            (always ? sure : maybe)[row] = (always ? sure : maybe).GetValueOrDefault(row) + count;
    }
    above.Remove(blueprint);
}
// The items of a blueprint's loot component, or of the nearest parent's that has any.
JsonElement[] BlueprintLoot(string blueprint)
{
    for (var path = blueprint; path.StartsWith("/Game/", StringComparison.Ordinal);)
    {
        var exports = Package(path).EnumerateArray().ToArray();
        var items = exports.Where(e => e.GetProperty("Type").GetString() == "LootComponent")
            .SelectMany(e => e.TryGetProperty("Properties", out var p) && p.TryGetProperty("Items", out var list) ? list.EnumerateArray() : []).ToArray();
        if (items.Length > 0) return items;
        var parent = exports.FirstOrDefault(e => e.GetProperty("Type").GetString() == "BlueprintGeneratedClass");
        path = parent.ValueKind == JsonValueKind.Object && parent.TryGetProperty("Super", out var super) && super.ValueKind == JsonValueKind.Object
            ? super.GetProperty("ObjectPath").GetString()! : "";
    }
    return [];
}
void ReadSpawns(UObject spawner)
{
    foreach (var group in Json(spawner).GetProperty("Properties").GetProperty("ItemSpawnGroups").EnumerateArray())
    foreach (var point in group.GetProperty("Value").GetProperty("SpawnPointDatas").EnumerateArray())
    {
        if (!point.TryGetProperty("ItemSpawnData", out var data) || data.ValueKind != JsonValueKind.Object) continue;
        var path = data.GetProperty("ObjectPath").GetString()!;
        var at = point.GetProperty("SpawnTransform").GetProperty("Translation");
        ReadMolar(path, at);
        var key = group.GetProperty("Key").GetString()!;
        var template = Path.GetFileName(path).Split('.')[0]["SD_Augusta_".Length..];
        if (key.Contains($"/{FixedSpawns}.", StringComparison.Ordinal))
        {
            var (loot, chance) = TemplateLoot(path);
            if (loot.Count + chance.Count > 0) containers.Add(new { template, loot, chance, x = at.GetProperty("X"), y = at.GetProperty("Y"), z = at.GetProperty("Z") });
        }
        else if (key.Contains($"/{BuriedSpawns}", StringComparison.Ordinal))
        {
            if (!buried.TryGetValue(template, out var spots))
            {
                var (loot, chance) = TemplateLoot(path);
                buried[template] = spots = (loot, chance, []);
            }
            spots.points.Add([at.GetProperty("X").GetDouble(), at.GetProperty("Y").GetDouble(), at.GetProperty("Z").GetDouble()]);
        }
    }
}

// The level's named zones: which region, burrow, anthill level or lab a place belongs to.
// Each volume is made of convex pieces; a piece is given as the box around it: its middle,
// then half its extent along the box's own three axes.
var zones = new List<object>();
var zoneNames = Json(provider.LoadPackage("Augusta/Content/Blueprints/Table_Zones").GetExports()).EnumerateArray()
    .First(e => e.TryGetProperty("Rows", out _)).GetProperty("Rows").EnumerateObject()
    .ToDictionary(row => row.Name, row => row.Value.TryGetProperty("DisplayName", out var name) ? Text(name) : null);
void ReadZone(UObject volume)
{
    var row = Json(volume).GetProperty("Properties").GetProperty("ZoneData").GetProperty("RowName").GetString()!;
    if (!volume.TryGetValue(out FPackageIndex brush, "BrushComponent") || brush.Load<USceneComponent>() is not { } component
        || !component.TryGetValue(out FPackageIndex body, "BrushBodySetup") || body.Load<UObject>() is not { } setup
        || !Json(setup).GetProperty("Properties").TryGetProperty("AggGeom", out var shape) || !shape.TryGetProperty("ConvexElems", out var pieces)) return;
    static FVector Corner(JsonElement v) => new(v.GetProperty("X").GetSingle(), v.GetProperty("Y").GetSingle(), v.GetProperty("Z").GetSingle());
    static float[] Numbers(FVector v) => [v.X, v.Y, v.Z];
    var at = component.GetAbsoluteTransform();
    foreach (var box in pieces.EnumerateArray().Select(p => p.GetProperty("ElemBox")))
    {
        var (low, high) = (Corner(box.GetProperty("Min")), Corner(box.GetProperty("Max")));
        var half = (high - low) / 2;
        zones.Add(new
        {
            zone = row, name = zoneNames.GetValueOrDefault(row), middle = Numbers(at.TransformPosition((low + high) / 2)),
            sides = new[] { new FVector(half.X, 0, 0), new FVector(0, half.Y, 0), new FVector(0, 0, half.Z) }.Select(side => Numbers(at.TransformVector(side))),
        });
    }
}

var pois = new List<object>();
var placeRows = new HashSet<string>();
var landmarks = new List<object>();
var levels = provider.Files.Where(kv => kv.Key.EndsWith(".umap", StringComparison.OrdinalIgnoreCase) && (kv.Key.StartsWith(CellFolder, StringComparison.OrdinalIgnoreCase) || kv.Key.StartsWith(MainLevel + ".", StringComparison.OrdinalIgnoreCase))).Select(kv => kv.Value).ToList();
Console.Error.WriteLine($"reading {levels.Count} levels");
using (var models = new Models(outDir))
    foreach (var level in levels)
        foreach (var export in provider.LoadPackage(level).GetExports()) models.Read(export);
if (opts.ContainsKey("models-only")) return 0;
foreach (var level in levels)
{
    var exports = provider.LoadPackage(level).GetExports().ToArray();
    var landscapes = exports.Where(a => a.Class?.Name.ToString() is "LandscapeStreamingProxy" or "Landscape")
        .ToDictionary(a => a.Name, a => Json(a).GetProperty("Properties").GetProperty("LandscapeGuid").GetString()!);
    foreach (var actor in exports)
    {
        string cls = actor.Class?.Name.ToString() ?? "";
        if (cls == "LandscapeComponent") ReadLandscape(actor, landscapes[actor.Outer!.Name.ToString()]);
        if (cls == "FoliageInstancedStaticMeshComponent") ReadFoliage(actor);
        if (cls == "SurvivalWorldSettings" && level.Path.StartsWith(MainLevel + ".", StringComparison.OrdinalIgnoreCase)) ReadSurvey(actor);
        if (cls == "BP_ItemSpawnManager_C") ReadSpawns(actor);
        if (cls == "GameZoneVolume") ReadZone(actor);
        if (cls != "BP_POI_Actor_C" && !landmarkClasses.Contains(cls)) continue;
        if (Location(actor) is not { } at) continue;
        if (cls == "BP_POI_Actor_C")
        {
            if (!actor.TryGetValue(out FPackageIndex dataRef, "Point Of Interest Data") || dataRef.Load<UObject>() is not { } data) continue;
            var props = Json(data).GetProperty("Properties");
            var reward = props.TryGetProperty("ItemReward", out var itemReward) && itemReward.TryGetProperty("RowName", out var row) ? row.GetString() : null;
            if (!string.IsNullOrEmpty(reward)) placeRows.Add(reward);
            pois.Add(new
            {
                id = data.Name, reward,
                name = props.TryGetProperty("DisplayName", out var dn) ? Text(dn) : null,
                category = props.TryGetProperty("CategoryTag", out var tag) ? tag.GetProperty("TagName").GetString() : null,
                x = at.X, y = at.Y, z = at.Z,
            });
        }
        else
        {
            landmarks.Add(new { cls, x = at.X, y = at.Y, z = at.Z });
        }
    }
}

// --- names ------------------------------------------------------------------------------

var items = new SortedDictionary<string, object>();
var icons = new Dictionary<string, string>();
var itemMarkers = new Dictionary<string, (string Kind, int Variant)>();
var savedTextures = new HashSet<string>();
var places = new SortedDictionary<string, object>();
Directory.CreateDirectory(Path.Combine(outDir, "previews"));

// The location points at a key item. Its inspection photo and map brush
// are authoritative even when the type of brush differs from the POI tag.
static string? TexturePath(JsonElement value, string property)
{
    if (!value.TryGetProperty(property, out var field) || field.ValueKind != JsonValueKind.Object
        || !field.TryGetProperty("AssetPathName", out var asset) || asset.GetString() is not { } path
        || !path.StartsWith("/Game/", StringComparison.Ordinal)) return null;
    return "Augusta/Content/" + path["/Game/".Length..].Split('.')[0];
}

// The texture a material instance sets for one of its parameters.
string? TextureParameter(string material, string parameter)
{
    var set = Json(provider.LoadPackage(material).GetExports()).EnumerateArray()
        .SelectMany(e => e.TryGetProperty("Properties", out var p) && p.TryGetProperty("TextureParameterValues", out var list) ? list.EnumerateArray() : [])
        .FirstOrDefault(v => v.GetProperty("ParameterInfo").GetProperty("Name").GetString() == parameter);
    return set.ValueKind == JsonValueKind.Object && set.GetProperty("ParameterValue") is { ValueKind: JsonValueKind.Object } value
        && value.GetProperty("ObjectPath").GetString() is { } path && path.StartsWith("/Game/", StringComparison.Ordinal)
        ? "Augusta/Content/" + path["/Game/".Length..].Split('.')[0] : null;
}

void PlaceArt(string row, JsonElement item)
{
    if (!item.TryGetProperty("InspectData", out var inspect) || inspect.ValueKind != JsonValueKind.Object
        || TexturePath(inspect, "InspectModel2DTextureOverrideSoft") is not { } photo
        || TexturePath(item, "Icon") is not { } icon) return;
    var name = Path.GetFileName(photo);
    var brush = Path.GetFileName(icon);
    if (!name.StartsWith("POI", StringComparison.Ordinal) || !brush.StartsWith("T_UI_MapMarker_", StringComparison.Ordinal)) return;
    if (savedTextures.Add(name)) SaveTexture(photo, Path.Combine("previews", name + ".webp"));
    if (savedTextures.Add(brush)) SaveTexture(icon, Path.Combine("icons", brush + ".png"));
    places[row] = new { photo = name, icon = brush };
}
// The picture on a creature's bestiary card, by the item table row of the card.
var cards = new Dictionary<string, string>();
var iconDir = Path.Combine(outDir, "icons");
Directory.CreateDirectory(iconDir);
void InventoryIcon(string row, string texture)
{
    // A trinket's is a material around the picture.
    if (texture.Split('/').Last().StartsWith("MI_ICO_", StringComparison.Ordinal) && TextureParameter(texture, "Icon") is { } picture) texture = picture;
    var name = texture.Split('/').Last();
    if (!name.StartsWith("ICO_")) return;
    if (savedTextures.Add(name))
        SaveTexture(texture, Path.Combine("icons", name + ".png"));
    icons[row] = name;
}
foreach (var table in provider.Files.Where(kv => kv.Key.Contains("/Table_Items", StringComparison.OrdinalIgnoreCase) && kv.Key.EndsWith(".uasset")).Select(kv => kv.Value))
{
    foreach (var export in Json(provider.LoadPackage(table).GetExports()).EnumerateArray())
    {
        if (!export.TryGetProperty("Rows", out var rows)) continue;
        foreach (var row in rows.EnumerateObject())
        {
            if (placeRows.Contains(row.Name)) PlaceArt(row.Name, row.Value);
            if (TexturePath(row.Value, "Icon") is { } card && card.Contains("/CreatureCards/")) cards.TryAdd(row.Name, card);
            var name = row.Value.TryGetProperty("LocalizedDisplayName", out var dn) ? Text(dn) : null;
            if (name is null) continue;
            string? Tag(string prop) => row.Value.TryGetProperty(prop, out var t) && t.ValueKind == JsonValueKind.Object && t.TryGetProperty("TagName", out var n) ? n.GetString() : null;
            if (!row.Name.StartsWith("Bestiary") && TexturePath(row.Value, "Icon") is { } texture)
                InventoryIcon(row.Name, texture);
            if (row.Value.TryGetProperty("MarkerType", out var marker) && row.Value.TryGetProperty("MarkerVariation", out var variation))
                itemMarkers[row.Name] = (marker.GetString()!.Split("::")[1], variation.GetInt32());
            items[row.Name] = new { name, type = row.Value.TryGetProperty("ItemType", out var it) ? it.GetString() : null, keyItem = Tag("KeyItemCategory"), rarity = Tag("RarityTag") };
        }
    }
}
// The hatchable items in these rows have no localized display-name field.
foreach (var (row, icon) in new Dictionary<string, string> {
    ["Taming_EggAnt"] = "Hatchable_Ant_Red", ["Taming_EggBlackAnt"] = "Hatchable_Ant_Black",
    ["Taming_EggLadybug"] = "Hatchable_Laddybug", ["Taming_EggOrb"] = "Hatchable_Spider_OrbWeaver",
})
    InventoryIcon(row, "Augusta/Content/Blueprints/Items/Icons/ICO_" + icon);
foreach (var row in harvestMeshes.Values)
    if (!resources.ContainsKey(row) || !icons.ContainsKey(row))
        throw new InvalidDataException($"missing foliage or icon for {row}, check the game build and mappings");
// What each creature's card shows, by the string id of its name: the running game tells
// creatures apart by it in every language. Where rows share a name, the last has the card:
// a buggy or an unused row before it borrows another creature's.
var creatureIcons = new SortedDictionary<int, string>();
foreach (var row in Json(provider.LoadPackage("Augusta/Content/Blueprints/DataTables/Table_CharacterData").GetExports())
    .EnumerateArray().First(e => e.TryGetProperty("Rows", out _)).GetProperty("Rows").EnumerateObject())
{
    if (!row.Value.TryGetProperty("CharacterName", out var called) || called.GetProperty("StringTableID").GetInt32() != 9
        || !row.Value.TryGetProperty("BestiaryItem", out var item) || !cards.TryGetValue(item.GetProperty("RowName").GetString()!, out var card)) continue;
    var name = "card-" + Path.GetFileName(card)["T_UI_".Length..];
    if (savedTextures.Add(name)) SaveCard(card, Path.Combine("icons", name + ".png"));
    creatureIcons[called.GetProperty("StringID").GetInt32()] = name;
}

// These are the actual map brush arrays indexed by MarkerTypeVariant on
// HUDMarkerData. Preserve empty elements (including the default at zero).
var globals = Json(provider.LoadPackage("Augusta/Content/_Augusta/Global/Data/GlobalUIData_Augusta").GetExports())
    .EnumerateArray().First(e => e.GetProperty("Type").GetString() == "GlobalUIData").GetProperty("Properties");
string MapSymbol(string texture)
{
    var name = Path.GetFileName(texture);
    if (savedTextures.Add(name)) SaveTexture(texture, Path.Combine("icons", name + ".png"));
    return name;
}
string? MarkerIcon(JsonElement brush)
{
    if (!brush.TryGetProperty("ResourceObject", out var resource) || resource.ValueKind != JsonValueKind.Object
        || !resource.TryGetProperty("ObjectPath", out var obj) || obj.GetString() is not { } path
        || !path.StartsWith("/Game/", StringComparison.Ordinal)) return null;
    var texture = "Augusta/Content/" + path["/Game/".Length..].Split('.')[0];
    if (resource.GetProperty("ObjectName").GetString()!.StartsWith("Material'", StringComparison.Ordinal))
    {
        // The optical disks' symbols pulse: a material around one texture. Others are drawn by
        // the material itself.
        var textures = Package(path).EnumerateArray().First(e => e.GetProperty("Type").GetString() == "Material")
            .GetProperty("CachedExpressionData").GetProperty("ReferencedTextures").EnumerateArray().ToArray();
        if (textures is not [{ ValueKind: JsonValueKind.Object } only] || only.GetProperty("ObjectPath").GetString() is not { } inner
            || !inner.StartsWith("/Game/", StringComparison.Ordinal)) return null;
        texture = "Augusta/Content/" + inner["/Game/".Length..].Split('.')[0];
    }
    return Path.GetFileName(texture).StartsWith("T_UI_", StringComparison.Ordinal) ? MapSymbol(texture) : null;
}
var flags = globals.GetProperty("HUDMarkerBrushes").EnumerateArray()
    // The map draws a waypoint with the portrait of whoever placed it, like the compass.
    .Select(e => (Kind: e.GetProperty("Key").GetString()!.Split("::")[1], Brushes: e.GetProperty("Value")))
    .Select(e => (e.Kind, Icons: e.Brushes.GetProperty(e.Kind == "PlayerWaypoint" ? "BrushList" : "MapBrushList").EnumerateArray().Select(MarkerIcon).ToArray()))
    .Where(e => e.Icons.Any(icon => icon is not null))
    .ToDictionary(e => e.Kind, e => e.Icons);
// The symbol an item has on the game's map: each optical disk has its own.
var itemSymbols = new SortedDictionary<string, string>();
foreach (var (row, (kind, variant)) in itemMarkers)
    if (flags.TryGetValue(kind, out var symbols) && variant < symbols.Length && symbols[variant] is { } symbol) itemSymbols[row] = symbol;
// The symbols of the map's legend, by what they stand for.
var legend = globals.GetProperty("LegendIconMap").EnumerateArray().ToDictionary(
    e => e.GetProperty("Key").GetString()!.Split("::")[1],
    e => MapSymbol("Augusta/Content/" + e.GetProperty("Value").GetProperty("ObjectPath").GetString()!["/Game/".Length..].Split('.')[0]));
// Kinds of Milk Molar have symbols of their own on the map, set on its widget.
var collectible = Json(provider.LoadPackage("Augusta/Content/UI/Map/UI_MapCollectible").GetExports()).EnumerateArray()
    .First(e => e.GetProperty("Name").GetString()!.StartsWith("Default__")).GetProperty("Properties");
var molarIcons = new Dictionary<string, string> { ["Personal"] = "BrushMilkMolar", ["Party"] = "BrushMilkMolarGold", ["Buggies"] = "BrushMilkMolarBuggy" }
    .ToDictionary(kv => kv.Key, kv => MapSymbol("Augusta/Content/" + collectible.GetProperty(kv.Value).GetProperty("ObjectPath").GetString()!["/Game/".Length..].Split('.')[0]));
var palette = globals.GetProperty("HUDMarkerColorOptions").EnumerateArray()
    .Select(color => $"#{color.GetProperty("R").GetInt32():x2}{color.GetProperty("G").GetInt32():x2}{color.GetProperty("B").GetInt32():x2}").ToArray();
// The teardrop the HUD draws a marker's icon in (`ArrowIcon` of `UI_HUDMarker`): gray, for the
// marker's color.
var frame = MapSymbol("Augusta/Content/UI/Images/T_UI_LoserWeeper");
var markerArt = new { flags, palette, frame };

var characters = strings.TryGetValue("game/characters", out var chars) ? chars : new();

File.WriteAllText(Path.Combine(outDir, "data.json"), JsonSerializer.Serialize(new { mapBounds, abyssBounds, terrain, zones, pois, places, markerArt, legend, landmarks, items, characters, creatureIcons, resources, molars, molarIcons, containers, buried = buried.ToDictionary(b => b.Key, b => new { b.Value.loot, b.Value.chance, b.Value.points }), icons, itemSymbols, names }, new JsonSerializerOptions { WriteIndented = true }));
Console.Error.WriteLine($"{pois.Count} points of interest, {places.Count} photo records, {landmarks.Count} landmarks, {items.Count} items, {resources.Values.Sum(nodes => nodes.Count)} harvest nodes, {containers.Count} containers, {buried.Values.Sum(b => b.points.Count)} buried spots, {molars.Values.Sum(m => m.Count)} Milk Molars, {creatureIcons.Count} creature cards");
return 0;

// --- helpers ----------------------------------------------------------------------------

static Dictionary<string, string> ParseArgs(string[] args)
{
    var opts = new Dictionary<string, string>();
    for (var i = 0; i + 1 < args.Length; i += 2) opts[args[i].TrimStart('-')] = args[i + 1];
    return opts;
}

static JsonElement Json(object value) => JsonDocument.Parse(Newtonsoft.Json.JsonConvert.SerializeObject(value)).RootElement;

static IEnumerable<JsonElement> Descendants(JsonElement e)
{
    yield return e;
    var children = e.ValueKind switch
    {
        JsonValueKind.Object => e.EnumerateObject().Select(p => p.Value),
        JsonValueKind.Array => e.EnumerateArray(),
        _ => [],
    };
    foreach (var c in children)
        foreach (var d in Descendants(c)) yield return d;
}

// An actor's position: its root component's, when that isn't attached to another one.
static FVector? Location(UObject actor)
{
    if (!actor.TryGetValue(out FPackageIndex root, "RootComponent") || root.IsNull || root.Load<UObject>() is not { } component) return null;
    if (component.TryGetValue(out FPackageIndex parent, "AttachParent") && !parent.IsNull) return null;
    return component.GetOrDefault<FVector>("RelativeLocation");
}

// Every localized string, by table name and id, newest release last so it wins.
Dictionary<string, Dictionary<int, string>> LoadStrings(string locale)
{
    var tables = new Dictionary<string, Dictionary<int, string>>();
    var bundles = provider.Files.Keys.Where(k => k.Contains($"/Localized/{locale}/Text/Text_{locale}.uasset", StringComparison.OrdinalIgnoreCase)).OrderBy(k => k);
    foreach (var bundle in bundles)
    {
        foreach (var export in Json(provider.LoadPackage(bundle).GetExports()).EnumerateArray())
        {
            if (!export.TryGetProperty("Properties", out var props) || !props.TryGetProperty("StringTables", out var list)) continue;
            foreach (var table in list.EnumerateArray())
            {
                var entries = tables.TryGetValue(table.GetProperty("Key").GetString()!, out var e) ? e : tables[table.GetProperty("Key").GetString()!] = new();
                foreach (var entry in table.GetProperty("Value").GetProperty("Entries").EnumerateArray())
                    entries[int.Parse(entry.GetProperty("Key").GetString()!)] = entry.GetProperty("Value").GetProperty("DefaultText").GetString() ?? "";
            }
        }
    }
    return tables;
}
