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
