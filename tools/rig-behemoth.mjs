/**
 * 巨石投擲巨屍（zombie_boulder_behemoth）專用自動綁骨架（不需要 Blender）
 *
 *   node tools/rig-behemoth.mjs [來源.glb] [輸出.glb]
 *   預設：3d_models/zombie_boulder_behemoth.glb → public/models/zombie_behemoth.glb（並同步產出 _far.glb）
 *
 * 核心策略：
 *   1. 近距主模型嚴格保留 UV 接縫（不用 simplifySloppy），避免 Tripo3D 貼圖出現斜向拉扯模糊。
 *   2. 採用「網格拓撲連通元件 BFS」在腋下下方切開網格，100% 精準分離「左臂＋左手」「右臂＋右手」「軀幹＋雙腿」，
 *      就算垂下的大拇指與膝蓋在 X 軸重疊，也絕不會把手掌誤綁到腿上產生拉扯尖刺。
 *   3. 鎖定腹側與腿部絕不滲入手臂權重、頭部限定中軸不拉扯雙肩水泥塊，並與 REQUIRED_BONES 13 根骨頭完全相容。
 */
import { NodeIO } from '@gltf-transform/core';
import { weld, simplify, prune, dedup, compactPrimitive } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { mkdirSync, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';

const DEFAULT_SRC = '3d_models/zombie_boulder_behemoth.glb';
const DEFAULT_OUT = 'public/models/zombie_behemoth.glb';
const NEAR_TRIS = 6000;
const FAR_TRIS = 2400;
const NEAR_ERROR = 0.012;
const FAR_ERROR = 0.032;

const mean = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);

async function rigBehemoth(src, out, targetTris = NEAR_TRIS, maxError = NEAR_ERROR, allowSloppy = false) {
  await MeshoptSimplifier.ready;
  const io = new NodeIO();
  const doc = await io.read(src);
  const root = doc.getRoot();
  const buffer = root.listBuffers()[0];
  const meshNode = root.listNodes().find((nd) => nd.getMesh());
  const prim = meshNode.getMesh().listPrimitives()[0];

  // ══ 1. 在原始高面數模型上量測巨獸各部位高度 ══
  const M = prim.getAttribute('POSITION').getArray().slice();
  const mn = M.length / 3;
  const X = (i) => M[i * 3];
  const Y = (i) => M[i * 3 + 1];
  const Z = (i) => M[i * 3 + 2];

  let yMin = Infinity, yMax = -Infinity;
  for (let i = 0; i < mn; i++) {
    if (Y(i) < yMin) yMin = Y(i);
    if (Y(i) > yMax) yMax = Y(i);
  }
  const H = yMax - yMin;
  const band = H * 0.015;
  const inBand = (y0, y1, pred = () => true) => {
    const arr = [];
    for (let i = 0; i < mn; i++) if (Y(i) >= y0 && Y(i) < y1 && pred(i)) arr.push(i);
    return arr;
  };

  // 跨下：從腳往上掃，中線（|x| < 1.5%H）第一次出現表面的高度
  let crotchY = yMin + H * 0.34;
  for (let y = yMin + H * 0.1; y < yMin + H * 0.6; y += band / 2) {
    if (inBand(y, y + band, (i) => Math.abs(X(i)) < H * 0.015).length > 5) {
      crotchY = y;
      break;
    }
  }

  // 偵測腋下高度（從跨下上方往上掃，軀幹與手臂之間的空隙消失處即為腋下）
  const scanStartY = crotchY + H * 0.04;
  const nSlices = Math.ceil((yMax - scanStartY) / band);
  const gapStart = new Float32Array(nSlices).fill(NaN);
  const gapEnd = new Float32Array(nSlices).fill(NaN);
  const findGap = (arr) => {
    arr.sort((a, b) => a - b);
    let best = 0, at = -1;
    for (let k = 1; k < arr.length; k++) {
      const g = arr[k] - arr[k - 1];
      if (g > best && arr[k] > H * 0.18 && arr[k - 1] < H * 0.28) {
        best = g;
        at = k;
      }
    }
    return best > H * 0.014 && at > 0 ? [arr[at - 1], arr[at]] : null;
  };
  for (let s = 0; s < nSlices; s++) {
    const y0 = scanStartY + s * band;
    const gR = findGap(inBand(y0, y0 + band, (i) => X(i) > 0).map(X));
    const gL = findGap(inBand(y0, y0 + band, (i) => X(i) < 0).map((v) => -X(v)));
    if (gR && gL) {
      gapStart[s] = (gR[0] + gL[0]) / 2;
      gapEnd[s] = (gR[1] + gL[1]) / 2;
    }
  }
  const seedSlice = Math.floor((crotchY + H * 0.08 - scanStartY) / band);
  let armpitSlice = seedSlice;
  while (
    armpitSlice + 1 < nSlices &&
    !Number.isNaN(gapStart[armpitSlice + 1]) &&
    Math.abs(gapStart[armpitSlice + 1] - gapStart[armpitSlice]) < H * 0.06
  ) {
    armpitSlice++;
  }
  const armpitY = scanStartY + (armpitSlice + 0.5) * band;
  const torsoEdgeX = !Number.isNaN(gapStart[armpitSlice]) ? gapStart[armpitSlice] : H * 0.2;

  // ══ 2. 減面（近距模型嚴格保 UV 接縫，完全不呼叫 simplifySloppy；僅遠距 _far.glb 允許 sloppy） ══
  const trisBefore = prim.getIndices().getCount() / 3;
  await doc.transform(
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio: targetTris / trisBefore, error: maxError }),
  );
  if (allowSloppy && prim.getIndices().getCount() / 3 > targetTris * 1.4) {
    const indices = new Uint32Array(prim.getIndices().getArray());
    const positions = prim.getAttribute('POSITION').getArray();
    const [sloppy] = MeshoptSimplifier.simplifySloppy(indices, positions, 3, null, targetTris * 3, maxError);
    prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(sloppy).setBuffer(buffer));
    compactPrimitive(prim);
  }
  const trisAfter = prim.getIndices().getCount() / 3;

  // ══ 3. 材質：只留顏色貼圖（拿掉卡通著色用不到的 normal / metallicRoughness） ══
  const modelName = basename(out, '.glb');
  const mat = prim.getMaterial();
  mat
    .setNormalTexture(null)
    .setOcclusionTexture(null)
    .setMetallicRoughnessTexture(null)
    .setMetallicFactor(0)
    .setRoughnessFactor(1);
  const baseTex = mat.getBaseColorTexture();
  if (baseTex) {
    const img = baseTex.getImage();
    if (img && img[0] === 0xff && img[1] === 0xd8) baseTex.setMimeType('image/jpeg');
  }
  mat.setName(modelName);
  meshNode.setName(modelName);
  meshNode.getMesh().setName(modelName);
  meshNode.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);

  // ══ 4. 焊接頂點群組、平滑法線與網格拓撲鄰接表 ══
  const pos = prim.getAttribute('POSITION').getArray();
  const idx = prim.getIndices().getArray();
  const n = pos.length / 3;
  const groupOf = new Int32Array(n);
  const groupX = [];
  const groupY = [];
  const groupZ = [];
  {
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const k = `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`;
      let g = groups.get(k);
      if (g === undefined) {
        g = groups.size;
        groups.set(k, g);
        groupX.push(pos[i * 3]);
        groupY.push(pos[i * 3 + 1]);
        groupZ.push(pos[i * 3 + 2]);
      }
      groupOf[i] = g;
    }
  }
  const numGroups = groupX.length;

  // 跨 UV 接縫平均法線
  {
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
      normals[i * 3] = acc[g] / l;
      normals[i * 3 + 1] = acc[g + 1] / l;
      normals[i * 3 + 2] = acc[g + 2] / l;
    }
    prim.setAttribute('NORMAL', doc.createAccessor('NORMAL').setType('VEC3').setArray(normals).setBuffer(buffer));
  }

  // 建立焊接鄰接表
  const adj = Array.from({ length: numGroups }, () => new Set());
  for (let t = 0; t < idx.length; t += 3) {
    const ga = groupOf[idx[t]], gb = groupOf[idx[t + 1]], gc = groupOf[idx[t + 2]];
    if (ga !== gb) { adj[ga].add(gb); adj[gb].add(ga); }
    if (gb !== gc) { adj[gb].add(gc); adj[gc].add(gb); }
    if (gc !== ga) { adj[gc].add(ga); adj[ga].add(gc); }
  }

  // ══ 5. 拓撲連通元件分割（腋下以下 100% 精準區分軀幹雙腿 vs 左右手臂＋手掌） ══
  // 切面設在腋下略下方：軀幹與雙腿連成一個主元件（含腳底 yMin），左右手臂各成獨立連通元件（含整隻手掌與拇指）
  const cutY = armpitY - H * 0.015;
  /** 0 = 腋下以上、1 = 軀幹＋雙腿、2 = 左臂(+X)、3 = 右臂(-X) */
  const topoPart = new Uint8Array(numGroups);
  {
    const visited = new Uint8Array(numGroups);
    const comps = [];
    for (let g = 0; g < numGroups; g++) {
      if (groupY[g] >= cutY || visited[g]) continue;
      const q = [g];
      visited[g] = 1;
      let sumX = 0, minY = Infinity;
      for (let h = 0; h < q.length; h++) {
        const u = q[h];
        sumX += groupX[u];
        if (groupY[u] < minY) minY = groupY[u];
        for (const v of adj[u]) {
          if (groupY[v] < cutY && !visited[v]) {
            visited[v] = 1;
            q.push(v);
          }
        }
      }
      comps.push({ verts: q, meanX: sumX / q.length, minY });
    }
    // 觸及腳底（minY 最低且頂點最多）的是軀幹＋雙腿，其餘依 meanX 正負歸為左臂(+X)或右臂(-X)
    comps.sort((a, b) => b.verts.length - a.verts.length);
    const bodyComp = comps.find((c) => c.minY < yMin + H * 0.05) ?? comps[0];
    for (const c of comps) {
      const tag = c === bodyComp ? 1 : c.meanX >= 0 ? 2 : 3;
      for (const g of c.verts) topoPart[g] = tag;
    }
  }

  // 依拓撲分類精準量測手臂（手肘、手掌末端）與腿部（大腿、膝蓋、腳踝、腳尖）骨頭座標
  const armCenterAt = (y0, y1) => {
    const xs = [], zs = [];
    for (let g = 0; g < numGroups; g++) {
      if ((topoPart[g] === 2 || topoPart[g] === 3) && groupY[g] >= y0 && groupY[g] < y1) {
        xs.push(Math.abs(groupX[g]));
        zs.push(groupZ[g]);
      }
    }
    if (xs.length === 0) return [torsoEdgeX + H * 0.16, (y0 + y1) * 0.5, 0];
    return [mean(xs), (y0 + y1) * 0.5, mean(zs)];
  };

  let handMinY = Infinity;
  for (let g = 0; g < numGroups; g++) {
    if ((topoPart[g] === 2 || topoPart[g] === 3) && groupY[g] < handMinY) handMinY = groupY[g];
  }
  const handTip = armCenterAt(handMinY, handMinY + H * 0.06);
  handTip[1] = handMinY + H * 0.025;

  const legXs = [], legZs = [], ankleXs = [], ankleZs = [], footXs = [], footZs = [];
  const ankleY = yMin + H * 0.095;
  const kneeY = yMin + (crotchY - yMin) * 0.58;
  for (let g = 0; g < numGroups; g++) {
    if (topoPart[g] !== 1) continue;
    const y = groupY[g], ax = Math.abs(groupX[g]), z = groupZ[g];
    if (y >= yMin + H * 0.11 && y < crotchY - H * 0.03 && ax > H * 0.02) {
      legXs.push(ax); legZs.push(z);
    }
    if (y >= ankleY - band && y < ankleY + band && ax > H * 0.02) {
      ankleXs.push(ax); ankleZs.push(z);
    }
    if (y >= yMin && y < yMin + H * 0.055) {
      footXs.push(ax); footZs.push(z);
    }
  }
  const legX = mean(legXs);
  const legZ = mean(legZs);
  const ankleX = ankleXs.length ? mean(ankleXs) : legX;
  const ankleZ = ankleZs.length ? mean(ankleZs) : legZ;
  const footX = mean(footXs);
  const toeZ = Math.max(...footZs);

  const torsoZs = [];
  for (let g = 0; g < numGroups; g++) {
    if (topoPart[g] === 1 && groupY[g] >= crotchY && Math.abs(groupX[g]) < torsoEdgeX * 0.65) torsoZs.push(groupZ[g]);
  }
  const torsoZ = mean(torsoZs);

  const neckY = yMin + H * 0.76;
  const headHalfW = H * 0.145;
  const headZ = mean(inBand(neckY + H * 0.03, yMax - H * 0.02, (i) => Math.abs(X(i)) < headHalfW).map(Z));
  const shoulderZ = mean(inBand(armpitY + H * 0.06, armpitY + H * 0.22, (i) => Math.abs(X(i)) > torsoEdgeX).map(Z));

  const spineY = crotchY + (armpitY - crotchY) * 0.45;
  const shoulder = [torsoEdgeX + H * 0.055, armpitY + H * 0.11, shoulderZ];
  const elbowY = handTip[1] + (shoulder[1] - handTip[1]) * 0.52;
  const elbow = armCenterAt(elbowY - H * 0.03, elbowY + H * 0.03);

  // ══ 6. 人形 13 根骨頭（與 REQUIRED_BONES / ZombieModels / model-preview.html 完全相容） ══
  const B = {};
  const bone = (name, p, parent, tail) => (B[name] = { name, pos: p, parent, tail });
  bone('hips', [0, crotchY + H * 0.04, torsoZ], null, [0, spineY, torsoZ]);
  bone('spine', [0, spineY, torsoZ], 'hips', [0, neckY, (torsoZ + headZ) * 0.5]);
  bone('head', [0, neckY, (torsoZ + headZ) * 0.5], 'spine', [0, yMax, headZ]);
  for (const [side, sx] of [['L', 1], ['R', -1]]) {
    const m = (p) => [p[0] * sx, p[1], p[2]];
    bone(`upperArm_${side}`, m(shoulder), 'spine', m(elbow));
    bone(`lowerArm_${side}`, m(elbow), `upperArm_${side}`, m(handTip));
    bone(`thigh_${side}`, [legX * sx, crotchY + H * 0.025, legZ], 'hips', [legX * sx, kneeY, legZ]);
    bone(`shin_${side}`, [legX * sx, kneeY, legZ], `thigh_${side}`, [ankleX * sx, ankleY, ankleZ]);
    bone(`foot_${side}`, [ankleX * sx, ankleY, ankleZ], `shin_${side}`, [footX * sx, yMin + H * 0.02, toeZ]);
  }
  const names = Object.keys(B);
  const J = Object.fromEntries(names.map((nm, k) => [nm, k]));
  const numBones = names.length;

  // ══ 7. 蒙皮權重（由拓撲分類強制隔離手與腿 + 6 輪約束 Laplacian 平滑） ══
  const segDist2 = (p, a, b) => {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const L = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
    const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L));
    const d = [ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t];
    return d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
  };

  const softEps = (H * 0.028) ** 2;
  const rawW = new Float32Array(numGroups * numBones);
  // 區域隔離標記：0 = 腋下以上、1 = 腋下以下腹側（禁手臂）、2 = 懸空手臂（禁腿與頭）、3 = 腿部（禁手臂）
  const groupMask = new Uint8Array(numGroups);

  for (let g = 0; g < numGroups; g++) {
    const p = [groupX[g], groupY[g], groupZ[g]];
    const tp = topoPart[g];
    const side = tp === 2 ? 'L' : tp === 3 ? 'R' : p[0] >= 0 ? 'L' : 'R';
    const ax = Math.abs(p[0]);
    const base = g * numBones;

    if (tp === 2 || tp === 3) {
      // 拓撲上確定是懸空手臂與手掌（含大拇指）：100% 只吃手臂骨頭
      groupMask[g] = 2;
      const cand = [`upperArm_${side}`, `lowerArm_${side}`];
      if (p[1] > cutY - H * 0.025 && ax < torsoEdgeX + H * 0.07) cand.push('spine');
      let sum = 0;
      for (const nm of cand) {
        const w = 1 / (segDist2(p, B[nm].pos, B[nm].tail) + softEps) ** 1.7;
        rawW[base + J[nm]] = w;
        sum += w;
      }
      for (let b = 0; b < numBones; b++) rawW[base + b] /= sum || 1;
    } else if (tp === 1) {
      // 拓撲上確定是軀幹＋雙腿：絕不吃任何手臂權重
      if (p[1] < crotchY) {
        groupMask[g] = 3;
        const cand =
          p[1] < ankleY
            ? [`shin_${side}`, `foot_${side}`]
            : p[1] < kneeY
              ? [`thigh_${side}`, `shin_${side}`, `foot_${side}`]
              : [`thigh_${side}`, `shin_${side}`, 'hips'];
        let sum = 0;
        for (const nm of cand) {
          const w = 1 / (segDist2(p, B[nm].pos, B[nm].tail) + softEps) ** 1.7;
          rawW[base + J[nm]] = w;
          sum += w;
        }
        for (let b = 0; b < numBones; b++) rawW[base + b] /= sum || 1;
      } else {
        groupMask[g] = 1;
        const cand = ['hips', 'spine'];
        if (p[1] < crotchY + H * 0.06) cand.push(`thigh_${side}`);
        let sum = 0;
        for (const nm of cand) {
          const w = 1 / (segDist2(p, B[nm].pos, B[nm].tail) + softEps) ** 1.6;
          rawW[base + J[nm]] = w;
          sum += w;
        }
        for (let b = 0; b < numBones; b++) rawW[base + b] /= sum || 1;
      }
    } else {
      // 腋下以上：精準區分中軸頭部 vs 雙肩水泥塊 vs 胸背
      const inHead = p[1] >= neckY - H * 0.02 && ax < headHalfW && p[2] > -H * 0.18;
      const inShoulderCap = ax >= torsoEdgeX * 0.94 && !inHead;
      if (inHead) {
        const t = Math.max(0, Math.min(1, (p[1] - (neckY - H * 0.02)) / (H * 0.06)));
        const s = t * t * (3 - 2 * t);
        rawW[base + J.head] = s;
        rawW[base + J.spine] = 1 - s;
      } else if (inShoulderCap) {
        const shLo = torsoEdgeX * 0.88;
        const shHi = torsoEdgeX + H * 0.095;
        if (ax < shHi) {
          const t = Math.max(0, Math.min(1, (ax - shLo) / (shHi - shLo)));
          const s = t * t * (3 - 2 * t);
          rawW[base + J[`upperArm_${side}`]] = s;
          rawW[base + J.spine] = 1 - s;
        } else {
          const cand = [`upperArm_${side}`, `lowerArm_${side}`];
          let sum = 0;
          for (const nm of cand) {
            const w = 1 / (segDist2(p, B[nm].pos, B[nm].tail) + softEps) ** 1.7;
            rawW[base + J[nm]] = w;
            sum += w;
          }
          for (let b = 0; b < numBones; b++) rawW[base + b] /= sum || 1;
        }
      } else {
        const cand = ['spine'];
        if (p[1] > armpitY + H * 0.02 && ax > torsoEdgeX - H * 0.03) cand.push(`upperArm_${side}`);
        let sum = 0;
        for (const nm of cand) {
          const w = 1 / (segDist2(p, B[nm].pos, B[nm].tail) + softEps) ** 1.6;
          rawW[base + J[nm]] = w;
          sum += w;
        }
        for (let b = 0; b < numBones; b++) rawW[base + b] /= sum || 1;
      }
    }
  }

  const sideOfBone = names.map((nm) => (nm.endsWith('_L') ? 1 : nm.endsWith('_R') ? -1 : 0));
  const isArmBone = names.map((nm) => nm.startsWith('upperArm_') || nm.startsWith('lowerArm_'));
  const isLegBone = names.map((nm) => nm.startsWith('thigh_') || nm.startsWith('shin_') || nm.startsWith('foot_'));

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
      const mask = groupMask[g];
      const invN = 1 / nbrs.size;
      let sum = 0;
      for (let b = 0; b < numBones; b++) {
        const sb = sideOfBone[b];
        if ((sb === 1 && gx < -0.01) || (sb === -1 && gx > 0.01)) {
          nextW[base + b] = 0;
          continue;
        }
        if ((mask === 1 || mask === 3) && isArmBone[b]) {
          nextW[base + b] = 0;
          continue;
        }
        if (mask === 2 && (isLegBone[b] || b === J.head)) {
          nextW[base + b] = 0;
          continue;
        }
        if (b === J.head && Math.abs(gx) > headHalfW + H * 0.025) {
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

  // ══ 8. 骨架節點與蒙皮 ══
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
  const skin = doc.createSkin(`${modelName}_skin`)
    .setSkeleton(nodes.hips)
    .setInverseBindMatrices(doc.createAccessor('IBM').setType('MAT4').setArray(ibm).setBuffer(buffer));
  for (const nm of names) skin.addJoint(nodes[nm]);
  meshNode.setSkin(skin);

  await doc.transform(prune(), dedup());
  mkdirSync(dirname(out), { recursive: true });
  await io.write(out, doc);

  const r = (v) => +v.toFixed(3);
  const fileKB = Math.round(statSync(out).size / 1024);
  console.log(JSON.stringify({
    out,
    fileKB,
    triangles: `${trisBefore} → ${trisAfter}`,
    vertices: n,
    height: r(H),
    landmarks: {
      crotchY: r(crotchY),
      armpitY: r(armpitY),
      cutY: r(cutY),
      shoulder: shoulder.map(r),
      elbow: elbow.map(r),
      handTip: handTip.map(r),
      neckY: r(neckY),
      legX: r(legX),
      ankleX: r(ankleX),
      toeZ: r(toeZ),
    },
    verticesPerBone: primaryCount,
  }, null, 1));
}

const src = process.argv[2] ?? DEFAULT_SRC;
const out = process.argv[3] ?? DEFAULT_OUT;
await rigBehemoth(src, out, NEAR_TRIS, NEAR_ERROR, false);
