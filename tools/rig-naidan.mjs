/**
 * 奶蛋（Naidan）專用彈性蛋形自動綁骨架（不需要 Blender）
 *
 *   node tools/rig-naidan.mjs [來源.glb] [輸出.glb] [目標三角形數]
 *   預設：3d_models/naidan.glb → public/models/naidan.glb（5000 三角形）
 *
 * 奶蛋是沒有手腳的圓滾滾黃色蛋形角色，採用 3 節柔軟垂直骨頭鏈（hips → spine → head）：
 *   - hips（底部支點）：控制跳躍壓縮／拉長（squash & stretch）與左右滾動搖擺
 *   - spine（中段蛋身）：控制移動前傾、蓄力膨脹與發射扇形光波時的彈性彎曲
 *   - head（上部臉部）：控制瞄準轉頭、呼吸微點頭與釋放光波時的俐落前衝
 *   權重沿蛋身高度以高斯核平順過渡，變形如布丁／軟蛋般圓滑無折痕。
 */
import { NodeIO } from '@gltf-transform/core';
import { weld, simplify, prune, dedup } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SRC = process.argv[2] ?? '3d_models/naidan.glb';
const OUT = process.argv[3] ?? 'public/models/naidan.glb';
const TARGET_TRIS = Number(process.argv[4] ?? 5000);

await MeshoptSimplifier.ready;
const io = new NodeIO();
const doc = await io.read(SRC);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const meshNode = root.listNodes().find((nd) => nd.getMesh());
const prim = meshNode.getMesh().listPrimitives()[0];

// ══ 1. 量蛋身高度 ══
const M = prim.getAttribute('POSITION').getArray().slice();
const mn = M.length / 3;
let yMin = Infinity, yMax = -Infinity;
for (let i = 0; i < mn; i++) {
  yMin = Math.min(yMin, M[i * 3 + 1]);
  yMax = Math.max(yMax, M[i * 3 + 1]);
}
const H = yMax - yMin;
const yAt = (f) => yMin + H * f;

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
mat.setName('naidan');
meshNode.setName('naidan');
meshNode.getMesh().setName('naidan');

// ══ 4. 跨 UV 接縫面積加權平滑法線 ══
const pos = prim.getAttribute('POSITION').getArray();
const idx = prim.getIndices().getArray();
const n = pos.length / 3;
{
  const groups = new Map();
  const groupOf = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`;
    let g = groups.get(k);
    if (g === undefined) groups.set(k, (g = groups.size));
    groupOf[i] = g;
  }
  const acc = new Float32Array(groups.size * 3);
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

// ══ 5. 3 節柔軟垂直骨架（hips → spine → head）══
const B = {
  hips:  { name: 'hips',  pos: [0, yAt(0.05), 0], parent: null,    tail: [0, yAt(0.38), 0] },
  spine: { name: 'spine', pos: [0, yAt(0.38), 0], parent: 'hips',  tail: [0, yAt(0.68), 0] },
  head:  { name: 'head',  pos: [0, yAt(0.68), 0], parent: 'spine', tail: [0, yMax, 0] },
};
const names = Object.keys(B);

// ══ 6. 沿高度平順高斯權重（如彈性蛋身無折痕）══
const joints = new Uint16Array(n * 4);
const weights = new Float32Array(n * 4);
const primaryCount = { hips: 0, spine: 0, head: 0 };

const gauss = (f, c, s) => Math.exp(-0.5 * ((f - c) / s) ** 2);
for (let i = 0; i < n; i++) {
  const f = (pos[i * 3 + 1] - yMin) / H;
  const w0 = gauss(f, 0.14, 0.24) + (f < 0.14 ? 0.5 : 0);
  const w1 = gauss(f, 0.48, 0.24);
  const w2 = gauss(f, 0.82, 0.24) + (f > 0.82 ? 0.5 : 0);
  const sum = w0 + w1 + w2 || 1;
  const ws = [w0 / sum, w1 / sum, w2 / sum];
  joints[i * 4 + 0] = 0; weights[i * 4 + 0] = ws[0];
  joints[i * 4 + 1] = 1; weights[i * 4 + 1] = ws[1];
  joints[i * 4 + 2] = 2; weights[i * 4 + 2] = ws[2];
  joints[i * 4 + 3] = 0; weights[i * 4 + 3] = 0;
  const best = ws[0] >= ws[1] && ws[0] >= ws[2] ? 'hips' : ws[1] >= ws[2] ? 'spine' : 'head';
  primaryCount[best]++;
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
const skin = doc.createSkin('naidan_skin')
  .setSkeleton(nodes.hips)
  .setInverseBindMatrices(doc.createAccessor('IBM').setType('MAT4').setArray(ibm).setBuffer(buffer));
for (const nm of names) skin.addJoint(nodes[nm]);
meshNode.setSkin(skin);

await doc.transform(prune(), dedup());
mkdirSync(dirname(OUT), { recursive: true });
await io.write(OUT, doc);

console.log(JSON.stringify({
  out: OUT,
  triangles: `${trisBefore} → ${trisAfter}`,
  vertices: n,
  bones: names.length,
  verticesPerBone: primaryCount,
}, null, 1));
