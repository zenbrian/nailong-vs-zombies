/**
 * 白金奶蛙（Star Platinum Naiwa）專用自動綁骨架（不需要 Blender）
 *
 *   node tools/rig-star-platinum.mjs [來源.glb] [輸出.glb] [目標三角形數]
 *   預設：3d_models/star_platinum_naiwa.glb → public/models/star_platinum_naiwa.glb（6000 三角形）
 *
 * 與通用 rig-naiwa.mjs 的差異：
 *   1. 正確忽略前後垂掛的白色腰布（z > +0.18 或 z < -0.20）來量真實跨下高度，並將腰布權重歸給 hips，
 *      避免漂浮屈膝時腰布被雙腿扯裂
 *   2. 針對「雙手高速往前揮拳（歐拉連拳）」最佳化肩膀與手肘關節位置與漸變權重，
 *      讓金甲護肩隨出拳自然起伏而不拉扯圍巾與肚子
 *   3. 頸部設在紅圍巾上緣，讓圍巾與胸甲穩定留在 spine、臉與頭髮留在 head
 *   4. 沿用專案標準 13 根人形骨頭命名（全底線、與 PlayerModel.REQUIRED_BONES 完全相容）
 */
import { NodeIO } from '@gltf-transform/core';
import { weld, simplify, prune, dedup } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SRC = process.argv[2] ?? '3d_models/star_platinum_naiwa.glb';
const OUT = process.argv[3] ?? 'public/models/star_platinum_naiwa.glb';
const TARGET_TRIS = Number(process.argv[4] ?? 6000);

await MeshoptSimplifier.ready;
const io = new NodeIO();
const doc = await io.read(SRC);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const meshNode = root.listNodes().find((nd) => nd.getMesh());
const prim = meshNode.getMesh().listPrimitives()[0];

const mean = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);

// ══ 1. 在原始高面數模型上量身體各部位 ══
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

// 真實跨下：只看中線核心區（|z| < 0.16），排除前後垂掛的白色腰布
let crotchY = yMin + H * 0.2;
for (let y = yMin + H * 0.08; y < yMin + H * 0.5; y += band / 2) {
  if (inBand(y, y + band, (i) => Math.abs(X(i)) < H * 0.025 && Math.abs(Z(i)) < H * 0.08).length >= 3) {
    crotchY = y;
    break;
  }
}

// 腿與腳：排除前後腰布（|z| < 0.22 且 |x| > 0.14）
const legVertsR = inBand(yMin + H * 0.08, crotchY - H * 0.02, (i) => X(i) > 0.12 && Math.abs(Z(i)) < 0.22);
const legVertsL = inBand(yMin + H * 0.08, crotchY - H * 0.02, (i) => X(i) < -0.12 && Math.abs(Z(i)) < 0.22);
const legX = (mean(legVertsR.map(X)) + mean(legVertsL.map((i) => -X(i)))) / 2;
const legZ = mean([...legVertsR, ...legVertsL].map(Z));

const footVertsR = inBand(yMin, yMin + H * 0.05, (i) => X(i) > 0);
const footVertsL = inBand(yMin, yMin + H * 0.05, (i) => X(i) < 0);
const footX = (mean(footVertsR.map(X)) + mean(footVertsL.map((i) => -X(i)))) / 2;
const toeZ = Math.max(...[...footVertsR, ...footVertsL].map(Z));

// 偵測手臂與腋下空隙
const nSlices = Math.ceil((yMax - crotchY) / band);
const gapStart = new Float32Array(nSlices).fill(NaN);
const gapEnd = new Float32Array(nSlices).fill(NaN);
const findGap = (arr) => {
  arr.sort((a, b) => a - b);
  let best = 0, at = -1;
  for (let k = 1; k < arr.length; k++) {
    const g = arr[k] - arr[k - 1];
    if (g > best && arr[k] > H * 0.18) { best = g; at = k; }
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
  if (Y(i) <= crotchY) continue;
  if (tipL < 0 || X(i) > X(tipL)) tipL = i;
  if (tipR < 0 || X(i) < X(tipR)) tipR = i;
}
const handTip = [
  (X(tipL) - X(tipR)) / 2,
  (Y(tipL) + Y(tipR)) / 2,
  (Z(tipL) + Z(tipR)) / 2,
];

// 從手尖那一層往上沿著連續空隙找真正的腋下，避免被高處零星雜訊空隙誤判
const tipSlice = Math.max(0, Math.min(nSlices - 1, Math.floor((handTip[1] - crotchY) / band)));
let armpitSlice = tipSlice;
while (armpitSlice < nSlices && Number.isNaN(gapStart[armpitSlice])) armpitSlice++;
while (armpitSlice + 1 < nSlices && !Number.isNaN(gapStart[armpitSlice + 1]) && Math.abs(gapStart[armpitSlice + 1] - gapStart[armpitSlice]) < H * 0.06) {
  armpitSlice++;
}
const armpitY = armpitSlice < nSlices && !Number.isNaN(gapStart[armpitSlice])
  ? crotchY + (armpitSlice + 0.5) * band
  : handTip[1] + H * 0.06;
const torsoEdgeX = armpitSlice < nSlices && !Number.isNaN(gapStart[armpitSlice])
  ? gapStart[armpitSlice]
  : H * 0.22;

// 手臂中心 Z（取超出 torsoEdgeX + 0.06 的區域）
const armVerts = [];
for (let i = 0; i < mn; i++) if (Math.abs(X(i)) > torsoEdgeX + H * 0.03 && Y(i) > armpitY - H * 0.1 && Y(i) < armpitY + H * 0.22) armVerts.push(i);
const armZ = armVerts.length ? mean(armVerts.map(Z)) : 0.05;
const torsoZ = mean(inBand(crotchY + H * 0.1, armpitY, (i) => Math.abs(X(i)) < torsoEdgeX * 0.5).map(Z));

// 偵測紅圍巾上緣（頸部）：從腋下往上找身體寬度急劇收窄到頭部寬度（< 0.32）的高度
let neckY = armpitY + (yMax - armpitY) * 0.5;
for (let y = armpitY + H * 0.15; y < yMax - H * 0.1; y += band) {
  const vs = inBand(y, y + band);
  if (!vs.length) continue;
  const maxAbsX = Math.max(...vs.map((i) => Math.abs(X(i))));
  if (maxAbsX < torsoEdgeX * 0.72) {
    neckY = y - band;
    break;
  }
}

// ══ 2. 減面 ══
const trisBefore = prim.getIndices().getCount() / 3;
await doc.transform(
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: TARGET_TRIS / trisBefore, error: 0.008 }),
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
mat.setName('star_platinum_naiwa');
meshNode.setName('star_platinum_naiwa');
meshNode.getMesh().setName('star_platinum_naiwa');

// ══ 4. 跨 UV 接縫面積加權平滑法線 ══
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

// ══ 5. 13 根人形骨頭（與 PlayerModel.REQUIRED_BONES 完全同名） ══
const legLen = crotchY - yMin;
const kneeY = yMin + legLen * 0.56;
const ankleY = yMin + legLen * 0.22;
const spineY = crotchY + (armpitY - crotchY) * 0.55;

// 肩膀放在金甲護肩正下方、稍微內收一點，往前揮拳時旋轉支點更自然
const shoulder = [torsoEdgeX - H * 0.02, armpitY + H * 0.11, armZ * 0.6 + torsoZ * 0.4];
const wrist = shoulder.map((v, k) => v + (handTip[k] - v) * 0.78);
const elbow = shoulder.map((v, k) => (v + wrist[k]) / 2);

const B = {};
const bone = (name, p, parent, tail) => (B[name] = { name, pos: p, parent, tail });

bone('hips', [0, crotchY + H * 0.05, torsoZ], null, [0, spineY, torsoZ]);
bone('spine', [0, spineY, torsoZ], 'hips', [0, neckY, torsoZ]);
bone('head', [0, neckY, torsoZ], 'spine', [0, yMax, torsoZ]);

for (const [side, sx] of [['L', 1], ['R', -1]]) {
  const m = (p) => [p[0] * sx, p[1], p[2]];
  bone(`upperArm_${side}`, m(shoulder), 'spine', m(elbow));
  bone(`lowerArm_${side}`, m(elbow), `upperArm_${side}`, m(handTip));
  bone(`thigh_${side}`, [legX * sx, crotchY + H * 0.03, legZ], 'hips', [legX * sx, kneeY, legZ]);
  bone(`shin_${side}`, [legX * sx, kneeY, legZ], `thigh_${side}`, [footX * sx, ankleY, legZ]);
  bone(`foot_${side}`, [footX * sx, ankleY, legZ], `shin_${side}`, [footX * sx, yMin + legLen * 0.08, toeZ]);
}

const names = Object.keys(B);
const J = Object.fromEntries(names.map((nm, k) => [nm, k]));
const numBones = names.length;

// ══ 6. 蒙皮權重（腰布保護 + 揮拳肩膀平滑過渡） ══
const segDist2 = (p, a, b) => {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L2));
  const d = [ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t];
  return d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
};

// 判斷前後垂掛白色腰布：跨下以下、靠近中線且位於腿前（z > +0.18）或腿後（z < -0.20）
const isLoincloth = (p) => p[1] < crotchY + H * 0.06 && Math.abs(p[0]) < legX * 0.85 && (p[2] > 0.18 || p[2] < -0.20);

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
  const ax = Math.abs(p[0]);
  let cand;

  if (isLoincloth(p)) {
    // 白色腰布永遠歸 hips，漂浮屈腿時不會被拉扯變形
    cand = ['hips'];
  } else if (p[1] < crotchY) {
    if (p[1] < ankleY) {
      cand = [`shin_${side}`, `foot_${side}`];
    } else if (p[1] < kneeY) {
      cand = [`thigh_${side}`, `shin_${side}`, `foot_${side}`];
    } else {
      cand = [`thigh_${side}`, `shin_${side}`, 'hips'];
    }
  } else if (p[1] >= neckY) {
    // 頸部以上（臉、頭帶、頭髮）歸 head，頸根處平滑接 spine
    cand = p[1] < neckY + H * 0.04 ? ['head', 'spine'] : ['head'];
  } else if (ax > torsoEdgeX + H * 0.015 && p[1] > armpitY - H * 0.1 && p[1] < shoulder[1] + H * 0.12) {
    // 手臂本體（護腕、拳頭、上臂外側）
    cand = [`upperArm_${side}`, `lowerArm_${side}`];
    // 靠身體側（含護肩外緣）混入 spine 讓揮拳過渡自然
    if (ax < torsoEdgeX + H * 0.09) cand.push('spine');
  } else {
    // 軀幹（肚子、紅圍巾、胸甲、護肩內緣）
    cand = ['hips', 'spine'];
    if (p[1] > neckY - H * 0.06) cand.push('head');
    if (p[1] < crotchY + H * 0.08 && ax > legX * 0.45) cand.push(`thigh_${side}`);
    // 護肩與腋下交界處平滑混入 upperArm
    if (p[1] > armpitY - H * 0.03 && p[1] < shoulder[1] + H * 0.11 && ax > torsoEdgeX - H * 0.06) {
      cand.push(`upperArm_${side}`);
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

// 鄰接表 + 10 輪 Laplacian 平滑（保持腰布不受腿部滲透、不跨左右側）
const adj = Array.from({ length: numGroups }, () => new Set());
for (let t = 0; t < idx.length; t += 3) {
  const ga = groupOf[idx[t]], gb = groupOf[idx[t + 1]], gc = groupOf[idx[t + 2]];
  if (ga !== gb) { adj[ga].add(gb); adj[gb].add(ga); }
  if (gb !== gc) { adj[gb].add(gc); adj[gc].add(gb); }
  if (gc !== ga) { adj[gc].add(ga); adj[ga].add(gc); }
}
const sideOfBone = names.map((nm) => (nm.endsWith('_L') ? 1 : nm.endsWith('_R') ? -1 : 0));
const isLegBone = names.map((nm) => /^(thigh|shin|foot)_/.test(nm));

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
    const p = [groupPos[g * 3], groupPos[g * 3 + 1], groupPos[g * 3 + 2]];
    const loin = isLoincloth(p);
    const invN = 1 / nbrs.size;
    let sum = 0;
    for (let b = 0; b < numBones; b++) {
      const sb = sideOfBone[b];
      if ((sb === 1 && p[0] < -0.015) || (sb === -1 && p[0] > 0.015)) { nextW[base + b] = 0; continue; }
      if (loin && isLegBone[b]) { nextW[base + b] = 0; continue; }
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
const skin = doc.createSkin('star_platinum_skin')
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
    yMin: r(yMin), crotchY: r(crotchY), kneeY: r(kneeY), ankleY: r(ankleY),
    armpitY: r(armpitY), neckY: r(neckY), torsoEdgeX: r(torsoEdgeX),
    shoulder: shoulder.map(r), elbow: elbow.map(r), handTip: handTip.map(r),
  },
  verticesPerBone: primaryCount,
}, null, 1));
