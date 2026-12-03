/**
 * 建立 5 種 3D 建築模型（高低錯落 + 退縮屋頂件不遮視野 + 7-11 / 全家便利商店），輸出標準 .glb。
 *
 *   node tools/build-buildings.mjs
 *
 * 座標約定：
 *   - 基準佔地：7.5 × 7.5（X ∈ [-3.75, +3.75], Z ∈ [-3.75, +3.75]），底部 y = 0
 *   - 臨路正門朝 +Z（實例化時依街道方向旋轉，8.5×7.5 地塊則在臨路軸向微調縮放 8.5/7.5）
 *   - 主體高度控制在 3.0m ~ 5.1m（安全不遮擋 55° 俯瞰視野），屋頂設施內縮 ≥ 1.4m
 *
 * UV 分區（512×512，glTF v=0 為圖頂）：
 *   - WALL       : [0.015, 0.015, 0.610, 0.610]（外牆瓷磚 / 水泥）
 *   - ROOF       : [0.640, 0.015, 0.985, 0.485]（水泥屋頂 / 鐵皮浪板）
 *   - WINDOW     : [0.640, 0.515, 0.985, 0.735]（2~3 樓窗戶與冷氣）
 *   - STOREFRONT : [0.015, 0.640, 0.485, 0.860]（1 樓鐵捲門 / 超商發光落地窗）
 *   - FASCIA     : [0.015, 0.890, 0.610, 0.985]（水平橫招牌 / 7-11 橘綠紅 / 全家 綠白藍）
 *   - ROOF_PROP  : [0.515, 0.640, 0.610, 0.860]（不鏽鋼水塔、冷氣室外機、女兒牆壓頂）
 *   - SIGN_VERT  : [0.640, 0.765, 0.985, 0.985]（大型立體招牌 / 屋頂雙面看板）
 */
import { Document, NodeIO } from '@gltf-transform/core';
import { mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const UV = {
  WALL: [0.015, 0.015, 0.610, 0.610],
  ROOF: [0.640, 0.015, 0.985, 0.485],
  WINDOW: [0.640, 0.515, 0.985, 0.735],
  STOREFRONT: [0.015, 0.640, 0.485, 0.860],
  FASCIA: [0.015, 0.890, 0.610, 0.985],
  ROOF_PROP: [0.515, 0.640, 0.610, 0.860],
  SIGN_VERT: [0.640, 0.765, 0.985, 0.985],
};

class MeshBuilder {
  positions = [];
  normals = [];
  uvs = [];
  indices = [];

  addQuad(p0, p1, p2, p3, region, u0 = 0, v0 = 0, u1 = 1, v1 = 1) {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;

    const [ru0, rv0, ru1, rv1] = region;
    const mu = (t) => ru0 + (ru1 - ru0) * t;
    const mv = (t) => rv0 + (rv1 - rv0) * t;

    const base = this.positions.length / 3;
    const pts = [p0, p1, p2, p3];
    const tcs = [
      [mu(u0), mv(v1)],
      [mu(u1), mv(v1)],
      [mu(u1), mv(v0)],
      [mu(u0), mv(v0)],
    ];
    for (let i = 0; i < 4; i++) {
      this.positions.push(pts[i][0], pts[i][1], pts[i][2]);
      this.normals.push(nx, ny, nz);
      this.uvs.push(tcs[i][0], tcs[i][1]);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  addHex(b, t, faces) {
    const f = typeof faces === 'object' && !Array.isArray(faces)
      ? faces
      : { top: faces, bottom: faces, front: faces, back: faces, right: faces, left: faces };
    if (f.top) this.addQuad(t[3], t[2], t[1], t[0], f.top);
    if (f.bottom) this.addQuad(b[0], b[1], b[2], b[3], f.bottom);
    // +Z front (臨路正面)
    if (f.front) this.addQuad(b[3], b[2], t[2], t[3], f.front);
    // -Z back
    if (f.back) this.addQuad(b[1], b[0], t[0], t[1], f.back);
    // +X right
    if (f.right) this.addQuad(b[2], b[1], t[1], t[2], f.right);
    // -X left
    if (f.left) this.addQuad(b[0], b[3], t[3], t[0], f.left);
  }

  addBox(cx, cy, cz, wx, hy, dz, faces) {
    const x0 = cx - wx / 2, x1 = cx + wx / 2;
    const y0 = cy - hy / 2, y1 = cy + hy / 2;
    const z0 = cz - dz / 2, z1 = cz + dz / 2;
    this.addHex(
      [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
      [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
      faces,
    );
  }

  /** 垂直圓柱（台灣屋頂不鏽鋼圓形水塔） */
  addCylinder(cx, y0, cz, r, h, region, segs = 12) {
    const y1 = y0 + h;
    const [ru0, rv0, ru1, rv1] = region;
    const sideBase = this.positions.length / 3;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const px = cx + ca * r, pz = cz + sa * r;
      const u = ru0 + (ru1 - ru0) * (i / segs);
      this.positions.push(px, y0, pz, px, y1, pz);
      this.normals.push(ca, 0, sa, ca, 0, sa);
      this.uvs.push(u, rv1, u, rv0);
    }
    for (let i = 0; i < segs; i++) {
      const a = sideBase + i * 2;
      // 外向 CCW 繞序：(v1 × v2) 朝 (+cos a, 0, +sin a) 往圓柱外側
      this.indices.push(a, a + 3, a + 2, a, a + 1, a + 3);
    }
    // 頂蓋
    const topCenter = this.positions.length / 3;
    const uMid = (ru0 + ru1) * 0.5, vMid = (rv0 + rv1) * 0.5;
    this.positions.push(cx, y1, cz);
    this.normals.push(0, 1, 0);
    this.uvs.push(uMid, vMid);
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      this.positions.push(cx + Math.cos(a) * r, y1, cz + Math.sin(a) * r);
      this.normals.push(0, 1, 0);
      this.uvs.push(uMid + Math.cos(a) * (ru1 - ru0) * 0.35, vMid + Math.sin(a) * (rv1 - rv0) * 0.35);
    }
    for (let i = 0; i < segs; i++) {
      this.indices.push(topCenter, topCenter + 2 + i, topCenter + 1 + i);
    }
  }

  /** 屋頂四周女兒牆（不影響碰撞箱，俯視立體感強） */
  addParapet(w, d, yBase, h = 0.34, thick = 0.32) {
    const hw = w / 2, hd = d / 2;
    const f = { top: UV.ROOF_PROP, front: UV.WALL, back: UV.WALL, left: UV.WALL, right: UV.WALL };
    this.addBox(0, yBase + h / 2, hd - thick / 2, w, h, thick, f);
    this.addBox(0, yBase + h / 2, -hd + thick / 2, w, h, thick, f);
    this.addBox(hw - thick / 2, yBase + h / 2, 0, thick, h, d - thick * 2, f);
    this.addBox(-hw + thick / 2, yBase + h / 2, 0, thick, h, d - thick * 2, f);
  }
}

const W = 7.46; // 略留 0.04m 建築縫，相鄰棟之間有自然陰影分隔
const D = 7.46;
const HW = W / 2;
const HD = D / 2;

/** 1. 矮樓（1F 鐵皮屋 / 矮店面，高 3.0m + 屋頂微斜脊 3.45m） */
function buildLow() {
  const m = new MeshBuilder();
  const h = 2.95;

  // 主體
  m.addBox(0, h / 2, 0, W, h, D, {
    top: UV.ROOF,
    front: UV.WALL,
    back: UV.WALL,
    left: UV.WALL,
    right: UV.WALL,
  });

  // 微斜鐵皮屋頂（雙坡屋脊）
  const ridge = 3.48;
  m.addHex(
    [[-HW - 0.06, h, -HD - 0.06], [HW + 0.06, h, -HD - 0.06], [HW + 0.06, h, 0], [-HW - 0.06, h, 0]],
    [[-HW - 0.06, h + 0.12, -HD - 0.06], [HW + 0.06, h + 0.12, -HD - 0.06], [HW + 0.06, ridge, 0], [-HW - 0.06, ridge, 0]],
    { top: UV.ROOF, back: UV.ROOF_PROP, left: UV.ROOF_PROP, right: UV.ROOF_PROP },
  );
  m.addHex(
    [[-HW - 0.06, h, 0], [HW + 0.06, h, 0], [HW + 0.06, h, HD + 0.06], [-HW - 0.06, h, HD + 0.06]],
    [[-HW - 0.06, ridge, 0], [HW + 0.06, ridge, 0], [HW + 0.06, h + 0.12, HD + 0.06], [-HW - 0.06, h + 0.12, HD + 0.06]],
    { top: UV.ROOF, front: UV.ROOF_PROP, left: UV.ROOF_PROP, right: UV.ROOF_PROP },
  );

  // 1 樓鐵捲門 / 店面立面（正面 +Z）
  m.addQuad([-3.0, 0.05, HD + 0.03], [3.0, 0.05, HD + 0.03], [3.0, 2.25, HD + 0.03], [-3.0, 2.25, HD + 0.03], UV.STOREFRONT);
  // 店面橫招牌與遮雨棚
  m.addBox(0, 2.58, HD + 0.18, 6.6, 0.56, 0.34, {
    top: UV.ROOF_PROP, bottom: UV.ROOF_PROP, front: UV.FASCIA, left: UV.ROOF_PROP, right: UV.ROOF_PROP,
  });

  // 退縮屋頂冷氣機與排風筒
  m.addBox(-1.6, 3.45, -1.2, 1.0, 0.55, 0.8, UV.ROOF_PROP);
  m.addBox(1.5, 3.42, 0.8, 0.85, 0.48, 0.75, UV.ROOF_PROP);
  return m;
}

/** 2. 中樓（2F 台灣老舊街屋 / 公寓，高 4.2m + 女兒牆 4.55m + 退縮水塔 5.2m） */
function buildMid() {
  const m = new MeshBuilder();
  const h = 4.2;

  m.addBox(0, h / 2, 0, W, h, D, {
    top: UV.ROOF,
    front: UV.WALL,
    back: UV.WALL,
    left: UV.WALL,
    right: UV.WALL,
  });
  m.addParapet(W, D, h, 0.36, 0.32);

  // 樓層分界腰線
  m.addBox(0, 2.45, 0, W + 0.12, 0.16, D + 0.12, UV.ROOF_PROP);

  // 1 樓店面（正面 +Z）與橫招牌
  m.addQuad([-3.1, 0.05, HD + 0.03], [3.1, 0.05, HD + 0.03], [3.1, 2.2, HD + 0.03], [-3.1, 2.2, HD + 0.03], UV.STOREFRONT);
  m.addBox(0, 2.52, HD + 0.22, 6.8, 0.52, 0.36, {
    top: UV.ROOF_PROP, bottom: UV.ROOF_PROP, front: UV.FASCIA, left: UV.ROOF_PROP, right: UV.ROOF_PROP,
  });

  // 2 樓窗戶（前、後、左、右四面都有，各角度都像建築）
  m.addQuad([-3.0, 2.85, HD + 0.03], [3.0, 2.85, HD + 0.03], [3.0, 3.92, HD + 0.03], [-3.0, 3.92, HD + 0.03], UV.WINDOW);
  m.addQuad([3.0, 2.85, -HD - 0.03], [-3.0, 2.85, -HD - 0.03], [-3.0, 3.92, -HD - 0.03], [3.0, 3.92, -HD - 0.03], UV.WINDOW);
  m.addQuad([HW + 0.03, 2.85, 2.6], [HW + 0.03, 2.85, -2.6], [HW + 0.03, 3.92, -2.6], [HW + 0.03, 3.92, 2.6], UV.WINDOW);
  m.addQuad([-HW - 0.03, 2.85, -2.6], [-HW - 0.03, 2.85, 2.6], [-HW - 0.03, 3.92, 2.6], [-HW - 0.03, 3.92, -2.6], UV.WINDOW);

  // 退縮屋頂設施（內縮 ≥ 1.6m，零遮擋馬路）
  // 樓梯間小屋 + 台灣招牌不鏽鋼圓形水塔 + 冷氣室外機（一般住宅不放顯眼大招牌）
  m.addBox(-1.3, h + 0.45, -1.1, 2.1, 0.9, 1.9, { top: UV.ROOF, front: UV.WALL, back: UV.WALL, left: UV.WALL, right: UV.WALL });
  m.addCylinder(1.45, h, -1.0, 0.62, 1.15, UV.ROOF_PROP, 10);
  m.addBox(1.2, h + 0.28, 1.2, 1.1, 0.56, 0.72, UV.ROOF_PROP);
  return m;
}

/** 3. 高樓（2.5F 商業大樓，主體 5.1m + 退縮頂樓機房與霓虹大看板 6.2m，不擋視野） */
function buildTall() {
  const m = new MeshBuilder();
  const h = 5.1;

  m.addBox(0, h / 2, 0, W, h, D, {
    top: UV.ROOF,
    front: UV.WALL,
    back: UV.WALL,
    left: UV.WALL,
    right: UV.WALL,
  });
  m.addParapet(W, D, h, 0.38, 0.34);

  // 雙層飾帶
  m.addBox(0, 2.35, 0, W + 0.14, 0.18, D + 0.14, UV.ROOF_PROP);
  m.addBox(0, 3.72, 0, W + 0.10, 0.14, D + 0.10, UV.ROOF_PROP);

  // 1 樓商場大門與發光橫招牌
  m.addQuad([-3.1, 0.05, HD + 0.03], [3.1, 0.05, HD + 0.03], [3.1, 2.15, HD + 0.03], [-3.1, 2.15, HD + 0.03], UV.STOREFRONT);
  m.addBox(0, 2.48, HD + 0.22, 6.8, 0.52, 0.34, {
    top: UV.ROOF_PROP, bottom: UV.ROOF_PROP, front: UV.FASCIA, left: UV.ROOF_PROP, right: UV.ROOF_PROP,
  });

  // 2 樓與 3 樓商辦窗帶（四面）
  for (const [y0, y1] of [[2.72, 3.55], [3.95, 4.82]]) {
    m.addQuad([-3.1, y0, HD + 0.03], [3.1, y0, HD + 0.03], [3.1, y1, HD + 0.03], [-3.1, y1, HD + 0.03], UV.WINDOW);
    m.addQuad([3.1, y0, -HD - 0.03], [-3.1, y0, -HD - 0.03], [-3.1, y1, -HD - 0.03], [3.1, y1, -HD - 0.03], UV.WINDOW);
    m.addQuad([HW + 0.03, y0, 2.8], [HW + 0.03, y0, -2.8], [HW + 0.03, y1, -2.8], [HW + 0.03, y1, 2.8], UV.WINDOW);
    m.addQuad([-HW - 0.03, y0, -2.8], [-HW - 0.03, y0, 2.8], [-HW - 0.03, y1, 2.8], [-HW - 0.03, y1, -2.8], UV.WINDOW);
  }

  // 退縮頂樓機房（內縮 1.8m，拉高天際線卻完全不增馬路遮擋）
  m.addBox(-0.6, h + 0.55, -0.6, 3.2, 1.1, 2.8, {
    top: UV.ROOF, front: UV.WALL, back: UV.WALL, left: UV.WALL, right: UV.WALL,
  });
  // 雙圓形水塔 + 排風機箱（一般建築不放文字看板，讓 7-11 與全家成為視覺焦點）
  m.addCylinder(1.75, h, -1.3, 0.52, 1.05, UV.ROOF_PROP, 10);
  m.addCylinder(1.75, h, 0.1, 0.52, 1.05, UV.ROOF_PROP, 10);
  m.addBox(-0.6, h + 1.38, -0.4, 1.6, 0.56, 1.2, UV.ROOF_PROP);
  return m;
}

/** 4 & 5. 台灣便利商店（7-11 / 全家 共用結構，各配專屬發光招牌與店面貼圖） */
function buildConvenienceStore(isFamilyMart = false) {
  const m = new MeshBuilder();
  const h = 3.45; // 1 樓挑高超商，視野清爽又醒目

  // 主體建築
  m.addBox(0, h / 2, 0, W, h, D, {
    top: UV.ROOF,
    front: UV.WALL,
    back: UV.WALL,
    left: UV.WALL,
    right: UV.WALL,
  });
  m.addParapet(W, D, h, 0.32, 0.28);

  // 三面環繞的經典超商發光橫條雨棚招牌（+Z 正面、+X、-X 皆有色條，轉角與不同朝向一眼就能認出！）
  const fY = 2.95;
  const fH = 0.72;
  // 正面 (+Z)
  m.addBox(0, fY, HD + 0.16, W + 0.36, fH, 0.32, {
    top: UV.ROOF_PROP, bottom: UV.ROOF_PROP, front: UV.FASCIA, left: UV.FASCIA, right: UV.FASCIA,
  });
  // 左右側包邊 (+X, -X)
  m.addBox(HW + 0.14, fY, 0, 0.28, fH, D + 0.04, {
    top: UV.ROOF_PROP, bottom: UV.ROOF_PROP, right: UV.FASCIA, back: UV.FASCIA,
  });
  m.addBox(-HW - 0.14, fY, 0, 0.28, fH, D + 0.04, {
    top: UV.ROOF_PROP, bottom: UV.ROOF_PROP, left: UV.FASCIA, back: UV.FASCIA,
  });
  // 背面頂緣也放一條較窄招牌條，讓建築在馬路南側（背對鏡頭）時依然辨識度極高
  m.addBox(0, fY, -HD - 0.12, W + 0.28, fH * 0.85, 0.24, {
    top: UV.ROOF_PROP, bottom: UV.ROOF_PROP, back: UV.FASCIA, left: UV.ROOF_PROP, right: UV.ROOF_PROP,
  });

  // 明亮透光超商落地玻璃窗（正面 +Z 與 側面轉角窗）
  m.addQuad([-3.25, 0.08, HD + 0.03], [3.25, 0.08, HD + 0.03], [3.25, 2.48, HD + 0.03], [-3.25, 2.48, HD + 0.03], UV.STOREFRONT);
  // 轉角側玻璃窗（7-11 偏右側、全家偏左側，兩家各有小變化）
  if (isFamilyMart) {
    m.addQuad([-HW - 0.03, 0.08, -2.6], [-HW - 0.03, 0.08, 3.0], [-HW - 0.03, 2.48, 3.0], [-HW - 0.03, 2.48, -2.6], UV.STOREFRONT);
  } else {
    m.addQuad([HW + 0.03, 0.08, 3.0], [HW + 0.03, 0.08, -2.6], [HW + 0.03, 2.48, -2.6], [HW + 0.03, 2.48, 3.0], UV.STOREFRONT);
  }

  // 退縮屋頂大型「7-ELEVEN / 全家 FamilyMart」雙面發光立體招牌塔（俯瞰必看得到！）
  // 立柱 + 招牌燈箱（正反雙面印商標，內縮在屋頂中央偏前，完全不擋路）
  const signX = isFamilyMart ? -0.4 : 0.4;
  m.addBox(signX - 1.1, h + 0.4, 0.4, 0.16, 0.8, 0.16, UV.ROOF_PROP);
  m.addBox(signX + 1.1, h + 0.4, 0.4, 0.16, 0.8, 0.16, UV.ROOF_PROP);
  m.addBox(signX, h + 1.15, 0.4, 3.2, 1.35, 0.28, {
    top: UV.ROOF_PROP,
    bottom: UV.ROOF_PROP,
    left: UV.ROOF_PROP,
    right: UV.ROOF_PROP,
    front: UV.SIGN_VERT,
    back: UV.SIGN_VERT,
  });

  // 屋頂大冷氣主機 + 抽風機（便利商店必備設備）
  m.addBox(-1.6, h + 0.38, -1.6, 1.6, 0.76, 1.1, UV.ROOF_PROP);
  m.addBox(1.6, h + 0.32, -1.6, 1.1, 0.64, 0.95, UV.ROOF_PROP);
  return m;
}

async function writeGlb(builder, name, outPath) {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const mat = doc.createMaterial(name).setBaseColorFactor([1, 1, 1, 1]).setMetallicFactor(0).setRoughnessFactor(1);

  const prim = doc
    .createPrimitive()
    .setMaterial(mat)
    .setAttribute('POSITION', doc.createAccessor('POS').setType('VEC3').setArray(new Float32Array(builder.positions)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor('NRM').setType('VEC3').setArray(new Float32Array(builder.normals)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor('UV0').setType('VEC2').setArray(new Float32Array(builder.uvs)).setBuffer(buffer))
    .setIndices(doc.createAccessor('IDX').setType('SCALAR').setArray(new Uint16Array(builder.indices)).setBuffer(buffer));

  const mesh = doc.createMesh(name).addPrimitive(prim);
  const node = doc.createNode(name).setMesh(mesh);
  doc.createScene('Scene').addChild(node);

  mkdirSync(dirname(outPath), { recursive: true });
  const io = new NodeIO();
  await io.write(outPath, doc);

  const kb = (statSync(outPath).size / 1024).toFixed(1);
  console.log(`${outPath}: ${builder.indices.length / 3} tris, ${builder.positions.length / 3} verts, ${kb} KB`);
}

await writeGlb(buildLow(), 'bldg_low', 'public/models/bldg_low.glb');
await writeGlb(buildMid(), 'bldg_mid', 'public/models/bldg_mid.glb');
await writeGlb(buildTall(), 'bldg_tall', 'public/models/bldg_tall.glb');
await writeGlb(buildConvenienceStore(false), 'bldg_711', 'public/models/bldg_711.glb');
await writeGlb(buildConvenienceStore(true), 'bldg_familymart', 'public/models/bldg_familymart.glb');
