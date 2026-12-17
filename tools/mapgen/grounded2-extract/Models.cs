// The static meshes placed in the level, for the 3D map's models:
//
//   models/meshes.json    each mesh: where its data is in meshes.bin, its parts by material;
//                         each material: what kind of surface it is (opaque, masked: cut out
//                         by its texture, water, or unseen), and its colour, which is
//                         `texture` x `color`, with the three `masked` colours in
//                         place of `color` where the channels of the `mask` texture are,
//                         how often the texture repeats over one unit of the texture
//                         coordinates (`tiling`), and whether its back is drawn too
//   models/meshes.bin     a mesh's vertices (x, y, z, u, v: 32-bit floats), then its
//                         triangles' indices (32 bits each), part by part
//   models/instances.bin  each copy: its mesh's number, then its 3x4 matrix (the X, Y and Z
//                         axes with their scale, then the position), as Unreal multiplies
//                         them (row vectors)
//   models/textures/      the materials' colour textures, at about the size the 3D map shows
//                         them; those of layered materials are painted here (LayeredPaint.cs).
//                         One that's cut out is larger, and each of its pixels is either
//                         there or not: how much of it is left when it's made smaller is
//                         only right then
//
// A texture may cover several repeats of the texture coordinates, with a picture of its own on
// each (UDIM). Each of those is a texture here, and a part of the mesh.
//
// Positions are as the game has them: Unreal centimetres, Z up.

using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Assets.Exports.Component;
using CUE4Parse.UE4.Assets.Exports.Component.SplineMesh;
using CUE4Parse.UE4.Assets.Exports.Component.StaticMesh;
using CUE4Parse.UE4.Assets.Exports.Material;
using CUE4Parse.UE4.Assets.Exports.StaticMesh;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse_Conversion.Textures;
using SkiaSharp;

sealed class Models : IDisposable
{
    // Copies smaller than this (centimetres across) don't show on a map.
    const double MinSize = 300.0;
    const int TextureSide = 256;
    const int CutOutSide = 1024;
    // Where a material has the texture its surface is coloured by, best first, and what's
    // there when it isn't used.
    static readonly string[] ColorTextures = ["PM_Diffuse", "Diffuse", "Diffuse (VT)", "Diffuse Color", "Diffuse Color (VT)", "Diffuse_01", "Albedo", "diffuse", "Base Color", "BaseColor"];
    public static readonly Regex Stub = new("^(T_)?(Flat|Default|Generic|Noise|FX)|Blank|127grey", RegexOptions.IgnoreCase);
    // The colour of a material without one, best first.
    static readonly string[] PlainColors = ["base_color", "baseColor", "Basecolor", "Base Color", "BaseColor", "Color02", "Color01", "Color_01", "Color", "Diffuse Color"];
    // The shaders that only show in the editor, or aren't a surface at all, and those of water.
    static readonly Regex Unseen = new("^(WorldGridMaterial|SplineEditorMeshMat|M_Trigger_EditorOnly|M_Invisible|M_VolumetricFogShader|M_LampGlow_Mesh|MM_Blockout|MM_FX_.*)$");
    static readonly Regex Water = new("^(MM_Water_|M_WaterSurface)");

    readonly string folder;
    readonly BinaryWriter meshBin, instances;
    readonly Dictionary<string, (int Id, float Radius)?> meshIds = new();
    readonly Dictionary<string, Blocks> blocksOf = new();
    readonly Dictionary<string, int> materialIds = new(), looks = new();
    readonly List<object> meshes = new();
    readonly List<object> materials = new();
    readonly Dictionary<string, (string Name, bool Gaps)?> textures = new();
    readonly LayeredPaint layered = new(TextureSide);
    int copies;

    public Models(string outDir)
    {
        folder = Path.Combine(outDir, "models");
        Directory.CreateDirectory(Path.Combine(folder, "textures"));
        meshBin = new BinaryWriter(File.Create(Path.Combine(folder, "meshes.bin")));
        instances = new BinaryWriter(File.Create(Path.Combine(folder, "instances.bin")));
    }

    public void Read(UObject export)
    {
        // What stands in for whole areas from far away.
        if (export.Outer?.Class?.Name.ToString() == "WorldPartitionHLOD") return;
        switch (export)
        {
            case UInstancedStaticMeshComponent instanced:
                if (Mesh(instanced) is not { } many) break;
                var parent = instanced.GetAbsoluteTransform();
                foreach (var instance in instanced.GetInstances()) Add(many, instance.TransformData * parent);
                break;
            case USplineMeshComponent spline:
                if (Bent(spline) is { } bent) Add(bent, spline.GetAbsoluteTransform());
                break;
            // The landscape is read by itself.
            case UStaticMeshComponent component when export.Class?.Name.ToString() is not "LandscapeNaniteComponent":
                if (Mesh(component) is { } one) Add(one, component.GetAbsoluteTransform());
                break;
            case { } actor when actor.Class?.Name.ToString() == "BP_WaterSurfaceMesh_C":
                Add(Surface(actor), actor.Get<FPackageIndex>("RootComponent").Load<USceneComponent>()!.GetAbsoluteTransform());
                break;
        }
    }

    /// The surface of a pond or a tank, which the game only makes when it runs: a mesh of its
    /// own, or else a square a metre across, in the actor's colour.
    (int Id, float Radius) Surface(UObject actor)
    {
        var shown = Inherited<FPackageIndex>(actor, "CustomWaterSurfaceMesh", i => !i.IsNull);
        // The blueprint's own colour is grey.
        var color = actor.GetOrDefault<FColor>("WaterColor", new FColor(124, 124, 124, 255));
        var key = $"{shown} {color}";
        if (meshIds.TryGetValue(key, out var known)) return known!.Value;
        var material = materials.Count;
        materials.Add(new { name = "BP_WaterSurfaceMesh", texture = "", kind = "water", color = new[] { color.R, color.G, color.B }.Select(Linear).ToArray(), mask = "", masked = (float[][]?)null, tiling = 1f, twoSided = true });
        var (corners, triangles) = shown?.Load<UStaticMesh>() is { } own && Finest(own) is { } lod
            ? (lod.PositionVertexBuffer!.Verts, Enumerable.Range(0, lod.IndexBuffer!.Length).Select(i => (uint)lod.IndexBuffer[i]).ToArray())
            : ([new(-50, -50, 0), new(50, -50, 0), new(50, 50, 0), new(-50, 50, 0)], [0u, 1, 2, 0, 2, 3]);
        var offset = meshBin.BaseStream.Position;
        foreach (var corner in corners)
            foreach (var value in new[] { corner.X, corner.Y, corner.Z, 0, 0 }) meshBin.Write(value);
        foreach (var index in triangles) meshBin.Write(index);
        var found = (meshes.Count, corners.Max(c => c.Size()));
        meshes.Add(new { name = "Water", vertices = corners.Length, offset, parts = new[] { new { material, indices = triangles.Length } } });
        meshIds[key] = found;
        return found;

        static float Linear(byte c) => Rounded(c <= 10 ? c / 255f / 12.92f : MathF.Pow((c / 255f + 0.055f) / 1.055f, 2.4f));
    }

    public void Dispose()
    {
        meshBin.Dispose();
        instances.Dispose();
        using var stream = File.Create(Path.Combine(folder, "meshes.json"));
        JsonSerializer.Serialize(stream, new { copies, meshes, materials });
        Console.Error.WriteLine($"{copies} copies of {meshes.Count} models, {textures.Count} textures");
    }

    /// What a component shows, if it does: a part of a blueprint only says what it changed, and
    /// the rest is in what it was made from.
    static (FPackageIndex Mesh, FPackageIndex?[] Overrides)? Shown(UStaticMeshComponent component) =>
        Inherited<FPackageIndex>(component, "StaticMesh", i => !i.IsNull) is { } mesh && !Hidden(component)
            ? (mesh, Inherited<FPackageIndex?[]>(component, "OverrideMaterials", m => m.Length > 0) ?? [])
            : null;

    (int Id, float Radius)? Mesh(UStaticMeshComponent component)
    {
        if (Shown(component) is not var (reference, overrides)) return null;
        // Many only have materials of their own that look the same.
        var key = string.Join('|', overrides.Select(o => Material(o is { IsNull: false } ? o.Load<UMaterialInterface>() : null, 0, 0).ToString()).Prepend(reference.ToString()));
        if (meshIds.TryGetValue(key, out var known)) return known;
        (int, float)? found = null;
        if (reference.Load<UStaticMesh>() is { } mesh && Finest(mesh) is { } lod)
        {
            found = (meshes.Count, mesh.RenderData!.Bounds!.SphereRadius);
            Write(mesh, lod, lod.PositionVertexBuffer!.Verts, overrides);
        }
        meshIds[key] = found;
        return found;
    }

    /// The mesh of one stretch of a cable, root or vine, bent along its spline. Hardly any two
    /// are the same.
    (int Id, float Radius)? Bent(USplineMeshComponent component)
    {
        if (Shown(component) is not var (reference, overrides) || reference.Load<UStaticMesh>() is not { } mesh || Finest(mesh) is not { } lod) return null;
        var axis = component.ForwardAxis;
        var slices = new Dictionary<float, FTransform>();
        var positions = lod.PositionVertexBuffer!.Verts.Select(v =>
        {
            var along = axis switch { ESplineMeshAxis.X => v.X, ESplineMeshAxis.Y => v.Y, _ => v.Z };
            if (!slices.TryGetValue(along, out var slice)) slices[along] = slice = component.CalcSliceTransform(along);
            return slice.TransformPosition(axis switch { ESplineMeshAxis.X => new(0, v.Y, v.Z), ESplineMeshAxis.Y => new(v.X, 0, v.Z), _ => new(v.X, v.Y, 0) });
        }).ToArray();
        var (low, high) = (positions[0], positions[0]);
        foreach (var p in positions) (low, high) = (new(Math.Min(low.X, p.X), Math.Min(low.Y, p.Y), Math.Min(low.Z, p.Z)), new(Math.Max(high.X, p.X), Math.Max(high.Y, p.Y), Math.Max(high.Z, p.Z)));
        var radius = (high - low).Size() / 2;
        // Most are too small to show, and each would be written.
        if (!Large(radius, component.GetAbsoluteTransform())) return null;
        var id = meshes.Count;
        Write(mesh, lod, positions, overrides);
        return (id, radius);
    }

    static FStaticMeshLODResources? Finest(UStaticMesh mesh) => mesh.RenderData is not { Bounds: not null, LODs: { } lods } ? null :
        lods.FirstOrDefault(l => l is { SkipLod: false, PositionVertexBuffer.Verts.Length: > 0, VertexBuffer: not null, IndexBuffer: not null, Sections.Length: > 0 });

    static T? Inherited<T>(UObject component, string property, Func<T, bool> set) where T : class
    {
        for (UObject? o = component; o is not null; o = o.Template?.Load())
            if (o.TryGetValue(out T value, property) && set(value)) return value;
        return null;
    }

    static bool Hidden(UObject component)
    {
        for (UObject? o = component; o is not null; o = o.Template?.Load())
        {
            if (o.TryGetValue(out bool hidden, "bHiddenInGame")) return hidden;
            if (o.TryGetValue(out bool visible, "bVisible")) return !visible;
        }
        return false;
    }

    void Write(UStaticMesh mesh, FStaticMeshLODResources lod, FVector[] positions, FPackageIndex?[] overrides)
    {
        var offset = meshBin.BaseStream.Position;
        var uvs = lod.VertexBuffer!.UV;
        for (var i = 0; i < positions.Length; i++)
        {
            var uv = uvs[i].UV[0];
            foreach (var value in new[] { positions[i].X, positions[i].Y, positions[i].Z, uv.U, uv.V }) meshBin.Write(value);
        }
        var parts = new List<object>();
        foreach (var section in lod.Sections)
        {
            var slot = section.MaterialIndex;
            var own = slot < overrides.Length && overrides[slot] is { IsNull: false } set ? set.Load<UMaterialInterface>() : null;
            var material = own ?? (slot < mesh.Materials?.Length ? mesh.Materials[slot]?.Load<UMaterialInterface>() : null);
            var blocks = material is null ? Blocks.One : BlocksOf(material);
            // A triangle is in one block: the one its middle is in.
            var triangles = Enumerable.Range(0, section.NumTriangles)
                .Select(t => Enumerable.Range((int)section.FirstIndex + t * 3, 3).Select(i => (int)lod.IndexBuffer![i]).ToArray())
                .GroupBy(t => (X: Block(t.Average(i => uvs[i].UV[0].U), blocks.X), Y: Block(t.Average(i => uvs[i].UV[0].V), blocks.Y)));
            foreach (var block in triangles)
            {
                foreach (var i in block.SelectMany(t => t)) meshBin.Write((uint)i);
                parts.Add(new { material = Material(material, block.Key.X, block.Key.Y), indices = block.Count() * 3 });
            }
        }
        meshes.Add(new { name = mesh.Name, vertices = positions.Length, offset, parts });

        static int Block(float at, int blocks) => blocks == 1 ? 0 : ((int)MathF.Floor(at) % blocks + blocks) % blocks;
    }

    static bool Layered(UMaterialInterface material) => Shader(material) == "MM_ML_Basic";

    /// How many repeats of the texture coordinates a material has pictures for.
    Blocks BlocksOf(UMaterialInterface material)
    {
        var path = material.GetPathName();
        if (blocksOf.TryGetValue(path, out var known)) return known;
        return blocksOf[path] = Layered(material) ? layered.BlocksOf(material) : ColorTexture(Look(material)) is { } texture ? Blocks.Of(texture) : Blocks.One;
    }

    static CMaterialParams2 Look(UMaterialInterface material)
    {
        var look = new CMaterialParams2();
        material.GetParams(look, EMaterialDepth.AllLayers);
        return look;
    }

    static UTexture2D? ColorTexture(CMaterialParams2 look) => ColorTextures
        .Select(slot => look.Textures.TryGetValue(slot, out var reference) && reference.TryLoad(out var loaded) ? loaded as UTexture2D : null)
        .FirstOrDefault(t => t is not null && !Stub.IsMatch(t.Name));

    /// The number of a material, for what's in the block `x`, `y` of its textures.
    int Material(UMaterialInterface? material, int x, int y)
    {
        if (material is null) return -1;
        var place = $"{material.GetPathName()} {x} {y}";
        if (materialIds.TryGetValue(place, out var known)) return known;
        var look = Look(material);
        var shader = Shader(material);
        var kind = Unseen.IsMatch(shader) ? "unseen" : Water.IsMatch(shader) ? "water" : look.BlendMode switch { EBlendMode.BLEND_Opaque => "opaque", EBlendMode.BLEND_Masked => "masked", _ => "unseen" };
        var solid = kind is "opaque" or "masked";
        // What's less opaque than this is a gap.
        var cut = kind == "masked" ? CutOff(material) : 0;
        (string Name, bool Gaps)? picture = null;
        float[] color = [1, 1, 1];
        var mask = "";
        float[][]? masked = null;
        var tiling = 1f;
        if (solid && Layered(material))
        {
            using var painted = layered.Paint(material, x, y);
            // Many come out the same.
            var gaps = Cut(painted, cut);
            var name = $"Layered_{Convert.ToHexString(SHA256.HashData(painted.Bytes))[..16]}";
            if (textures.TryAdd(name, picture = (name, gaps))) Save(painted, name);
        }
        else if (solid)
        {
            if (ColorTexture(look) is { } texture) picture = Save(texture, cut, x, y);
            (color, mask, masked) = Dye(look, shader, picture is not null, x, y);
            // Where the mask is of a tiled texture isn't known, and it's more to look at.
            if (picture is not null && mask == "") tiling = new[] { "UV Tiling", "UVTiling" }.Select(n => look.Scalars.TryGetValue(n, out var times) && times > 0 ? Rounded(times) : 1).Aggregate((a, b) => a * b);
        }
        else if (kind == "water" && look.Colors.TryGetValue("WaterColorNear", out var near)) color = [Rounded(near.R), Rounded(near.G), Rounded(near.B)];
        if (kind == "masked" && picture is not { Gaps: true }) kind = "opaque";
        // Many only differ in what a map doesn't show, or are copies made for one place.
        var entry = new { texture = picture?.Name ?? "", kind, color, mask, masked, tiling, twoSided = TwoSided(material) };
        var key = JsonSerializer.Serialize(entry);
        if (!looks.TryGetValue(key, out var id))
        {
            id = looks[key] = materials.Count;
            materials.Add(new { name = material.Name, entry.texture, entry.kind, entry.color, entry.mask, entry.masked, entry.tiling, entry.twoSided });
        }
        return materialIds[place] = id;
    }

    static float CutOff(UUnrealMaterial? material) => material switch
    {
        UMaterialInstance { BasePropertyOverrides: { bOverride_OpacityMaskClipValue: true } own } => own.OpacityMaskClipValue,
        UMaterialInstance { Parent: { IsNull: false } parent } => CutOff(parent.Load() as UUnrealMaterial),
        UMaterial root => root.OpacityMaskClipValue,
        _ => 1 / 3f,
    };

    static bool TwoSided(UUnrealMaterial? material) => material switch
    {
        UMaterialInstance { BasePropertyOverrides: { bOverride_TwoSided: true } own } => own.TwoSided,
        UMaterialInstance { Parent: { IsNull: false } parent } => TwoSided(parent.Load() as UUnrealMaterial),
        UMaterial root => root.TwoSided,
        _ => false,
    };

    /// The material all its ancestors come from: what the parameters mean depends on it.
    static string Shader(UMaterialInterface material)
    {
        UUnrealMaterial last = material;
        while (last is UMaterialInstance { Parent: { IsNull: false } parent } && parent.Load() is UUnrealMaterial next) last = next;
        return last.Name;
    }

    /// What a material does to the colour of its texture, worked out from the names its shader
    /// gives its parameters (the shaders themselves aren't in the game's files): multiplies it
    /// by `Color`, or by `Masked` instead where the red, green and blue of its `Mask` are.
    (float[] Color, string Mask, float[][]? Masked) Dye(CMaterialParams2 look, string shader, bool textured, int x, int y)
    {
        float[]? Named(string name) => look.Colors.TryGetValue(name, out var c) ? [Rounded(c.R), Rounded(c.G), Rounded(c.B)] : null;
        bool On(string name) => look.Switches.TryGetValue(name, out var on) && on;
        float[] white = [1, 1, 1];

        switch (shader)
        {
            case "MM_Basic_Augusta":
                // Without a texture of its own it multiplies a flat grey one.
                var tint = Named("Tint") ?? white;
                return (textured ? tint : tint.Select(c => Rounded(c * 0.5f)).ToArray(), "", null);
            case "MM_VertexColor_Blend_Edge" when textured:
                return (Named("Diffuse Tint Color") ?? white, "", null);
            case "MM_Ice_Blend_B" when textured:
                return (Named("Frost - Tint") ?? white, "", null);
            case "MM_Character" when textured:
                return (Named("ColorTint") ?? white, "", null);
            case "mm_basic" when textured:
                return (Named("base_color") ?? white, "", null);
            case "MM_Vertex_Blend_Tintable" when textured:
                return Named("Default Tint") is { } own && MaskOf(look, x, y) is { } walls ? (own, walls, [Named("Color Tint 01") ?? own, Named("Color Tint 02") ?? own, Named("Color Tint 03") ?? own]) : (white, "", null);
            case "mm_basic_tintable" when textured:
                string[] channels = ["01 (R)", "02 (G)", "03 (B)"];
                return MaskOf(look, x, y) is { } parts
                    ? (white, parts, channels.Select(c => On($"Use Color Tint {c}") ? Named($"Color Tint {c}") ?? white : white).ToArray())
                    : (white, "", null);
            default:
                return (textured ? white : PlainColors.Select(Named).FirstOrDefault(c => c is not null) ?? [0.2f, 0.2f, 0.2f], "", null);
        }
    }

    static float Rounded(float c) => MathF.Round(c, 3);

    string? MaskOf(CMaterialParams2 look, int x, int y) =>
        look.Textures.TryGetValue("Tint Mask", out var reference) && reference.TryLoad(out var loaded) && loaded is UTexture2D mask && !Stub.IsMatch(mask.Name) ? Save(mask, 0, x, y)?.Name : null;

    /// A texture at the size closest above `side` for each of its blocks: the full one is up to
    /// 4096 across.
    public static CTexture? Decoded(UTexture2D texture, int side)
    {
        var (across, down) = Blocks.Of(texture);
        var mip = texture.PlatformData.Mips.LastOrDefault(m => m.SizeX >= side && m.SizeY >= side && m.EnsureValidBulkData(null, 0)) ?? texture.GetFirstMip();
        // A virtual texture has no mips, it's pieced together.
        return mip is null ? TextureDecoder.Decode(texture, side * Math.Max(across, down)) : TextureDecoder.Decode(texture, mip);
    }

    /// Writes the block `x`, `y` of a texture. Says what it's called and whether it has gaps:
    /// where it's less opaque than `cut` (0: nowhere).
    (string Name, bool Gaps)? Save(UTexture2D texture, float cut, int x, int y)
    {
        var blocks = Blocks.Of(texture);
        (x, y) = (x % blocks.X, y % blocks.Y);
        var name = texture.Name + (blocks == Blocks.One ? "" : $"_{x}_{y}") + (cut > 0 ? FormattableString.Invariant($"_cut{cut:0.###}") : "");
        if (textures.TryGetValue(name, out var known)) return known;
        var side = cut > 0 ? CutOutSide : TextureSide;
        if (Decoded(texture, side) is not { } decoded) return textures[name] = null;
        if (cut > 0) side = Math.Clamp(Math.Max(decoded.Width / blocks.X, decoded.Height / blocks.Y), TextureSide, CutOutSide);
        using var all = Resized(decoded, side * blocks.X, side * blocks.Y);
        using var picture = new SKBitmap(side, side, SKColorType.Rgba8888, SKAlphaType.Unpremul);
        all.ExtractSubset(picture, new SKRectI(x * side, y * side, (x + 1) * side, (y + 1) * side));
        var gaps = Cut(picture, cut);
        Save(picture, name);
        return textures[name] = (name, gaps);
    }

    /// Makes each pixel of a picture opaque or a gap. Says whether there are any.
    static bool Cut(SKBitmap picture, float cut)
    {
        if (cut <= 0) return false;
        var pixels = picture.Pixels;
        picture.Pixels = [.. pixels.Select(p => p.WithAlpha(p.Alpha >= cut * 255 ? byte.MaxValue : byte.MinValue))];
        return pixels.Any(p => p.Alpha < cut * 255);
    }

    /// A texture at another size. Its alpha often isn't how opaque it is, and can be 0 all over:
    /// Skia weighs colours by it, the game doesn't.
    public static SKBitmap Resized(CTexture decoded, int width, int height)
    {
        using var bitmap = decoded.ToSkBitmap();
        var size = new SKImageInfo(width, height, SKColorType.Rgba8888, SKAlphaType.Unpremul);
        using var weighed = bitmap.Resize(size, SKFilterQuality.High);
        SetAlpha(bitmap, _ => byte.MaxValue);
        var small = bitmap.Resize(size, SKFilterQuality.High);
        var alpha = weighed.GetPixelSpan().ToArray();
        SetAlpha(small, i => alpha[i * 4 + 3]);
        return small;
    }

    /// Sets only the alpha of a picture. Through `Pixels` the colour of what's see-through
    /// would be lost.
    public static void SetAlpha(SKBitmap picture, Func<int, byte> alpha)
    {
        using var map = picture.PeekPixels();
        var bytes = map.GetPixelSpan<byte>();
        for (var i = 0; i * 4 < bytes.Length; i++) bytes[i * 4 + 3] = alpha(i);
    }

    void Save(SKBitmap picture, string name)
    {
        using var png = picture.Encode(SKEncodedImageFormat.Png, 100);
        File.WriteAllBytes(Path.Combine(folder, "textures", name + ".png"), png.ToArray());
    }

    void Add((int Id, float Radius) mesh, FTransform at)
    {
        if (!Large(mesh.Radius, at) || at.ContainsNaN()) return;
        var m = at.ToMatrixWithScale();
        instances.Write(mesh.Id);
        foreach (var value in new[] { m.M00, m.M01, m.M02, m.M10, m.M11, m.M12, m.M20, m.M21, m.M22, m.M30, m.M31, m.M32 }) instances.Write(value);
        copies++;
    }

    static bool Large(float radius, FTransform at) =>
        radius * 2 * Math.Max(Math.Abs(at.Scale3D.X), Math.Max(Math.Abs(at.Scale3D.Y), Math.Abs(at.Scale3D.Z))) >= MinSize;
}
