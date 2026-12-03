/**
 * 奶鼠（Naishu）專用自動綁骨架（不需要 Blender）
 *
 *   node tools/rig-naishu.mjs [來源.glb] [輸出.glb] [目標三角形數]
 *   預設：3d_models/naishu.glb → public/models/naishu.glb（6000 三角形）
 *
 * 針對圓滾滾梨形體態＋貼身短手＋短腳＋一對大圓耳設計：
 *   1. 標準 13 根人形骨頭（相容 PlayerModel）＋ 2 根大耳朵骨頭（ear_L, ear_R，掛在 head 下）
 *   2. 貼身短手只綁在身側突出的手臂瓣（|x| > 體側輪廓 且 |z| < 0.14H），
 *      舉起衝鋒槍射擊時不會扯凹圓滾滾的肚子
 *   3. 兩隻大耳朵獨立蒙皮，跑步與開火後座力時會跟著俏皮晃動
 */
import { NodeIO } from '@gltf-transform/core';
import { weld, simplify, prune, dedup } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SRC = process.argv[2] ?? '3d_models/naishu.glb';
const OUT = process.argv[3] ?? 'public/models/naishu.glb';
const TARGET_TRIS = Number(process.argv[4] ?? 6000);

await MeshoptSimplifier.ready;
const io = new NodeIO();
const doc = await io.read(SRC);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const meshNode = root.listNodes().find((nd) => nd.getMesh());
const prim = meshNode.getMesh().listPrimitives()[0];

const mean = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);

// ══ 1. 在原始高模上量身體地標 ══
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
const yAt = (frac) => yMin + H * frac;

// 跨下高度：中線（|x| < 0.02H）最低點
let crotchY = yAt(0.08);
for (let i = 0; i < mn; i++) {
  if (Math.abs(X(i)) < H * 0.02) crotchY = Math.min(crotchY, Y(i));
}
const legVerts = [];
for (let i = 0; i < mn; i++) if (Y(i) < crotchY + H * 0.02 && X(i) > 0) legVerts.push(i);
const legX = mean(legVerts.map(X));
const legZ = mean(legVerts.map(Z));
const toeZ = Math.max(...legVerts.map(Z));

// 貼身小手臂最外側（y ∈ [26%, 52%]）
const armVerts = [];
let maxArmX = 0;
for (let i = 0; i < mn; i++) {
  const f = (Y(i) - yMin) / H;
  if (f > 0.25 && f < 0.54 && X(i) > H * 0.29 && Math.abs(Z(i)) < H * 0.14) {
    armVerts.push(i);
    if (X(i) > maxArmX) maxArmX = X(i);
  }
}
const armZ = armVerts.length ? mean(armVerts.map(Z)) : 0.01;

// 兩隻大耳朵中心（y > 72%, |x| > 0.16H）
const earVerts = [];
for (let i = 0; i < mn; i++) {
  const f = (Y(i) - yMin) / H;
  if (f > 0.72 && X(i) > H * 0.17) earVerts.push(i);
}
const earZ = earVerts.length ? mean(earVerts.map(Z)) : -H * 0.08;
const torsoZ = 0;

// ══ 2. 減面 ══
const trisBefore = prim.getIndices().getCount() / 3;
await doc.transform(
  weld(),
  simplify({ simplifier: MeshoptSimplifier, ratio: TARGET_TRIS / trisBefore, error: 0.005 }),
);
const trisAfter = prim.getIndices().getCount() / 3;

// ══ 3. 材質：只留顏色貼圖 ══
const mat = prim.getMaterial();
mat.setMetallicRoughnessTexture(null).setNormalTexture(null).setMetallicFactor(0).setRoughnessFactor(1);
const baseTex = mat.getBaseColorTexture();
if (baseTex) {
  const img = baseTex.getImage();
  if (img && img[0] === 0xff && img[1] === 0xd8) baseTex.setMimeType('image/jpeg');
}
mat.setName('naishu');
meshNode.setName('naishu');
meshNode.getMesh().setName('naishu');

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

// ══ 5. 15 根骨頭（13 標準人形 + ear_L + ear_R）══
const legLen = Math.max(H * 0.08, crotchY - yMin);
const kneeY = yMin + legLen * 0.58;
const ankleY = yMin + legLen * 0.25;
const spineY = yAt(0.32);
const neckY = yAt(0.62);

// 貼身小手：肩膀在體側上方，手尖在最外側下方（方便舉起衝鋒槍）
const shoulder = [H * 0.275, yAt(0.50), armZ];
const elbow = [H * 0.320, yAt(0.39), armZ + H * 0.015];
const handTip = [maxArmX, yAt(0.285), armZ + H * 0.03];

// 大耳朵：從頭側耳根延伸到圓耳外緣
const earRoot = [H * 0.145, yAt(0.79), earZ * 0.65];
const earTip = [H * 0.305, yAt(0.93), earZ];

const B = {};
const bone = (name, p, parent, tail) => (B[name] = { name, pos: p, parent, tail });
bone('hips', [0, yAt(0.14), torsoZ], null, [0, spineY, torsoZ]);
bone('spine', [0, spineY, torsoZ], 'hips', [0, neckY, torsoZ]);
bone('head', [0, neckY, torsoZ], 'spine', [0, yAt(0.88), torsoZ]);

for (const [side, sx] of [['L', 1], ['R', -1]]) {
  const m = (p) => [p[0] * sx, p[1], p[2]];
  bone(`upperArm_${side}`, m(shoulder), 'spine', m(elbow));
  bone(`lowerArm_${side}`, m(elbow), `upperArm_${side}`, m(handTip));
  bone(`thigh_${side}`, [legX * sx, crotchY + H * 0.025, legZ], 'hips', [legX * sx, kneeY, legZ]);
  bone(`shin_${side}`, [legX * sx, kneeY, legZ], `thigh_${side}`, [legX * sx, ankleY, legZ]);
  bone(`foot_${side}`, [legX * sx, ankleY, legZ], `shin_${side}`, [legX * sx, yMin + H * 0.015, toeZ]);
  bone(`ear_${side}`, m(earRoot), 'head', m(earTip));
}

const names = Object.keys(B);
const J = Object.fromEntries(names.map((nm, k) => [nm, k]));
const numBones = names.length;

// ══ 6. 蒙皮權重（嚴格隔離貼身小手與大耳朵，保持圓肚子光滑）══
const segDist2 = (p, a, b) => {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L2));
  const d = [ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t];
  return d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
};

// 軀幹在各高度的側面半寬（超出此半寬且在側面 z 帶內的就是短手臂）
const torsoSideX = (f) => {
  // 梨形肚子在 y=30% 約 0.285H，往上收窄到 y=55% 約 0.245H
  if (f < 0.35) return H * (0.285 - (0.35 - f) * 0.15);
  return H * (0.285 - (f - 0.35) * 0.22);
};

const isNaishuArm = (p) => {
  const f = (p[1] - yMin) / H;
  const ax = Math.abs(p[0]);
  return f > 0.24 && f < 0.54 && ax > torsoSideX(f) && Math.abs(p[2] - armZ) < H * 0.135;
};
const isNaishuEar = (p) => {
  const f = (p[1] - yMin) / H;
  const ax = Math.abs(p[0]);
  return f > 0.72 && ax > H * 0.155 && p[2] < H * 0.08;
};

const softEps = (H * 0.036) ** 2;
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
  const f = (p[1] - yMin) / H;
  const side = p[0] >= 0 ? 'L' : 'R';
  const ax = Math.abs(p[0]);
  let cand;

  if (p[1] < crotchY + H * 0.015) {
    if (p[1] < ankleY) {
      cand = [`shin_${side}`, `foot_${side}`];
    } else {
      cand = [`thigh_${side}`, `shin_${side}`, `foot_${side}`, 'hips'];
    }
  } else if (isNaishuEar(p)) {
    cand = [`ear_${side}`, 'head'];
  } else if (isNaishuArm(p)) {
    cand = [`upperArm_${side}`, `lowerArm_${side}`];
    if (ax < torsoSideX(f) + H * 0.045) cand.push('spine');
  } else {
    // 圓滾滾軀幹＋頭臉
    groupLockTorso[g] = 1;
    if (f > 0.65) {
      cand = ['head', 'spine'];
    } else if (f > 0.28) {
      cand = ['hips', 'spine', 'head'];
    } else {
      cand = ['hips', 'spine'];
      if (f < 0.15 && ax > legX * 0.45) cand.push(`thigh_${side}`);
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
for (let iter = 0; iter < 7; iter++) {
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
      if ((sb === 1 && gx < -0.02) || (sb === -1 && gx > 0.02) || (lockTorso && isArmBone[b])) {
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
root.listScenes()[0].listChildren()[0].addChild(armature);

const ibm = new Float32Array(names.length * 16);
names.forEach((nm, k) => {
  const p = B[nm].pos;
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1], k * 16);
});
const skin = doc.createSkin('naishu_skin')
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
  landmarks: { yMin: r(yMin), crotchY: r(crotchY), shoulder: shoulder.map(r), handTip: handTip.map(r), earRoot: earRoot.map(r) },
  verticesPerBone: primaryCount,
}, null, 1));
