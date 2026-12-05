/**
 * 縮小 GLB 內嵌貼圖解析度（使用 Windows .NET System.Drawing 高品質雙三次縮放，不需額外套件）
 *   node tools/shrink-glb-textures.mjs <file.glb> <maxSize>
 */
import { NodeIO } from '@gltf-transform/core';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_JOBS = [
  ['public/models/naiwa.glb', 1024],
  ['public/models/naishu.glb', 1024],
  ['public/models/sigma_naiwa.glb', 1024],
  ['public/models/naidan.glb', 1024],
  ['public/models/yellow_dog.glb', 1024],
  ['public/models/star_platinum_naiwa.glb', 1024],
  ['public/models/zombie_1.glb', 512],
  ['public/models/zombie_2.glb', 512],
  ['public/models/zombie_3.glb', 512],
  ['public/models/zombie_1_far.glb', 256],
  ['public/models/zombie_2_far.glb', 256],
  ['public/models/zombie_3_far.glb', 256],
  ['public/models/boss_dozer.glb', 1024],
  ['public/models/boss_mother.glb', 1024],
  ['public/models/boss_iron.glb', 1024],
  ['public/models/boss_dog.glb', 1024],
];
const JOBS = process.argv[2] ? [[process.argv[2], Number(process.argv[3] ?? 1024)]] : DEFAULT_JOBS;

const tmp = mkdtempSync(join(tmpdir(), 'glb-tex-'));
const psResize = join(tmp, 'resize.ps1');
writeFileSync(
  psResize,
  `param([string]$InPath, [string]$OutPath, [int]$MaxSize)
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Bitmap]::FromFile($InPath)
$scale = [Math]::Min(1.0, $MaxSize / [double][Math]::Max($src.Width, $src.Height))
$w = [Math]::Max(1, [int][Math]::Round($src.Width * $scale))
$h = [Math]::Max(1, [int][Math]::Round($src.Height * $scale))
$dst = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($dst)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.DrawImage($src, 0, 0, $w, $h)
$g.Dispose()
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]85)
$dst.Save($OutPath, $codec, $ep)
$dst.Dispose(); $src.Dispose()
Write-Output "$($w)x$($h)"
`,
);

const io = new NodeIO();
try {
  for (const [file, maxSize] of JOBS) {
    const beforeKB = Math.round(statSync(file).size / 1024);
    const doc = await io.read(file);
    let dim = 'none';
    for (const tex of doc.getRoot().listTextures()) {
      // 略過法線貼圖（維持原始 512px 與切線空間精準度）
      if ((tex.getName() ?? '').includes('normal')) continue;
      const img = tex.getImage();
      if (!img) continue;
      const inImg = join(tmp, 'in.jpg');
      const outImg = join(tmp, 'out.jpg');
      writeFileSync(inImg, img);
      dim = execFileSync('powershell', ['-ExecutionPolicy', 'Bypass', '-File', psResize, '-InPath', inImg, '-OutPath', outImg, '-MaxSize', String(maxSize)], { encoding: 'utf8' }).trim();
      tex.setImage(readFileSync(outImg));
      tex.setMimeType('image/jpeg');
    }
    await io.write(file, doc);
    const afterKB = Math.round(statSync(file).size / 1024);
    console.log(`${file}: ${beforeKB} KB → ${afterKB} KB (tex ${dim})`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
