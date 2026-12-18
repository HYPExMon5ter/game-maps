// Reads what the Subnautica 2 map pack needs from the game's packaged files:
//
//   landscape.json, landscape.bin   the seabed's height fields (the level's Landscape actors)
//   meshes.json, meshes.bin         every static mesh placed in the level: one low-detail
//                                   copy of each mesh, and where each copy stands
//   materials.json, textures/,      what the meshes are painted with (see Materials.cs)
//   curves/
//   world.json                      every actor that isn't scenery, with its class, the label
//                                   the developers gave it, its texts and the data it points at;
//                                   what's in those classes and data assets; and the named
//                                   places of the developers' "go to" list
//   icons/*.png                     the picture of each kind of signal on the game's HUD
//   creatures/*.png                 the game's pictures of its creatures
//
// Usage:
//   dotnet run -c Release -- --game <Subnautica2 install> --mappings <.usmap> --oodle <oo2core_*_win64.dll> --out <dir> [--engine GAME_Subnautica2] [--icons-only true]
//
// The game saves its packages without property names, so reading them needs type
// mappings: a development build of the agent writes them to %TEMP%\game-maps-unreal.usmap
// while the game runs (see docs/games/subnautica-2.md). The packages are Oodle-compressed;
// any game's oo2core_*_win64.dll will do.
//
// `--engine` is what the game's files are read as, one of CUE4Parse's `EGame` names:
// `GAME_Subnautica2`, its profile for this game's own build of the engine, since the Tar
// Trek update (Unreal 5.7). The builds before it (5.6) read as plain `GAME_UE5_6`. A wrong
// one shows as meshes that can't be read.
//
// Positions are written as the game has them: Unreal centimetres, Z up. The Python tools
// turn them into the map's metres (see tools/mapgen/subnautica2.py).

using System.Text.Json;
using CUE4Parse.Compression;
using CUE4Parse.FileProvider;
using CUE4Parse.MappingsProvider.Usmap;
using CUE4Parse.UE4.Assets;
using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Assets.Exports.Component;
using CUE4Parse.UE4.Assets.Exports.Component.StaticMesh;
using CUE4Parse.UE4.Assets.Exports.Material;
using CUE4Parse.UE4.Assets.Exports.StaticMesh;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse.UE4.Versions;
using CUE4Parse_Conversion.Textures;
using Newtonsoft.Json.Linq;

var opts = ParseArgs(args);
string Opt(string name) => opts.TryGetValue(name, out var v) ? v : throw new ArgumentException($"--{name} is required");

OodleHelper.Initialize(Opt("oodle"));
var engine = Enum.Parse<EGame>(opts.GetValueOrDefault("engine", "GAME_Subnautica2"));
var provider = new DefaultFileProvider(Path.Combine(Opt("game"), "Subnautica2", "Content", "Paks"), SearchOption.TopDirectoryOnly, new VersionContainer(engine), StringComparer.OrdinalIgnoreCase);
provider.Initialize();
provider.MappingsContainer = new FileUsmapTypeMappingsProvider(Opt("mappings"));
// The packages aren't encrypted: mounting takes the all-zero key.
provider.SubmitKey(new CUE4Parse.UE4.Objects.Core.Misc.FGuid(), new CUE4Parse.Encryption.Aes.FAesKey(new byte[32]));
var outDir = Opt("out");
Directory.CreateDirectory(outDir);

const string MainLevel = "Subnautica2/Content/Maps/Main/L_Main";
const string CellFolder = MainLevel + "/_Generated_/";
const string LocationFolder = "Subnautica2/Content/Data/GotoLocations/";
const string PingFolder = "Subnautica2/Content/Data/Pings/";
// The regions the level's zones belong to. A zone only names its region's path, so these
// are read whether or not anything holds them loaded: each has the region's own name.
const string RegionFolder = "/Game/Data/WorldPopulation2/Regions/";

// A mesh is kept at the first level of detail this light, or its last.
const int MaxTriangles = 3000;
// Copies smaller than this (centimetres across) don't show on a map.
const double MinMeshSize = 250.0;

// Scenery: these actors are only their meshes.
string[] sceneryClasses =
[
    "StaticMeshActor", "DecalActor", "PointLight", "SpotLight", "RectLight", "NiagaraActor", "InstancedFoliageActor", "WorldPartitionHLOD",
    "LandscapeStreamingProxy", "Landscape", "PrefabActor", "TextRenderActor", "FMODAmbientSound", "CameraActor", "Actor", "PackedLevelActor",
];
// Components whose own properties say nothing a pin needs.
string[] quietComponents =
[
    "StaticMeshComponent", "InstancedStaticMeshComponent", "HierarchicalInstancedStaticMeshComponent", "SkeletalMeshComponent", "NiagaraComponent",
    "UWEFMODAudioComponent", "FMODAudioComponent", "PointLightComponent", "SpotLightComponent", "RectLightComponent", "DecalComponent", "ArrowComponent",
    "BillboardComponent", "SceneComponent", "TextRenderComponent", "SplineMeshComponent", "AIPerceptionStimuliSourceComponent", "TimelineComponent",
    "ChildActorComponent", "CameraComponent", "UWESaveComponent", "UWEAbilitySystemComponent", "UWEAssetDataComponent",
];
// Properties left out everywhere: links between an actor's own parts, and rendering details.
var skippedProperties = new HashSet<string>
{
    "RootComponent", "BlueprintCreatedComponents", "AttachParent", "UCSSerializationIndex", "bNetAddressable", "CreationMethod", "Tags",
    "OverrideMaterials", "BodyInstance", "LightmassSettings", "StaticMeshDerivedDataKey", "MaterialStreamingRelativeBoxes", "LODData",
    "InstanceComponents", "OwnedComponents", "UCSModifiedProperties", "AssetUserData", "RuntimeGrid", "DataLayerAssets", "ContentBundleGuid",
    "BoxExtent", "SphereRadius", "CapsuleRadius", "CapsuleHalfHeight",
};

// --- icons ----------------------------------------------------------------------------------

// The picture of each kind of signal the game has, under the name of its data asset: the
// agent says which one a signal on the HUD is (`UWEPing.PingData`).
var iconDir = Path.Combine(outDir, "icons");
Directory.CreateDirectory(iconDir);
var icons = 0;
foreach (var file in provider.Files.Where(kv => kv.Key.StartsWith(PingFolder, StringComparison.OrdinalIgnoreCase) && kv.Key.EndsWith(".uasset")).Select(kv => kv.Value))
{
    var ping = provider.LoadPackage(file).GetExports().FirstOrDefault(e => e.Class?.Name.ToString() == "UWEPingData");
    if (ping is null || !ping.TryGetValue(out FPackageIndex thumbnail, "Thumbnail") || thumbnail.Load<UTexture2D>() is not { } texture) continue;
    if (TextureDecoder.Decode(texture) is not { } decoded) continue;
    using var bitmap = decoded.ToSkBitmap();
    using var png = bitmap.Encode(SkiaSharp.SKEncodedImageFormat.Png, 100);
    File.WriteAllBytes(Path.Combine(iconDir, ping.Name + ".png"), png.ToArray());
    icons++;
}
Console.Error.WriteLine($"{icons} signal icons");

// Inventory silhouettes and colours distinguish even similarly named ore,
// regrowing resources and scannable equipment. Keep this index separate from
// signal art: the pin builder picks only the thumbnails the pack actually uses.
const string ItemFolder = "Subnautica2/Content/Data/ItemType/";
var inventory = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
var inventoryDir = Path.Combine(outDir, "inventory");
Directory.CreateDirectory(inventoryDir);
foreach (var file in provider.Files.Where(kv => kv.Key.StartsWith(ItemFolder, StringComparison.OrdinalIgnoreCase) && kv.Key.EndsWith(".uasset"))
    .OrderBy(kv => kv.Key, StringComparer.Ordinal).Select(kv => kv.Value))
{
    var item = provider.LoadPackage(file).GetExports().FirstOrDefault(e => e.Class?.Name.ToString() == "UWEItemType");
    if (item is null) continue;
    var props = Json(item)["Properties"];
    var label = props?["Name"]?["LocalizedString"]?.ToString();
    var path = props?["Thumbnail"]?["AssetPathName"]?.ToString();
    if (string.IsNullOrWhiteSpace(label) || inventory.ContainsKey(label) || path is null || !path.StartsWith("/Game/")) continue;
    var asset = path.Split('.')[0];
    var id = asset.Split('/').Last();
    if (!provider.TryLoadPackageObject<UTexture2D>("Subnautica2/Content/" + asset["/Game/".Length..], out var texture)
        || TextureDecoder.Decode(texture) is not { } decoded) continue;
    using var bitmap = decoded.ToSkBitmap();
    if (ItemIcon.Png(bitmap) is not { } icon) continue;
    File.WriteAllBytes(Path.Combine(inventoryDir, id + ".png"), icon);
    inventory[label] = id;
}
WriteJson("inventory.json", inventory);
Console.Error.WriteLine($"{inventory.Count} inventory icons");

// The game's own pictures of its creatures, by the texture's name.
const string CreatureFolder = "Subnautica2/Content/Utility/Editor/IconBaker/IconTextures/IconBaker_Creatures/";
var creatureDir = Path.Combine(outDir, "creatures");
Directory.CreateDirectory(creatureDir);
var creatures = 0;
foreach (var file in provider.Files.Where(kv => kv.Key.StartsWith(CreatureFolder, StringComparison.OrdinalIgnoreCase) && kv.Key.EndsWith(".uasset")).Select(kv => kv.Value))
{
    if (provider.LoadPackage(file).GetExports().OfType<UTexture2D>().FirstOrDefault() is not { } texture || TextureDecoder.Decode(texture) is not { } decoded) continue;
    using var bitmap = decoded.ToSkBitmap();
    if (ItemIcon.Png(bitmap) is not { } icon) continue;
    File.WriteAllBytes(Path.Combine(creatureDir, texture.Name + ".png"), icon);
    creatures++;
}
Console.Error.WriteLine($"{creatures} creature pictures");
if (opts.ContainsKey("icons-only")) return 0;

var levels = provider.Files
    .Where(kv => kv.Key.EndsWith(".umap", StringComparison.OrdinalIgnoreCase) && (kv.Key.StartsWith(CellFolder, StringComparison.OrdinalIgnoreCase) || kv.Key.StartsWith(MainLevel + ".", StringComparison.OrdinalIgnoreCase)))
    .Select(kv => kv.Value)
    .ToList();
Console.Error.WriteLine($"reading {levels.Count} levels");

// --- the level ----------------------------------------------------------------------------

// Each mesh by path: its number and how big it is, or null for one that can't be drawn.
// A mesh is written the first time it's met and let go of: all of them at full detail
// don't fit in memory.
var meshIds = new Dictionary<string, (int Id, float Radius)?>();
var meshIndex = new List<object>();
var materials = new Materials(outDir);
using var meshBin = new BinaryWriter(File.Create(Path.Combine(outDir, "meshes.bin")));
using var instances = new BinaryWriter(File.Create(Path.Combine(outDir, "instances.bin")));
var instanceCount = 0;
using var landscapeBin = new BinaryWriter(File.Create(Path.Combine(outDir, "landscape.bin")));
var landscape = new List<object>();
var actors = new List<object>();
var classPackages = new Dictionary<string, string>();
var assetPaths = new HashSet<string>();
var failed = 0;
var unreadMeshes = 0;

foreach (var (level, done) in levels.Select((l, i) => (l, i)))
{
    if (done % 500 == 0 && done > 0) Console.Error.WriteLine($"{done} levels read, {meshIndex.Count} meshes");
    var cell = Path.GetFileNameWithoutExtension(level.Path);
    List<UObject> exports;
    try { exports = provider.LoadPackage(level).GetExports().ToList(); }
    catch (Exception e)
    {
        if (failed++ < 5) Console.Error.WriteLine($"{level.Path}: {e.Message}");
        continue;
    }
    // What each actor owns, by the actor's name.
    var owned = exports.Where(e => e.Outer is { } o && o.Class?.Name.ToString() != "Level").GroupBy(e => e.Outer!.Name.ToString()).ToDictionary(g => g.Key, g => g.ToList());

    foreach (var export in exports)
    {
        var cls = export.Class?.Name.ToString() ?? "";
        switch (export)
        {
            case UInstancedStaticMeshComponent ism when cls != "HLODInstancedStaticMeshComponent":
                if (Mesh(ism) is { } instanced)
                {
                    var parent = ism.GetAbsoluteTransform();
                    foreach (var instance in ism.GetInstances())
                        AddInstance(instanced, instance.TransformData * parent);
                }
                break;
            // A spline mesh is bent along its spline: its plain mesh isn't where it shows.
            case UStaticMeshComponent smc when cls is "StaticMeshComponent":
                if (Mesh(smc) is { } mesh) AddInstance(mesh, smc.GetAbsoluteTransform());
                break;
            case USceneComponent component when cls == "LandscapeComponent":
                AddLandscape(component);
                break;
        }
        if (!export.TryGetValue(out FPackageIndex rootIndex, "RootComponent") || rootIndex.IsNull) continue;
        if (sceneryClasses.Contains(cls)) continue;
        if (rootIndex.Load<UObject>() is not USceneComponent root) continue;
        var at = root.GetAbsoluteTransform();
        var rotation = at.Rotator();
        var parts = new SortedDictionary<string, object>();
        foreach (var part in owned.GetValueOrDefault(export.Name) ?? [])
        {
            var partClass = part.Class?.Name.ToString() ?? "";
            var partJson = Json(part);
            var props = quietComponents.Contains(partClass) ? [] : Describe(partJson);
            // The size of whatever shape the actor is, for volumes.
            if (part is USceneComponent shape)
            {
                foreach (var size in new[] { "BoxExtent", "SphereRadius", "CapsuleRadius", "CapsuleHalfHeight" })
                    if (partJson["Properties"]?[size] is { } value && Leaf(value) is { } leaf) props[size] = leaf;
                // A spline's points, where they are in the world: every one of them, where the
                // flattened properties stop after the first few.
                if (partClass.EndsWith("SplineComponent") && partJson["Properties"]?["SplineCurves"] is JObject curves && (curves["Position"] ?? curves["position"])?["Points"] is JArray points)
                {
                    var t = shape.GetAbsoluteTransform();
                    props = new() { ["@spline"] = points.Select(p => p["OutVal"]).OfType<JObject>().Select(v => t.TransformPosition(new FVector(v.Value<float>("X"), v.Value<float>("Y"), v.Value<float>("Z")))).Select(v => new[] { v.X, v.Y, v.Z }).ToArray() };
                }
                else if (props.Count > 0 && shape != root)
                {
                    var t = shape.GetAbsoluteTransform();
                    props["@at"] = new[] { t.Translation.X, t.Translation.Y, t.Translation.Z };
                    props["@scale"] = new[] { t.Scale3D.X, t.Scale3D.Y, t.Scale3D.Z };
                }
            }
            if (props.Count > 0) parts[part.Name] = new { cls = partClass, props };
        }
        if (export.Class is { } classRef && classRef.GetPathName(true) is { } classPath && classPath.StartsWith("/Game/")) classPackages[cls] = classPath;
        var json = Json(export);
        actors.Add(new
        {
            cls,
            name = export.Name,
            label = json["ActorLabel"]?.Value<string>(),
            cell,
            at = new[] { at.Translation.X, at.Translation.Y, at.Translation.Z },
            rot = new[] { rotation.Pitch, rotation.Yaw, rotation.Roll },
            scale = new[] { at.Scale3D.X, at.Scale3D.Y, at.Scale3D.Z },
            props = Describe(json),
            parts,
        });
    }
}
Console.Error.WriteLine($"{actors.Count} actors, {instanceCount} mesh copies of {meshIndex.Count} meshes, {landscape.Count} landscape pieces, {failed} levels failed");
if (unreadMeshes > 0) Console.Error.WriteLine($"{unreadMeshes} meshes couldn't be read: is --engine {engine} the game's engine version?");
WriteJson("meshes.json", new { instances = instanceCount, meshes = meshIndex });
WriteJson("landscape.json", new { pieces = landscape });
materials.Write();

// --- what the actors are --------------------------------------------------------------------

// A blueprint class: its defaults and the parts it's built from, and the class it extends.
var classes = new SortedDictionary<string, object>();
var pending = new Queue<KeyValuePair<string, string>>(classPackages);
while (pending.TryDequeue(out var entry))
{
    var (cls, path) = (entry.Key, entry.Value);
    if (classes.ContainsKey(cls)) continue;
    var package = path.Split('.')[0];
    if (!provider.TryLoadPackage(package, out var loaded))
    {
        classes[cls] = new { path };
        continue;
    }
    var parts = new SortedDictionary<string, object>();
    string? parent = null;
    foreach (var export in loaded.GetExports())
    {
        if (export.Name == cls && export.Super is { } super)
        {
            parent = super.Name.ToString();
            if (super.GetPathName(true) is { } superPath && superPath.StartsWith("/Game/") && !classes.ContainsKey(parent)) pending.Enqueue(new(parent, superPath));
            continue;
        }
        var props = Describe(Json(export));
        if (props.Count > 0) parts[export.Name] = new { cls = export.Class?.Name.ToString(), props };
        // What a part grows (a resource that comes back) is a class nothing has placed.
        if (props.GetValueOrDefault("SeedClass") is string seed && seed.StartsWith("soft @ /Game/") && seed[(seed.LastIndexOf('.') + 1)..] is { } seedClass && !classes.ContainsKey(seedClass))
            pending.Enqueue(new(seedClass, seed["soft @ ".Length..]));
    }
    classes[cls] = new { path, parent, parts };
}

// The data assets actors and classes point at, and what those point at in turn.
var assets = new SortedDictionary<string, object>();
for (var depth = 0; depth < 3; depth++)
{
    foreach (var path in assetPaths.Where(p => !assets.ContainsKey(p)).ToList())
    {
        var package = path.Split('.')[0];
        if (!provider.TryLoadPackage(package, out var loaded))
        {
            assets[path] = new { };
            continue;
        }
        var name = package[(package.LastIndexOf('/') + 1)..];
        var main = loaded.GetExports().FirstOrDefault(e => e.Name == name);
        assets[path] = main is null ? new { } : new { cls = main.Class?.Name.ToString(), props = Describe(Json(main)) };
    }
}

// The developers' named places.
var locations = new List<object>();
foreach (var file in provider.Files.Where(kv => kv.Key.StartsWith(LocationFolder, StringComparison.OrdinalIgnoreCase) && kv.Key.EndsWith(".uasset")).Select(kv => kv.Value))
{
    var location = provider.LoadPackage(file).GetExports().FirstOrDefault(e => e.Class?.Name.ToString() == "SN2GotoLocation");
    if (location is null) continue;
    var at = location.GetOrDefault<FVector>("Location");
    locations.Add(new { name = location.GetOrDefault<string>("Name"), at = new[] { at.X, at.Y, at.Z } });
}

WriteJson("world.json", new { actors, classes, assets, locations });
Console.Error.WriteLine($"{classes.Count} classes, {assets.Count} data assets, {locations.Count} named places");

// Everything that could be read is written, for a look at what's wrong, but a map built
// from it would have holes where the levels are missing.
if (failed > 0)
{
    Console.Error.WriteLine($"{failed} levels couldn't be read: the output is incomplete, don't build a map from it");
    return 1;
}
return 0;

// --- helpers --------------------------------------------------------------------------------

static Dictionary<string, string> ParseArgs(string[] args)
{
    var opts = new Dictionary<string, string>();
    for (var i = 0; i + 1 < args.Length; i += 2) opts[args[i].TrimStart('-')] = args[i + 1];
    return opts;
}

void WriteJson(string file, object value)
{
    using var stream = File.Create(Path.Combine(outDir, file));
    JsonSerializer.Serialize(stream, value);
}

// The mesh a component shows, written to `meshes.bin` the first time it's met with these
// materials: its vertices (three floats each), then its triangles' indices (32 bits each),
// part by part, each painted with one material (see Materials.cs).
(int Id, float Radius)? Mesh(UStaticMeshComponent component)
{
    // A part of a blueprint only says what it changed: the rest is in what it was made from.
    // Materials are set where the mesh is or after: looking further would load every
    // blueprint for each of the level's hundreds of thousands of parts.
    FPackageIndex? reference = null;
    FPackageIndex?[]? overrides = null;
    for (UObject? o = component; o is not null && reference is null; o = o.Template?.Load())
    {
        if (o.TryGetValue(out FPackageIndex set, "StaticMesh") && !set.IsNull) reference = set;
        if (overrides is null && o.TryGetValue(out FPackageIndex?[] materialsSet, "OverrideMaterials") && materialsSet.Length > 0) overrides = materialsSet;
    }
    if (reference is null) return null;
    // A material by what it looks like: many parts have a copy of their own.
    var own = (overrides ?? []).Select(o => o is { IsNull: false } set ? materials.Id(set.Load<UMaterialInterface>()) : -1).ToArray();
    var path = $"{reference}|{string.Join(',', own)}";
    if (meshIds.TryGetValue(path, out var known)) return known;
    (int, float)? found = null;
    var mesh = reference.Load<UStaticMesh>();
    if (mesh is not null && mesh.RenderData is null) unreadMeshes++;
    if (mesh is { RenderData: { Bounds: { } bounds } data })
    {
        var lods = data.LODs?.Where(l => l is { SkipLod: false, PositionVertexBuffer: not null, IndexBuffer: not null }).ToList() ?? [];
        if ((lods.FirstOrDefault(l => l.IndexBuffer!.Length / 3 <= MaxTriangles) ?? lods.LastOrDefault()) is { } lod)
        {
            var verts = lod.PositionVertexBuffer!.Verts;
            var offset = meshBin.BaseStream.Position;
            foreach (var v in verts)
            {
                meshBin.Write(v.X);
                meshBin.Write(v.Y);
                meshBin.Write(v.Z);
            }
            var parts = new List<object>();
            var count = 0;
            foreach (var section in lod.Sections ?? [])
            {
                var slot = section.MaterialIndex;
                var material = slot < own.Length && own[slot] >= 0 ? own[slot] : materials.Id(slot < mesh.Materials?.Length ? mesh.Materials[slot]?.Load<UMaterialInterface>() : null);
                for (var i = 0; i < section.NumTriangles * 3; i++) meshBin.Write((uint)lod.IndexBuffer![(int)section.FirstIndex + i]);
                parts.Add(new { material, indices = section.NumTriangles * 3 });
                count += section.NumTriangles * 3;
            }
            found = (meshIndex.Count, bounds.SphereRadius);
            meshIndex.Add(new { name = mesh.Name, vertices = verts.Length, indices = count, offset, parts });
        }
    }
    meshIds[path] = found;
    return found;
}

// One copy of `mesh` at `at`: its mesh's number, then the copy's 3x4 matrix (the X, Y and
// Z axes with their scale, then the position), as Unreal multiplies them (row vectors).
void AddInstance((int Id, float Radius) mesh, FTransform at)
{
    var scale = Math.Max(Math.Abs(at.Scale3D.X), Math.Max(Math.Abs(at.Scale3D.Y), Math.Abs(at.Scale3D.Z)));
    if (mesh.Radius * 2 * scale < MinMeshSize || at.ContainsNaN()) return;
    var m = at.ToMatrixWithScale();
    instances.Write(mesh.Id);
    foreach (var value in new[] { m.M00, m.M01, m.M02, m.M10, m.M11, m.M12, m.M20, m.M21, m.M22, m.M30, m.M31, m.M32 }) instances.Write(value);
    instanceCount++;
}

// One landscape component: a square of heights, a vertex per quad corner. A height is 16
// bits in its heightmap's red (high) and green channels, 32768 at the component's own zero,
// 128 steps to a unit; the component's transform makes units centimetres.
void AddLandscape(USceneComponent component)
{
    if (!component.TryGetValue(out FPackageIndex textureIndex, "HeightmapTexture") || textureIndex.Load<UTexture2D>() is not { } texture) return;
    if (TextureDecoder.Decode(texture) is not { } decoded) return;
    var quads = component.GetOrDefault<int>("ComponentSizeQuads");
    var subsectionQuads = component.GetOrDefault<int>("SubsectionSizeQuads");
    var subsections = component.GetOrDefault("NumSubsections", 1);
    var bias = component.GetOrDefault<FVector4>("HeightmapScaleBias");
    // Where the component's texels start in a heightmap it may share with others.
    var (startX, startY) = ((int)Math.Round(bias.Z * decoded.Width), (int)Math.Round(bias.W * decoded.Height));
    var side = quads + 1;
    var offset = landscapeBin.BaseStream.Position;
    // Texel bytes are blue, green, red, alpha. Each subsection has its own row and column of
    // vertices, the ones on a shared edge twice.
    for (var y = 0; y < side; y++)
    {
        for (var x = 0; x < side; x++)
        {
            var (sx, vx) = Texel(x, subsectionQuads, subsections);
            var (sy, vy) = Texel(y, subsectionQuads, subsections);
            var texel = ((startY + sy * (subsectionQuads + 1) + vy) * decoded.Width + startX + sx * (subsectionQuads + 1) + vx) * 4;
            landscapeBin.Write((ushort)(decoded.Data[texel + 2] << 8 | decoded.Data[texel + 1]));
        }
    }
    var m = component.GetAbsoluteTransform().ToMatrixWithScale();
    landscape.Add(new { side, offset, matrix = new[] { m.M00, m.M01, m.M02, m.M10, m.M11, m.M12, m.M20, m.M21, m.M22, m.M30, m.M31, m.M32 } });
}

// The subsection and the vertex within it of quad corner `i`.
static (int, int) Texel(int i, int subsectionQuads, int subsections)
{
    var section = Math.Min(i / subsectionQuads, subsections - 1);
    return (section, i - section * subsectionQuads);
}

// An object the way CUE4Parse writes it: its `Properties`, and what its class adds beside them.
static JObject Json(UObject export) => JObject.Parse(Newtonsoft.Json.JsonConvert.SerializeObject(export));

// An object's properties, flattened to "A.B[0]": value. References to other objects are
// "Class'Name' @ /Game/Path", texts their English, tags their names.
SortedDictionary<string, object> Describe(JObject json)
{
    var flat = new SortedDictionary<string, object>();
    if (json["Properties"] is JObject props) Flatten(props, "", flat, 0);
    return flat;
}

void Flatten(JToken token, string path, SortedDictionary<string, object> flat, int depth)
{
    if (flat.Count >= 120 || depth > 6) return;
    if (Leaf(token) is { } leaf)
    {
        flat[path] = leaf;
        return;
    }
    switch (token)
    {
        case JObject o:
            foreach (var p in o.Properties())
                if (depth > 0 || !skippedProperties.Contains(p.Name)) Flatten(p.Value, path.Length == 0 ? p.Name : $"{path}.{p.Name}", flat, depth + 1);
            break;
        case JArray a:
            for (var i = 0; i < Math.Min(a.Count, 24); i++) Flatten(a[i], $"{path}[{i}]", flat, depth + 1);
            break;
    }
}

// A value that's written whole: a number, a text, a reference, a tag, a vector.
object? Leaf(JToken token)
{
    switch (token)
    {
        case JValue v:
            return v.Value is null ? null : v.Value is string or bool or long or double or float or int ? v.Value : v.ToString();
        case JObject o:
            if (o["ObjectName"] is JValue name && o["ObjectPath"] is JValue objectPath)
            {
                var (text, at) = (name.ToString(), objectPath.ToString());
                // A part of the same level isn't something to look up.
                if (!at.StartsWith("/Game/Maps/"))
                {
                    var asset = at.Split('.')[0];
                    if (at.StartsWith("/Game/") && !text.StartsWith("Texture2D'") && !text.StartsWith("StaticMesh'") && !text.StartsWith("Material")) assetPaths.Add($"{asset}.{asset[(asset.LastIndexOf('/') + 1)..]}");
                    return $"{text} @ {asset}";
                }
                return text;
            }
            if (o["AssetPathName"] is JValue soft)
            {
                if (soft.ToString() is not { Length: > 0 } s || s == "None") return null;
                if (s.StartsWith(RegionFolder)) assetPaths.Add(s);
                return $"soft @ {s}";
            }
            if (o["LocalizedString"] is JValue localized) return localized.ToString();
            if (o["SourceString"] is JValue source) return source.ToString();
            if (o["CultureInvariantString"] is JValue invariant) return invariant.ToString();
            if (o.Count == 1 && o["TagName"] is JValue tag) return tag.ToString() is { Length: > 0 } t && t != "None" ? t : null;
            if (o.Count is 3 or 4 && o["X"] is JValue x && o["Y"] is JValue y && o["Z"] is JValue z) return new[] { x.Value<double>(), y.Value<double>(), z.Value<double>() };
            return null;
        default:
            return null;
    }
}

static IEnumerable<JToken> Descendants(JToken token)
{
    yield return token;
    foreach (var child in token.Children())
        foreach (var d in Descendants(child)) yield return d;
}
