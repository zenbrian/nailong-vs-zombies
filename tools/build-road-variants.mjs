/**
 * 以既有 6 張無縫地板貼圖（public/textures/roads/floor_01~06.jpg）為母本，
 * 替每種道路拓撲額外產生 2 套視覺變體（合計 6 × 3 = 18 張）：
 *   - v1：原本的暗夜荒廢街道（保留不動）
 *   - v2：老舊補丁與胎痕路面（深色柏油修補塊 + 長煞車胎痕 + 暗油漬 + 落葉雜紙，無霓虹發光色）
 *   - v3：屍潮重災破損區（焦黑炸痕 + 裂縫 + 暗紅血漬拖痕 + 黃黑施工/警示路面漆 + 碎石）
 *
 * 所有效果都在距離區塊邊緣內縮的安全區內淡出，保證任意組合 Wang Tile 拼接 100% 無縫。
 *
 *   node tools/build-road-variants.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DIR = resolve('public/textures/roads');

// 每種道路的「路面可視區」像素座標（1024×1024，避開建築區與最外圍 44px 接縫帶）
// 32m 對應 1024px -> 1m = 32px；道路 [-7, +7] = [288, 736]
const TILES = [
  { base: 'floor_01_str', seed: 101, roadRects: [[48, 304, 928, 416]] },
  { base: 'floor_02_crs', seed: 202, roadRects: [[48, 304, 928, 416], [304, 48, 416, 928]] },
  { base: 'floor_03_tjn', seed: 303, roadRects: [[48, 304, 928, 416], [304, 304, 416, 672]] },
  { base: 'floor_04_crn', seed: 404, roadRects: [[304, 304, 672, 416], [304, 304, 416, 672]] },
  { base: 'floor_05_ded', seed: 505, roadRects: [[304, 320, 416, 656]] },
  { base: 'floor_06_plz', seed: 606, roadRects: [[280, 72, 464, 880], [72, 280, 880, 464]] },
];

const tmp = mkdtempSync(join(tmpdir(), 'road-var-'));
const psScript = join(tmp, 'make_variants.ps1');

writeFileSync(
  psScript,
  `param([string]$InPath, [string]$OutV2, [string]$OutV3, [int]$Seed, [string]$RectsJson)
Add-Type -AssemblyName System.Drawing

$rects = ConvertFrom-Json $RectsJson
$src = [System.Drawing.Bitmap]::FromFile($InPath)
$W = $src.Width
$H = $src.Height

function Save-Jpg($bmp, $path, $qual) {
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$qual)
  $bmp.Save($path, $codec, $ep)
}

function Add-RadialGlow($g, $cx, $cy, $rx, $ry, $centerCol) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddEllipse([float]($cx - $rx), [float]($cy - $ry), [float]($rx * 2), [float]($ry * 2))
  $pgb = New-Object System.Drawing.Drawing2D.PathGradientBrush($path)
  $pgb.CenterColor = $centerCol
  $pgb.SurroundColors = @([System.Drawing.Color]::FromArgb(0, $centerCol.R, $centerCol.G, $centerCol.B))
  $g.FillPath($pgb, $path)
  $pgb.Dispose()
  $path.Dispose()
}

function Pick-RoadPoint($rng, $rects, $pad) {
  $r = $rects[$rng.Next(0, $rects.Count)]
  $x0 = [int]$r[0] + $pad
  $y0 = [int]$r[1] + $pad
  $rw = [Math]::Max(16, [int]$r[2] - $pad * 2)
  $rh = [Math]::Max(16, [int]$r[3] - $pad * 2)
  return @($rng.Next($x0, $x0 + $rw), $rng.Next($y0, $y0 + $rh))
}

# ==========================================================
# Variant 2: Patched Asphalt & Skid Marks (no neon / no purple tint)
# ==========================================================
$v2 = New-Object System.Drawing.Bitmap($W, $H)
$g2 = [System.Drawing.Graphics]::FromImage($v2)
$g2.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g2.DrawImage($src, 0, 0, $W, $H)

$rng2 = New-Object System.Random($Seed + 1000)

# Dark tar asphalt repair patches strictly inside road interior
for ($i = 0; $i -lt 5; $i++) {
  $pt = Pick-RoadPoint $rng2 $rects 104
  $pw = $rng2.Next(56, 130)
  $ph = $rng2.Next(36, 86)
  $px = $pt[0] - [int]($pw / 2)
  $py = $pt[1] - [int]($ph / 2)
  $tarBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(115, 22, 22, 24))
  $g2.FillRectangle($tarBr, $px, $py, $pw, $ph)
  $tarBr.Dispose()
  $seamPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(175, 10, 10, 12), 4)
  $g2.DrawRectangle($seamPen, $px, $py, $pw, $ph)
  $seamPen.Dispose()
  # Subtle weathered gravel speckles on top of patch
  for ($k = 0; $k -lt 14; $k++) {
    $sp = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(85, 68, 66, 64))
    $g2.FillRectangle($sp, $px + $rng2.Next(4, $pw - 6), $py + $rng2.Next(4, $ph - 6), $rng2.Next(3, 8), $rng2.Next(2, 6))
    $sp.Dispose()
  }
}

# Dark oil stains & muddy tire dirt
for ($i = 0; $i -lt 6; $i++) {
  $pt = Pick-RoadPoint $rng2 $rects 88
  $rx = $rng2.Next(28, 72)
  $ry = $rng2.Next(22, 56)
  Add-RadialGlow $g2 $pt[0] $pt[1] $rx $ry ([System.Drawing.Color]::FromArgb(120, 14, 13, 14))
}

# Paired dark tire brake / skid marks
$skidPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(110, 10, 10, 12), 9)
$skidPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$skidPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
for ($i = 0; $i -lt 3; $i++) {
  $pt = Pick-RoadPoint $rng2 $rects 120
  $ang = ($rng2.NextDouble() - 0.5) * 0.7
  $len = $rng2.Next(95, 175)
  $dx = [Math]::Cos($ang) * $len
  $dy = [Math]::Sin($ang) * $len
  $nx = -[Math]::Sin($ang) * 28
  $ny = [Math]::Cos($ang) * 28
  $x1 = [float]($pt[0] - $dx * 0.5); $y1 = [float]($pt[1] - $dy * 0.5)
  $x2 = [float]($pt[0] + $dx * 0.5); $y2 = [float]($pt[1] + $dy * 0.5)
  $g2.DrawLine($skidPen, $x1, $y1, $x2, $y2)
  $g2.DrawLine($skidPen, [float]($x1 + $nx), [float]($y1 + $ny), [float]($x2 + $nx), [float]($y2 + $ny))
}
$skidPen.Dispose()

# Scattered dry brown leaves & faded grey litter
for ($i = 0; $i -lt 36; $i++) {
  $pt = Pick-RoadPoint $rng2 $rects 72
  $sz = $rng2.Next(4, 12)
  $col = if ($i % 3 -eq 0) { [System.Drawing.Color]::FromArgb(165, 102, 78, 46) } elseif ($i % 3 -eq 1) { [System.Drawing.Color]::FromArgb(150, 142, 136, 124) } else { [System.Drawing.Color]::FromArgb(160, 74, 66, 56) }
  $lb = New-Object System.Drawing.SolidBrush($col)
  $g2.FillEllipse($lb, $pt[0], $pt[1], $sz, [int]($sz * 0.65))
  $lb.Dispose()
}

$g2.Dispose()
Save-Jpg $v2 $OutV2 84
$v2.Dispose()

# ==========================================================
# Variant 3: Apocalypse Outbreak / Hazard Zone (blood, cracks, scorch, caution stripes, rubble)
# ==========================================================
$v3 = New-Object System.Drawing.Bitmap($W, $H)
$g3 = [System.Drawing.Graphics]::FromImage($v3)
$g3.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g3.DrawImage($src, 0, 0, $W, $H)

$rng3 = New-Object System.Random($Seed + 2000)

# Dusty scorched grime patches inside road
for ($i = 0; $i -lt 5; $i++) {
  $pt = Pick-RoadPoint $rng3 $rects 96
  $rad = $rng3.Next(75, 155)
  Add-RadialGlow $g3 $pt[0] $pt[1] $rad ($rad * 0.85) ([System.Drawing.Color]::FromArgb(115, 16, 11, 10))
}

# Faded yellow-black hazard / quarantine road stripe patch (only inside safe interior)
$hPt = Pick-RoadPoint $rng3 $rects 110
$g3.Save() | Out-Null
$g3.TranslateTransform([float]$hPt[0], [float]$hPt[1])
$g3.RotateTransform([float]($rng3.Next(-25, 26)))
$hazBg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(115, 184, 138, 32))
$g3.FillRectangle($hazBg, -76, -16, 152, 32)
$hazBg.Dispose()
$hazPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(145, 22, 18, 20), 11)
for ($x = -72; $x -le 80; $x += 24) {
  $g3.DrawLine($hazPen, $x, 16, $x + 14, -16)
}
$hazPen.Dispose()
# Scuff over hazard paint so it looks worn
for ($k = 0; $k -lt 20; $k++) {
  $scuff = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(120, 34, 30, 32))
  $g3.FillEllipse($scuff, $rng3.Next(-78, 70), $rng3.Next(-18, 12), $rng3.Next(8, 28), $rng3.Next(6, 16))
  $scuff.Dispose()
}
$g3.Restore($g3.Save()) | Out-Null

# Reset transform cleanly
$g3.ResetTransform()

# Deep dark dried blood pools, drag marks & splatters
for ($i = 0; $i -lt 6; $i++) {
  $pt = Pick-RoadPoint $rng3 $rects 90
  $bx = $pt[0]; $by = $pt[1]
  $br = $rng3.Next(26, 62)
  Add-RadialGlow $g3 $bx $by $br ($br * 0.82) ([System.Drawing.Color]::FromArgb(155, 86, 10, 14))
  Add-RadialGlow $g3 ($bx + $rng3.Next(-12, 12)) ($by + $rng3.Next(-12, 12)) ($br * 0.55) ($br * 0.45) ([System.Drawing.Color]::FromArgb(180, 52, 5, 8))
  # Blood drag streak
  $ang = $rng3.NextDouble() * [Math]::PI * 2
  $len = $rng3.Next(45, 110)
  $dragPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(105, 76, 8, 12), [float]$rng3.Next(8, 18))
  $dragPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $dragPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g3.DrawLine($dragPen, [float]$bx, [float]$by, [float]($bx + [Math]::Cos($ang) * $len), [float]($by + [Math]::Sin($ang) * $len))
  $dragPen.Dispose()
  # Splatter droplets
  $dropBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(165, 92, 10, 14))
  for ($d = 0; $d -lt 12; $d++) {
    $da = $rng3.NextDouble() * [Math]::PI * 2
    $dd = $rng3.Next(18, 72)
    $ds = $rng3.Next(3, 10)
    $g3.FillEllipse($dropBrush, [float]($bx + [Math]::Cos($da) * $dd), [float]($by + [Math]::Sin($da) * $dd), $ds, $ds)
  }
  $dropBrush.Dispose()
}

# Branching asphalt impact cracks
$crackPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(195, 12, 10, 14), 3)
$crackHi = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(65, 96, 88, 84), 1.5)
for ($c = 0; $c -lt 4; $c++) {
  $pt = Pick-RoadPoint $rng3 $rects 105
  $cx = [float]$pt[0]; $cy = [float]$pt[1]
  for ($arm = 0; $arm -lt 5; $arm++) {
    $x = $cx; $y = $cy
    $a = ($arm / 5.0) * [Math]::PI * 2 + $rng3.NextDouble() * 0.6
    for ($s = 0; $s -lt 5; $s++) {
      $step = $rng3.Next(14, 34)
      $nx = $x + [Math]::Cos($a) * $step
      $ny = $y + [Math]::Sin($a) * $step
      $g3.DrawLine($crackHi, $x + 1, $y + 1, $nx + 1, $ny + 1)
      $g3.DrawLine($crackPen, $x, $y, $nx, $ny)
      $x = $nx; $y = $ny
      $a += ($rng3.NextDouble() - 0.5) * 0.9
    }
  }
}
$crackPen.Dispose(); $crackHi.Dispose()

# Scattered concrete chunks & crumpled papers
for ($i = 0; $i -lt 32; $i++) {
  $pt = Pick-RoadPoint $rng3 $rects 74
  $sz = $rng3.Next(5, 15)
  $col = if ($i % 4 -eq 0) { [System.Drawing.Color]::FromArgb(175, 165, 156, 140) } else { [System.Drawing.Color]::FromArgb(195, 76, 72, 70) }
  $rb = New-Object System.Drawing.SolidBrush($col)
  $g3.FillRectangle($rb, $pt[0], $pt[1], $sz, [int]($sz * 0.75))
  $rb.Dispose()
}

$g3.Dispose()
Save-Jpg $v3 $OutV3 84
$v3.Dispose()
$src.Dispose()
`,
);

try {
  for (const t of TILES) {
    const inPath = join(DIR, `${t.base}.jpg`);
    const outV2 = join(DIR, `${t.base}_v2.jpg`);
    const outV3 = join(DIR, `${t.base}_v3.jpg`);
    execFileSync(
      'powershell',
      [
        '-ExecutionPolicy', 'Bypass',
        '-File', psScript,
        '-InPath', inPath,
        '-OutV2', outV2,
        '-OutV3', outV3,
        '-Seed', String(t.seed),
        '-RectsJson', JSON.stringify(t.roadRects),
      ],
      { stdio: 'inherit' },
    );
    const kb2 = (statSync(outV2).size / 1024).toFixed(1);
    const kb3 = (statSync(outV3).size / 1024).toFixed(1);
    console.log(`${t.base}: v2=${kb2} KB, v3=${kb3} KB`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
