/**
 * 奶蛙模型自動綁骨架（不需要 Blender）
 *
 *   node tools/rig-naiwa.mjs [來源.glb] [輸出.glb]
 *   預設：3d_models/naiwa.glb → public/models/naiwa.glb
 *
 * 步驟：
 *   1. 在原始的高面數模型上量出跨下、腋下、肩膀、手掌、腳掌位置（頂點夠密，量得準）
 *   2. 減面（4 萬 → 約 1.2 萬三角形），手機比較輕
 *   3. 拿掉卡通風格用不到的金屬度 / 粗糙度貼圖
 *   4. 算平滑法線（同一位置的頂點共用法線，描邊才不會在 UV 接縫裂開）
 *   5. 擺 13 根骨頭，依「頂點屬於哪個部位」＋「離哪根骨頭近」算出蒙皮權重
 *
 * 假設：模型 Y 軸朝上、臉朝 +Z、A 字站姿（手臂和身體分開），也就是 Hunyuan3D 的輸出格式。
 * 換了新模型只要重跑這支腳本。
 */
import { NodeIO } from '@gltf-transform/core';
import { weld, simplify, prune, dedup } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SRC = process.argv[2] ?? '3d_models/naiwa.glb';
const OUT = process.argv[3] ?? 'public/models/naiwa.glb';
const TARGET_TRIS = 6000;

await MeshoptSimplifier.ready;
const io = new NodeIO();
const doc = await io.read(SRC);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const meshNode = root.listNodes().find((nd) => nd.getMesh());
const prim = meshNode.getMesh().listPrimitives()[0];

const mean = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);

// ══ 1. 在原始模型上量身體各部位 ══
const M = prim.getAttribute('POSITION').getArray().slice(); // 原始頂點（量測用）
const mn = M.length / 3;
const X = (i) => M[i * 3], Y = (i) => M[i * 3 + 1], Z = (i) => M[i * 3 + 2];
let yMin = Infinity, yMax = -Infinity;
for (let i = 0; i < mn; i++) { yMin = Math.min(yMin, Y(i)); yMax = Math.max(yMax, Y(i)); }
const H = yMax - yMin;
const band = H * 0.015;
const inBand = (y0, y1, pred = () => true) => {
  const out = [];
  for (let i = 0; i < mn; i++) if (Y(i) >= y0 && Y(i) < y1 && pred(i)) out.push(i);
  return out;
};

// 跨下：從腳往上掃，中線（x≈0）第一次出現表面的高度
let crotchY = yMin + H * 0.3;
for (let y = yMin + H * 0.05; y < yMin + H * 0.7; y += band / 2) {
  if (inBand(y, y + band, (i) => Math.abs(X(i)) < H * 0.012).length > 0) { crotchY = y; break; }
}

// 腿：跨下以下，單側（+x）頂點的平均位置
const legVerts = inBand(yMin + H * 0.1, crotchY - H * 0.03, (i) => X(i) > 0);
const legX = mean(legVerts.map(X));
const legZ = mean(legVerts.map(Z));
const footVerts = inBand(yMin, yMin + H * 0.05, (i) => X(i) > 0);
const footX = mean(footVerts.map(X));
const toeZ = Math.max(...footVerts.map(Z));

// 手臂：跨下以上每一層，找身體和手臂之間的空隙（A 字站姿下，腋下以下兩者是分開的）
const nSlices = Math.ceil((yMax - crotchY) / band);
const gapStart = new Float32Array(nSlices).fill(NaN); // 身體外緣 |x|
const gapEnd = new Float32Array(nSlices).fill(NaN); // 手臂內緣 |x|
// 最大的空隙，而且外側那一邊要離中線夠遠
const findGap = (arr) => {
  arr.sort((a, b) => a - b);
  let best = 0, at = -1;
  for (let k = 1; k < arr.length; k++) {
    const g = arr[k] - arr[k - 1];
    if (g > best && arr[k] > H * 0.15) { best = g; at = k; }
  }
  return best > H * 0.015 && at > 0 ? [arr[at - 1], arr[at]] : null;
};
for (let s = 0; s < nSlices; s++) {
  const y0 = crotchY + s * band;
  const gR = findGap(inBand(y0, y0 + band, (i) => X(i) > 0).map(X));
  const gL = findGap(inBand(y0, y0 + band, (i) => X(i) < 0).map((v) => -X(v)));
  if (gR && gL) { // 左右兩邊都要有空隙才算
    gapStart[s] = (gR[0] + gL[0]) / 2;
    gapEnd[s] = (gR[1] + gL[1]) / 2;
  }
}
// 手尖：跨下以上最外側的頂點
let tip = -1;
for (let i = 0; i < mn; i++) if (Y(i) > crotchY && (tip < 0 || X(i) > X(tip))) tip = i;
const handTip = [X(tip), Y(tip), Z(tip)];
// 從手尖那一層開始，往上沿著空隙一直走，空隙消失（或突然跳開）的地方就是腋下；
// 往下也走，涵蓋垂得比手尖低的手掌。不連續的空隙一律忽略。
const tipSlice = Math.floor((handTip[1] - crotchY) / band);
if (Number.isNaN(gapStart[tipSlice])) throw new Error('手尖那一層找不到手臂和身體的空隙：模型可能不是 A 字站姿');
const continues = (a, b) =>
  !Number.isNaN(gapStart[b]) &&
  Math.abs(gapStart[b] - gapStart[a]) < H * 0.05 &&
  Math.abs(gapEnd[b] - gapEnd[a]) < H * 0.22;
let armpitSlice = tipSlice;
while (armpitSlice + 1 < nSlices && continues(armpitSlice, armpitSlice + 1)) armpitSlice++;
let handBottomSlice = tipSlice;
while (handBottomSlice - 1 >= 0 && continues(handBottomSlice, handBottomSlice - 1)) handBottomSlice--;
for (let s = 0; s < nSlices; s++) {
  if (s < handBottomSlice || s > armpitSlice) gapStart[s] = gapEnd[s] = NaN; // 只保留連續的手臂段
}
const armpitY = crotchY + (armpitSlice + 0.5) * band;
const torsoEdgeX = gapStart[armpitSlice];
// 身體最寬處（通常是肚子）：比這更外側的一定是手，涵蓋垂得比「空隙偵測」更低的指尖
let torsoMaxX = 0;
for (let s = handBottomSlice; s <= armpitSlice; s++) if (!Number.isNaN(gapStart[s])) torsoMaxX = Math.max(torsoMaxX, gapStart[s]);
const isArm = (x, y) => {
  if (y > crotchY && y < armpitY && Math.abs(x) > torsoMaxX + H * 0.02) return true;
  const s = Math.floor((y - crotchY) / band);
  return s >= 0 && s < nSlices && !Number.isNaN(gapEnd[s]) && Math.abs(x) >= gapEnd[s];
};
const armVerts = [];
for (let i = 0; i < mn; i++) if (X(i) > 0 && isArm(X(i), Y(i))) armVerts.push(i);
const armZ = mean(armVerts.map(Z));
const torsoZ = mean(inBand(crotchY, armpitY, (i) => Math.abs(X(i)) < torsoEdgeX * 0.6).map(Z));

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
  // Hunyuan3D 把 JPEG 標成 PNG，修正 MIME 讓瀏覽器正確解碼
  if (img && img[0] === 0xff && img[1] === 0xd8) baseTex.setMimeType('image/jpeg');
}
mat.setName('naiwa');
meshNode.setName('naiwa');
meshNode.getMesh().setName('naiwa');

// ══ 4. 平滑法線（減面後的模型） ══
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
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // 面積加權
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

// ══ 5. 骨頭（全部在模型空間，沒有旋轉） ══
// 腿部依實際腿長（crotchY - yMin）切分膝蓋與腳踝，避免小腿過短壓在腳踝上
const legLen = crotchY - yMin;
const ankleY = yMin + legLen * 0.24;
const kneeY = yMin + legLen * 0.58;
const ankleVerts = inBand(ankleY - band, ankleY + band, (i) => X(i) > 0);
const ankleX = ankleVerts.length ? mean(ankleVerts.map(X)) : (legX + footX) / 2;
const kneeVerts = inBand(kneeY - band, kneeY + band, (i) => X(i) > 0);
const kneeX = kneeVerts.length ? mean(kneeVerts.map(X)) : legX;

// 軀幹：spine 從腰部中段出發一路涵蓋腋下與胸腔，避免腋下直接撞到 hips
const spineY = crotchY + (armpitY - crotchY) * 0.48;
const neckY = armpitY + (yMax - armpitY) * 0.38;
// 肩關節：擺在軀幹外緣與手臂根部交界、高度貼近手臂根部中軸，手臂下垂時才不會把腋下與腹側捲進肚子裡
const shoulder = [torsoEdgeX + H * 0.03, armpitY + H * 0.075, armZ];
const wrist = shoulder.map((v, k) => v + (handTip[k] - v) * 0.8);
const elbow = shoulder.map((v, k) => (v + wrist[k]) / 2);

const B = {}; // name → { pos:[x,y,z], parent, tail:[x,y,z] }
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

// ══ 6. 蒙皮權重（柔順距離衰減 + 拓撲 Laplacian 平滑，消除關節斷層與描邊黑線） ══
const segDist2 = (p, a, b) => {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const L = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L));
  const d = [ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t];
  return d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
};

const softEps = (H * 0.032) ** 2;
const rawW = new Float32Array(numGroups * numBones);
const groupSeen = new Uint8Array(numGroups);
const groupX = new Float32Array(numGroups);
/** 腋下以下的軀幹／腹側頂點：禁止滲入手臂權重，避免手臂下垂時肚子兩側跟著往內凹陷 */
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
  if (p[1] < crotchY) {
    // 腿部：腳掌以下不給大腿權重，膝蓋以上不給腳掌權重
    if (p[1] < ankleY) {
      cand = [`shin_${side}`, `foot_${side}`];
    } else if (p[1] < kneeY) {
      cand = [`thigh_${side}`, `shin_${side}`, `foot_${side}`];
    } else {
      cand = [`thigh_${side}`, `shin_${side}`, 'hips'];
    }
  } else {
    const onArm = isArm(p[0], p[1]);
    const shoulderCap = p[1] >= armpitY + H * 0.015 && p[1] < shoulder[1] + H * 0.08 && ax > torsoEdgeX * 0.96;
    if (onArm || shoulderCap) {
      cand = [`upperArm_${side}`, `lowerArm_${side}`];
      // 腋下根部與內側過度帶混合 spine，讓下垂時平順貼合而不會向內折疊穿模
      if (ax < torsoEdgeX + H * 0.1 && p[1] >= armpitY - band * 0.5) cand.push('spine');
    } else {
      cand = ['hips', 'spine', 'head'];
      if (p[1] < crotchY + H * 0.08) cand.push(`thigh_${side}`);
      if (p[1] < armpitY + band * 0.5) {
        groupLockTorso[g] = 1;
      } else if (p[1] > armpitY + H * 0.02 && ax > torsoEdgeX - H * 0.03) {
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

// 建立焊接頂點群組的鄰接表並做多輪 Laplacian 平滑（跨 UV 接縫保持一致、不跨左右側、手臂權重不滲入腹側）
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
const SMOOTH_ITERS = 6;
for (let iter = 0; iter < SMOOTH_ITERS; iter++) {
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
      // 防止左骨滲到右側或右骨滲到左側（中線 0.015 內仍允許平順過渡），且手臂權重絕不滲入腋下以下腹側
      const sb = sideOfBone[b];
      if ((sb === 1 && gx < -0.015) || (sb === -1 && gx > 0.015) || (lockTorso && isArmBone[b])) {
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
    // 骨頭末端（在骨頭自己的座標系，綁定姿勢沒有旋轉）；遊戲用它找手掌位置來拿武器。
    // GLTFLoader 會把 extras 放進 bone.userData
    .setExtras({ tail: [b.tail[0] - b.pos[0], b.tail[1] - b.pos[1], b.tail[2] - b.pos[2]] });
}
for (const nm of names) if (B[nm].parent) nodes[B[nm].parent].addChild(nodes[nm]);
const armature = doc.createNode('Armature').addChild(nodes.hips);
root.listScenes()[0].listChildren()[0].addChild(armature);

const ibm = new Float32Array(names.length * 16);
names.forEach((nm, k) => {
  const p = B[nm].pos; // 骨頭沒有旋轉：反綁定矩陣就是反向平移
  ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1], k * 16);
});
const skin = doc.createSkin('naiwa_skin')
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
  height: r(H),
  landmarks: { yMin: r(yMin), crotchY: r(crotchY), armpitY: r(armpitY), torsoEdgeX: r(torsoEdgeX), torsoMaxX: r(torsoMaxX), handTip: handTip.map(r).join(', '), legX: r(legX), toeZ: r(toeZ) },
  verticesPerBone: primaryCount,
}, null, 1));
