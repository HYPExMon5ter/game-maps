// The colours of a material that's a stack of layers (MM_ML_Basic: most of the park's props).
//
// Each layer is a surface with a texture of its own, and the blend between two of them says
// where the upper one shows: paint over bare wood, then rust, then dirt. Parameters belong to
// a layer or a blend by its place in the stack. What isn't set on the material comes from the
// layer's own preset (MLI_Metal_Paint_C and the like).
//
// This paints the whole stack into one picture. The shader isn't in the game's files. What it
// does is read from its parameters' names. Masks that go by what the models here don't keep (a
// second set of texture coordinates, the colours of their corners) count with their average.

using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Assets.Exports.Material;
using CUE4Parse.UE4.Assets.Exports.Material.Parameters;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse.UE4.Assets.Objects;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse_Conversion.Textures;
using SkiaSharp;

sealed class LayeredPaint(int side)
{
    const EMaterialParameterAssociation OfLayer = EMaterialParameterAssociation.LayerParameter;
    const EMaterialParameterAssociation OfBlend = EMaterialParameterAssociation.BlendParameter;
    const EMaterialParameterAssociation Own = EMaterialParameterAssociation.GlobalParameter;
    // What a layer without a texture has: the shader's flat grey.
    const float Grey = 0.21f;
    // From this many repeats on, a texture is smaller than the picture's pixels can show.
    const float Finest = 16;

    /// A picture of `side` by `side` as the shader reads it: red, green, blue and alpha, or
    /// one value, for each pixel.
    readonly Dictionary<string, float[][]> pictures = new();
    readonly Dictionary<string, Settings> read = new();

    /// What one material or preset sets.
    sealed record Settings(FVectorParameterValue[] Colors, FScalarParameterValue[] Numbers, FTextureParameterValue[] Textures, FStaticSwitchParameter[] Switches);

    /// The picture of a material, over one repeat of its texture coordinates.
    public SKBitmap Paint(UMaterialInterface material)
    {
        var chain = Ancestors(material).ToList();
        var stack = chain.Select(m => m.GetOrDefault<FStructFallback?>("StaticParametersRuntime")?.GetOrDefault<FStructFallback?>("MaterialLayers")).FirstOrDefault(s => s is not null);
        var layers = stack?.GetOrDefault<FPackageIndex?[]>("Layers") ?? [null];
        var blends = stack?.GetOrDefault<FPackageIndex?[]>("Blends") ?? [];
        var sets = chain.Select(Of).ToList();

        var shown = Layer(new Lookup(sets, Preset(layers[0]), OfLayer, 0));
        for (var i = 0; i + 1 < layers.Length && i < blends.Length; i++)
        {
            var blend = new Lookup(sets, Preset(blends[i]), OfBlend, i);
            Adjust(shown, blend);
            if (NameOf(layers[i + 1]) is "MLPassthrough" or "" || Cover(blend, NameOf(blends[i])) is not { } cover) continue;
            var over = Layer(new Lookup(sets, Preset(layers[i + 1]), OfLayer, i + 1));
            for (var p = 0; p < shown.Length; p++)
                for (var k = 0; k < 3; k++) shown[p][k] += (over[p][k] - shown[p][k]) * cover[p];
        }

        var bitmap = new SKBitmap(side, side, SKColorType.Rgba8888, SKAlphaType.Unpremul);
        // What's cut out is, by the bottom layer's texture.
        bitmap.Pixels = [.. shown.Select(c => new SKColor(Byte(c[0]), Byte(c[1]), Byte(c[2]), (byte)MathF.Round(255 * Math.Clamp(c[3], 0, 1))))];
        return bitmap;
    }

    float[][] Layer(Lookup layer)
    {
        // The same texture can be in either slot: the other has a flat one, or none.
        UTexture2D?[] slots = [layer.Texture("Diffuse Color"), layer.Texture("Diffuse Color (VT)")];
        var texture = slots.FirstOrDefault(t => t is not null && !Models.Stub.IsMatch(t.Name)) ?? slots.FirstOrDefault(t => t is not null);
        var at = texture is null ? _ => [Grey, Grey, Grey, 1] : Repeated(texture, layer);
        var surface = Each(p => at(p)[..]);
        Adjust(surface, layer);
        return surface;
    }

    /// A layer's, or a blend's, colour adjustment of a surface.
    void Adjust(float[][] surface, Lookup at)
    {
        if (!at.On("Adjust Diffuse Color") || at.On("Use Vertex Color as Input (DC)") || at.Color("Input Color (DC)") is not { } color) return;
        var mask = at.On("Use Mask (DC)") ? Mask(at) : null;
        Func<float, float, float> blended =
            at.On("Blend Mode: Replace (DC)") ? (under, c) => c :
            at.On("Blend Mode: Overlay (DC)") ? (under, c) => under < 0.5f ? 2 * under * c : 1 - 2 * (1 - under) * (1 - c) :
            at.On("Blend Mode: Add (DC)") ? (under, c) => under + c :
            (under, c) => under * c;
        for (var p = 0; p < surface.Length; p++)
            for (var k = 0; k < 3; k++) surface[p][k] += (Math.Max(blended(surface[p][k], color[k]), 0) - surface[p][k]) * (mask?[p] ?? 1);
    }

    /// Where the layer above a blend covers the ones below; null: nowhere.
    float[]? Cover(Lookup blend, string function)
    {
        switch (function)
        {
            case "MLB_NoisedRamp":
                if (blend.Set("BaseColor_Enable") is false || blend.Texture("BlendMask") is not { } mask) return null;
                // A mask times a noise repeated all over it, with the part between two levels
                // stretched to the full range: what's under the lower one stays bare.
                var at = Channel(Repeated(mask, null), blend.Color("Mask_Channel"));
                var noise = blend.On("Use_Mask_Noise") && blend.Texture("BlendMaskNoise") is { } texture ? Average(texture, blend.Color("Noise_Channel")) : 1;
                var (low, high) = (blend.Number("Ramp_Low") ?? 0, blend.Number("Ramp_High") ?? 1);
                return Each(p => Math.Clamp((at(p) * noise - low) / Math.Max(high - low, 0.01f), 0, 1));
            case "MLB_Blend_Basic":
                return blend.On("Exclusive Override Mode") && !blend.On("Override Diffuse Color") ? null : Mask(blend);
            // The others only change details, or go by the colours of the model's corners.
            default:
                return null;
        }
    }

    /// How much of each pixel the mask of a layer or a blend covers.
    float[] Mask(Lookup at)
    {
        // A second mask breaks up the first, into about half of it. Some copies have more than
        // others.
        var broken = (at.On("Has Secondary Texture Mask") ? 0.5f : 1) * (at.On("Has Per Instance Random Mask") ? 0.5f : 1);
        // Painted on the model's corners: mostly its edges and ends.
        if (!at.On("Has Texture Mask")) return Each(p => at.On("Has Vertex Color Mask") ? 0 : broken);
        var kind = at.On("Virtual Texture (TM)") ? " / VT" : "";
        var texture = at.Texture($"MaskTexture ({(at.Set("sRGB Color Space") is false ? "Linear" : "sRGB")}{kind})") ?? at.Texture($"MaskTexture (Linear{kind})");
        if (texture is null) return new float[side * side];
        var (exponent, times, inverted) = (at.Number("Exponent (TM)") ?? 1, at.Number("Multiply (TM)") ?? 1, at.On("Invert (TM)"));
        var channel = at.Color("Channel (Texture Mask)");
        var value = at.Number("UV Set Index") is > 0 && Average(texture, channel) is var average ? p => average : Channel(Repeated(texture, at), channel);
        return Each(p => Math.Clamp(MathF.Pow(inverted ? 1 - value(p) : value(p), exponent) * times, 0, 1) * broken);
    }

    static Func<int, float> Channel(Func<int, float[]> texture, float[]? channel) =>
        channel is null ? p => texture(p)[0] : p => texture(p) is var c ? Math.Clamp(c[0] * channel[0] + c[1] * channel[1] + c[2] * channel[2] + c[3] * channel[3], 0, 1) : 0;

    float Average(UTexture2D texture, float[]? channel)
    {
        var pixels = Picture(texture);
        // What's white in all channels of a picture with several masks is no part of the model.
        if (pixels.Any(p => p[0] != p[1] || p[1] != p[2])) pixels = [.. pixels.Where(p => p.Min() < 0.97f)];
        return pixels.Length == 0 ? 0 : Enumerable.Range(0, pixels.Length).Average(Channel(p => pixels[p], channel));
    }

    /// The colour of a texture at each pixel of the picture, repeated as often as it is there.
    Func<int, float[]> Repeated(UTexture2D texture, Lookup? at)
    {
        var pixels = Picture(texture);
        var all = at?.Number("UV Tiling") ?? 1;
        var (u, v) = (all * (at?.Number("Tiling (U)") ?? 1), all * (at?.Number("Tiling (V)") ?? 1));
        if (Math.Max(Math.Abs(u), Math.Abs(v)) >= Finest)
        {
            var average = Enumerable.Range(0, 4).Select(k => pixels.Average(p => p[k])).ToArray();
            return _ => average;
        }
        int Wrapped(float at) => (int)(MathF.Abs(at) % side);
        return p => pixels[Wrapped(p / side * v) * side + Wrapped(p % side * u)];
    }

    float[][] Picture(UTexture2D texture)
    {
        if (pictures.TryGetValue(texture.Name, out var known)) return known;
        float[][] pixels = Each(_ => new[] { Grey, Grey, Grey, 1 });
        if (Models.Decoded(texture, side) is { } decoded)
        {
            using var bitmap = Models.Resized(decoded, side);
            var curved = texture.GetOrDefault("SRGB", true);
            pixels = [.. bitmap.Pixels.Select(p => new[] { Value(p.Red, curved), Value(p.Green, curved), Value(p.Blue, curved), p.Alpha / 255f })];
        }
        return pictures[texture.Name] = pixels;
    }

    T[] Each<T>(Func<int, T> pixel) => [.. Enumerable.Range(0, side * side).Select(pixel)];

    static float Value(byte b, bool curved)
    {
        var c = b / 255f;
        return !curved ? c : c <= 0.04045f ? c / 12.92f : MathF.Pow((c + 0.055f) / 1.055f, 2.4f);
    }

    static byte Byte(float linear)
    {
        var c = Math.Clamp(linear, 0, 1);
        return (byte)MathF.Round(255 * (c <= 0.0031308f ? c * 12.92f : 1.055f * MathF.Pow(c, 1 / 2.4f) - 0.055f));
    }

    static string NameOf(FPackageIndex? function) => function is { IsNull: false } ? function.Name : "";

    List<Settings> Preset(FPackageIndex? function) => function is { IsNull: false } && function.Load() is { } preset ? [.. Ancestors(preset).Select(Of)] : [];

    static IEnumerable<UObject> Ancestors(UObject material)
    {
        for (UObject? o = material; o is not null; o = o.GetOrDefault<FPackageIndex?>("Parent") is { IsNull: false } parent ? parent.Load() : null) yield return o;
    }

    Settings Of(UObject o)
    {
        var path = o.GetPathName();
        if (read.TryGetValue(path, out var known)) return known;
        var switches = (o as UMaterialInstance)?.StaticParameters?.StaticSwitchParameters
            ?? o.GetOrDefault<FStructFallback?>("StaticParametersRuntime")?.GetOrDefault<FStaticSwitchParameter[]>("StaticSwitchParameters")
            ?? o.GetOrDefault<FStaticSwitchParameter[]>("StaticSwitchParameterValues");
        return read[path] = new Settings(
            o.GetOrDefault<FVectorParameterValue[]>("VectorParameterValues") ?? [],
            o.GetOrDefault<FScalarParameterValue[]>("ScalarParameterValues") ?? [],
            o.GetOrDefault<FTextureParameterValue[]>("TextureParameterValues") ?? [],
            switches ?? []);
    }

    /// The parameters of one layer or blend: the material's and its ancestors' for that place
    /// in the stack, then its preset's.
    sealed class Lookup(List<Settings> material, List<Settings> preset, EMaterialParameterAssociation kind, int index)
    {
        public float[]? Color(string name) => First(s => s.Colors, c => c.ParameterInfo, name)?.ParameterValue is FLinearColor c ? [c.R, c.G, c.B, c.A] : null;
        public float? Number(string name) => First(s => s.Numbers, n => n.ParameterInfo, name)?.ParameterValue;
        public UTexture2D? Texture(string name) => First(s => s.Textures, t => t.ParameterInfo, name)?.ParameterValue is { IsNull: false } t && t.TryLoad(out var loaded) ? loaded as UTexture2D : null;
        public bool? Set(string name) => First(s => s.Switches, s => s.ParameterInfo, name)?.Value;
        public bool On(string name) => Set(name) is true;

        T? First<T>(Func<Settings, T[]> list, Func<T, FMaterialParameterInfo> info, string name) where T : class
        {
            return In(material, kind, index) ?? In(preset, Own, -1);

            T? In(List<Settings> sets, EMaterialParameterAssociation of, int at) => sets.SelectMany(list)
                .FirstOrDefault(v => info(v) is var i && i.Association == of && i.Index == at && i.Name.Text == name);
        }
    }
}
