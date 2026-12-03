import * as THREE from 'three';

/**
 * 「2 渲 3」：用程式畫的 2D 圖片放進 3D 場景（永遠面向鏡頭的看板）。
 * 子彈和所有粒子特效共用一張圖集。
 *
 * 風格：偏成人、偏狠的動作片感，不走可愛路線。
 * - 火光、火花、曳光彈：白熱中心 → 黃 → 橘紅的漸層，沒有描邊，用「發光疊加」畫（越疊越亮）
 * - 煙、塵、血：細描邊的不規則形狀，用一般混色畫，顏色由粒子系統染（深灰褐的煙、暗紅的血）
 */

export const SPRITE = {
  TRACER: 0, // 曳光彈：拖著光尾的子彈
  SPARK: 1, // 命中火花：放射狀的亮線
  SMOKE: 2, // 煙霧（白色，可染色）
  DUST: 3, // 腳下揚塵（白色，可染色）
  MUZZLE: 4, // 槍口火光：橘紅火焰
  DROP: 5, // 液滴 / 血點（白色，可染色）
  RING: 6, // 衝擊環（白色，可染色）
  SPARKLE: 7, // 閃光（白色，可染色）：撿補給
  BOLT: 8, // 發光細線（白色，可染色）：連鎖閃電，沿方向拉長
} as const;

const COLS = 4;
const ROWS = 3;
const CELL = 128;
const INK = 'rgba(20, 12, 16, 0.85)';
const LW = 4; // 細描邊：保留一點 2D 手繪感，但不卡通

let atlas: THREE.CanvasTexture | null = null;

/** 圖集（第一次使用時才畫，全部共用） */
export function spriteAtlas(): THREE.CanvasTexture {
  if (atlas) return atlas;
  const canvas = document.createElement('canvas');
  canvas.width = COLS * CELL;
  canvas.height = ROWS * CELL;
  const g = canvas.getContext('2d')!;
  g.lineJoin = 'round';
  g.lineCap = 'round';

  const cell = (frame: number, draw: (cx: number, cy: number) => void): void => {
    const col = frame % COLS;
    const row = Math.floor(frame / COLS);
    g.save();
    g.beginPath();
    g.rect(col * CELL, row * CELL, CELL, CELL);
    g.clip(); // 每格各畫各的，不會滲到隔壁
    draw(col * CELL + CELL / 2, row * CELL + CELL / 2);
    g.restore();
  };
  const circle = (x: number, y: number, r: number): void => {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
  };
  /** 固定亂數（每次畫出來都一樣） */
  let seed = 7;
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  /** 不規則的團狀：幾個圓合成，先畫細深色邊再蓋填色，交界處不會有內線 */
  const blob = (blobs: [number, number, number][], fill: string, shade: string): void => {
    g.fillStyle = INK;
    for (const [x, y, r] of blobs) {
      circle(x, y, r + LW);
      g.fill();
    }
    g.fillStyle = fill;
    for (const [x, y, r] of blobs) {
      circle(x, y, r);
      g.fill();
    }
    g.fillStyle = shade;
    for (const [x, y, r] of blobs) {
      circle(x + r * 0.15, y + r * 0.3, r * 0.65);
      g.fill();
    }
  };
  /** 熱度漸層：白熱中心 → 黃 → 橘 → 紅 → 透明 */
  const fireGradient = (cx: number, cy: number, r: number): CanvasGradient => {
    const grad = g.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, 'rgba(255, 250, 225, 1)');
    grad.addColorStop(0.22, 'rgba(255, 214, 110, 1)');
    grad.addColorStop(0.5, 'rgba(255, 128, 24, 0.95)');
    grad.addColorStop(0.8, 'rgba(214, 52, 8, 0.6)');
    grad.addColorStop(1, 'rgba(160, 20, 0, 0)');
    return grad;
  };

  // 0 曳光彈：右邊是白熱的彈頭，往左拖出逐漸變暗的橘色光尾（看板沿飛行方向轉）
  cell(SPRITE.TRACER, (cx, cy) => {
    const left = cx - 58;
    const right = cx + 58;
    const tail = g.createLinearGradient(left, 0, right, 0);
    tail.addColorStop(0, 'rgba(255, 90, 10, 0)');
    tail.addColorStop(0.55, 'rgba(255, 140, 30, 0.75)');
    tail.addColorStop(0.85, 'rgba(255, 220, 120, 1)');
    tail.addColorStop(1, 'rgba(255, 255, 240, 1)');
    g.beginPath();
    g.moveTo(left, cy);
    g.quadraticCurveTo(cx + 20, cy - 13, right - 8, cy - 9);
    g.arc(right - 8, cy, 9, -Math.PI / 2, Math.PI / 2);
    g.quadraticCurveTo(cx + 20, cy + 13, left, cy);
    g.fillStyle = tail;
    g.fill();
    // 白熱彈頭
    g.beginPath();
    g.ellipse(right - 12, cy, 12, 5, 0, 0, Math.PI * 2);
    g.fillStyle = 'rgba(255, 255, 250, 1)';
    g.fill();
  });

  // 1 命中火花：放射狀、長短不一的亮線，中心一點白熱
  cell(SPRITE.SPARK, (cx, cy) => {
    for (let k = 0; k < 11; k++) {
      const a = (k / 11) * Math.PI * 2 + rand() * 0.4;
      const len = 26 + rand() * 32;
      const grad = g.createLinearGradient(cx, cy, cx + Math.cos(a) * len, cy + Math.sin(a) * len);
      grad.addColorStop(0, 'rgba(255, 250, 220, 1)');
      grad.addColorStop(0.5, 'rgba(255, 170, 60, 0.9)');
      grad.addColorStop(1, 'rgba(255, 90, 10, 0)');
      g.strokeStyle = grad;
      g.lineWidth = 3 + rand() * 3;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
      g.stroke();
    }
    circle(cx, cy, 16);
    g.fillStyle = fireGradient(cx, cy, 16);
    g.fill();
  });

  // 2 煙霧：不規則的一團，細描邊
  cell(SPRITE.SMOKE, (cx, cy) =>
    blob(
      [
        [cx - 24, cy + 10, 20],
        [cx + 20, cy + 12, 19],
        [cx - 4, cy - 14, 25],
        [cx + 18, cy - 8, 16],
        [cx - 26, cy - 10, 14],
        [cx + 2, cy + 20, 18],
      ],
      '#ffffff',
      '#d8d8d8',
    ),
  );

  // 3 揚塵：扁扁的一小團
  cell(SPRITE.DUST, (cx, cy) =>
    blob(
      [
        [cx - 18, cy + 8, 18],
        [cx + 10, cy + 4, 22],
        [cx + 28, cy + 12, 12],
      ],
      '#ffffff',
      '#d8d8d8',
    ),
  );

  // 4 槍口火光：朝 +X 噴出的橘紅火焰，主焰加上下兩道斜焰，白熱中心
  cell(SPRITE.MUZZLE, (cx, cy) => {
    const ox = cx - 40; // 火焰根部（槍口）
    g.fillStyle = fireGradient(ox, cy, 98);
    const prong = (ang: number, len: number, wid: number): void => {
      const dx = Math.cos(ang);
      const dy = Math.sin(ang);
      g.beginPath();
      g.moveTo(ox - dy * wid, cy + dx * wid);
      g.quadraticCurveTo(ox + dx * len * 0.5 - dy * wid * 0.9, cy + dy * len * 0.5 + dx * wid * 0.9, ox + dx * len, cy + dy * len);
      g.quadraticCurveTo(ox + dx * len * 0.5 + dy * wid * 0.9, cy + dy * len * 0.5 - dx * wid * 0.9, ox + dy * wid, cy - dx * wid);
      g.closePath();
      g.fill();
    };
    prong(0, 96, 20); // 主焰
    prong(-0.55, 44, 10);
    prong(0.55, 44, 10);
    prong(-1.2, 22, 7);
    prong(1.2, 22, 7);
    circle(ox + 6, cy, 16);
    g.fillStyle = 'rgba(255, 252, 235, 1)';
    g.fill();
  });

  // 5 液滴：不規則的濺點，細描邊＋暗面（染成暗紅就是血）
  cell(SPRITE.DROP, (cx, cy) =>
    blob(
      [
        [cx, cy, 28],
        [cx + 24, cy - 14, 11],
        [cx - 22, cy + 18, 9],
      ],
      '#ffffff',
      '#bdbdbd',
    ),
  );

  // 6 衝擊環：柔邊細環
  cell(SPRITE.RING, (cx, cy) => {
    const grad = g.createRadialGradient(cx, cy, 30, cx, cy, 52);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.55, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    circle(cx, cy, 52);
    g.fillStyle = grad;
    g.fill();
  });

  // 7 閃光：細長四角星（撿補給用）
  cell(SPRITE.SPARKLE, (cx, cy) => {
    g.beginPath();
    for (let k = 0; k < 8; k++) {
      const r = k % 2 === 0 ? 54 : 9;
      const a = -Math.PI / 2 + (k / 8) * Math.PI * 2;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (k === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
    g.fillStyle = '#ffffff';
    g.fill();
  });

  // 8 發光細線：整格寬的橫條，中間白熱、上下柔和淡出（拉長後當閃電的一節）
  cell(SPRITE.BOLT, (cx, cy) => {
    const grad = g.createLinearGradient(0, cy - 64, 0, cy + 64);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.3, 'rgba(255,255,255,0.35)');
    grad.addColorStop(0.45, 'rgba(255,255,255,1)');
    grad.addColorStop(0.55, 'rgba(255,255,255,1)');
    grad.addColorStop(0.7, 'rgba(255,255,255,0.35)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(cx - 64, cy - 64, 128, 128);
  });

  atlas = new THREE.CanvasTexture(canvas);
  // 圖集顏色直接當最終顏色輸出（著色器不做色彩空間轉換），和畫布上看到的一致
  atlas.colorSpace = THREE.NoColorSpace;
  atlas.generateMipmaps = false; // 縮小時才不會混到隔壁格
  atlas.minFilter = THREE.LinearFilter;
  atlas.magFilter = THREE.LinearFilter;
  return atlas;
}

const VERT = /* glsl */ `
attribute vec3 iCenter;
attribute vec2 iSize;
attribute vec4 iParams; // x 旋轉（弧度）、y 圖格、z 1 = 沿速度方向轉
attribute vec3 iVel;
attribute vec4 iColor;
uniform vec2 uGrid;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vec4 mv = modelViewMatrix * vec4( iCenter, 1.0 );
  vec2 dir = vec2( cos( iParams.x ), sin( iParams.x ) );
  if ( iParams.z > 0.5 ) {
    // 沿速度在螢幕上的方向轉（子彈、火光、火花）
    vec2 v = ( viewMatrix * vec4( iVel, 0.0 ) ).xy;
    float l = length( v );
    if ( l > 1e-4 ) dir = v / l;
  }
  vec2 perp = vec2( -dir.y, dir.x );
  mv.xy += dir * position.x * iSize.x + perp * position.y * iSize.y;
  gl_Position = projectionMatrix * mv;
  float col = mod( iParams.y, uGrid.x );
  float row = floor( iParams.y / uGrid.x );
  vUv = ( vec2( col, uGrid.y - 1.0 - row ) + uv ) / uGrid;
  vColor = iColor;
}
`;

const FRAG = /* glsl */ `
uniform sampler2D uAtlas;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vec4 c = texture2D( uAtlas, vUv ) * vColor;
  if ( c.a < 0.02 ) discard;
  gl_FragColor = c;
}
`;

/**
 * 一批看板：每個看板有位置、大小、旋轉（或沿速度方向）、圖格、染色與透明度。
 * 全部 1 個 draw call。glow = true 時用「發光疊加」（火光、火花、曳光彈）。
 */
export class SpriteBatch {
  readonly mesh: THREE.Mesh;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly center: THREE.InstancedBufferAttribute;
  private readonly size: THREE.InstancedBufferAttribute;
  private readonly params: THREE.InstancedBufferAttribute;
  private readonly vel: THREE.InstancedBufferAttribute;
  private readonly color: THREE.InstancedBufferAttribute;

  constructor(
    scene: THREE.Scene,
    readonly max: number,
    renderOrder = 10,
    glow = false,
  ) {
    const plane = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.getAttribute('position'));
    geo.setAttribute('uv', plane.getAttribute('uv'));
    const attr = (size: number): THREE.InstancedBufferAttribute => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(max * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.center = attr(3);
    this.size = attr(2);
    this.params = attr(4);
    this.vel = attr(3);
    this.color = attr(4);
    geo.setAttribute('iCenter', this.center);
    geo.setAttribute('iSize', this.size);
    geo.setAttribute('iParams', this.params);
    geo.setAttribute('iVel', this.vel);
    geo.setAttribute('iColor', this.color);
    geo.instanceCount = 0;
    this.geo = geo;

    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uAtlas: { value: spriteAtlas() },
        uGrid: { value: new THREE.Vector2(COLS, ROWS) },
      },
      transparent: true,
      depthWrite: false,
      blending: glow ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder; // 畫在模型之後，半透明才正確
    scene.add(this.mesh);
  }

  set(
    i: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    rot: number,
    frame: number,
    alignToVel: boolean,
    vx: number,
    vy: number,
    vz: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): void {
    const c = this.center.array as Float32Array;
    const s = this.size.array as Float32Array;
    const p = this.params.array as Float32Array;
    const v = this.vel.array as Float32Array;
    const col = this.color.array as Float32Array;
    c[i * 3] = x; c[i * 3 + 1] = y; c[i * 3 + 2] = z;
    s[i * 2] = w; s[i * 2 + 1] = h;
    p[i * 4] = rot; p[i * 4 + 1] = frame; p[i * 4 + 2] = alignToVel ? 1 : 0;
    v[i * 3] = vx; v[i * 3 + 1] = vy; v[i * 3 + 2] = vz;
    col[i * 4] = r; col[i * 4 + 1] = g; col[i * 4 + 2] = b; col[i * 4 + 3] = a;
  }

  /** 這一幀用了前 count 個；只上傳用到的部分 */
  commit(count: number): void {
    this.geo.instanceCount = count;
    if (count === 0) return;
    for (const [a, n] of [
      [this.center, 3],
      [this.size, 2],
      [this.params, 4],
      [this.vel, 3],
      [this.color, 4],
    ] as [THREE.InstancedBufferAttribute, number][]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, count * n);
      a.needsUpdate = true;
    }
  }
}
