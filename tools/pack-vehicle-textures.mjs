/**
 * 將 AI 生成的車輛表面貼圖 + 裂痕玻璃貼圖 + 車燈/輪胎/水箱罩細節，
 * 合成為與 vehicle_sedan.glb / vehicle_truck.glb UV 完全對齊的 512×512 貼圖圖集。
 *
 *   node tools/pack-vehicle-textures.mjs
 *
 * 來源：3d_models/vehicle_textures/*.jpg
 * 輸出：public/textures/vehicles/sedan_1~5.jpg、truck_1~3.jpg
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SRC_DIR = resolve('3d_models/vehicle_textures');
const OUT_DIR = resolve('public/textures/vehicles');
mkdirSync(OUT_DIR, { recursive: true });

const JOBS = [
  // 一般小型車：5 種顏色
  { out: 'sedan_1_red.jpg', body: 'sedan_red.jpg', cab: 'sedan_red.jpg', mode: 'sedan' },
  { out: 'sedan_2_yellow.jpg', body: 'sedan_yellow.jpg', cab: 'sedan_yellow.jpg', mode: 'sedan' },
  { out: 'sedan_3_blue.jpg', body: 'sedan_blue.jpg', cab: 'sedan_blue.jpg', mode: 'sedan' },
  { out: 'sedan_4_white.jpg', body: 'sedan_white.jpg', cab: 'sedan_white.jpg', mode: 'sedan' },
  { out: 'sedan_5_green.jpg', body: 'sedan_green.jpg', cab: 'sedan_green.jpg', mode: 'sedan' },
  // 貨車：3 種顏色（貨櫃用波浪板貼圖，車頭用對應色系烤漆貼圖）
  { out: 'truck_1_white.jpg', body: 'truck_white.jpg', cab: 'sedan_white.jpg', mode: 'truck' },
  { out: 'truck_2_orange.jpg', body: 'truck_orange.jpg', cab: 'truck_orange.jpg', mode: 'truck_orange' },
  { out: 'truck_3_olive.jpg', body: 'truck_olive.jpg', cab: 'sedan_green.jpg', mode: 'truck_olive' },
];

const tmp = mkdtempSync(join(tmpdir(), 'veh-atlas-'));
const psScript = join(tmp, 'pack.ps1');

writeFileSync(
  psScript,
  `param([string]$BodyPath, [string]$CabPath, [string]$GlassPath, [string]$OutPath, [string]$Mode)
Add-Type -AssemblyName System.Drawing

$dst = New-Object System.Drawing.Bitmap(512, 512)
$g = [System.Drawing.Graphics]::FromImage($dst)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

$g.Clear([System.Drawing.Color]::FromArgb(255, 36, 32, 42))

# 1. BODY (0,0, 352x352)
$bodyImg = [System.Drawing.Bitmap]::FromFile($BodyPath)
$g.DrawImage($bodyImg, (New-Object System.Drawing.Rectangle(0, 0, 352, 352)))
$bodyImg.Dispose()

# 2. CAB (352,0, 160x192)
$cabImg = [System.Drawing.Bitmap]::FromFile($CabPath)
$g.DrawImage($cabImg, (New-Object System.Drawing.Rectangle(352, 0, 160, 192)))
$cabImg.Dispose()
if ($Mode -eq 'truck_olive') {
  $tint = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(95, 38, 42, 22))
  $g.FillRectangle($tint, 352, 0, 160, 192)
  $tint.Dispose()
}

# 3. GLASS (352,192, 160x160)
$glassImg = [System.Drawing.Bitmap]::FromFile($GlassPath)
$g.DrawImage($glassImg, (New-Object System.Drawing.Rectangle(352, 192, 160, 160)))
$glassImg.Dispose()

# 4. BUMPER / CHASSIS DARK METAL (0,352, 128x160)
$bBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 42, 40, 48))
$g.FillRectangle($bBrush, 0, 352, 128, 160)
$bBrush.Dispose()
$rng = New-Object System.Random(42)
for ($i = 0; $i -lt 90; $i++) {
  $rx = $rng.Next(0, 124)
  $ry = $rng.Next(352, 506)
  $rw = $rng.Next(4, 24)
  $rh = $rng.Next(2, 10)
  $c = if ($i % 4 -eq 0) { [System.Drawing.Color]::FromArgb(75, 118, 62, 32) } elseif ($i % 2 -eq 0) { [System.Drawing.Color]::FromArgb(65, 22, 20, 28) } else { [System.Drawing.Color]::FromArgb(50, 74, 72, 82) }
  $sb = New-Object System.Drawing.SolidBrush($c)
  $g.FillRectangle($sb, $rx, $ry, $rw, $rh)
  $sb.Dispose()
}

# 5. TIRE_TREAD (128,352, 96x160)
$tBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 28, 26, 30))
$g.FillRectangle($tBrush, 128, 352, 96, 160)
$tBrush.Dispose()
$groovePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 16, 14, 18), 3)
$mudPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(120, 92, 74, 56), 2)
for ($y = 356; $y -lt 512; $y += 12) {
  $g.DrawLine($groovePen, 130, $y, 222, $y)
  $g.DrawLine($mudPen, 134, $y + 4, 218, $y + 4)
}
$g.DrawLine($groovePen, 158, 352, 158, 512)
$g.DrawLine($groovePen, 194, 352, 194, 512)
$groovePen.Dispose(); $mudPen.Dispose()

# 6. WHEEL_SIDE (224,352, 96x96)
$wBg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 24, 22, 26))
$g.FillRectangle($wBg, 224, 352, 96, 96)
$wBg.Dispose()
$cx = 272; $cy = 400
$tireSide = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 36, 34, 40))
$g.FillEllipse($tireSide, $cx - 45, $cy - 45, 90, 90)
$tireSide.Dispose()
$rimOuter = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 118, 116, 122))
$g.FillEllipse($rimOuter, $cx - 27, $cy - 27, 54, 54)
$rimOuter.Dispose()
$rimInner = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 62, 58, 66))
$g.FillEllipse($rimInner, $cx - 21, $cy - 21, 42, 42)
$rimInner.Dispose()
# 5 spokes
$spokePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 136, 128, 120), 5)
for ($k = 0; $k -lt 5; $k++) {
  $ang = $k * 2.0 * [Math]::PI / 5.0
  $x2 = [int]($cx + [Math]::Cos($ang) * 23)
  $y2 = [int]($cy + [Math]::Sin($ang) * 23)
  $g.DrawLine($spokePen, $cx, $cy, $x2, $y2)
}
$spokePen.Dispose()
$hub = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 96, 74, 58))
$g.FillEllipse($hub, $cx - 8, $cy - 8, 16, 16)
$hub.Dispose()

# 7. GRILLE (224,448, 96x64)
$grBg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 22, 20, 26))
$g.FillRectangle($grBg, 224, 448, 96, 64)
$grBg.Dispose()
$slatPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 86, 84, 92), 3)
for ($y = 456; $y -lt 508; $y += 9) {
  $g.DrawLine($slatPen, 230, $y, 314, $y)
}
$framePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 110, 96, 86), 4)
$g.DrawRectangle($framePen, 228, 452, 88, 56)
$slatPen.Dispose(); $framePen.Dispose()

# 8. HEADLIGHT (320,352, 96x80)
$hlFrame = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 30, 28, 34))
$g.FillRectangle($hlFrame, 320, 352, 96, 80)
$hlGlass = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 214, 206, 168))
$g.FillRectangle($hlGlass, 328, 360, 80, 64)
$hlHi = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(180, 245, 240, 215))
$g.FillRectangle($hlHi, 334, 366, 48, 22)
$hlLine = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(140, 110, 102, 84), 2)
for ($x = 340; $x -lt 404; $x += 12) { $g.DrawLine($hlLine, $x, 360, $x, 424) }
$hlFrame.Dispose(); $hlGlass.Dispose(); $hlHi.Dispose(); $hlLine.Dispose()

# 9. TAILLIGHT (416,352, 96x80)
$tlFrame = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 28, 22, 26))
$g.FillRectangle($tlFrame, 416, 352, 96, 80)
$tlRed = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 178, 34, 38))
$g.FillRectangle($tlRed, 424, 360, 52, 64)
$tlAmb = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 198, 122, 34))
$g.FillRectangle($tlAmb, 478, 360, 26, 64)
$tlFrame.Dispose(); $tlRed.Dispose(); $tlAmb.Dispose()

# 10. CARGO_DOOR and HAZARD (320,432, 192x80)
$cdBase = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 116, 110, 104))
$g.FillRectangle($cdBase, 320, 432, 192, 80)
$cdBase.Dispose()
$cdSeam = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 38, 32, 34), 4)
$g.DrawLine($cdSeam, 416, 432, 416, 486)
$g.DrawRectangle($cdSeam, 326, 436, 180, 50)
$cdSeam.Dispose()
$hazY = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 196, 152, 42))
$g.FillRectangle($hazY, 320, 486, 192, 26)
$hazY.Dispose()
$hazBlk = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 28, 24, 28), 10)
for ($x = 310; $x -lt 530; $x += 24) {
  $g.DrawLine($hazBlk, $x, 514, $x + 18, 484)
}
$hazBlk.Dispose()

$g.Dispose()

$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]88)
$dst.Save($OutPath, $codec, $ep)
$dst.Dispose()
`,
);

try {
  const glassPath = join(SRC_DIR, 'car_glass.jpg');
  for (const job of JOBS) {
    const outPath = join(OUT_DIR, job.out);
    execFileSync(
      'powershell',
      [
        '-ExecutionPolicy', 'Bypass',
        '-File', psScript,
        '-BodyPath', join(SRC_DIR, job.body),
        '-CabPath', join(SRC_DIR, job.cab),
        '-GlassPath', glassPath,
        '-OutPath', outPath,
        '-Mode', job.mode,
      ],
      { stdio: 'inherit' },
    );
    const kb = (statSync(outPath).size / 1024).toFixed(1);
    console.log(`packed: public/textures/vehicles/${job.out} (${kb} KB)`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
