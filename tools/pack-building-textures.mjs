/**
 * 合成優化後的建築貼圖圖集（搭配 InstancedMesh 暗夜冷紫染色濾鏡與低顯存設計）：
 *   - 一般建築（low / mid / tall）：各 1 張 256×256 基礎貼圖，多樣色調改由 GPU 實例染色（Draw Call 9 → 5、顯存省 ~75%）
 *   - 便利商店（7-11 / 全家）：各 1 張 512×512 貼圖 + 1 張 256×256 專屬自發光遮罩（僅招牌與落地窗亮，牆面與屋頂維持暗色背景）
 *
 *   node tools/pack-building-textures.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const BLDG_SRC = resolve('3d_models/building_textures');
const VEH_SRC = resolve('3d_models/vehicle_textures');
const OUT_DIR = resolve('public/textures/buildings');
mkdirSync(OUT_DIR, { recursive: true });

// 清掉舊版拆開的 7 張一般建築貼圖，保持 public/textures/buildings 乾淨
for (const f of readdirSync(OUT_DIR)) {
  if (/^bldg_(low|mid|tall)_\d+\.jpg$/i.test(f)) unlinkSync(join(OUT_DIR, f));
}

const JOBS = [
  { out: 'bldg_low.jpg', size: 256, wall: 'concrete', roof: 'tin_neutral', theme: 'low', emissiveOut: '' },
  { out: 'bldg_mid.jpg', size: 256, wall: 'tile', roof: 'concrete_dark', theme: 'mid', emissiveOut: '' },
  { out: 'bldg_tall.jpg', size: 256, wall: 'concrete', roof: 'concrete_dark', theme: 'tall', emissiveOut: '' },
  { out: 'bldg_711.jpg', size: 512, wall: 'concrete', roof: 'concrete_dark', theme: 'store_711', emissiveOut: 'bldg_711_emissive.jpg' },
  { out: 'bldg_familymart.jpg', size: 512, wall: 'concrete', roof: 'concrete_dark', theme: 'store_fm', emissiveOut: 'bldg_familymart_emissive.jpg' },
];

const tmp = mkdtempSync(join(tmpdir(), 'bldg-opt-'));
const psScript = join(tmp, 'pack_bldg.ps1');

writeFileSync(
  psScript,
  `param(
  [string]$TilePath,
  [string]$ConcPath,
  [string]$TinPath,
  [string]$OutPath,
  [string]$EmissiveOut,
  [int]$OutSize,
  [string]$WallSrc,
  [string]$RoofKind,
  [string]$Theme
)
Add-Type -AssemblyName System.Drawing

function Save-Jpg($bmp, $path, $qual) {
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$qual)
  $bmp.Save($path, $codec, $ep)
}

function Draw-Tinted($g, $imgPath, $x, $y, $w, $h, $rMul, $gMul, $bMul) {
  $src = [System.Drawing.Bitmap]::FromFile($imgPath)
  $cm = New-Object System.Drawing.Imaging.ColorMatrix
  $cm.Matrix00 = [float]$rMul
  $cm.Matrix11 = [float]$gMul
  $cm.Matrix22 = [float]$bMul
  $cm.Matrix33 = 1.0
  $cm.Matrix44 = 1.0
  $ia = New-Object System.Drawing.Imaging.ImageAttributes
  $ia.SetColorMatrix($cm)
  $rect = New-Object System.Drawing.Rectangle($x, $y, $w, $h)
  $g.DrawImage($src, $rect, 0, 0, $src.Width, $src.Height, [System.Drawing.GraphicsUnit]::Pixel, $ia)
  $ia.Dispose()
  $src.Dispose()
}

# Always author at 512x512 then downsample cleanly if OutSize < 512
$dst = New-Object System.Drawing.Bitmap(512, 512)
$g = [System.Drawing.Graphics]::FromImage($dst)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::FromArgb(255, 24, 22, 30))

# 1. WALL (0,0, 320x320) - slightly muted base so buildings recede behind characters
$wPath = if ($WallSrc -eq 'tile') { $TilePath } else { $ConcPath }
if ($Theme -eq 'store_711' -or $Theme -eq 'store_fm') {
  Draw-Tinted $g $wPath 0 0 320 320 0.72 0.70 0.78
} else {
  Draw-Tinted $g $wPath 0 0 320 320 0.85 0.84 0.88
}

# 2. ROOF (320,0, 192x256) - deliberately darker than road so rooftops stay quiet background
if ($RoofKind -eq 'tin_neutral') {
  Draw-Tinted $g $TinPath 320 0 192 256 0.48 0.54 0.66
} else {
  Draw-Tinted $g $ConcPath 320 0 192 256 0.46 0.48 0.54
}

# 3. WINDOW (320,256, 192x128) - mostly dark unlit night windows, subtle dim accent on 1 pane
$winBg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 32, 30, 40))
$g.FillRectangle($winBg, 320, 256, 192, 128)
$winBg.Dispose()

$pw = 40; $ph = 96
for ($i = 0; $i -lt 4; $i++) {
  $wx = 328 + $i * 45
  $wy = 270
  $fr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 18, 16, 24))
  $g.FillRectangle($fr, $wx - 3, $wy - 3, $pw + 6, $ph + 6); $fr.Dispose()
  if (($Theme -eq 'mid' -and $i -eq 2) -or ($Theme -eq 'tall' -and $i -eq 1)) {
    $glCol = [System.Drawing.Color]::FromArgb(255, 138, 108, 62)
  } else {
    $glCol = [System.Drawing.Color]::FromArgb(255, 22, 24, 38)
  }
  $gl = New-Object System.Drawing.SolidBrush($glCol)
  $g.FillRectangle($gl, $wx, $wy, $pw, $ph); $gl.Dispose()
  $hi = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(30, 180, 196, 224))
  $g.FillRectangle($hi, $wx + 4, $wy + 6, 9, $ph - 12); $hi.Dispose()
  $bar = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 20, 18, 26), 3)
  $g.DrawLine($bar, $wx, $wy + 48, $wx + $pw, $wy + 48)
  $g.DrawLine($bar, $wx + 20, $wy, $wx + 20, $wy + $ph)
  $bar.Dispose()
}

# 4. ROOF_PROP (256,320, 64x128) - dark weathered tank/AC metal
$rpBg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 86, 88, 96))
$g.FillRectangle($rpBg, 256, 320, 64, 128); $rpBg.Dispose()
$rpHi = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 110, 112, 120))
$g.FillRectangle($rpHi, 266, 324, 18, 120); $rpHi.Dispose()
$rpPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 42, 44, 52), 2)
for ($y = 334; $y -lt 444; $y += 14) { $g.DrawLine($rpPen, 258, $y, 318, $y) }
$rpPen.Dispose()

$sfCenter = New-Object System.Drawing.StringFormat
$sfCenter.Alignment = [System.Drawing.StringAlignment]::Center
$sfCenter.LineAlignment = [System.Drawing.StringAlignment]::Center

if ($Theme -eq 'store_711') {
  # ---- 7-11 STOREFRONT (0,320, 256x128) ----
  $bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 32, 34, 40))
  $g.FillRectangle($bg, 0, 320, 256, 128); $bg.Dispose()
  $intGrad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Point(0, 326)),
    (New-Object System.Drawing.Point(0, 444)),
    [System.Drawing.Color]::FromArgb(255, 246, 242, 218),
    [System.Drawing.Color]::FromArgb(255, 152, 182, 172)
  )
  $g.FillRectangle($intGrad, 8, 328, 240, 114); $intGrad.Dispose()
  $shelf = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(145, 70, 82, 78))
  $g.FillRectangle($shelf, 14, 376, 62, 58); $g.FillRectangle($shelf, 180, 376, 62, 58); $shelf.Dispose()
  $prodO = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(190, 238, 118, 38))
  $prodG = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(190, 20, 148, 98))
  $g.FillRectangle($prodO, 18, 384, 54, 10); $g.FillRectangle($prodG, 18, 402, 54, 10)
  $g.FillRectangle($prodG, 184, 384, 54, 10); $g.FillRectangle($prodO, 184, 402, 54, 10)
  $prodO.Dispose(); $prodG.Dispose()
  $doorPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 42, 46, 52), 5)
  $g.DrawRectangle($doorPen, 86, 330, 84, 114); $g.DrawLine($doorPen, 128, 330, 128, 444); $g.DrawRectangle($doorPen, 8, 328, 240, 114)
  $doorPen.Dispose()
  $st1 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(230, 243, 112, 33))
  $st2 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(230, 0, 130, 99))
  $st3 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(230, 236, 37, 38))
  $g.FillRectangle($st1, 10, 390, 236, 4); $g.FillRectangle($st2, 10, 394, 236, 4); $g.FillRectangle($st3, 10, 398, 236, 4)
  $st1.Dispose(); $st2.Dispose(); $st3.Dispose()

  # ---- 7-11 FASCIA (0,448, 320x64) ----
  $wBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 242, 240, 234))
  $g.FillRectangle($wBr, 0, 448, 320, 64); $wBr.Dispose()
  $oBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 243, 112, 33))
  $gBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 0, 130, 99))
  $rBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 236, 37, 38))
  $g.FillRectangle($oBr, 0, 452, 320, 14); $g.FillRectangle($gBr, 0, 473, 320, 15); $g.FillRectangle($rBr, 0, 495, 320, 13)
  $badge = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 246, 244, 240))
  $g.FillRectangle($badge, 72, 454, 176, 52); $badge.Dispose()
  $f7 = New-Object System.Drawing.Font('Arial Black', 17, [System.Drawing.FontStyle]::Bold)
  $g.DrawString('7-ELEVEN', $f7, $gBr, (New-Object System.Drawing.RectangleF(72, 456, 176, 48)), $sfCenter)
  $f7.Dispose(); $oBr.Dispose(); $gBr.Dispose(); $rBr.Dispose()

  # ---- 7-11 ROOFTOP SIGN (320,384, 192x128) ----
  $boxBg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 246, 244, 238))
  $g.FillRectangle($boxBg, 320, 384, 192, 128); $boxBg.Dispose()
  $oBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 243, 112, 33))
  $gBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 0, 130, 99))
  $rBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 236, 37, 38))
  $g.FillRectangle($oBr, 324, 388, 184, 14); $g.FillRectangle($gBr, 324, 405, 184, 10); $g.FillRectangle($rBr, 324, 488, 184, 18)
  $fBig = New-Object System.Drawing.Font('Arial Black', 32, [System.Drawing.FontStyle]::Bold)
  $fSub = New-Object System.Drawing.Font('Arial Black', 13, [System.Drawing.FontStyle]::Bold)
  $g.DrawString('7-11', $fBig, $rBr, (New-Object System.Drawing.RectangleF(324, 412, 184, 52)), $sfCenter)
  $g.DrawString('ELEVEN', $fSub, $gBr, (New-Object System.Drawing.RectangleF(324, 460, 184, 24)), $sfCenter)
  $wTxt = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 255, 255))
  $f24 = New-Object System.Drawing.Font('Arial', 10, [System.Drawing.FontStyle]::Bold)
  $g.DrawString('OPEN 24H', $f24, $wTxt, (New-Object System.Drawing.RectangleF(324, 488, 184, 18)), $sfCenter)
  $fBig.Dispose(); $fSub.Dispose(); $f24.Dispose(); $wTxt.Dispose(); $oBr.Dispose(); $gBr.Dispose(); $rBr.Dispose()
  $frPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 24, 20, 30), 6)
  $g.DrawRectangle($frPen, 323, 387, 186, 122); $frPen.Dispose()

} elseif ($Theme -eq 'store_fm') {
  # ---- FAMILYMART STOREFRONT (0,320, 256x128) ----
  $bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 32, 34, 42))
  $g.FillRectangle($bg, 0, 320, 256, 128); $bg.Dispose()
  $intGrad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Point(0, 326)),
    (New-Object System.Drawing.Point(0, 444)),
    [System.Drawing.Color]::FromArgb(255, 232, 248, 252),
    [System.Drawing.Color]::FromArgb(255, 148, 194, 206)
  )
  $g.FillRectangle($intGrad, 8, 328, 240, 114); $intGrad.Dispose()
  $shelf = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(145, 62, 84, 94))
  $g.FillRectangle($shelf, 14, 376, 62, 58); $g.FillRectangle($shelf, 180, 376, 62, 58); $shelf.Dispose()
  $prodB = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(195, 0, 140, 214))
  $prodG = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(195, 0, 166, 68))
  $g.FillRectangle($prodB, 18, 384, 54, 10); $g.FillRectangle($prodG, 18, 402, 54, 10)
  $g.FillRectangle($prodG, 184, 384, 54, 10); $g.FillRectangle($prodB, 184, 402, 54, 10)
  $prodB.Dispose(); $prodG.Dispose()
  $doorPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 40, 46, 54), 5)
  $g.DrawRectangle($doorPen, 86, 330, 84, 114); $g.DrawLine($doorPen, 128, 330, 128, 444); $g.DrawRectangle($doorPen, 8, 328, 240, 114)
  $doorPen.Dispose()
  $fgBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(235, 0, 166, 68))
  $fbBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(235, 0, 140, 214))
  $g.FillRectangle($fgBr, 10, 391, 236, 5); $g.FillRectangle($fbBr, 10, 396, 236, 5)
  $fgBr.Dispose(); $fbBr.Dispose()

  # ---- FAMILYMART FASCIA (0,448, 320x64) ----
  $wBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 242, 246, 250))
  $g.FillRectangle($wBr, 0, 448, 320, 64); $wBr.Dispose()
  $fmG = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 0, 166, 68))
  $fmB = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 0, 140, 214))
  $g.FillRectangle($fmG, 0, 450, 320, 17); $g.FillRectangle($fmB, 0, 491, 320, 18)
  $fFm = New-Object System.Drawing.Font('Arial Black', 16, [System.Drawing.FontStyle]::Bold)
  $g.DrawString('FamilyMart', $fFm, $fmB, (New-Object System.Drawing.RectangleF(0, 466, 320, 26)), $sfCenter)
  $fFm.Dispose(); $fmG.Dispose(); $fmB.Dispose()

  # ---- FAMILYMART ROOFTOP SIGN (320,384, 192x128) ----
  $boxBg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 244, 248, 252))
  $g.FillRectangle($boxBg, 320, 384, 192, 128); $boxBg.Dispose()
  $fmG = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 0, 166, 68))
  $fmB = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 0, 140, 214))
  $g.FillRectangle($fmG, 324, 388, 184, 22); $g.FillRectangle($fmB, 324, 486, 184, 20)
  $fCn = New-Object System.Drawing.Font('Microsoft JhengHei', 27, [System.Drawing.FontStyle]::Bold)
  $fEn = New-Object System.Drawing.Font('Arial Black', 12, [System.Drawing.FontStyle]::Bold)
  $wTxt = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 255, 255))
  $cnTitle = ([char]0x5168) + ([char]0x5BB6)
  $g.DrawString($cnTitle, $fCn, $fmB, (New-Object System.Drawing.RectangleF(324, 412, 184, 46)), $sfCenter)
  $g.DrawString('FamilyMart', $fEn, $fmG, (New-Object System.Drawing.RectangleF(324, 458, 184, 24)), $sfCenter)
  $f24 = New-Object System.Drawing.Font('Arial', 10, [System.Drawing.FontStyle]::Bold)
  $g.DrawString('24H OPEN', $f24, $wTxt, (New-Object System.Drawing.RectangleF(324, 486, 184, 20)), $sfCenter)
  $fCn.Dispose(); $fEn.Dispose(); $f24.Dispose(); $wTxt.Dispose(); $fmG.Dispose(); $fmB.Dispose()
  $frPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 22, 24, 34), 6)
  $g.DrawRectangle($frPen, 323, 387, 186, 122); $frPen.Dispose()

} else {
  # ---- REGULAR BUILDING: DARK SHUTTER + BLANK WEATHERED AWNING ----
  $bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 32, 30, 38))
  $g.FillRectangle($bg, 0, 320, 256, 128); $bg.Dispose()
  $shBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 68, 70, 78))
  $g.FillRectangle($shBr, 12, 330, 152, 112); $shBr.Dispose()
  $slatPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 36, 38, 46), 3)
  for ($y = 338; $y -lt 442; $y += 10) { $g.DrawLine($slatPen, 12, $y, 164, $y) }
  $slatPen.Dispose()
  $rust = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(65, 96, 48, 26))
  $g.FillEllipse($rust, 26, 396, 56, 38); $g.FillEllipse($rust, 110, 350, 38, 28); $rust.Dispose()
  $doorBg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 22, 24, 36))
  $g.FillRectangle($doorBg, 174, 330, 70, 112); $doorBg.Dispose()
  $frPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 18, 16, 24), 4)
  $g.DrawRectangle($frPen, 12, 330, 152, 112); $g.DrawRectangle($frPen, 174, 330, 70, 112); $frPen.Dispose()

  # Blank corrugated metal awning (FASCIA + SIGN_VERT)
  $pBr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 58, 56, 64))
  $ribPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(145, 20, 18, 26), 3)
  $trimPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(210, 26, 24, 32), 5)
  $g.FillRectangle($pBr, 0, 448, 320, 64)
  for ($x = 12; $x -lt 320; $x += 18) { $g.DrawLine($ribPen, $x, 450, $x, 510) }
  $g.DrawRectangle($trimPen, 3, 451, 314, 58)
  $g.FillRectangle($pBr, 320, 384, 192, 128)
  for ($y = 396; $y -lt 508; $y += 16) { $g.DrawLine($ribPen, 324, $y, 508, $y) }
  $g.DrawRectangle($trimPen, 323, 387, 186, 122)
  $pBr.Dispose(); $ribPen.Dispose(); $trimPen.Dispose()
}

$sfCenter.Dispose()
$g.Dispose()

# Save color atlas (downsample to 256x256 for regular background buildings)
if ($OutSize -lt 512) {
  $small = New-Object System.Drawing.Bitmap($OutSize, $OutSize)
  $gs = [System.Drawing.Graphics]::FromImage($small)
  $gs.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $gs.DrawImage($dst, 0, 0, $OutSize, $OutSize)
  $gs.Dispose()
  Save-Jpg $small $OutPath 84
  $small.Dispose()
} else {
  Save-Jpg $dst $OutPath 86
}

# Generate selective emissive map for convenience stores ONLY (black on walls/roof, lit ONLY on storefront/fascia/sign)
if ($EmissiveOut -ne '') {
  $em = New-Object System.Drawing.Bitmap(256, 256)
  $ge = [System.Drawing.Graphics]::FromImage($em)
  $ge.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $ge.Clear([System.Drawing.Color]::Black)
  # Copy STOREFRONT (0,320,256,128 -> 0,160,128,64)
  $ge.DrawImage($dst, (New-Object System.Drawing.Rectangle(0, 160, 128, 64)), (New-Object System.Drawing.Rectangle(0, 320, 256, 128)), [System.Drawing.GraphicsUnit]::Pixel)
  # Copy FASCIA (0,448,320,64 -> 0,224,160,32)
  $ge.DrawImage($dst, (New-Object System.Drawing.Rectangle(0, 224, 160, 32)), (New-Object System.Drawing.Rectangle(0, 448, 320, 64)), [System.Drawing.GraphicsUnit]::Pixel)
  # Copy SIGN_VERT (320,384,192,128 -> 160,192,96,64)
  $ge.DrawImage($dst, (New-Object System.Drawing.Rectangle(160, 192, 96, 64)), (New-Object System.Drawing.Rectangle(320, 384, 192, 128)), [System.Drawing.GraphicsUnit]::Pixel)
  $ge.Dispose()
  Save-Jpg $em $EmissiveOut 82
  $em.Dispose()
}

$dst.Dispose()
`,
);

try {
  const tilePath = join(BLDG_SRC, 'bldg_tile_teal.jpg');
  const concPath = join(BLDG_SRC, 'bldg_concrete.jpg');
  const tinPath = join(VEH_SRC, 'truck_white.jpg');
  for (const job of JOBS) {
    const outPath = join(OUT_DIR, job.out);
    const emPath = job.emissiveOut ? join(OUT_DIR, job.emissiveOut) : '';
    execFileSync(
      'powershell',
      [
        '-ExecutionPolicy', 'Bypass',
        '-File', psScript,
        '-TilePath', tilePath,
        '-ConcPath', concPath,
        '-TinPath', tinPath,
        '-OutPath', outPath,
        '-EmissiveOut', emPath,
        '-OutSize', String(job.size),
        '-WallSrc', job.wall,
        '-RoofKind', job.roof,
        '-Theme', job.theme,
      ],
      { stdio: 'inherit' },
    );
    const kb = (statSync(outPath).size / 1024).toFixed(1);
    const emMsg = emPath ? ` + ${job.emissiveOut} (${(statSync(emPath).size / 1024).toFixed(1)} KB)` : '';
    console.log(`packed: ${job.out} ${job.size}x${job.size} (${kb} KB)${emMsg}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
