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
 * 奶糖的像素圖（正面看，左下到右上斜放）：
 *   糖身  H 亮點、L 亮面、M 中間色、S 暗面、O 糖身外框
 *   左下粉色糖紙  p 亮、P 中、q 外框（含扭結）
 *   右上青色糖紙  c 亮、C 中、d 外框（含扭結）
 * 顏色在 CONFIG.candy.palette；HUD 的奶糖圖示也用這張圖，畫面上下一致。
 */
export const CANDY_PIXELS: readonly string[] = [
  '...........ddd..',
  '...........dccd.',
  '...........dcCCd',
  '...........dCCCd',
  '......OOOOddddd.',
  '.....OLLLLO.....',
  '....OLHHLMMO....',
  '....OLHLMMMO....',
  '....OLLMMMSO....',
  '....OLMMMSSO....',
  '.....OMMSSO.....',
  '.qqqqqOOOO......',
  'qPPPq...........',
  'qPPpq...........',
  '.qppq...........',
  '..qqq...........',
];

/** 奶糖厚度（格數）：整顆一樣厚，像把 HUD 圖示壓成立體 */
const CANDY_THICKNESS = 3;

/** 各方向的面要畫多暗（不打光，用頂點色直接烤出立體感）：正面原色、側面與底面暗一些 */
const CANDY_SHADE = { front: 1, back: 0.8, top: 0.9, bottom: 0.6, side: 0.75 };

/** 不打光的頂點色材質：像素圖的顏色原封不動畫出來（跟 HUD 圖示一樣），霧仍有效 */
export function pixelMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ vertexColors: true });
}

/**
 * 奶糖：把像素圖 CANDY_PIXELS 壓成有厚度的立體像素糖，配色見 CONFIG.candy.palette。
 * - 正面、背面：同一列裡顏色相同的連續格子合併成一個長方形
 * - 側面：只在外緣（旁邊沒有格子）畫，每格一片、直接貫穿整個厚度
 * 用頂點色一次畫出所有顏色，整顆糖一個 draw call。
 * width = 整顆糖的寬度；tilt = 額外旋轉角度（弧度，像素圖本身已經是斜的，預設不轉）。
 */
export function candyGeometry(width: number, colors: Readonly<Record<string, number>>, tilt = 0): THREE.BufferGeometry {
  const rows = CANDY_PIXELS;
  const H = rows.length;
  const W = rows[0].length;
  const T = CANDY_THICKNESS;
  const at = (c: number, r: number): string => (r >= 0 && r < H && c >= 0 && c < W ? rows[r][c] : '.');
  const lin = new Map<string, THREE.Color>();
  for (const [k, hex] of Object.entries(colors)) lin.set(k, new THREE.Color().setHex(hex)); // 轉成線性色

  const pos: number[] = [];
  const col: number[] = [];
  // 一個四邊形（4 個角依逆時針、從外面看）
  const quad = (q: number[][], ch: string, shade: number): void => {
    const c = lin.get(ch) ?? new THREE.Color(1, 0, 1);
    for (const i of [0, 1, 2, 0, 2, 3]) {
      pos.push(q[i][0], q[i][1], q[i][2]);
      col.push(c.r * shade, c.g * shade, c.b * shade);
    }
  };

  for (let r = 0; r < H; r++) {
    const y0 = H - 1 - r; // 圖的第 0 列在最上面
    const y1 = y0 + 1;
    // 正面 / 背面：合併同色的連續格子
    let c = 0;
    while (c < W) {
      const ch = at(c, r);
      if (ch === '.') {
        c++;
        continue;
      }
      let e = c + 1;
      while (e < W && at(e, r) === ch) e++;
      quad([[c, y0, T], [e, y0, T], [e, y1, T], [c, y1, T]], ch, CANDY_SHADE.front);
      quad([[e, y0, 0], [c, y0, 0], [c, y1, 0], [e, y1, 0]], ch, CANDY_SHADE.back);
      c = e;
    }
    // 側面：上下左右沒有格子的那一邊
    for (let x = 0; x < W; x++) {
      const ch = at(x, r);
      if (ch === '.') continue;
      if (at(x, r - 1) === '.') quad([[x, y1, T], [x + 1, y1, T], [x + 1, y1, 0], [x, y1, 0]], ch, CANDY_SHADE.top);
      if (at(x, r + 1) === '.') quad([[x, y0, 0], [x + 1, y0, 0], [x + 1, y0, T], [x, y0, T]], ch, CANDY_SHADE.bottom);
      if (at(x + 1, r) === '.') quad([[x + 1, y0, T], [x + 1, y0, 0], [x + 1, y1, 0], [x + 1, y1, T]], ch, CANDY_SHADE.side);
      if (at(x - 1, r) === '.') quad([[x, y0, 0], [x, y0, T], [x, y1, T], [x, y1, 0]], ch, CANDY_SHADE.side);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals(); // 只給描邊外殼放大用；本體不打光
  // 置中並縮放到指定寬度
  geo.translate(-W / 2, -H / 2, -T / 2);
  const s = width / W;
  geo.scale(s, s, s);
  if (tilt) geo.rotateZ(tilt);
  geo.computeBoundingBox();
  return geo;
}
