# Render thumbnail layouts directly from app captures and the project's icon.
using namespace System.Drawing
using namespace System.Drawing.Drawing2D
using namespace System.Drawing.Imaging
$ErrorActionPreference="Stop"
Add-Type -AssemblyName System.Drawing
$root=Split-Path $PSScriptRoot -Parent
$out=Join-Path $PSScriptRoot 'exports/v4/YouTube'
$null=New-Item -ItemType Directory -Force $out
$logo=[Image]::FromFile((Join-Path $root 'apps/overlay/src-tauri/icons/icon.png'))
function Ink([string]$hex,[int]$alpha=255){
    [Color]::FromArgb($alpha,[ColorTranslator]::FromHtml("#$hex"))
}
function Paint([string]$hex,[int]$alpha=255){[SolidBrush]::new((Ink $hex $alpha))}
function Draw-Heading([string]$t,[float]$x,[float]$y,[float]$width,[float]$height,[string]$hex,[string]$face='Impact',[int]$style=0){
    $p=[GraphicsPath]::new()
    $p.AddString($t,[FontFamily]::new($face),$style,190,[PointF]::Empty,[StringFormat]::GenericTypographic)
    $b=$p.GetBounds()
    $scale=[Math]::Min($width/$b.Width,$height/$b.Height)
    $mat=[Matrix]::new($scale,0,0,$scale,($x-$b.X*$scale),($y-$b.Y*$scale))
    $p.Transform($mat)
    $g.TranslateTransform(2,6)
    $g.FillPath((Paint '00050B' 140),$p)
    $g.TranslateTransform(-2,-6)
    $g.FillPath((Paint $hex),$p)
    $p.Dispose();$mat.Dispose()
}
function Draw-Capture($path,[float]$size,[float]$px,[float]$py,[float]$dx,[float]$dy){
    $im=[Image]::FromFile((Join-Path $PSScriptRoot "work/$path.jpg"))
    $h=$im.Height*$size/$im.Width
    $g.DrawImage($im, [RectangleF]::new(($dx-$size*$px),($dy-$h*$py),$size,$h))
    $im.Dispose()
}
function Draw-Shade([int]$x,[int]$y,[int]$w,[int]$h,[int]$a1,[int]$a2,[int]$angle=0) {
    $rect=[Rectangle]::new($x,$y,$w,$h)
    $fade=[LinearGradientBrush]::new($rect,(Ink '050D1D' $a1),(Ink '050D1D' $a2),[float]$angle)
    $fade.WrapMode=[WrapMode]::TileFlipXY
    $g.FillRectangle($fade,$rect)
    $fade.Dispose()
}
function Draw-Pin([float]$x,[float]$y,[float]$s,[string]$c){
    $saved=$g.Save();$g.TranslateTransform($x,$y);$g.ScaleTransform($s,$s)
    $g.FillEllipse((Paint '0B0C1F' 125),-73,-11,146,31)
    $g.DrawEllipse([Pen]::new((Ink 'FFFFFF' 200),4),-68,-13,136,27)
    $p=[GraphicsPath]::new()
    $p.AddBezier(0,0,-9,-10,-71,-72,-71,-116)
    $p.AddArc(-71,-187,142,142,180,180)
    $p.AddBezier(71,-116,71,-72,9,-10,0,0)
    $p.CloseFigure()
    $g.DrawPath([Pen]::new((Ink '070B16' 180),15),$p)
    $g.FillPath((Paint $c),$p)
    $g.DrawPath([Pen]::new((Ink 'FFFFFF'),6),$p)
    $g.FillEllipse((Paint '131224'),-34,-150,68,68)
    $g.FillEllipse((Paint 'FBFCFE'),-15,-131,30,30)
    $p.Dispose();$g.Restore($saved)
}
function Draw-Target([int]$x,[int]$y,[float]$r,[string]$c){
    $g.DrawEllipse([Pen]::new((Ink '060C19' 160),13),$x-$r,$y-$r,2*$r,2*$r)
    $g.DrawEllipse([Pen]::new((Ink $c),7),$x-$r,$y-$r,2*$r,2*$r)
    $saved=$g.Save();$g.TranslateTransform($x,$y)
    for($j=0;$j -lt 4;$j++){
        $g.DrawLine([Pen]::new((Ink '071122' 210),12),0,($r+2),0,($r+25))
        $g.DrawLine([Pen]::new((Ink $c),6),0,($r-4),0,($r+22))
        $g.RotateTransform(90)
    }
    $g.Restore($saved)
}
function Draw-Brand([int]$x,[int]$y,[string]$label,[int]$max=570) {
    $g.DrawImage($logo,$x,$y,65,65)
    Draw-Heading $label ($x+83) ($y+17) $max 32 'F8FBFF' 'Segoe UI' 1
}
# Frame, source, source width, anchor and placement, accent, eyebrow, main copy, callout.
$designs=@(
    @('Showcase','forest/ridge/0090',2640,.601,.292,934,290,'BB92FF','FREE PC OVERLAY','GAME','MAPS','pin'),
    @('Sons-of-the-Forest','forest/seek/0090',2820,.5,.5,904,335,'FFC355','SONS OF THE FOREST','CAVE','ROUTES','target'),
    @('Valheim','norse/seek/0090',3220,.5,.5,958,360,'95FFC9','VALHEIM',"WHERE’S",'HALDOR?','target'),
    @('Grounded-2','park/seek/0090',3010,.5,.5,930,357,'D4FF63','GROUNDED 2','FROSTBITTEN','KEY','target'),
    @('Subnautica-2','v3/takes/dive/solo',2400,.525,.478,908,352,'63F4FC','SUBNAUTICA 2','LOW ON','OXYGEN?','target'),
    @('Enshrouded','mist/seek/0090',3430,.5,.5,947,353,'FFE173','ENSHROUDED','BLACKSMITH','VAULT','target'),
    @('Sunkenland','crew/seek/0090',1900,.50,.50,943,351,'75F2E0','SUNKENLAND','METAL','MINE','target'),
    @('Stranded-Deep','raft/atoll/0090',2160,.50,.50,908,356,'6AEAFF','STRANDED DEEP','LAND','AHEAD','pin'),
    @('15s-Landscape','forest/orbit/0090',1760,.50,.45,914,340,'D0A3FF','GAME MAPS','CAVES','IN 3D','none'),
    @('15s-Vertical','v3/takes/park/crowded',2800,.515,.50,360,650,'DBFF67','GAME MAPS','TOO MANY','PINS?','portrait')
)
$proof=[Bitmap]::new(1595,678)
$pg=[Graphics]::FromImage($proof)
$pg.Clear((Ink '14161C'));$pg.InterpolationMode='HighQualityBicubic'
$i=0
foreach ($d in $designs) {
    $key,$source,$width,$px,$py,$x,$y,$accent,$brand,$line1,$line2,$mode=$d
    $w,$h=1280,720
    if($mode -eq 'portrait'){$w,$h=720,1280}
    $bmp=[Bitmap]::new($w,$h,[PixelFormat]::Format24bppRgb)
    $g=[Graphics]::FromImage($bmp)
    $g.SmoothingMode='AntiAlias';$g.InterpolationMode='HighQualityBicubic'
    $g.Clear((Ink '050D1D'))
    Draw-Capture $source $width $px $py $x $y
    if($mode -eq 'portrait'){
        Draw-Shade 0 0 720 900 255 0 90
        Draw-Shade 0 660 720 620 0 245 90
        Draw-Brand 62 164 $brand
        Draw-Heading $line1 60 255 610 155 'FAF9F4'
        Draw-Heading $line2 60 398 607 192 $accent
    } else {
        Draw-Shade 0 0 475 720 252 226
        Draw-Shade 475 0 406 720 226 0
        if($key -in 'Grounded-2','Subnautica-2','Enshrouded','Valheim'){
            Draw-Shade 0 0 630 720 0 82
            Draw-Shade 630 0 180 720 82 0
        }
        Draw-Shade 0 544 1280 176 0 110 90
        Draw-Shade 0 0 1280 120 90 0 90
        if($mode -eq 'target'){Draw-Target $x $y 90 $accent}
        if($mode -eq 'pin'){Draw-Pin $x $y 1.02 $(if($key -eq 'Showcase'){'A462FA'}else{'12C9EF'})}
        Draw-Brand 68 113 $brand
        if($key -in 'Enshrouded','Grounded-2'){
            Draw-Heading $line1 68 221 660 147 'FFFDF6'
            Draw-Heading $line2 68 356 657 205 $accent
        } elseif ($key -in 'Valheim','Subnautica-2') {
            Draw-Heading $line1 68 218 648 154 'FFFDF6'
            Draw-Heading $line2 68 396 680 177 $accent
        } else {
            Draw-Heading $line1 68 209 650 169 'FFFDF6'
            Draw-Heading $line2 68 402 673 178 $accent
        }
    }
    $g.Dispose()
    $dest=Join-Path $out "$key.png"
    $bmp.Save($dest,[ImageFormat]::Png)
    if($mode -eq 'portrait'){$pg.DrawImage($bmp,1214,0,381,678)}
    else{$pg.DrawImage($bmp,($i%3)*405,[int][Math]::Floor($i/3)*228,398,224)}
    $bmp.Dispose()
    $i++
    "{0} {1}" -f $key,(Get-Item $dest).Length
}
$pg.Dispose();$proof.Save((Join-Path $out 'Contact-sheet.png'),[ImageFormat]::Png)
$proof.Dispose();$logo.Dispose()
