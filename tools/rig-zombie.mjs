/**
 * 人形殭屍模型自動綁骨架（不需要 Blender）
 *
 *   node tools/rig-zombie.mjs <來源.glb> <輸出.glb> [目標三角形數]
 *   或一次批次處理三隻：
 *   node tools/rig-zombie.mjs --all
 *   四隻 Boss（推土巨屍、屍母、鐵棺、瘋狗；6000 三角形、只有近處版本）：
 *   node tools/rig-zombie.mjs --bosses [mother]   （之後再跑 node tools/shrink-glb-textures.mjs 把貼圖縮到 1024）
 *
 * 步驟：
 *   1. 在原始高面數模型上量出跨下、腋下、肩線、手尖、膝蓋、腳踝與腳尖位置
 *   2. 減面（4 萬 → 預設約 3,000 三角形），讓場上 300 隻殭屍也能穩 60 FPS
 *   3. 移除卡通渲染用不到的金屬度 / 粗糙度貼圖，修正 JPEG MIME
 *   4. 計算跨 UV 接縫的面積加權平滑法線（反轉外殼描邊才不會裂線）
 *   5. 擺放 13 根人形骨頭（與 PlayerModel / model-preview.html 同名），計算平滑蒙皮權重
 */
import { NodeIO } from '@gltf-transform/core';
import { weld, simplify, prune, dedup, compactPrimitive } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { mkdirSync, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';

// 近處版本（有描邊）與遠處版本（無描邊、更少面）；遊戲依殭屍和奶蛙的距離切換
const DEFAULT_TARGET_TRIS = 1500;
const FAR_TARGET_TRIS = 500;
const NEAR_ERROR = 0.012; // 減面允許的形狀誤差（相對模型大小）
const FAR_ERROR = 0.05; // 遠處只看得到輪廓，可以簡化得更多

const BATCH = [
  ['3d_models/zombie_1_normal.glb', 'public/models/zombie_1.glb'],
  ['3d_models/zombie_2_normal_hoodie.glb', 'public/models/zombie_2.glb'],
  ['3d_models/zombie_3_normal_jacket.glb', 'public/models/zombie_3.glb'],
];

const BOSS_BATCH = ['dozer', 'mother', 'iron', 'dog'].map((n) => [`3d_models/boss_${n}.glb`, `public/models/boss_${n}.glb`, { skirt: n === 'mother' }]);
const BOSS_TRIS = 6000;

const mean = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);

/**
 * opts.skirt：長裙／長大衣。AI 模型的裙子是實心的，偵測到的「跨下」其實是裙襬，
 * 裙子若整片綁 hips、裙襬下緣又整片綁大腿，走路和蹲下時裙子會被扯成一大片。
 * 開啟後：裙子區（跨下上方一段到裙襬）從 hips 漸進混入左右大腿，
 * 跨下以下但離腿骨很遠的頂點（垂下的裙襬碎片）也當成裙子，不再整片跟著腿轉。
 */
async function rigZombie(src, out, targetTris = DEFAULT_TARGET_TRIS, maxError = NEAR_ERROR, opts = {}) {
  await MeshoptSimplifier.ready;
  const io = new NodeIO();
  const doc = await io.read(src);
  const root = doc.getRoot();
  const buffer = root.listBuffers()[0];
  const meshNode = root.listNodes().find((nd) => nd.getMesh());
  const prim = meshNode.getMesh().listPrimitives()[0];

  // ══ 1. 在原始模型上量人形身體各部位 ══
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
    const outArr = [];
    for (let i = 0; i < mn; i++) if (Y(i) >= y0 && Y(i) < y1 && pred(i)) outArr.push(i);
    return outArr;
  };

  // 跨下：從腳往上掃，中線（|x| < 1.5%H）第一次出現表面的高度
  let crotchY = yMin + H * 0.4;
  for (let y = yMin + H * 0.1; y < yMin + H * 0.65; y += band / 2) {
    if (inBand(y, y + band, (i) => Math.abs(X(i)) < H * 0.015).length > 3) {
      crotchY = y;
      break;
    }
  }

  // 腿與腳：跨下以下，取左右對稱平均
  const legVertsR = inBand(yMin + H * 0.12, crotchY - H * 0.04, (i) => X(i) > 0);
  const legVertsL = inBand(yMin + H * 0.12, crotchY - H * 0.04, (i) => X(i) < 0);
  const legX = (mean(legVertsR.map(X)) + mean(legVertsL.map((i) => -X(i)))) / 2;
  const legZ = mean([...legVertsR, ...legVertsL].map(Z));
  // 腿的粗細（腿部頂點到腿中心軸的平均距離）：用來分辨「腿」與「垂到腿旁邊的裙襬」
  const legR = mean([
    ...legVertsR.map((i) => Math.hypot(X(i) - legX, Z(i) - legZ)),
    ...legVertsL.map((i) => Math.hypot(X(i) + legX, Z(i) - legZ)),
  ]);

  const ankleVerts = inBand(yMin + H * 0.06, yMin + H * 0.12);
  const ankleZ = mean(ankleVerts.map(Z));

  const footVertsR = inBand(yMin, yMin + H * 0.05, (i) => X(i) > 0);
  const footVertsL = inBand(yMin, yMin + H * 0.05, (i) => X(i) < 0);
  const footX = (mean(footVertsR.map(X)) + mean(footVertsL.map((i) => -X(i)))) / 2;
  const toeZ = Math.max(...[...footVertsR, ...footVertsL].map(Z));

  // 手臂空隙偵測（跨下以上每一層）
  const nSlices = Math.ceil((yMax - crotchY) / band);
  const gapStart = new Float32Array(nSlices).fill(NaN);
  const gapEnd = new Float32Array(nSlices).fill(NaN);
  const findGap = (arr) => {
    arr.sort((a, b) => a - b);
    let best = 0, at = -1;
    for (let k = 1; k < arr.length; k++) {
      const g = arr[k] - arr[k - 1];
      if (g > best && arr[k] > H * 0.1) { best = g; at = k; }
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

  // 手尖：跨下以上 |x| 最大的頂點（左右取平均）
  let tipR = -1, tipL = -1;
  for (let i = 0; i < mn; i++) {
    if (Y(i) <= crotchY) continue;
    if (tipR < 0 || X(i) > X(tipR)) tipR = i;
    if (tipL < 0 || X(i) < X(tipL)) tipL = i;
  }
  const handTip = [
    (X(tipR) - X(tipL)) / 2,
    (Y(tipR) + Y(tipL)) / 2,
    (Z(tipR) + Z(tipL)) / 2,
  ];

  // 從手尖那層往上走到腋下、往下走到手掌下緣
  const tipSlice = Math.floor((handTip[1] - crotchY) / band);
  if (Number.isNaN(gapStart[tipSlice])) {
    throw new Error(`${src}: 手尖高度找不到手臂與身體的空隙`);
  }
  const continues = (a, b) =>
    !Number.isNaN(gapStart[b]) &&
    Math.abs(gapStart[b] - gapStart[a]) < H * 0.055 &&
    Math.abs(gapEnd[b] - gapEnd[a]) < H * 0.065;

  let armpitSlice = tipSlice;
  while (armpitSlice + 1 < nSlices && continues(armpitSlice, armpitSlice + 1)) armpitSlice++;
  let handBottomSlice = tipSlice;
  while (handBottomSlice - 1 >= 0 && continues(handBottomSlice, handBottomSlice - 1)) handBottomSlice--;
  for (let s = 0; s < nSlices; s++) {
    if (s < handBottomSlice || s > armpitSlice) gapStart[s] = gapEnd[s] = NaN;
  }

  const armpitY = crotchY + (armpitSlice + 0.5) * band;
  const torsoEdgeX = gapStart[armpitSlice];
  let torsoMaxX = 0;
  for (let s = handBottomSlice; s <= armpitSlice; s++) {
    if (!Number.isNaN(gapStart[s])) torsoMaxX = Math.max(torsoMaxX, gapStart[s]);
  }
  const isArm = (x, y) => {
    const ax = Math.abs(x);
    if (y > crotchY && y < armpitY && ax > torsoMaxX + H * 0.015) return true;
    const s = Math.floor((y - crotchY) / band);
    return s >= 0 && s < nSlices && !Number.isNaN(gapEnd[s]) && ax >= gapEnd[s];
  };

  const armVerts = [];
  for (let i = 0; i < mn; i++) if (isArm(X(i), Y(i))) armVerts.push(i);
  const armZ = mean(armVerts.map(Z));
  const torsoZ = mean(inBand(crotchY, armpitY, (i) => Math.abs(X(i)) < torsoEdgeX * 0.6).map(Z));

  // ══ 2. 減面 ══
  const trisBefore = prim.getIndices().getCount() / 3;
  await doc.transform(
    weld(),
    simplify({ simplifier: MeshoptSimplifier, ratio: targetTris / trisBefore, error: maxError }),
  );
  // 一般減面不會跨貼圖接縫合併頂點；AI 產生的模型接縫很多，常常卡在目標以上。
  // 還超過目標太多時（遠處版本），改用「不管接縫」的粗略減面，接縫處顏色可能略為拉扯，但遠處看不出來。
  // 只用在遠處版本：近處看得清楚，接縫拉扯會露餡
  if (maxError >= FAR_ERROR && prim.getIndices().getCount() / 3 > targetTris * 1.3) {
    const indices = new Uint32Array(prim.getIndices().getArray());
    const positions = prim.getAttribute('POSITION').getArray();
    const [sloppy] = MeshoptSimplifier.simplifySloppy(indices, positions, 3, null, targetTris * 3, maxError);
    prim.setIndices(doc.createAccessor().setType('SCALAR').setArray(sloppy).setBuffer(buffer));
    compactPrimitive(prim); // 移除不再使用的頂點
  }
  const trisAfter = prim.getIndices().getCount() / 3;

  // ══ 3. 材質：只留顏色貼圖 ══
  const modelName = basename(out, '.glb');
  const mat = prim.getMaterial();
  mat.setMetallicRoughnessTexture(null).setMetallicFactor(0).setRoughnessFactor(1);
  const baseTex = mat.getBaseColorTexture();
  if (baseTex) {
    const img = baseTex.getImage();
    if (img && img[0] === 0xff && img[1] === 0xd8) baseTex.setMimeType('image/jpeg');
  }
  mat.setName(modelName);
  meshNode.setName(modelName);
  meshNode.getMesh().setName(modelName);

  // ══ 4. 平滑法線（跨 UV 接縫平均，反轉外殼描邊才不裂開） ══
  const pos = prim.getAttribute('POSITION').getArray();
  const idx = prim.getIndices().getArray();
  const n = pos.length / 3;
  {
    const groupOf = new Int32Array(n);
    const groups = new Map();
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
      normals[i * 3] = acc[g] / l;
      normals[i * 3 + 1] = acc[g + 1] / l;
      normals[i * 3 + 2] = acc[g + 2] / l;
    }
    prim.setAttribute('NORMAL', doc.createAccessor('NORMAL').setType('VEC3').setArray(normals).setBuffer(buffer));
  }

  // ══ 5. 人形 13 根骨頭（全部在模型空間、綁定姿勢無旋轉） ══
  // 人形殭屍肩膀在腋下上方約 6.5% 身高處；脖子在約 82% 身高處；腰部在跨下到腋下的中段
  const neckY = yMin + H * 0.82;
  const spineY = crotchY + (armpitY - crotchY) * 0.45;
  const shoulder = [torsoEdgeX - H * 0.015, Math.min(neckY - H * 0.05, armpitY + H * 0.065), armZ];
  const wrist = shoulder.map((v, k) => v + (handTip[k] - v) * 0.82);
  const elbow = shoulder.map((v, k) => v + (wrist[k] - v) * 0.52);
  const kneeY = yMin + (crotchY - yMin) * 0.52;
  const ankleY = yMin + H * 0.06;

  const B = {};
  const bone = (name, p, parent, tail) => (B[name] = { name, pos: p, parent, tail });
  bone('hips', [0, crotchY + H * 0.04, torsoZ], null, [0, spineY, torsoZ]);
  bone('spine', [0, spineY, torsoZ], 'hips', [0, neckY, torsoZ]);
  bone('head', [0, neckY, torsoZ], 'spine', [0, yMax, torsoZ]);
  for (const [side, sx] of [['L', 1], ['R', -1]]) {
    const m = (p) => [p[0] * sx, p[1], p[2]];
    bone(`upperArm_${side}`, m(shoulder), 'spine', m(elbow));
    bone(`lowerArm_${side}`, m(elbow), `upperArm_${side}`, m(handTip));
    bone(`thigh_${side}`, [legX * sx, crotchY + H * 0.03, legZ], 'hips', [legX * sx, kneeY, legZ]);
    bone(`shin_${side}`, [legX * sx, kneeY, legZ], `thigh_${side}`, [footX * sx, ankleY, ankleZ]);
    bone(`foot_${side}`, [footX * sx, ankleY, ankleZ], `shin_${side}`, [footX * sx, yMin + H * 0.02, toeZ]);
  }
  const names = Object.keys(B);
  const J = Object.fromEntries(names.map((nm, k) => [nm, k]));

  // ══ 6. 蒙皮權重 ══
  const segDist2 = (p, a, b) => {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
    const L = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
    const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L));
    const d = [ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t];
    return d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
  };

  // 手掌最低點：手臂往下的空隙偵測會沿著外張的裙襬一路往下，誤把裙子兩側當成手臂（走路時裙子會跟著手臂抬起）
  let handLowY = Infinity;
  for (let i = 0; i < n; i++) {
    if (Math.abs(pos[i * 3]) > handTip[0] * 0.8 && pos[i * 3 + 1] > crotchY) handLowY = Math.min(handLowY, pos[i * 3 + 1]);
  }
  // 裙子區：跨下上方 15% 身高開始混入大腿，到裙襬（跨下）下方 8% 身高時大腿佔 SKIRT_SHARE
  const skirtTop = crotchY + H * 0.15;
  const skirtBottom = crotchY - H * 0.08;
  const skirtSplit = legX * 0.6; // 中線附近左右大腿各半，往兩側漸變
  const SKIRT_SHARE = 0.6;

  const joints = new Uint16Array(n * 4);
  const weights = new Float32Array(n * 4);
  const primaryCount = Object.fromEntries(names.map((nm) => [nm, 0]));

  for (let i = 0; i < n; i++) {
    const p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const side = p[0] >= 0 ? 'L' : 'R';
    const ax = Math.abs(p[0]);
    let ws;

    const torsoWeights = () => {
      const cand = ['hips', 'spine'];
      if (p[1] < crotchY + H * 0.05) cand.push(`thigh_${side}`);
      if (p[1] > armpitY - H * 0.015 && ax > torsoEdgeX - H * 0.055) cand.push(`upperArm_${side}`);
      return cand.map((nm) => [J[nm], 1 / (segDist2(p, B[nm].pos, B[nm].tail) + 1e-4) ** 2]);
    };
    // 裙子：軀幹權重（不混大腿）＋往下漸進分給左右大腿，最多 skirtShare
    const skirtWeights = () => {
      // spine 的支點在裙子上方，彎腰時綁到 spine 的裙子會往後甩，所以越往下越只跟 hips
      const t0 = Math.max(0, Math.min(1, (skirtTop - p[1]) / (skirtTop - skirtBottom)));
      const raw = ['hips', 'spine'].map((nm) => [J[nm], 1 / (segDist2(p, B[nm].pos, B[nm].tail) + 1e-4) ** 2]);
      const rs = raw.reduce((a, w) => a + w[1], 0);
      const toHips = Math.min(1, t0 * 3);
      const base = [
        [J.hips, (raw[0][1] / rs) * (1 - toHips) + toHips],
        [J.spine, (raw[1][1] / rs) * (1 - toHips)],
      ];
      const bs = 1;
      const share = SKIRT_SHARE * t0 * t0 * (3 - 2 * t0);
      const k = Math.max(0, Math.min(1, (p[0] + skirtSplit) / (2 * skirtSplit)));
      const sL = k * k * (3 - 2 * k);
      return [
        ...base.map(([j, w]) => [j, (w / bs) * (1 - share)]),
        [J.thigh_L, share * sL],
        [J.thigh_R, share * (1 - sL)],
      ].filter((w) => w[1] > 1e-4);
    };
    const nearLeg = () => {
      // 到同側腿骨（大腿＋小腿）的距離：比腿粗很多的是裙襬
      const d = Math.min(segDist2(p, B[`thigh_${side}`].pos, B[`thigh_${side}`].tail), segDist2(p, B[`shin_${side}`].pos, B[`shin_${side}`].tail));
      return Math.sqrt(d) < legR * 1.7;
    };

    if (opts.skirt && p[1] < skirtTop && p[1] > skirtBottom - H * 0.2 && (p[1] < handLowY - H * 0.02 || !isArm(p[0], p[1])) && (p[1] >= crotchY || !nearLeg())) {
      ws = skirtWeights();
    } else if (p[1] < crotchY) {
      // 腿部：靠近跨下處平滑混入 hips
      const cand = [`thigh_${side}`, `shin_${side}`, `foot_${side}`];
      if (p[1] > crotchY - H * 0.05) cand.push('hips');
      ws = cand.map((nm) => [J[nm], 1 / (segDist2(p, B[nm].pos, B[nm].tail) + 1e-4) ** 2]);
    } else if (p[1] >= neckY - H * 0.02 && ax < torsoEdgeX * 0.95) {
      // 頭與頸部：脖子附近平滑從 spine 過渡到 head（避免帽T長髮拉扯）
      const t = Math.max(0, Math.min(1, (p[1] - (neckY - H * 0.02)) / (H * 0.05)));
      const s = t * t * (3 - 2 * t);
      ws = s >= 0.999 ? [[J.head, 1]] : [[J.head, s], [J.spine, 1 - s]];
    } else {
      const shoulderCap = p[1] >= armpitY - band && p[1] < neckY && ax > torsoEdgeX * 0.9;
      if (isArm(p[0], p[1]) || shoulderCap) {
        // 手臂：包含肩關節漸變區
        const shLo = torsoEdgeX - H * 0.055;
        const shHi = torsoEdgeX + H * 0.045;
        if (p[1] >= armpitY - band && p[1] < neckY && ax > shLo && ax < shHi) {
          let t = (ax - shLo) / (shHi - shLo);
          t = t * t * (3 - 2 * t);
          ws = [[J[`upperArm_${side}`], t], [J.spine, 1 - t]];
        } else {
          const cand = [`upperArm_${side}`, `lowerArm_${side}`];
          if (ax < torsoEdgeX + H * 0.04 && p[1] >= armpitY - band) cand.push('spine');
          ws = cand.map((nm) => [J[nm], 1 / (segDist2(p, B[nm].pos, B[nm].tail) + 1e-4) ** 2]);
        }
      } else {
        // 軀幹：hips / spine，跨下附近混入 thigh，肩膀邊緣混入 upperArm
        ws = torsoWeights();
      }
    }

    ws.sort((a, b) => b[1] - a[1]);
    const top = ws.slice(0, 4);
    const sum = top.reduce((a, w) => a + w[1], 0);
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
      yMin: r(yMin),
      crotchY: r(crotchY),
      spineY: r(spineY),
      armpitY: r(armpitY),
      shoulderY: r(shoulder[1]),
      neckY: r(neckY),
      torsoEdgeX: r(torsoEdgeX),
      handTip: handTip.map(r).join(', '),
      legX: r(legX),
      toeZ: r(toeZ),
    },
    verticesPerBone: primaryCount,
  }, null, 1));
}

if (process.argv[2] === '--bosses') {
  const only = process.argv[3]; // 只重做某一隻：node tools/rig-zombie.mjs --bosses mother
  for (const [src, out, opts] of BOSS_BATCH) {
    if (only && !src.includes(`boss_${only}.`)) continue;
    await rigZombie(src, out, BOSS_TRIS, NEAR_ERROR, opts);
  }
} else if (process.argv[2] === '--all' || !process.argv[2]) {
  for (const [src, out] of BATCH) {
    // 同一份原始模型輸出兩個版本：骨頭位置在原始模型上量，所以兩個版本的骨架完全相同
    await rigZombie(src, out, Number(process.argv[3]) || DEFAULT_TARGET_TRIS, NEAR_ERROR);
    await rigZombie(src, out.replace(/\.glb$/, '_far.glb'), FAR_TARGET_TRIS, FAR_ERROR);
  }
} else {
  await rigZombie(process.argv[2], process.argv[3] ?? 'public/models/zombie.glb', Number(process.argv[4]) || DEFAULT_TARGET_TRIS);
}
