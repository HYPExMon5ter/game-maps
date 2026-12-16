// Frames an item's inventory picture. Shared by the Unreal extractors
// (grounded2-extract, subnautica2-extract).

using SkiaSharp;

static class ItemIcon
{
    // The details pane shows an item up to 232 points wide.
    const int MaxSide = 256;
    const double Margin = 0.06;
    const byte Visible = 8;

    /// <summary>The item cropped to what's visible and centered on a transparent square, as a PNG.
    /// The games draw theirs at any size and place in the picture, so a small one would look
    /// lost and off-center in the app. `icons.py` does the same for the other games.
    /// Null if nothing in the picture is visible.</summary>
    public static byte[]? Png(SKBitmap picture)
    {
        var pixels = picture.Pixels;
        int left = picture.Width, top = picture.Height, right = -1, bottom = -1;
        for (var i = 0; i < pixels.Length; i++)
        {
            if (pixels[i].Alpha <= Visible) continue;
            var (y, x) = Math.DivRem(i, picture.Width);
            (left, right) = (Math.Min(left, x), Math.Max(right, x));
            (top, bottom) = (Math.Min(top, y), Math.Max(bottom, y));
        }
        if (right < 0) return null;

        using var item = new SKBitmap();
        picture.ExtractSubset(item, new SKRectI(left, top, right + 1, bottom + 1));
        var framed = Math.Max(item.Width, item.Height) * (1 + 2 * Margin);
        var scale = Math.Min(1.0, MaxSide / framed);
        var side = (int)Math.Round(framed * scale);
        using var sized = item.Resize(new SKImageInfo(Math.Max(1, (int)Math.Round(item.Width * scale)), Math.Max(1, (int)Math.Round(item.Height * scale))), SKFilterQuality.High);
        using var square = new SKBitmap(side, side);
        using (var canvas = new SKCanvas(square))
        {
            canvas.Clear(SKColors.Transparent);
            canvas.DrawBitmap(sized, (side - sized.Width) / 2, (side - sized.Height) / 2);
        }
        using var png = square.Encode(SKEncodedImageFormat.Png, 100);
        return png.ToArray();
    }
}
