// What the meshes are painted with, for the colours of the 3D map's models:
//
//   materials.json        each material: its shader (the material all the others it's made
//                         from come from), how it's blended, and every parameter it sets:
//                         textures by name, colours, scalars and switches. The shaders
//                         themselves aren't in the game's files: tools/mapgen/subnautica2.py
//                         works out a colour from what their parameters are called
//   textures/<name>.png   the textures those parameters name, small: enough for a colour.
//                         Those `linear` in materials.json hold their values as they are;
//                         the others are colours, sRGB
//   curves/<name>.bin     the colour curve atlases, as the game has them: rows of 16-bit
//                         float RGBA (linear), `curves` in materials.json says how large

using System.Text.Json;
using System.Text.RegularExpressions;
using CUE4Parse.UE4.Assets.Exports.Material;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse_Conversion.Textures;
using SkiaSharp;

sealed class Materials
{
    const int TextureSide = 128;
    // The textures a colour can come from. Normals, roughness, noise and the like are left out.
    static readonly Regex Colored = new("BCM|BaseColor|Diffuse|Albedo|AMOH|Color|Atlas|Curve", RegexOptions.IgnoreCase);

    readonly string folder;
    readonly Dictionary<string, int> ids = new(), looks = new();
    readonly List<object> materials = new();
    readonly Dictionary<string, string?> textures = new();
    readonly Dictionary<string, int[]> curves = new();
    readonly SortedSet<string> linear = new();

    public Materials(string outDir)
    {
        folder = outDir;
        Directory.CreateDirectory(Path.Combine(folder, "textures"));
        Directory.CreateDirectory(Path.Combine(folder, "curves"));
    }

    /// The number of a material, written the first time one that looks like it is met (-1:
    /// none). Many of the level's parts have a copy of their own made when it loads.
    public int Id(UMaterialInterface? material)
    {
        if (material is null) return -1;
        var path = material.GetPathName();
        if (ids.TryGetValue(path, out var known)) return known;
        var look = new CMaterialParams2();
        material.GetParams(look, EMaterialDepth.AllLayers);
        UUnrealMaterial shader = material;
        while (shader is UMaterialInstance { Parent: { IsNull: false } parent } && parent.Load() is UUnrealMaterial next) shader = next;
        var named = new SortedDictionary<string, string>();
        foreach (var (slot, reference) in look.Textures)
            if (Colored.IsMatch(slot) && reference.TryLoad(out var loaded) && loaded is UTexture2D texture && Save(texture) is { } name) named[slot] = name;
        var entry = new
        {
            shader = shader.Name,
            blend = look.BlendMode.ToString(),
            textures = named,
            colors = new SortedDictionary<string, float[]>(look.Colors.ToDictionary(c => c.Key, c => new[] { c.Value.R, c.Value.G, c.Value.B, c.Value.A })),
            scalars = new SortedDictionary<string, float>(look.Scalars),
            switches = new SortedDictionary<string, bool>(look.Switches),
        };
        var key = JsonSerializer.Serialize(entry);
        if (!looks.TryGetValue(key, out var id))
        {
            id = looks[key] = materials.Count;
            materials.Add(new { name = material.Name, entry.shader, entry.blend, entry.textures, entry.colors, entry.scalars, entry.switches });
        }
        return ids[path] = id;
    }

    public void Write()
    {
        using var stream = File.Create(Path.Combine(folder, "materials.json"));
        JsonSerializer.Serialize(stream, new { materials, curves, linear });
        Console.Error.WriteLine($"{materials.Count} materials, {textures.Count(t => t.Value is not null)} textures, {curves.Count} colour curve atlases");
    }

    /// Writes a texture, small, or a colour curve atlas as it is. Says what it's called.
    string? Save(UTexture2D texture)
    {
        var name = texture.Name;
        if (textures.TryGetValue(name, out var known)) return known;
        textures[name] = null;
        if (texture is UCurveLinearColorAtlas)
        {
            if (TextureDecoder.Decode(texture) is not { PixelFormat: CUE4Parse.UE4.Assets.Exports.Texture.EPixelFormat.PF_FloatRGBA } atlas) return null;
            File.WriteAllBytes(Path.Combine(folder, "curves", name + ".bin"), atlas.Data);
            curves[name] = [atlas.Width, atlas.Height];
            return textures[name] = name;
        }
        // The smallest level that's still large enough. A virtual texture has none: it's pieced together.
        var mip = texture.PlatformData.Mips.LastOrDefault(m => m.SizeX >= TextureSide && m.SizeY >= TextureSide && m.EnsureValidBulkData(null, 0)) ?? texture.GetFirstMip();
        if ((mip is null ? TextureDecoder.Decode(texture, TextureSide) : TextureDecoder.Decode(texture, mip)) is not { } decoded) return null;
        using var opaque = decoded.ToSkBitmap();
        // Alpha is something else here (how metallic it is, say), and Skia would weigh colours by it.
        using (var pixels = opaque.PeekPixels())
        {
            var bytes = pixels.GetPixelSpan<byte>();
            for (var i = 3; i < bytes.Length; i += 4) bytes[i] = byte.MaxValue;
        }
        var side = Math.Min(TextureSide, Math.Min(opaque.Width, opaque.Height));
        using var small = opaque.Width == side && opaque.Height == side ? opaque.Copy() : opaque.Resize(new SKImageInfo(side, side, SKColorType.Rgba8888, SKAlphaType.Unpremul), SKFilterQuality.Medium);
        using var png = small.Encode(SKEncodedImageFormat.Png, 100);
        File.WriteAllBytes(Path.Combine(folder, "textures", name + ".png"), png.ToArray());
        if (!texture.SRGB) linear.Add(name);
        return textures[name] = name;
    }
}
