import * as THREE from 'three';

/**
 * 「3 渲 2」（卡通渲染）的共用工具：
 * - 色階貼圖：光照只分成 3 段（暗 / 中 / 亮），沒有平滑漸層，看起來像手繪上色
 * - 外框描邊：用「反轉外殼」法，把模型放大一點、只畫背面、塗成深色，就會在輪廓外圍出一圈線
 */

let gradientMap: THREE.DataTexture | null = null;

/** 3 段色階貼圖（全部卡通材質共用一張） */
export function toonGradient(): THREE.DataTexture {
  if (gradientMap) return gradientMap;
  const steps = [90, 170, 255];
  const data = new Uint8Array(steps.length * 4);
  steps.forEach((v, i) => data.set([v, v, v, 255], i * 4));
  gradientMap = new THREE.DataTexture(data, steps.length, 1, THREE.RGBAFormat);
  gradientMap.minFilter = THREE.NearestFilter;
  gradientMap.magFilter = THREE.NearestFilter;
  gradientMap.generateMipmaps = false;
  gradientMap.needsUpdate = true;
  return gradientMap;
}

export function toonMaterial(color: number): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({
    color,
    gradientMap: toonGradient(),
    emissive: color,
    emissiveIntensity: 0.18, // 暗面不要太黑，保持卡通的鮮豔感
  });
}

/** 多色卡通材質：顏色來自模型的頂點色（一個 draw call 就能畫出多種顏色） */
export function toonVertexColorMaterial(): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({
    color: 0xffffff,
    vertexColors: true,
    gradientMap: toonGradient(),
    emissive: 0x3a2440,
    emissiveIntensity: 1, // 暗面帶一點紫，跟夜景霧色搭
  });
}

/** 描邊材質：只畫背面的純色 */
export function outlineMaterial(color: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
}

function extrude(shape: THREE.Shape, height: number, curveSegments: number): THREE.ExtrudeGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    // 厚度：補給品會整圈旋轉，太薄的話轉到側面時只剩一條線
    depth: 0.4,
    bevelEnabled: true,
    bevelThickness: 0.07,
    bevelSize: 0.05,
    bevelSegments: 1, // 倒角只切一刀：卡通風格要硬邊，不要圓滑
    curveSegments,
  });
  geo.center();
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const s = height / (bb.max.y - bb.min.y);
  geo.scale(s, s, s);
  return geo;
}

/** 愛心（補血） */
export function heartGeometry(height: number): THREE.ExtrudeGeometry {
  const s = new THREE.Shape();
  // 從底部尖端開始，左右各一個圓弧鼓起
  s.moveTo(0, -0.5);
  s.bezierCurveTo(-0.15, -0.32, -0.55, -0.1, -0.55, 0.18);
  s.bezierCurveTo(-0.55, 0.42, -0.36, 0.55, -0.22, 0.55);
  s.bezierCurveTo(-0.1, 0.55, -0.02, 0.48, 0, 0.36);
  s.bezierCurveTo(0.02, 0.48, 0.1, 0.55, 0.22, 0.55);
  s.bezierCurveTo(0.36, 0.55, 0.55, 0.42, 0.55, 0.18);
  s.bezierCurveTo(0.55, -0.1, 0.15, -0.32, 0, -0.5);
  return extrude(s, height, 10);
}

/** 閃電（補能量） */
export function boltGeometry(height: number): THREE.ExtrudeGeometry {
  const pts: [number, number][] = [
    [-0.05, 0.55],
    [0.3, 0.55],
    [0.08, 0.12],
    [0.3, 0.12],
    [-0.12, -0.55],
    [0.0, -0.05],
    [-0.25, -0.05],
  ];
  const s = new THREE.Shape();
  s.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
  s.closePath();
  return extrude(s, height, 1);
}

/**
 * 奶糖的像素圖（側面看）：A 粉色糖紙、B 青色糖紙、a / b 糖紙外緣的深色、X 奶白糖身、H 糖身亮點。
 * HUD 的奶糖圖示也用這張圖，畫面上下一致。
 */
export const CANDY_PIXELS: readonly string[] = [
  'a.........b',
  'aA.XXXXX.Bb',
  'aAAXHHXXBBb',
  '.AAXHXXXBB.',
  'aAAXXXXXBBb',
  'aA.XXXXX.Bb',
  'a.........b',
];

/** 每個格子往前後各長幾格（0 = 只有 1 格厚）：糖身中間最厚，看起來圓鼓鼓 */
function candyDepth(ch: string, col: number, row: number): number {
  if (ch === 'X' || ch === 'H') {
    const center = row >= 2 && row <= 4 && col >= 4 && col <= 6;
    return center ? 2 : 1;
  }
  if (ch === 'a' || ch === 'b') return 0; // 糖紙外緣薄薄一片
  return 1;
}

/**
 * 奶糖：用小方塊（體素）堆出來的像素風糖果，配色見 CANDY_PIXELS。
 * 只產生朝外的面（被其他方塊擋住的面不畫），面數很少；每面法線朝正方向，卡通色階下是硬邊色塊。
 * 用頂點色一次畫出多種顏色，整顆糖一個 draw call。width = 整顆糖的寬度。
 */
export function candyGeometry(width: number, colors: Record<string, number>): THREE.BufferGeometry {
  const rows = CANDY_PIXELS;
  const H = rows.length;
  const W = rows[0].length;
  // 體素表：key = "x,y,z" → 顏色字元
  const vox = new Map<string, string>();
  let maxD = 0;
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const ch = rows[r][c];
      if (ch === '.') continue;
      const d = candyDepth(ch, c, r);
      maxD = Math.max(maxD, d);
      for (let z = -d; z <= d; z++) {
        // 亮點只畫在正面最外層，其他層用糖身色
        const face = ch === 'H' && Math.abs(z) !== d ? 'X' : ch;
        vox.set(`${c},${H - 1 - r},${z}`, face);
      }
    }
  }
  const lin = new Map<string, THREE.Color>();
  for (const [k, hex] of Object.entries(colors)) lin.set(k, new THREE.Color().setHex(hex)); // 轉成線性色

  // 六個方向：法線、以及該面 4 個角（以方塊左下後角為原點）
  const FACES: { n: [number, number, number]; v: [number, number, number][] }[] = [
    { n: [1, 0, 0], v: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
    { n: [-1, 0, 0], v: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]] },
    { n: [0, 1, 0], v: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
    { n: [0, -1, 0], v: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { n: [0, 0, 1], v: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]] },
    { n: [0, 0, -1], v: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
  ];
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  for (const [key, ch] of vox) {
    const [x, y, z] = key.split(',').map(Number);
    const c = lin.get(ch)!;
    for (const f of FACES) {
      if (vox.has(`${x + f.n[0]},${y + f.n[1]},${z + f.n[2]}`)) continue; // 被擋住的面不畫
      const q = f.v.map(([a, b, d]) => [x + a, y + b, z + d]);
      for (const i of [0, 1, 2, 0, 2, 3]) {
        pos.push(q[i][0], q[i][1], q[i][2]);
        nrm.push(f.n[0], f.n[1], f.n[2]);
        col.push(c.r, c.g, c.b);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  // 置中（方塊座標是格子角落，所以中心在 W/2、H/2、z 的中間）並縮放到指定寬度
  geo.translate(-W / 2, -H / 2, -0.5);
  const s = width / W;
  geo.scale(s, s, s);
  geo.computeBoundingBox();
  return geo;
}
