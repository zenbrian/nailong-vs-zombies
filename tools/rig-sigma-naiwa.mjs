/**
 * 西格瑪奶蛙（Sigma Naiwa）專用自動綁骨架（不需要 Blender）
 *
 *   node tools/rig-sigma-naiwa.mjs [來源.glb] [輸出.glb] [目標三角形數]
 *   預設：3d_models/sigma_naiwa_colored.glb → public/models/sigma_naiwa.glb（6000 三角形）
 *
 * 針對肌肉壯碩 A-pose 體型調校：
 *   1. 在 40.6 萬面原始高模上精準量測跨下、腋下、肩線、手尖與腳掌
 *   2. 減面至 6000 三角形，保留乾淨卡通顏色貼圖與跨 UV 接縫平滑法線
 *   3. 產生標準 13 根人形骨頭（與 PlayerModel.REQUIRED_BONES 完全相容），
 *      肩關節與腋下權重針對寬厚三角肌與雙手端霰彈槍姿勢優化
 */
import { NodeIO } from '@gltf-transform/core';
import { weld, simplify, prune, dedup } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const SRC = process.argv[2] ?? '3d_models/sigma_naiwa_colored.glb';
const OUT = process.argv[3] ?? 'public/models/sigma_naiwa.glb';
const TARGET_TRIS = Number(process.argv[4] ?? 6000);

await MeshoptSimplifier.ready;
const io = new NodeIO();
const doc = await io.read(SRC);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const meshNode = root.listNodes().find((nd) => nd.getMesh());
const prim = meshNode.getMesh().listPrimitives()[0];

const mean = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);

// ══ 1. 在原始模型上量身體各部位 ══
const M = prim.getAttribute('POSITION').getArray().slice();
const mn = M.length / 3;
const X = (i) => M[i * 3];
const Y = (i) => M[i * 3 + 1];
const Z = (i) => M[i * 3 + 2];

let yMin = Infinity, yMax = -Infinity;
for (let i = 0; i < mn; i++) {
  yMin = Math.min(yMin, Y(i));
  yMax = Math.max(yMax, Y(i));
}
const H = yMax - yMin;
const band = H * 0.015;
const inBand = (y0, y1, pred = () => true) => {
  const out = [];
  for (let i = 0; i < mn; i++) if (Y(i) >= y0 && Y(i) < y1 && pred(i)) out.push(i);
  return out;
};

// 跨下：從腳往上掃，中線（|x| < 0.015H）第一次出現表面的高度
let crotchY = yMin + H * 0.35;
for (let y = yMin + H * 0.1; y < yMin + H * 0.6; y += band / 2) {
  if (inBand(y, y + band, (i) => Math.abs(X(i)) < H * 0.015).length >= 3) {
    crotchY = y;
    break;
  }
}

// 腿與腳（左右取對稱平均）
const legVertsR = inBand(yMin + H * 0.08, crotchY - H * 0.02, (i) => X(i) > 0);
const legVertsL = inBand(yMin + H * 0.08, crotchY - H * 0.02, (i) => X(i) < 0);
const legX = (mean(legVertsR.map(X)) + mean(legVertsL.map((i) => -X(i)))) / 2;
const legZ = mean([...legVertsR, ...legVertsL].map(Z));

const footVertsR = inBand(yMin, yMin + H * 0.05, (i) => X(i) > 0);
const footVertsL = inBand(yMin, yMin + H * 0.05, (i) => X(i) < 0);
const footX = (mean(footVertsR.map(X)) + mean(footVertsL.map((i) => -X(i)))) / 2;
const toeZ = Math.max(...[...footVertsR, ...footVertsL].map(Z));

// 偵測手臂與身體間的空隙（A-pose）
const nSlices = Math.ceil((yMax - crotchY) / band);
const gapStart = new Float32Array(nSlices).fill(NaN);
const gapEnd = new Float32Array(nSlices).fill(NaN);
const findGap = (arr) => {
  arr.sort((a, b) => a - b);
  let best = 0, at = -1;
  for (let k = 1; k < arr.length; k++) {
    const g = arr[k] - arr[k - 1];
    if (g > best && arr[k] > H * 0.16) { best = g; at = k; }
  }
  return best > H * 0.015 && at > 0 ? [arr[at - 1], arr[at]] : null;
};
for (let s = 0; s < nSlices; s++) {
  const y0 = crotchY + s * band;
  const gR = findGap(inBand(y0, y0 + band, (i) => X(i) > 0).map(X));
  const gL = findGap(inBand(y0, y0 + band, (i) => X(i) < 0).map((v) => -X(v)));
  if (gR && gL) {
    gapStart[s] = (gR[0] + gL[0]) / 2;
    gapEnd[s] = (gR[1] + gL[1]) / 2;
  }
}

// 手尖（左右取對稱平均）
let tipL = -1, tipR = -1;
for (let i = 0; i < mn; i++) {
  if (Y(i) <= crotchY * 0.85) continue;
  if (tipL < 0 || X(i) > X(tipL)) tipL = i;
  if (tipR < 0 || X(i) < X(tipR)) tipR = i;
}
const handTip = [
  (X(tipL) - X(tipR)) / 2,
  (Y(tipL) + Y(tipR)) / 2,
  (Z(tipL) + Z(tipR)) / 2,
];

const tipSlice = Math.max(0, Math.min(nSlices - 1, Math.floor((handTip[1] - crotchY) / band)));
let armpitSlice = tipSlice;
while (armpitSlice < nSlices && Number.isNaN(gapStart[armpitSlice])) armpitSlice++;
const continues = (a, b) =>
  !Number.isNaN(gapStart[b]) &&
  Math.abs(gapStart[b] - gapStart[a]) < H * 0.05 &&
  Math.abs(gapEnd[b] - gapEnd[a]) < H * 0.22;
while (armpitSlice + 1 < nSlices && continues(armpitSlice, armpitSlice + 1)) armpitSlice++;
let handBottomSlice = tipSlice;
while (handBottomSlice - 1 >= 0 && continues(handBottomSlice, handBottomSlice - 1)) handBottomSlice--;
for (let s = 0; s < nSlices; s++) {
  if (s < handBottomSlice || s > armpitSlice) gapStart[s] = gapEnd[s] = NaN;
}

const armpitY = crotchY + (armpitSlice + 0.5) * band;
const torsoEdgeX = gapStart[armpitSlice];
let torsoMaxX = torsoEdgeX;
for (let s = handBottomSlice; s <= armpitSlice; s++) {
  if (!Number.isNaN(gapStart[s])) torsoMaxX = Math.max(torsoMaxX, gapStart[s]);
}
const isArm = (x, y) => {
  if (y > yMin + H * 0.25 && y < armpitY && Math.abs(x) > torsoMaxX + H * 0.025) return true;
  const s = Math.floor((y - crotchY) / band);
  return s >= 0 && s < nSlices && !Number.isNaN(gapEnd[s]) && Math.abs(x) >= gapEnd[s];
};
const armVerts = [];
for (let i = 0; i < mn; i++) if (X(i) > 0 && isArm(X(i), Y(i))) armVerts.push(i);
const armZ = armVerts.length ? mean(armVerts.map(Z)) : 0;
const torsoZ = mean(inBand(crotchY, armpitY, (i) => Math.abs(X(i)) < torsoEdgeX * 0.6).map(Z));

// 頸部：從腋下往上找身體寬度收窄到頭頸部（< 0.12H）的高度
let neckY = armpitY + (yMax - armpitY) * 0.52;
for (let y = armpitY + H * 0.14; y < yMax - H * 0.08; y += band) {
  const vs = inBand(y, y + band);
  if (!vs.length) continue;
  const maxAbsX = Math.max(...vs.map((i) => Math.abs(X(i))));
  if (maxAbsX < H * 0.12) {
    neckY = y - band * 0.5;
    break;
  }
}

// ══ 2. 減面（保留足夠高的頭臉與眼球立體面數，避免眼球與方下巴被壓扁走形）══
const trisBefore = prim.getIndices().getCount() / 3;
await doc.transform(
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: 0.12, error: 0.0008 }),
);
const trisAfter = prim.getIndices().getCount() / 3;

// ══ 2.5 幾何比例微調：補厚軀幹與大腿側面 Z 軸厚度（修正原本側面偏扁平），胸肌更飽滿、頭與腳保持原比例 ══
{
  const pArr = prim.getAttribute('POSITION').getArray();
  const vCount = pArr.length / 3;
  const smoothstep = (e0, e1, v) => {
    const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i < vCount; i++) {
    const y = pArr[i * 3 + 1];
    const z = pArr[i * 3 + 2];
    const u = (y - yMin) / H; // 0 = 腳底, 1 = 頭頂
    // 身體中段（大腿上緣到胸肩）平滑加厚 Z 軸 +16%，頭頸與腳底平滑歸零不變形
    const bodyWeight = smoothstep(0.12, 0.30, u) * (1 - smoothstep(0.76, 0.85, u));
    const dz = z - torsoZ;
    let zScale = 1 + 0.16 * bodyWeight;
    // 胸大肌前側微微再挺出，側看更厚實霸氣
    if (dz > 0) {
      const chestWeight = smoothstep(0.54, 0.68, u) * (1 - smoothstep(0.74, 0.82, u));
      zScale += 0.06 * chestWeight;
    }
    pArr[i * 3 + 2] = torsoZ + dz * zScale;
  }
}

// ══ 3. 材質準備（後續第 4.5 步會將 3D 肌肉凹槽與環境光遮蔽烘焙回顏色貼圖） ══
const mat = prim.getMaterial();
mat.setMetallicRoughnessTexture(null).setNormalTexture(null).setMetallicFactor(0).setRoughnessFactor(1);
mat.setName('sigma_naiwa');
meshNode.setName('sigma_naiwa');
meshNode.getMesh().setName('sigma_naiwa');

// ══ 4. 跨 UV 接縫面積加權平滑法線 ＋ 1 輪輕柔平滑（保留方下巴與腹肌立體感，同時避免描邊黑線）══
const pos = prim.getAttribute('POSITION').getArray();
const idx = prim.getIndices().getArray();
const n = pos.length / 3;
const groupOf = new Int32Array(n);
let numGroups = 0;
{
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`;
    let g = groups.get(k);
    if (g === undefined) groups.set(k, (g = groups.size));
    groupOf[i] = g;
  }
  numGroups = groups.size;
  const acc = new Float32Array(numGroups * 3);
  const nAdj = Array.from({ length: numGroups }, () => new Set());
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const ga = groupOf[idx[t]], gb = groupOf[idx[t + 1]], gc = groupOf[idx[t + 2]];
    if (ga !== gb) { nAdj[ga].add(gb); nAdj[gb].add(ga); }
    if (gb !== gc) { nAdj[gb].add(gc); nAdj[gc].add(gb); }
    if (gc !== ga) { nAdj[gc].add(ga); nAdj[ga].add(gc); }
    for (const g0 of [ga, gb, gc]) {
      const g = g0 * 3;
      acc[g] += nx; acc[g + 1] += ny; acc[g + 2] += nz;
    }
  }
  let curN = new Float32Array(numGroups * 3);
  let nxtN = new Float32Array(numGroups * 3);
  for (let g = 0; g < numGroups; g++) {
    const k = g * 3;
    const l = Math.hypot(acc[k], acc[k + 1], acc[k + 2]) || 1;
    curN[k] = acc[k] / l; curN[k + 1] = acc[k + 1] / l; curN[k + 2] = acc[k + 2] / l;
  }
  for (let iter = 0; iter < 1; iter++) {
    for (let g = 0; g < numGroups; g++) {
      const k = g * 3;
      const nbrs = nAdj[g];
      if (nbrs.size === 0) {
        nxtN[k] = curN[k]; nxtN[k + 1] = curN[k + 1]; nxtN[k + 2] = curN[k + 2];
        continue;
      }
      const inv = 1 / nbrs.size;
      let ax = 0, ay = 0, az = 0;
      for (const nb of nbrs) {
        ax += curN[nb * 3]; ay += curN[nb * 3 + 1]; az += curN[nb * 3 + 2];
      }
      const sx = curN[k] * 0.65 + ax * inv * 0.35;
      const sy = curN[k + 1] * 0.65 + ay * inv * 0.35;
      const sz = curN[k + 2] * 0.65 + az * inv * 0.35;
      const l = Math.hypot(sx, sy, sz) || 1;
      nxtN[k] = sx / l; nxtN[k + 1] = sy / l; nxtN[k + 2] = sz / l;
    }
    const tmp = curN; curN = nxtN; nxtN = tmp;
  }
  const normals = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const g = groupOf[i] * 3;
    normals[i * 3] = curN[g]; normals[i * 3 + 1] = curN[g + 1]; normals[i * 3 + 2] = curN[g + 2];
  }
  prim.setAttribute('NORMAL', doc.createAccessor('NORMAL').setType('VEC3').setArray(normals).setBuffer(buffer));

  // ══ 4.5 從真實 3D 幾何烘焙「肌肉凹槽曲率陰影 + 環境光遮蔽（AO）」進顏色貼圖 ══
  // 解決原貼圖全平塗亮黃色在遊戲 3 段卡通材質下缺乏立體感與陰影的問題：
  // 黃色肌肉區用暖橘褐陰影（不髒灰）、白色胸腹區用立體灰藍褐陰影、青綠眼球自動保護。
  const baseTex = mat.getBaseColorTexture();
  const uvAcc = prim.getAttribute('TEXCOORD_0');
  if (baseTex && baseTex.getImage() && uvAcc) {
    // 1) 算出每個空間群組的基準座標與 4 輪 Laplacian 平滑表面，差值投影到法線就是精準肌肉凹凸曲率
    const gPos = new Float32Array(numGroups * 3);
    const gSeen = new Uint8Array(numGroups);
    for (let i = 0; i < n; i++) {
      const g = groupOf[i];
      if (gSeen[g]) continue;
      gSeen[g] = 1;
      gPos[g * 3] = pos[i * 3];
      gPos[g * 3 + 1] = pos[i * 3 + 1];
      gPos[g * 3 + 2] = pos[i * 3 + 2];
    }
    let smCur = gPos.slice();
    let smNxt = new Float32Array(numGroups * 3);
    for (let iter = 0; iter < 5; iter++) {
      for (let g = 0; g < numGroups; g++) {
        const k = g * 3;
        const nbrs = nAdj[g];
        if (nbrs.size === 0) {
          smNxt[k] = smCur[k]; smNxt[k + 1] = smCur[k + 1]; smNxt[k + 2] = smCur[k + 2];
          continue;
        }
        const inv = 1 / nbrs.size;
        let ax = 0, ay = 0, az = 0;
        for (const nb of nbrs) {
          ax += smCur[nb * 3]; ay += smCur[nb * 3 + 1]; az += smCur[nb * 3 + 2];
        }
        smNxt[k] = smCur[k] * 0.45 + ax * inv * 0.55;
        smNxt[k + 1] = smCur[k + 1] * 0.45 + ay * inv * 0.55;
        smNxt[k + 2] = smCur[k + 2] * 0.45 + az * inv * 0.55;
      }
      const tmp = smCur; smCur = smNxt; smNxt = tmp;
    }

    const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
    const sstep = (e0, e1, v) => {
      const t = clamp01((v - e0) / (e1 - e0));
      return t * t * (3 - 2 * t);
    };

    let vDark = new Float32Array(numGroups);
    let vLite = new Float32Array(numGroups);
    for (let g = 0; g < numGroups; g++) {
      const k = g * 3;
      const px = gPos[k], py = gPos[k + 1], pz = gPos[k + 2];
      const nx = curN[k], ny = curN[k + 1], nz = curN[k + 2];

      // (a) 肌肉凹槽曲率：負值 = 凹陷溝槽（腹肌線、胸肌縫、三角肌分界、下巴折線、指縫）
      const dx = px - smCur[k];
      const dy = py - smCur[k + 1];
      const dz = pz - smCur[k + 2];
      const curv = (dx * nx + dy * ny + dz * nz) / H;
      const crevice = clamp01((-curv - 0.00025) / 0.0042);
      const ridge = clamp01((curv - 0.0005) / 0.0048);

      // (b) 下向體積底影（下巴底、胸肌下緣、二頭肌底面、腹肌塊下沿、臀部下緣）
      const downShade = sstep(-0.08, -0.78, ny) * 0.46;

      // (c) 身體夾縫環境光遮蔽：腋下、下巴頸窩、跨下腿內側、接地腳緣
      const ax = Math.abs(px);
      const pitDist = Math.hypot((ax - torsoEdgeX * 1.02) / (H * 0.11), (py - armpitY) / (H * 0.095));
      const armpitAo = (1 - sstep(0.45, 1.35, pitDist)) * 0.42;

      const neckDist = Math.hypot(ax / (H * 0.14), (py - (neckY - H * 0.005)) / (H * 0.065));
      const chinShadow = (1 - sstep(0.35, 1.25, neckDist)) * (pz > torsoZ ? 0.36 : 0.18) * (ny < 0.25 ? 1 : 0.45);

      const crotchDist = Math.hypot(ax / (H * 0.12), (py - crotchY) / (H * 0.10));
      const crotchAo = (1 - sstep(0.35, 1.3, crotchDist)) * 0.38;

      // 手臂內側朝向軀幹的自然微影
      const innerArmAo = ax > torsoEdgeX * 0.9 && py < armpitY && py > crotchY * 0.7 && (px * nx < -0.25)
        ? clamp01((-px * nx / (ax || 1) - 0.25) * 0.45)
        : 0;

      // 腳底微接觸影
      const footAo = (1 - sstep(0.0, 0.065, (py - yMin) / H)) * 0.24;

      // 整體由上而下的柔和體積漸層（下半身微穩重，視線聚焦在頭胸與雙臂）
      const vertGrad = (1 - sstep(0.05, 0.78, (py - yMin) / H)) * 0.14;

      vDark[g] = clamp01(crevice * 0.72 + downShade + armpitAo + chinShadow + crotchAo + innerArmAo + footAo + vertGrad);
      vLite[g] = clamp01(ridge * 0.65 * (ny > -0.15 ? 1 : 0.2));
    }

    // 1 輪輕柔空間平滑，消除三角面顆粒感同時保留銳利肌肉溝槽
    const vDarkSm = new Float32Array(numGroups);
    const vLiteSm = new Float32Array(numGroups);
    for (let g = 0; g < numGroups; g++) {
      const nbrs = nAdj[g];
      if (!nbrs.size) { vDarkSm[g] = vDark[g]; vLiteSm[g] = vLite[g]; continue; }
      let sd = 0, sl = 0;
      for (const nb of nbrs) { sd += vDark[nb]; sl += vLite[nb]; }
      vDarkSm[g] = vDark[g] * 0.65 + (sd / nbrs.size) * 0.35;
      vLiteSm[g] = vLite[g] * 0.65 + (sl / nbrs.size) * 0.35;
    }
    vDark = vDarkSm;
    vLite = vLiteSm;

    // 2) 將每個三角形的 (vDark, vLite) 光柵化進 1024x1024 UV 陰影圖並做外推防接縫
    const TEX_SIZE = 1024;
    const aoDark = new Float32Array(TEX_SIZE * TEX_SIZE);
    const aoLite = new Float32Array(TEX_SIZE * TEX_SIZE);
    const aoMask = new Uint8Array(TEX_SIZE * TEX_SIZE);
    const uv = uvAcc.getArray();

    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
      const u0 = uv[i0 * 2] * (TEX_SIZE - 1), v0 = uv[i0 * 2 + 1] * (TEX_SIZE - 1);
      const u1 = uv[i1 * 2] * (TEX_SIZE - 1), v1 = uv[i1 * 2 + 1] * (TEX_SIZE - 1);
      const u2 = uv[i2 * 2] * (TEX_SIZE - 1), v2 = uv[i2 * 2 + 1] * (TEX_SIZE - 1);

      const minX = Math.max(0, Math.floor(Math.min(u0, u1, u2)));
      const maxX = Math.min(TEX_SIZE - 1, Math.ceil(Math.max(u0, u1, u2)));
      const minY = Math.max(0, Math.floor(Math.min(v0, v1, v2)));
      const maxY = Math.min(TEX_SIZE - 1, Math.ceil(Math.max(v0, v1, v2)));

      const denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
      if (Math.abs(denom) < 1e-6) continue;
      const invD = 1 / denom;

      const d0 = vDark[groupOf[i0]], d1 = vDark[groupOf[i1]], d2 = vDark[groupOf[i2]];
      const l0 = vLite[groupOf[i0]], l1 = vLite[groupOf[i1]], l2 = vLite[groupOf[i2]];

      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const w0 = ((v1 - v2) * (px - u2) + (u2 - u1) * (py - v2)) * invD;
          const w1 = ((v2 - v0) * (px - u2) + (u0 - u2) * (py - v2)) * invD;
          const w2 = 1 - w0 - w1;
          if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue;
          const pIdx = py * TEX_SIZE + px;
          aoDark[pIdx] = clamp01(w0 * d0 + w1 * d1 + w2 * d2);
          aoLite[pIdx] = clamp01(w0 * l0 + w1 * l1 + w2 * l2);
          aoMask[pIdx] = 1;
        }
      }
    }

    // 6px UV 邊緣外推（Dilation），避免 mipmap 採樣到 UV 縫外變成亮邊或黑點
    for (let pass = 0; pass < 6; pass++) {
      const nextMask = aoMask.slice();
      for (let py = 0; py < TEX_SIZE; py++) {
        for (let px = 0; px < TEX_SIZE; px++) {
          const pIdx = py * TEX_SIZE + px;
          if (aoMask[pIdx]) continue;
          let sd = 0, sl = 0, cnt = 0;
          if (px > 0 && aoMask[pIdx - 1]) { sd += aoDark[pIdx - 1]; sl += aoLite[pIdx - 1]; cnt++; }
          if (px + 1 < TEX_SIZE && aoMask[pIdx + 1]) { sd += aoDark[pIdx + 1]; sl += aoLite[pIdx + 1]; cnt++; }
          if (py > 0 && aoMask[pIdx - TEX_SIZE]) { sd += aoDark[pIdx - TEX_SIZE]; sl += aoLite[pIdx - TEX_SIZE]; cnt++; }
          if (py + 1 < TEX_SIZE && aoMask[pIdx + TEX_SIZE]) { sd += aoDark[pIdx + TEX_SIZE]; sl += aoLite[pIdx + TEX_SIZE]; cnt++; }
          if (cnt > 0) {
            aoDark[pIdx] = sd / cnt;
            aoLite[pIdx] = sl / cnt;
            nextMask[pIdx] = 1;
          }
        }
      }
      aoMask.set(nextMask);
    }

    // 3) 合成到 BaseColor 貼圖（按像素色相分區：黃皮暖橘褐影、白腹立體灰褐影、青綠眼與嘴線完全保護）
    const srcRaw = await sharp(Buffer.from(baseTex.getImage()))
      .resize(TEX_SIZE, TEX_SIZE, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer();

    const outRaw = Buffer.alloc(TEX_SIZE * TEX_SIZE * 3);
    for (let p = 0; p < TEX_SIZE * TEX_SIZE; p++) {
      const i3 = p * 3;
      const r = srcRaw[i3], g = srcRaw[i3 + 1], b = srcRaw[i3 + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;

      // 保護眼睛（青綠虹膜、黑瞳孔）與深色嘴線，不壓暗
      const isEyeTeal = g > r * 0.92 && b > r * 0.72 && maxC - minC > 22;
      const isDarkFeature = luma < 52;

      if (!aoMask[p] || isEyeTeal || isDarkFeature) {
        outRaw[i3] = r; outRaw[i3 + 1] = g; outRaw[i3 + 2] = b;
        continue;
      }

      const d = aoDark[p];
      const l = aoLite[p];
      const isWhiteBelly = minC > 145 && maxC - minC < 58;

      let nr, ng, nb;
      if (isWhiteBelly) {
        // 白色胸腹肌與指甲：冷暖平衡的雕塑陰影，讓六塊腹肌溝槽超立體
        nr = r * (1 - 0.38 * d) + l * 10;
        ng = g * (1 - 0.41 * d) + l * 9;
        nb = b * (1 - 0.36 * d) + l * 8;
      } else {
        // 黃色肌肉皮膚：暖橘褐／焦糖陰影（模仿奶蛙貼圖的動漫暖影，不發灰不顯髒）
        nr = r * (1 - 0.26 * d) + l * 14;
        ng = g * (1 - 0.46 * d) + l * 12;
        nb = b * (1 - 0.68 * d) + l * 6;
      }
      outRaw[i3] = Math.max(0, Math.min(255, Math.round(nr)));
      outRaw[i3 + 1] = Math.max(0, Math.min(255, Math.round(ng)));
      outRaw[i3 + 2] = Math.max(0, Math.min(255, Math.round(nb)));
    }

    const bakedJpg = await sharp(outRaw, { raw: { width: TEX_SIZE, height: TEX_SIZE, channels: 3 } })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer();

    baseTex.setImage(new Uint8Array(bakedJpg)).setMimeType('image/jpeg');
  }
}

// ══ 5. 標準 13 根人形骨頭 ══
const legLen = crotchY - yMin;
const ankleY = yMin + legLen * 0.22;
const kneeY = yMin + legLen * 0.56;
const ankleVerts = inBand(ankleY - band, ankleY + band, (i) => X(i) > 0);
const ankleX = ankleVerts.length ? mean(ankleVerts.map(X)) : (legX + footX) / 2;
const kneeVerts = inBand(kneeY - band, kneeY + band, (i) => X(i) > 0);
const kneeX = kneeVerts.length ? mean(kneeVerts.map(X)) : legX;

const spineY = crotchY + (armpitY - crotchY) * 0.45;
// 肩關節對齊三角肌球心，手肘放在上臂與手腕中點，避免手臂微收時在手肘外側折出尖角
const shoulder = [torsoEdgeX + H * 0.035, armpitY + H * 0.08, armZ];
const wrist = shoulder.map((v, k) => v + (handTip[k] - v) * 0.78);
const elbow = shoulder.map((v, k) => (v + wrist[k]) / 2);

const B = {};
const bone = (name, p, parent, tail) => (B[name] = { name, pos: p, parent, tail });
bone('hips', [0, crotchY + H * 0.04, torsoZ], null, [0, spineY, torsoZ]);
bone('spine', [0, spineY, torsoZ], 'hips', [0, neckY, torsoZ]);
bone('head', [0, neckY, torsoZ], 'spine', [0, yMax, torsoZ]);
for (const [side, sx] of [['L', 1], ['R', -1]]) {
  const m = (p) => [p[0] * sx, p[1], p[2]];
  bone(`upperArm_${side}`, m(shoulder), 'spine', m(elbow));
  bone(`lowerArm_${side}`, m(elbow), `upperArm_${side}`, m(handTip));
  bone(`thigh_${side}`, [legX * sx, crotchY + H * 0.015, legZ], 'hips', [kneeX * sx, kneeY, legZ]);
  bone(`shin_${side}`, [kneeX * sx, kneeY, legZ], `thigh_${side}`, [ankleX * sx, ankleY, legZ]);
  bone(`foot_${side}`, [ankleX * sx, ankleY, legZ], `shin_${side}`, [footX * sx, yMin + legLen * 0.08, toeZ]);
}
const names = Object.keys(B);
const J = Object.fromEntries(names.map((nm, k) => [nm, k]));
const numBones = names.length;

// ══ 6. 蒙皮權重 + 8 輪 Laplacian 平滑 ══
const segDist2 = (p, a, b) => {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L2));
  const d = [ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t];
  return d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
};

const softEps = (H * 0.032) ** 2;
const rawW = new Float32Array(numGroups * numBones);
const groupSeen = new Uint8Array(numGroups);
const groupX = new Float32Array(numGroups);
const groupLockTorso = new Uint8Array(numGroups);

for (let i = 0; i < n; i++) {
  const g = groupOf[i];
  if (groupSeen[g]) continue;
  groupSeen[g] = 1;
  const p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  groupX[g] = p[0];
  const side = p[0] >= 0 ? 'L' : 'R';
  const ax = Math.abs(p[0]);
  let cand;
  if (p[1] < crotchY && !isArm(p[0], p[1])) {
    if (p[1] < ankleY) {
      cand = [`shin_${side}`, `foot_${side}`];
    } else if (p[1] < kneeY) {
      cand = [`thigh_${side}`, `shin_${side}`, `foot_${side}`];
    } else {
      cand = [`thigh_${side}`, `shin_${side}`, 'hips'];
    }
  } else if (p[1] >= neckY) {
    cand = p[1] < neckY + H * 0.035 ? ['head', 'spine'] : ['head'];
  } else {
    const onArm = isArm(p[0], p[1]);
    // 只有真正外側三角肌往下歸手臂；斜方肌（靠近頸部）留在 spine，才不會把脖子夾扁
    const shoulderCap = p[1] >= armpitY + H * 0.015 && p[1] < shoulder[1] + H * 0.055 && ax > torsoEdgeX + H * 0.02;
    if (onArm || shoulderCap) {
      cand = [`upperArm_${side}`, `lowerArm_${side}`];
      if (ax < torsoEdgeX + H * 0.11 && p[1] >= armpitY - band * 0.5) cand.push('spine');
    } else {
      cand = ['hips', 'spine'];
      if (p[1] > neckY - H * 0.05) cand.push('head');
      if (p[1] < crotchY + H * 0.07) cand.push(`thigh_${side}`);
      if (p[1] < armpitY + band * 0.5) {
        groupLockTorso[g] = 1;
      } else if (p[1] > armpitY + H * 0.02 && p[1] < shoulder[1] + H * 0.05 && ax > torsoEdgeX - H * 0.015) {
        cand.push(`upperArm_${side}`);
      }
    }
  }
  let sum = 0;
  const base = g * numBones;
  for (const nm of cand) {
    const w = 1 / (segDist2(p, B[nm].pos, B[nm].tail) + softEps) ** 1.5;
    rawW[base + J[nm]] = w;
    sum += w;
  }
  for (let b = 0; b < numBones; b++) rawW[base + b] /= sum || 1;
}

const adj = Array.from({ length: numGroups }, () => new Set());
for (let t = 0; t < idx.length; t += 3) {
  const ga = groupOf[idx[t]], gb = groupOf[idx[t + 1]], gc = groupOf[idx[t + 2]];
  if (ga !== gb) { adj[ga].add(gb); adj[gb].add(ga); }
  if (gb !== gc) { adj[gb].add(gc); adj[gc].add(gb); }
  if (gc !== ga) { adj[gc].add(ga); adj[ga].add(gc); }
}
const sideOfBone = names.map((nm) => (nm.endsWith('_L') ? 1 : nm.endsWith('_R') ? -1 : 0));
const isArmBone = names.map((nm) => nm.startsWith('upperArm_') || nm.startsWith('lowerArm_'));

let curW = rawW;
let nextW = new Float32Array(numGroups * numBones);
for (let iter = 0; iter < 8; iter++) {
  for (let g = 0; g < numGroups; g++) {
    const base = g * numBones;
    const nbrs = adj[g];
    if (nbrs.size === 0) {
      for (let b = 0; b < numBones; b++) nextW[base + b] = curW[base + b];
      continue;
    }
    const gx = groupX[g];
    const lockTorso = groupLockTorso[g] === 1;
    const invN = 1 / nbrs.size;
    let sum = 0;
    for (let b = 0; b < numBones; b++) {
      const sb = sideOfBone[b];
      if ((sb === 1 && gx < -0.012) || (sb === -1 && gx > 0.012) || (lockTorso && isArmBone[b])) {
        nextW[base + b] = 0;
        continue;
      }
      let acc = 0;
      for (const nb of nbrs) acc += curW[nb * numBones + b];
      const v = curW[base + b] * 0.5 + acc * invN * 0.5;
      nextW[base + b] = v;
      sum += v;
    }
    if (sum > 0) for (let b = 0; b < numBones; b++) nextW[base + b] /= sum;
  }
  const tmp = curW; curW = nextW; nextW = tmp;
}

const joints = new Uint16Array(n * 4);
const weights = new Float32Array(n * 4);
const primaryCount = Object.fromEntries(names.map((nm) => [nm, 0]));
for (let i = 0; i < n; i++) {
  const base = groupOf[i] * numBones;
  const ws = [];
  for (let b = 0; b < numBones; b++) {
    const w = curW[base + b];
    if (w > 1e-4) ws.push([b, w]);
  }
  ws.sort((a, b) => b[1] - a[1]);
  const top = ws.slice(0, 4);
  const sum = top.reduce((a, w) => a + w[1], 0) || 1;
  top.forEach(([j, w], k) => {
    joints[i * 4 + k] = j;
    weights[i * 4 + k] = w / sum;
  });
  primaryCount[names[top[0][0]]]++;
}
prim.setAttribute('JOINTS_0', doc.createAccessor('JOINTS_0').setType('VEC4').setArray(joints).setBuffer(buffer));
prim.setAttribute('WEIGHTS_0', doc.createAccessor('WEIGHTS_0').setType('VEC4').setArray(weights).setBuffer(buffer));

// ══ 7. 骨架節點與蒙皮 ══
const nodes = {};
for (const nm of names) {
  const b = B[nm];
  const parentPos = b.parent ? B[b.parent].pos : [0, 0, 0];
  nodes[nm] = doc.createNode(nm)
    .setTranslation([b.pos[0] - parentPos[0], b.pos[1] - parentPos[1], b.pos[2] - parentPos[2]])
    .setExtras({ tail: [b.tail[0] - b.pos[0], b.tail[1] - b.pos[1], b.tail[2] - b.pos[2]] });
}
for (const nm of names) if (B[nm].parent) nodes[B[nm].parent].addChild(nodes[nm]);
const armature = doc.createNode('Armature').addChild(nodes.hips);
const sceneRoot = root.listScenes()[0];
if (sceneRoot.listChildren()[0] && sceneRoot.listChildren()[0] !== meshNode) {
  sceneRoot.listChildren()[0].addChild(armature);
} else {
  sceneRoot.addChild(armature);
}

const ibm = new Float32Array(names.length * 16);
names.forEach((nm, k) => {
  const p = B[nm].pos;
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1], k * 16);
});
const skin = doc.createSkin('sigma_naiwa_skin')
  .setSkeleton(nodes.hips)
  .setInverseBindMatrices(doc.createAccessor('IBM').setType('MAT4').setArray(ibm).setBuffer(buffer));
for (const nm of names) skin.addJoint(nodes[nm]);
meshNode.setSkin(skin);

await doc.transform(prune(), dedup());
mkdirSync(dirname(OUT), { recursive: true });
await io.write(OUT, doc);

const r = (v) => +v.toFixed(3);
console.log(JSON.stringify({
  out: OUT,
  triangles: `${trisBefore} → ${trisAfter}`,
  vertices: n,
  bones: names.length,
  landmarks: { yMin: r(yMin), crotchY: r(crotchY), armpitY: r(armpitY), neckY: r(neckY), torsoEdgeX: r(torsoEdgeX), handTip: handTip.map(r) },
  verticesPerBone: primaryCount,
}, null, 1));
