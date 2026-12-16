// The static meshes placed in the level, for the 3D map's models:
//
//   models/meshes.json    each mesh: where its data is in meshes.bin, its parts by material;
//                         each material: what kind of surface it is (opaque, masked: cut out
//                         by its texture, water, or unseen), and its colour, which is
//                         `texture` x `color`, with the three `masked` colours in
//                         place of `color` where the channels of the `mask` texture are,
//                         and whether its back is drawn too
//   models/meshes.bin     a mesh's vertices (x, y, z, u, v: 32-bit floats), then its
//                         triangles' indices (32 bits each), part by part
//   models/instances.bin  each copy: its mesh's number, then its 3x4 matrix (the X, Y and Z
//                         axes with their scale, then the position), as Unreal multiplies
//                         them (row vectors)
//   models/textures/      the materials' colour textures, at about the size the 3D map shows
//                         them; those of layered materials are painted here (LayeredPaint.cs)
//
// Positions are as the game has them: Unreal centimetres, Z up.

using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using CUE4Parse.UE4.Assets.Exports;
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
    // A mesh is kept at the first level of detail this light, or its last.
    const int MaxTriangles = 4000;
    // Copies smaller than this (centimetres across) don't show on a map.
    const double MinSize = 300.0;
    const int TextureSide = 128;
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
    readonly Dictionary<string, int> materialIds = new(), looks = new();
    readonly List<object> meshes = new();
    readonly List<object> materials = new();
    readonly HashSet<string> textures = new();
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
            // A spline mesh is bent along its spline: its plain mesh isn't where it shows.
            case UStaticMeshComponent component when export.Class?.Name.ToString() is "StaticMeshComponent":
                if (Mesh(component) is { } one) Add(one, component.GetAbsoluteTransform());
                break;
        }
    }

    public void Dispose()
    {
        meshBin.Dispose();
        instances.Dispose();
        using var stream = File.Create(Path.Combine(folder, "meshes.json"));
        JsonSerializer.Serialize(stream, new { copies, meshes, materials });
        Console.Error.WriteLine($"{copies} copies of {meshes.Count} models, {textures.Count} textures");
    }

    (int Id, float Radius)? Mesh(UStaticMeshComponent component)
    {
        // A part of a blueprint only says what it changed: the rest is in what it was made from.
        if (Inherited<FPackageIndex>(component, "StaticMesh", i => !i.IsNull) is not { } reference) return null;
        if (Hidden(component)) return null;
        var overrides = Inherited<FPackageIndex?[]>(component, "OverrideMaterials", m => m.Length > 0) ?? [];
        var key = string.Join('|', overrides.Select(o => Material(o is { IsNull: false } ? o.Load<UMaterialInterface>() : null).ToString()).Prepend(reference.ToString()));
        if (meshIds.TryGetValue(key, out var known)) return known;
        (int, float)? found = null;
        if (reference.Load<UStaticMesh>() is { RenderData: { Bounds: { } bounds } data } mesh)
        {
            var lods = data.LODs?.Where(l => l is { SkipLod: false, PositionVertexBuffer: not null, VertexBuffer: not null, IndexBuffer: not null, Sections.Length: > 0 }).ToList() ?? [];
            if ((lods.FirstOrDefault(l => l.IndexBuffer!.Length / 3 <= MaxTriangles) ?? lods.LastOrDefault()) is { } lod)
            {
                found = (meshes.Count, bounds.SphereRadius);
                Write(mesh, lod, overrides);
            }
        }
        meshIds[key] = found;
        return found;
    }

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

    void Write(UStaticMesh mesh, FStaticMeshLODResources lod, FPackageIndex?[] overrides)
    {
        var offset = meshBin.BaseStream.Position;
        var positions = lod.PositionVertexBuffer!.Verts;
        for (var i = 0; i < positions.Length; i++)
        {
            var uv = lod.VertexBuffer!.UV[i].UV[0];
            foreach (var value in new[] { positions[i].X, positions[i].Y, positions[i].Z, uv.U, uv.V }) meshBin.Write(value);
        }
        var parts = new List<object>();
        foreach (var section in lod.Sections)
        {
            var slot = section.MaterialIndex;
            var own = slot < overrides.Length && overrides[slot] is { IsNull: false } set ? set.Load<UMaterialInterface>() : null;
            var material = own ?? (slot < mesh.Materials?.Length ? mesh.Materials[slot]?.Load<UMaterialInterface>() : null);
            for (var i = 0; i < section.NumTriangles * 3; i++) meshBin.Write((uint)lod.IndexBuffer![(int)section.FirstIndex + i]);
            parts.Add(new { material = Material(material), indices = section.NumTriangles * 3 });
        }
        meshes.Add(new { name = mesh.Name, vertices = positions.Length, offset, parts });
    }

    int Material(UMaterialInterface? material)
    {
        if (material is null) return -1;
        var path = material.GetPathName();
        if (materialIds.TryGetValue(path, out var known)) return known;
        var look = new CMaterialParams2();
        material.GetParams(look, EMaterialDepth.AllLayers);
        var shader = Shader(material);
        var kind = Unseen.IsMatch(shader) ? "unseen" : Water.IsMatch(shader) ? "water" : look.BlendMode switch { EBlendMode.BLEND_Opaque => "opaque", EBlendMode.BLEND_Masked => "masked", _ => "unseen" };
        var name = "";
        float[] color = [1, 1, 1];
        var mask = "";
        float[][]? masked = null;
        if (kind is "opaque" or "masked" && shader == "MM_ML_Basic")
        {
            using var picture = layered.Paint(material);
            // Many come out the same.
            name = $"Layered_{Convert.ToHexString(SHA256.HashData(picture.Bytes))[..16]}";
            if (textures.Add(name)) Save(picture, name);
        }
        else
        {
            foreach (var slot in ColorTextures)
            {
                if (!look.Textures.TryGetValue(slot, out var reference) || !reference.TryLoad(out var loaded) || loaded is not UTexture2D texture || Stub.IsMatch(texture.Name)) continue;
                if (Save(texture)) name = texture.Name;
                if (name != "") break;
            }
            (color, mask, masked) = Dye(look, shader, name != "");
        }
        // Many only differ in what a map doesn't show, or are copies made for one place.
        var entry = new { texture = name, kind, color, mask, masked, twoSided = TwoSided(material) };
        var key = JsonSerializer.Serialize(entry);
        if (!looks.TryGetValue(key, out var id))
        {
            id = looks[key] = materials.Count;
            materials.Add(new { name = material.Name, entry.texture, entry.kind, entry.color, entry.mask, entry.masked, entry.twoSided });
        }
        return materialIds[path] = id;
    }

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
    (float[] Color, string Mask, float[][]? Masked) Dye(CMaterialParams2 look, string shader, bool textured)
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
                return Named("Default Tint") is { } own && MaskOf(look) is { } walls ? (own, walls, [Named("Color Tint 01") ?? own, Named("Color Tint 02") ?? own, Named("Color Tint 03") ?? own]) : (white, "", null);
            case "mm_basic_tintable" when textured:
                string[] channels = ["01 (R)", "02 (G)", "03 (B)"];
                return MaskOf(look) is { } parts
                    ? (white, parts, channels.Select(c => On($"Use Color Tint {c}") ? Named($"Color Tint {c}") ?? white : white).ToArray())
                    : (white, "", null);
            default:
                return (textured ? white : PlainColors.Select(Named).FirstOrDefault(c => c is not null) ?? [0.2f, 0.2f, 0.2f], "", null);
        }
    }

    static float Rounded(float c) => MathF.Round(c, 3);

    string? MaskOf(CMaterialParams2 look) =>
        look.Textures.TryGetValue("Tint Mask", out var reference) && reference.TryLoad(out var loaded) && loaded is UTexture2D mask && !Stub.IsMatch(mask.Name) && Save(mask) ? mask.Name : null;

    /// A texture at the size closest above `side`: the full one is up to 4096 across.
    public static CTexture? Decoded(UTexture2D texture, int side)
    {
        var mip = texture.PlatformData.Mips.LastOrDefault(m => m.SizeX >= side && m.SizeY >= side && m.EnsureValidBulkData(null, 0)) ?? texture.GetFirstMip();
        // A virtual texture has no mips, it's pieced together.
        return mip is null ? TextureDecoder.Decode(texture, side) : TextureDecoder.Decode(texture, mip);
    }

    bool Save(UTexture2D texture)
    {
        if (!textures.Add(texture.Name)) return true;
        if (Decoded(texture, TextureSide) is not { } decoded)
        {
            textures.Remove(texture.Name);
            return false;
        }
        using var small = Resized(decoded, TextureSide);
        Save(small, texture.Name);
        return true;
    }

    public static SKBitmap Resized(CTexture decoded, int side)
    {
        using var bitmap = decoded.ToSkBitmap();
        return bitmap.Resize(new SKImageInfo(side, side, SKColorType.Rgba8888, SKAlphaType.Unpremul), SKFilterQuality.High);
    }

    void Save(SKBitmap picture, string name)
    {
        using var png = picture.Encode(SKEncodedImageFormat.Png, 100);
        File.WriteAllBytes(Path.Combine(folder, "textures", name + ".png"), png.ToArray());
    }

    void Add((int Id, float Radius) mesh, FTransform at)
    {
        var scale = Math.Max(Math.Abs(at.Scale3D.X), Math.Max(Math.Abs(at.Scale3D.Y), Math.Abs(at.Scale3D.Z)));
        if (mesh.Radius * 2 * scale < MinSize || at.ContainsNaN()) return;
        var m = at.ToMatrixWithScale();
        instances.Write(mesh.Id);
        foreach (var value in new[] { m.M00, m.M01, m.M02, m.M10, m.M11, m.M12, m.M20, m.M21, m.M22, m.M30, m.M31, m.M32 }) instances.Write(value);
        copies++;
    }
}
