/**
 * 四足動物模型自動綁骨架（不需要 Blender）
 *
 *   node tools/rig-quadruped.mjs [來源.glb] [輸出.glb] [目標三角形數]
 *   預設：3d_models/yellow_dog.glb → public/models/yellow_dog.glb（6000 三角形）
 *
 * 步驟：
 *   1. 在原始高面數模型上量出肚底、背線、前後四肢、頸部、頭部與尾巴位置
 *   2. 減面（4 萬 → 預設 6,000 三角形，比照主角夥伴規格）
 *   3. 拿掉卡通風格用不到的金屬度 / 粗糙度貼圖，修正 JPEG MIME
 *   4. 計算跨 UV 接縫的面積加權平滑法線（反轉外殼描邊才不會裂線）
 *   5. 擺放 14 根四足骨頭（hips / spine / neck / head / tail_1..2 / frontUpper..Lower_L|R / backUpper..Lower_L|R）
 *      並做區域限制＋Laplacian 平滑蒙皮權重
 *
 * 假設：模型 Y 軸朝上、臉朝 +Z、四腳站立（Hunyuan3D 標準輸出格式）。
 */
import { NodeIO } from '@gltf-transform/core';
import { weld, simplify, prune, dedup } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { mkdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';

const SRC = process.argv[2] ?? '3d_models/yellow_dog.glb';
const OUT = process.argv[3] ?? 'public/models/yellow_dog.glb';
const TARGET_TRIS = Number(process.argv[4] ?? 6000);
const MODEL_NAME = basename(OUT, '.glb');

await MeshoptSimplifier.ready;
const io = new NodeIO();
const doc = await io.read(SRC);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const meshNode = root.listNodes().find((nd) => nd.getMesh());
const prim = meshNode.getMesh().listPrimitives()[0];

const mean = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);

// ══ 1. 在原始高面數模型上量四足身體各部位 ══
const M = prim.getAttribute('POSITION').getArray().slice();
const mn = M.length / 3;
const X = (i) => M[i * 3];
const Y = (i) => M[i * 3 + 1];
const Z = (i) => M[i * 3 + 2];

let xMin = Infinity, xMax = -Infinity;
let yMin = Infinity, yMax = -Infinity;
let zMin = Infinity, zMax = -Infinity;
for (let i = 0; i < mn; i++) {
  xMin = Math.min(xMin, X(i)); xMax = Math.max(xMax, X(i));
  yMin = Math.min(yMin, Y(i)); yMax = Math.max(yMax, Y(i));
  zMin = Math.min(zMin, Z(i)); zMax = Math.max(zMax, Z(i));
}
const H = yMax - yMin;
const L = zMax - zMin;
const band = H * 0.02;

const inBand = (y0, y1, pred = () => true) => {
  const out = [];
  for (let i = 0; i < mn; i++) if (Y(i) >= y0 && Y(i) < y1 && pred(i)) out.push(i);
  return out;
};

// 肚底高度 bellyY：從腳底往上掃，中線（|x| < 5%H）第一次穩定出現頂點的高度
let bellyY = yMin + H * 0.2;
for (let y = yMin + H * 0.04; y < yMin + H * 0.65; y += band / 2) {
  const midVerts = inBand(y, y + band, (i) => Math.abs(X(i)) < H * 0.035);
  if (midVerts.length >= 12) {
    bellyY = y;
    break;
  }
}

// 前後腿分界 midZ：在肚底以下的腿部區域找 Z 軸最大空隙（前腿與後腿之間）
const lowerLegIdx = inBand(yMin + H * 0.02, bellyY - H * 0.02);
const lowerZs = lowerLegIdx.map(Z).sort((a, b) => a - b);
let bestGap = 0, gapLo = 0, gapHi = 0;
for (let k = 1; k < lowerZs.length; k++) {
  const g = lowerZs[k] - lowerZs[k - 1];
  if (g > bestGap) { bestGap = g; gapLo = lowerZs[k - 1]; gapHi = lowerZs[k]; }
}
const midZ = bestGap > L * 0.05 ? (gapLo + gapHi) / 2 : (zMin + zMax) / 2;

// 量測四條腿的中心（左右取對稱平均）
const measureLegPair = (zPred) => {
  const lv = lowerLegIdx.filter((i) => X(i) > 0 && zPred(Z(i)));
  const rv = lowerLegIdx.filter((i) => X(i) < 0 && zPred(Z(i)));
  const x = (mean(lv.map(X)) + mean(rv.map((i) => -X(i)))) / 2;
  const z = mean([...lv, ...rv].map(Z));
  const pawL = inBand(yMin, yMin + H * 0.06, (i) => X(i) > 0 && zPred(Z(i)));
  const pawR = inBand(yMin, yMin + H * 0.06, (i) => X(i) < 0 && zPred(Z(i)));
  const pawX = (mean(pawL.map(X)) + mean(pawR.map((i) => -X(i)))) / 2;
  const pawZ = mean([...pawL, ...pawR].map(Z));
  return { x, z, pawX, pawZ };
};
const frontLeg = measureLegPair((z) => z > midZ);
const backLeg = measureLegPair((z) => z <= midZ);

// 背線高度 backY：在前後腿之間的軀幹中段量最高點
const midTorsoVerts = [];
for (let i = 0; i < mn; i++) {
  if (Z(i) >= backLeg.z + L * 0.05 && Z(i) <= frontLeg.z - L * 0.15) midTorsoVerts.push(i);
}
const midTorsoYs = midTorsoVerts.map(Y).sort((a, b) => a - b);
const backY = midTorsoYs[Math.floor(midTorsoYs.length * 0.96)] ?? (bellyY + H * 0.45);
const torsoH = backY - bellyY;
const torsoY = bellyY + torsoH * 0.48;

// 臀部邊界 rumpZ（區分軀幹與尾巴）：往 -Z 掃描，身體寬度突然收窄到 < 35% 軀幹寬的地方
let torsoMaxW = 0;
for (const i of midTorsoVerts) torsoMaxW = Math.max(torsoMaxW, Math.abs(X(i)) * 2);
let rumpZ = backLeg.z - L * 0.1;
for (let z = backLeg.z; z >= zMin; z -= L * 0.02) {
  let maxAbsX = 0, cnt = 0;
  for (let i = 0; i < mn; i++) {
    if (Z(i) >= z - L * 0.02 && Z(i) < z + L * 0.02) {
      maxAbsX = Math.max(maxAbsX, Math.abs(X(i)));
      cnt++;
    }
  }
  if (cnt > 5 && maxAbsX * 2 < torsoMaxW * 0.42) {
    rumpZ = z + L * 0.02;
    break;
  }
}

// 尾巴：rumpZ 後方的所有頂點，量出尾根、中段、尾尖
const tailVerts = [];
for (let i = 0; i < mn; i++) if (Z(i) < rumpZ && Y(i) > bellyY + torsoH * 0.25) tailVerts.push(i);
const hasTail = tailVerts.length > 30;
let tailBase = [0, torsoY + torsoH * 0.22, rumpZ];
let tailMid = [0, torsoY + torsoH * 0.28, (rumpZ + zMin) / 2];
let tailTip = [0, torsoY + torsoH * 0.4, zMin];
if (hasTail) {
  const baseBand = tailVerts.filter((i) => Z(i) > rumpZ - L * 0.08);
  const tailBaseY = baseBand.length ? mean(baseBand.map(Y)) : mean(tailVerts.map(Y));
  tailBase = [0, tailBaseY, rumpZ];
  // 找離尾根最遠的尾尖
  let farIdx = tailVerts[0], farD2 = -1;
  for (const i of tailVerts) {
    const d2 = (Y(i) - tailBase[1]) ** 2 + (Z(i) - tailBase[2]) ** 2;
    if (d2 > farD2) { farD2 = d2; farIdx = i; }
  }
  tailTip = [0, Y(farIdx), Z(farIdx)];
  // 中段取尾巴最往 -Z 的點與尾根／尾尖的平均
  let backIdx = tailVerts[0];
  for (const i of tailVerts) if (Z(i) < Z(backIdx)) backIdx = i;
  tailMid = [0, (tailBase[1] + Y(backIdx) + tailTip[1]) / 3, (tailBase[2] + Z(backIdx) * 2) / 3];
}

// 頸部與頭部：從前腿上方一路往上到頭頂與鼻尖
const headVerts = [];
for (let i = 0; i < mn; i++) if (Y(i) > backY + H * 0.03 && Z(i) > midZ) headVerts.push(i);
const headCenterZ = headVerts.length ? mean(headVerts.map(Z)) : frontLeg.z + L * 0.08;
const headCenterY = headVerts.length ? mean(headVerts.map(Y)) : backY + (yMax - backY) * 0.5;
const neckBase = [0, backY - torsoH * 0.2, Math.min(headCenterZ - L * 0.08, frontLeg.z - L * 0.03)];
const headBase = [0, backY + (headCenterY - backY) * 0.42, headCenterZ - L * 0.04];
const headTip = [0, (headCenterY + yMax) * 0.48, zMax - L * 0.04];

// ══ 2. 減面 ══
const trisBefore = prim.getIndices().getCount() / 3;
await doc.transform(
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: TARGET_TRIS / trisBefore, error: 0.004 }),
);
const trisAfter = prim.getIndices().getCount() / 3;

// ══ 3. 材質：只留顏色貼圖 ══
const mat = prim.getMaterial();
mat.setMetallicRoughnessTexture(null).setMetallicFactor(0).setRoughnessFactor(1);
const baseTex = mat.getBaseColorTexture();
if (baseTex) {
  const img = baseTex.getImage();
  if (img && img[0] === 0xff && img[1] === 0xd8) baseTex.setMimeType('image/jpeg');
}
mat.setName(MODEL_NAME);
meshNode.setName(MODEL_NAME);
meshNode.getMesh().setName(MODEL_NAME);

// ══ 4. 平滑法線（跨 UV 接縫面積加權，確保反轉外殼描邊連續） ══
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
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [idx[t], idx[t + 1], idx[t + 2]]) {
      const g = groupOf[v] * 3;
      acc[g] += nx; acc[g + 1] += ny; acc[g + 2] += nz;
    }
  }
  const normals = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const g = groupOf[i] * 3;
    const l = Math.hypot(acc[g], acc[g + 1], acc[g + 2]) || 1;
    normals[i * 3] = acc[g] / l; normals[i * 3 + 1] = acc[g + 1] / l; normals[i * 3 + 2] = acc[g + 2] / l;
  }
  prim.setAttribute('NORMAL', doc.createAccessor('NORMAL').setType('VEC3').setArray(normals).setBuffer(buffer));
}

// ══ 5. 四足 14 根骨頭（全部在模型空間、無旋轉、命名一律用底線不用「.」） ══
const legLen = bellyY - yMin;
// 關節略微上移進軀幹下緣，讓短腿四足擺動更自然、腿根不皺摺
const hipY = bellyY + torsoH * 0.28;
const kneeY = yMin + legLen * 0.52;
const pawY = yMin + legLen * 0.1;

const hipsPos = [0, torsoY, backLeg.z * 0.65 + midZ * 0.35];
const spinePos = [0, torsoY, midZ * 0.45 + frontLeg.z * 0.55];

const B = {};
const bone = (name, p, parent, tail) => (B[name] = { name, pos: p, parent, tail });

bone('hips', hipsPos, null, spinePos);
bone('spine', spinePos, 'hips', neckBase);
bone('neck', neckBase, 'spine', headBase);
bone('head', headBase, 'neck', headTip);
bone('tail_1', tailBase, 'hips', tailMid);
bone('tail_2', tailMid, 'tail_1', tailTip);

for (const [side, sx] of [['L', 1], ['R', -1]]) {
  bone(`frontUpper_${side}`, [frontLeg.x * sx, hipY, frontLeg.z], 'spine', [frontLeg.x * sx, kneeY, frontLeg.z]);
  bone(`frontLower_${side}`, [frontLeg.x * sx, kneeY, frontLeg.z], `frontUpper_${side}`, [frontLeg.pawX * sx, pawY, frontLeg.pawZ]);
  bone(`backUpper_${side}`, [backLeg.x * sx, hipY, backLeg.z], 'hips', [backLeg.x * sx, kneeY, backLeg.z]);
  bone(`backLower_${side}`, [backLeg.x * sx, kneeY, backLeg.z], `backUpper_${side}`, [backLeg.pawX * sx, pawY, backLeg.pawZ]);
}

const names = Object.keys(B);
const J = Object.fromEntries(names.map((nm, k) => [nm, k]));
const numBones = names.length;

// ══ 6. 區域限制距離權重 + 拓撲 Laplacian 平滑 ══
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
const groupPos = new Float32Array(numGroups * 3);

for (let i = 0; i < n; i++) {
  const g = groupOf[i];
  if (groupSeen[g]) continue;
  groupSeen[g] = 1;
  const p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  groupPos[g * 3] = p[0]; groupPos[g * 3 + 1] = p[1]; groupPos[g * 3 + 2] = p[2];

  const side = p[0] >= 0 ? 'L' : 'R';
  const isFront = p[2] > midZ;
  let cand;

  if (p[1] < bellyY) {
    // 肚底以下：嚴格對應前後左右四條腿
    if (isFront) {
      cand = p[1] < kneeY
        ? [`frontUpper_${side}`, `frontLower_${side}`]
        : [`frontUpper_${side}`, `frontLower_${side}`, 'spine'];
    } else {
      cand = p[1] < kneeY
        ? [`backUpper_${side}`, `backLower_${side}`]
        : [`backUpper_${side}`, `backLower_${side}`, 'hips'];
    }
  } else if (hasTail && p[2] < rumpZ && p[1] > bellyY + torsoH * 0.2) {
    // 尾巴區域：只吃尾巴骨頭（尾根處平滑銜接 hips）
    cand = p[2] > rumpZ - L * 0.08 ? ['tail_1', 'tail_2', 'hips'] : ['tail_1', 'tail_2'];
  } else if (p[1] > backY + H * 0.02 && p[2] > midZ) {
    // 頭部區域：只吃頭、頸（下緣接 spine）
    cand = p[1] < headBase[1] + H * 0.06 ? ['head', 'neck', 'spine'] : ['head', 'neck'];
  } else {
    // 軀幹：依前後位置決定可混入的相鄰部位
    cand = ['hips', 'spine'];
    if (p[2] > midZ - L * 0.05) cand.push('neck');
    if (p[2] > frontLeg.z - L * 0.12 && p[1] > torsoY) cand.push('head');
    if (p[1] < hipY + torsoH * 0.18) {
      if (isFront && p[2] > frontLeg.z - L * 0.18) cand.push(`frontUpper_${side}`);
      if (!isFront && p[2] < backLeg.z + L * 0.18) cand.push(`backUpper_${side}`);
    }
    if (hasTail && p[2] < rumpZ + L * 0.08 && p[1] > torsoY - torsoH * 0.1) cand.push('tail_1');
  }

  let sum = 0;
  const base = g * numBones;
  for (const nm of cand) {
    const w = 1 / (segDist2(p, B[nm].pos, B[nm].tail) + softEps) ** 1.6;
    rawW[base + J[nm]] = w;
    sum += w;
  }
  for (let b = 0; b < numBones; b++) rawW[base + b] /= sum || 1;
}

// 拓撲鄰接表 + 10 輪 Laplacian 平滑（跨 UV 接縫一致，並防止左右／前後腿／尾巴互相滲透）
const adj = Array.from({ length: numGroups }, () => new Set());
for (let t = 0; t < idx.length; t += 3) {
  const ga = groupOf[idx[t]], gb = groupOf[idx[t + 1]], gc = groupOf[idx[t + 2]];
  if (ga !== gb) { adj[ga].add(gb); adj[gb].add(ga); }
  if (gb !== gc) { adj[gb].add(gc); adj[gc].add(gb); }
  if (gc !== ga) { adj[gc].add(ga); adj[ga].add(gc); }
}
const sideOfBone = names.map((nm) => (nm.endsWith('_L') ? 1 : nm.endsWith('_R') ? -1 : 0));
const isFrontBone = names.map((nm) => nm.startsWith('front'));
const isBackBone = names.map((nm) => nm.startsWith('back'));
const isTailBone = names.map((nm) => nm.startsWith('tail'));

let curW = rawW;
let nextW = new Float32Array(numGroups * numBones);
const SMOOTH_ITERS = 10;
for (let iter = 0; iter < SMOOTH_ITERS; iter++) {
  for (let g = 0; g < numGroups; g++) {
    const base = g * numBones;
    const nbrs = adj[g];
    if (nbrs.size === 0) {
      for (let b = 0; b < numBones; b++) nextW[base + b] = curW[base + b];
      continue;
    }
    const gx = groupPos[g * 3], gy = groupPos[g * 3 + 1], gz = groupPos[g * 3 + 2];
    const invN = 1 / nbrs.size;
    let sum = 0;
    for (let b = 0; b < numBones; b++) {
      const sb = sideOfBone[b];
      if ((sb === 1 && gx < -0.015) || (sb === -1 && gx > 0.015)) { nextW[base + b] = 0; continue; }
      if (isFrontBone[b] && gz < midZ - L * 0.04) { nextW[base + b] = 0; continue; }
      if (isBackBone[b] && gz > midZ + L * 0.04) { nextW[base + b] = 0; continue; }
      if (isTailBone[b] && (gy < bellyY || gz > rumpZ + L * 0.12)) { nextW[base + b] = 0; continue; }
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
root.listScenes()[0].listChildren()[0].addChild(armature);

const ibm = new Float32Array(names.length * 16);
names.forEach((nm, k) => {
  const p = B[nm].pos;
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1], k * 16);
});
const skin = doc.createSkin(`${MODEL_NAME}_skin`)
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
  landmarks: {
    yMin: r(yMin), bellyY: r(bellyY), backY: r(backY), hipY: r(hipY), kneeY: r(kneeY),
    midZ: r(midZ), rumpZ: r(rumpZ),
    frontLeg: { x: r(frontLeg.x), z: r(frontLeg.z) },
    backLeg: { x: r(backLeg.x), z: r(backLeg.z) },
    tailBase: tailBase.map(r), tailMid: tailMid.map(r), tailTip: tailTip.map(r),
    neckBase: neckBase.map(r), headBase: headBase.map(r),
  },
  verticesPerBone: primaryCount,
}, null, 1));
