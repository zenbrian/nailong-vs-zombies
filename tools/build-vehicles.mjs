/**
 * 建立 3D 廢棄車輛模型（一般小型車 & 貨車），輸出為標準 .glb（含精準 UV 分區）。
 *
 *   node tools/build-vehicles.mjs
 *
 * 輸出：
 *   - public/models/vehicle_sedan.glb（約 4.1 × 1.96 × 1.52，車頭朝 +X，腳底 y=0）
 *   - public/models/vehicle_truck.glb（約 5.5 × 2.24 × 2.48，車頭朝 +X，腳底 y=0）
 *
 * UV 分區約定（512×512 貼圖，glTF v=0 為圖頂）：
 *   - BODY       : [0.015, 0.015] .. [0.672, 0.672]（車身主烤漆 / 貨車貨櫃波浪板）
 *   - CAB        : [0.703, 0.015] .. [0.985, 0.360]（貨車車頭烤漆 / 小型車輔助車身）
 *   - GLASS      : [0.703, 0.390] .. [0.985, 0.672]（裂痕髒污擋風玻璃與車窗）
 *   - BUMPER     : [0.015, 0.703] .. [0.235, 0.985]（深色金屬保險桿、底盤、後照鏡）
 *   - TIRE_TREAD : [0.265, 0.703] .. [0.422, 0.985]（輪胎胎面）
 *   - WHEEL_SIDE : [0.445, 0.695] .. [0.618, 0.868]（輪框與胎壁）
 *   - GRILLE     : [0.450, 0.890] .. [0.612, 0.985]（水箱護罩）
 *   - HEADLIGHT  : [0.640, 0.703] .. [0.798, 0.830]（頭燈）
 *   - TAILLIGHT  : [0.828, 0.703] .. [0.985, 0.830]（尾燈）
 *   - CARGO_DOOR : [0.640, 0.858] .. [0.985, 0.985]（貨車尾門與警示條紋）
 */
import { Document, NodeIO } from '@gltf-transform/core';
import { mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const UV = {
  BODY: [0.015, 0.015, 0.672, 0.672],
  CAB: [0.703, 0.015, 0.985, 0.360],
  GLASS: [0.703, 0.390, 0.985, 0.672],
  BUMPER: [0.015, 0.703, 0.235, 0.985],
  TIRE_TREAD: [0.265, 0.703, 0.422, 0.985],
  WHEEL_SIDE: [0.445, 0.695, 0.618, 0.868],
  GRILLE: [0.450, 0.890, 0.612, 0.985],
  HEADLIGHT: [0.640, 0.703, 0.798, 0.830],
  TAILLIGHT: [0.828, 0.703, 0.985, 0.830],
  CARGO_DOOR: [0.640, 0.858, 0.985, 0.985],
};

class MeshBuilder {
  positions = [];
  normals = [];
  uvs = [];
  indices = [];

  /** 加入一個平面四邊形（逆時針 CCW 頂點 p0, p1, p2, p3，自動算面法線） */
  addQuad(p0, p1, p2, p3, region, u0 = 0, v0 = 0, u1 = 1, v1 = 1) {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;

    const [ru0, rv0, ru1, rv1] = region;
    const mapU = (t) => ru0 + (ru1 - ru0) * t;
    const mapV = (t) => rv0 + (rv1 - rv0) * t;

    const base = this.positions.length / 3;
    const pts = [p0, p1, p2, p3];
    const tcs = [
      [mapU(u0), mapV(v1)],
      [mapU(u1), mapV(v1)],
      [mapU(u1), mapV(v0)],
      [mapU(u0), mapV(v0)],
    ];
    for (let i = 0; i < 4; i++) {
      this.positions.push(pts[i][0], pts[i][1], pts[i][2]);
      this.normals.push(nx, ny, nz);
      this.uvs.push(tcs[i][0], tcs[i][1]);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /**
   * 8 頂點通用六面體（可做斜擋風玻璃、斜引擎蓋、梯形車廂）。
   * bottom: [b0(-x,-z), b1(+x,-z), b2(+x,+z), b3(-x,+z)]
   * top:    [t0(-x,-z), t1(+x,-z), t2(+x,+z), t3(-x,+z)]
   * faces 可指定各面貼圖分區：{ top, bottom, front(+x), back(-x), right(+z), left(-z) }
   */
  addHex(b, t, faces) {
    const f = typeof faces === 'object' && !Array.isArray(faces)
      ? faces
      : { top: faces, bottom: faces, front: faces, back: faces, right: faces, left: faces };

    // +Y top (CCW looking from +Y: t3(-x,+z) -> t2(+x,+z) -> t1(+x,-z) -> t0(-x,-z))
    if (f.top) this.addQuad(t[3], t[2], t[1], t[0], f.top);
    // -Y bottom (CCW looking from -Y: b0(-x,-z) -> b1(+x,-z) -> b2(+x,+z) -> b3(-x,+z))
    if (f.bottom) this.addQuad(b[0], b[1], b[2], b[3], f.bottom);
    // +X front (CCW looking from +X: b2(+x,+z) -> b1(+x,-z) -> t1(+x,-z) -> t2(+x,+z))
    if (f.front) this.addQuad(b[2], b[1], t[1], t[2], f.front);
    // -X back (CCW looking from -X: b0(-x,-z) -> b3(-x,+z) -> t3(-x,+z) -> t0(-x,-z))
    if (f.back) this.addQuad(b[0], b[3], t[3], t[0], f.back);
    // +Z right side (CCW looking from +Z: b3(-x,+z) -> b2(+x,+z) -> t2(+x,+z) -> t3(-x,+z))
    if (f.right) this.addQuad(b[3], b[2], t[2], t[3], f.right);
    // -Z left side (CCW looking from -Z: b1(+x,-z) -> b0(-x,-z) -> t0(-x,-z) -> t1(+x,-z))
    if (f.left) this.addQuad(b[1], b[0], t[0], t[1], f.left);
  }

  /** 軸對齊長方體（中心 cx, cy, cz，全尺寸 wx, hy, dz） */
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

  /**
   * Z 軸方向的 3D 輪胎圓柱體（含胎面與雙側輪框圓盤）。
   * 圓心 (cx, cy, cz)，半徑 r，輪寬 width。
   */
  addWheel(cx, cy, cz, r, width, segs = 14) {
    const z0 = cz - width / 2;
    const z1 = cz + width / 2;
    const [tu0, tv0, tu1, tv1] = UV.TIRE_TREAD;
    const [wu0, wv0, wu1, wv1] = UV.WHEEL_SIDE;
    const wcu = (wu0 + wu1) * 0.5;
    const wcv = (wv0 + wv1) * 0.5;
    const wru = (wu1 - wu0) * 0.49;
    const wrv = (wv1 - wv0) * 0.49;

    // 胎面（平滑徑向法線）
    const treadBase = this.positions.length / 3;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const px = cx + ca * r;
      const py = cy + sa * r;
      const v = tv0 + (tv1 - tv0) * ((i / segs) % 1);
      // z0 與 z1 兩圈
      this.positions.push(px, py, z0, px, py, z1);
      this.normals.push(ca, sa, 0, ca, sa, 0);
      this.uvs.push(tu0, v, tu1, v);
    }
    for (let i = 0; i < segs; i++) {
      const a = treadBase + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      this.indices.push(a, c, d, a, d, b);
    }

    // 外側 (+Z) 與內側 (-Z) 輪框圓盤
    for (const side of [1, -1]) {
      const z = side > 0 ? z1 : z0;
      const centerIdx = this.positions.length / 3;
      this.positions.push(cx, cy, z);
      this.normals.push(0, 0, side);
      this.uvs.push(wcu, wcv);

      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        this.positions.push(cx + ca * r, cy + sa * r, z);
        this.normals.push(0, 0, side);
        this.uvs.push(wcu + ca * wru, wcv - sa * wrv);
      }
      for (let i = 0; i < segs; i++) {
        if (side > 0) {
          this.indices.push(centerIdx, centerIdx + 1 + i, centerIdx + 2 + i);
        } else {
          this.indices.push(centerIdx, centerIdx + 2 + i, centerIdx + 1 + i);
        }
      }
    }
  }
}

/**
 * 1. 一般小型車（Sedan）
 * 尺寸：長 4.10 (-2.05..+2.05)、寬 1.96 (-0.98..+0.98)、高 1.50 (0..1.50)
 */
function buildSedan() {
  const m = new MeshBuilder();

  // 底盤暗色下護板（讓車底不透空）
  m.addBox(0, 0.28, 0, 3.6, 0.14, 1.62, UV.BUMPER);

  // 下車身主體（分前引擎蓋斜段、中門段、後行李箱段，塑造真實房車線條）
  // 1) 前引擎蓋段 (x: +0.62 .. +1.96)，車頭微微下斜
  m.addHex(
    [[0.62, 0.30, -0.94], [1.96, 0.32, -0.90], [1.96, 0.32, 0.90], [0.62, 0.30, 0.94]],
    [[0.62, 0.88, -0.89], [1.96, 0.76, -0.84], [1.96, 0.76, 0.84], [0.62, 0.88, 0.89]],
    { top: UV.BODY, front: UV.BODY, right: UV.BODY, left: UV.BODY, bottom: UV.BUMPER },
  );
  // 引擎蓋中央微隆造型
  m.addHex(
    [[0.70, 0.87, -0.58], [1.86, 0.77, -0.52], [1.86, 0.77, 0.52], [0.70, 0.87, 0.58]],
    [[0.74, 0.91, -0.50], [1.80, 0.81, -0.45], [1.80, 0.81, 0.45], [0.74, 0.91, 0.50]],
    { top: UV.BODY, front: UV.BODY, right: UV.BODY, left: UV.BODY },
  );

  // 2) 中段車門區 (x: -1.18 .. +0.62)
  m.addHex(
    [[-1.18, 0.30, -0.95], [0.62, 0.30, -0.95], [0.62, 0.30, 0.95], [-1.18, 0.30, 0.95]],
    [[-1.18, 0.88, -0.90], [0.62, 0.88, -0.90], [0.62, 0.88, 0.90], [-1.18, 0.88, 0.90]],
    { top: UV.BODY, right: UV.BODY, left: UV.BODY, bottom: UV.BUMPER },
  );

  // 3) 後行李箱段 (x: -1.96 .. -1.18)，尾端略斜收
  m.addHex(
    [[-1.96, 0.32, -0.90], [-1.18, 0.30, -0.94], [-1.18, 0.30, 0.94], [-1.96, 0.32, 0.90]],
    [[-1.96, 0.84, -0.84], [-1.18, 0.88, -0.89], [-1.18, 0.88, 0.89], [-1.96, 0.84, 0.84]],
    { top: UV.BODY, back: UV.BODY, right: UV.BODY, left: UV.BODY, bottom: UV.BUMPER },
  );

  // 車頂座艙（斜前擋 + 斜後窗 + 窄化車頂）
  m.addHex(
    [[-1.24, 0.86, -0.86], [0.74, 0.86, -0.86], [0.74, 0.86, 0.86], [-1.24, 0.86, 0.86]],
    [[-0.78, 1.48, -0.70], [0.22, 1.48, -0.70], [0.22, 1.48, 0.70], [-0.78, 1.48, 0.70]],
    { top: UV.BODY, front: UV.BODY, back: UV.BODY, right: UV.BODY, left: UV.BODY },
  );

  // ── 玻璃片（略微外推 0.014，留出 A/B/C 柱烤漆邊框）──
  // 前擋風玻璃
  m.addQuad(
    [0.72, 0.90, 0.75],
    [0.72, 0.90, -0.75],
    [0.25, 1.44, -0.63],
    [0.25, 1.44, 0.63],
    UV.GLASS,
  );
  // 後擋風玻璃
  m.addQuad(
    [-1.22, 0.90, -0.75],
    [-1.22, 0.90, 0.75],
    [-0.81, 1.44, 0.63],
    [-0.81, 1.44, -0.63],
    UV.GLASS,
  );
  // 左右側車窗（前窗 + 後窗，中間留 B 柱）
  for (const s of [1, -1]) {
    const zBot = 0.868 * s;
    const zTop = 0.724 * s;
    // 前側窗 (x: -0.22 .. +0.58)
    const p0 = [-0.22, 0.91, zBot], p1 = [0.58, 0.91, zBot], p2 = [0.18, 1.42, zTop], p3 = [-0.22, 1.42, zTop];
    if (s > 0) m.addQuad(p0, p1, p2, p3, UV.GLASS);
    else m.addQuad(p1, p0, p3, p2, UV.GLASS);

    // 後側窗 (x: -1.06 .. -0.34)
    const q0 = [-1.06, 0.91, zBot], q1 = [-0.34, 0.91, zBot], q2 = [-0.34, 1.42, zTop], q3 = [-0.72, 1.42, zTop];
    if (s > 0) m.addQuad(q0, q1, q2, q3, UV.GLASS);
    else m.addQuad(q1, q0, q3, q2, UV.GLASS);
  }

  // ── 前後保險桿 ──
  m.addBox(1.99, 0.39, 0, 0.14, 0.24, 1.88, UV.BUMPER);
  m.addBox(-1.99, 0.39, 0, 0.14, 0.24, 1.88, UV.BUMPER);

  // ── 水箱護罩、頭燈、尾燈 ──
  m.addBox(1.97, 0.61, 0, 0.06, 0.20, 0.90, { front: UV.GRILLE, top: UV.BUMPER, bottom: UV.BUMPER, left: UV.BUMPER, right: UV.BUMPER });
  for (const s of [1, -1]) {
    // 頭燈
    m.addBox(1.96, 0.63, 0.66 * s, 0.08, 0.18, 0.34, { front: UV.HEADLIGHT, top: UV.BUMPER, bottom: UV.BUMPER, left: UV.HEADLIGHT, right: UV.HEADLIGHT });
    // 尾燈
    m.addBox(-1.96, 0.65, 0.64 * s, 0.08, 0.18, 0.38, { back: UV.TAILLIGHT, top: UV.BUMPER, bottom: UV.BUMPER, left: UV.TAILLIGHT, right: UV.TAILLIGHT });
    // 後照鏡
    m.addBox(0.46, 0.94, 0.98 * s, 0.14, 0.11, 0.16, UV.BUMPER);
    // 側裙防擦條
    m.addBox(0, 0.34, 0.96 * s, 2.0, 0.10, 0.06, UV.BUMPER);
  }
  // 牌照框（後車廂）
  m.addBox(-1.97, 0.62, 0, 0.04, 0.15, 0.38, UV.BUMPER);

  // ── 輪拱外框 + 四顆 3D 輪胎 ──
  const wheelR = 0.34;
  const wheelW = 0.24;
  for (const wx of [1.24, -1.24]) {
    for (const s of [1, -1]) {
      // 輪拱上護條
      m.addBox(wx, 0.72, 0.95 * s, 0.76, 0.09, 0.09, UV.BUMPER);
      m.addWheel(wx, wheelR, 0.85 * s, wheelR, wheelW, 14);
    }
  }

  return m;
}

/**
 * 2. 貨車（Box Truck）
 * 尺寸：長 5.50 (-2.75..+2.75)、寬 2.24 (-1.12..+1.12)、高 2.48 (0..2.48)
 */
function buildTruck() {
  const m = new MeshBuilder();

  // ── 重型鋼樑底盤與左右油箱／工具箱 ──
  m.addBox(0, 0.50, 0, 5.18, 0.28, 1.72, UV.BUMPER);
  // 左右側油箱與防護欄
  for (const s of [1, -1]) {
    m.addBox(0.32, 0.48, 0.92 * s, 1.15, 0.32, 0.30, UV.BUMPER);
    m.addBox(-0.62, 0.46, 0.96 * s, 0.72, 0.24, 0.20, UV.BUMPER);
  }

  // ── 貨櫃箱體 (x: -2.68 .. +0.96, y: 0.64 .. 2.44, z: ±1.08) ──
  m.addBox(-0.86, 1.54, 0, 3.64, 1.80, 2.16, {
    top: UV.BODY,
    bottom: UV.BUMPER,
    front: UV.BODY,
    back: UV.CARGO_DOOR,
    right: UV.BODY,
    left: UV.BODY,
  });

  // 貨櫃頂部金屬邊框與強化橫肋（俯瞰視角更有立體感）
  for (const s of [1, -1]) {
    m.addBox(-0.86, 2.46, 1.04 * s, 3.66, 0.06, 0.10, UV.BUMPER);
  }
  for (const rx of [-2.63, -1.75, -0.86, 0.03, 0.91]) {
    m.addBox(rx, 2.46, 0, 0.10, 0.05, 2.14, UV.BUMPER);
  }
  // 貨櫃底側護樑
  for (const s of [1, -1]) {
    m.addBox(-0.86, 0.66, 1.10 * s, 3.66, 0.10, 0.06, UV.BUMPER);
  }
  // 尾門垂直鎖桿（兩根立體金屬條）
  for (const sz of [-0.26, 0.26]) {
    m.addBox(-2.70, 1.52, sz, 0.05, 1.62, 0.05, UV.BUMPER);
  }

  // ── 車頭駕駛室（平頭商用貨車 Cab，x: +1.04 .. +2.68, y: 0.56 .. 2.14）──
  // 駕駛室下半部
  m.addHex(
    [[1.04, 0.56, -1.00], [2.68, 0.56, -0.96], [2.68, 0.56, 0.96], [1.04, 0.56, 1.00]],
    [[1.04, 1.32, -1.00], [2.66, 1.32, -0.95], [2.66, 1.32, 0.95], [1.04, 1.32, 1.00]],
    { top: UV.CAB, bottom: UV.BUMPER, front: UV.CAB, back: UV.CAB, right: UV.CAB, left: UV.CAB },
  );
  // 駕駛室上半部（前擋微微後傾）
  m.addHex(
    [[1.04, 1.32, -1.00], [2.66, 1.32, -0.95], [2.66, 1.32, 0.95], [1.04, 1.32, 1.00]],
    [[1.04, 2.12, -0.92], [2.42, 2.12, -0.88], [2.42, 2.12, 0.88], [1.04, 2.12, 0.92]],
    { top: UV.CAB, front: UV.CAB, back: UV.CAB, right: UV.CAB, left: UV.CAB },
  );
  // 車頂導流罩（從駕駛室頂斜接到貨櫃前緣）
  m.addHex(
    [[1.06, 2.12, -0.88], [1.96, 2.12, -0.84], [1.96, 2.12, 0.84], [1.06, 2.12, 0.88]],
    [[1.06, 2.42, -0.84], [1.30, 2.42, -0.80], [1.30, 2.42, 0.80], [1.06, 2.42, 0.84]],
    { top: UV.CAB, front: UV.CAB, back: UV.CAB, right: UV.CAB, left: UV.CAB },
  );

  // ── 駕駛室玻璃 ──
  // 寬大前擋風玻璃
  m.addQuad(
    [2.65, 1.38, 0.84],
    [2.65, 1.38, -0.84],
    [2.45, 2.04, -0.79],
    [2.45, 2.04, 0.79],
    UV.GLASS,
  );
  // 左右車門窗
  for (const s of [1, -1]) {
    const zBot = 1.008 * s;
    const zTop = 0.935 * s;
    const p0 = [1.26, 1.38, zBot], p1 = [2.48, 1.38, zBot], p2 = [2.32, 2.02, zTop], p3 = [1.26, 2.02, zTop];
    if (s > 0) m.addQuad(p0, p1, p2, p3, UV.GLASS);
    else m.addQuad(p1, p0, p3, p2, UV.GLASS);
  }

  // ── 前後重型保險桿、水箱罩、頭尾燈、大後照鏡 ──
  m.addBox(2.70, 0.44, 0, 0.16, 0.28, 2.12, UV.BUMPER);
  m.addBox(-2.72, 0.46, 0, 0.14, 0.24, 2.08, UV.CARGO_DOOR);
  // 水箱護罩
  m.addBox(2.68, 0.98, 0, 0.06, 0.46, 1.38, { front: UV.GRILLE, top: UV.BUMPER, bottom: UV.BUMPER, left: UV.BUMPER, right: UV.BUMPER });

  for (const s of [1, -1]) {
    // 頭燈
    m.addBox(2.68, 0.74, 0.78 * s, 0.08, 0.20, 0.30, { front: UV.HEADLIGHT, top: UV.BUMPER, bottom: UV.BUMPER, left: UV.HEADLIGHT, right: UV.HEADLIGHT });
    // 尾燈組
    m.addBox(-2.71, 0.62, 0.76 * s, 0.08, 0.16, 0.42, { back: UV.TAILLIGHT, top: UV.BUMPER, bottom: UV.BUMPER, left: UV.TAILLIGHT, right: UV.TAILLIGHT });
    // 貨車直立式大後照鏡 + 支架
    m.addBox(2.44, 1.68, 1.13 * s, 0.10, 0.36, 0.10, UV.BUMPER);
    m.addBox(2.44, 1.82, 1.04 * s, 0.05, 0.05, 0.18, UV.BUMPER);
    m.addBox(2.44, 1.54, 1.04 * s, 0.05, 0.05, 0.18, UV.BUMPER);
    // 輪拱擋泥板
    m.addBox(1.86, 0.90, 1.02 * s, 0.96, 0.10, 0.12, UV.BUMPER);
    m.addBox(-1.56, 0.90, 1.06 * s, 1.02, 0.10, 0.14, UV.BUMPER);
  }

  // ── 4 顆重型貨車輪胎（後輪較寬模擬雙胎）──
  const r = 0.44;
  for (const s of [1, -1]) {
    m.addWheel(1.86, r, 0.94 * s, r, 0.30, 14);
    m.addWheel(-1.56, r, 0.93 * s, r, 0.38, 14);
  }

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

await writeGlb(buildSedan(), 'vehicle_sedan', 'public/models/vehicle_sedan.glb');
await writeGlb(buildTruck(), 'vehicle_truck', 'public/models/vehicle_truck.glb');
