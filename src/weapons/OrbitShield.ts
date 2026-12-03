import * as THREE from 'three';
import { CONFIG } from '../config';
import { EnemySystem } from '../entities/EnemySystem';
import type { Player } from '../entities/Player';
import type { SpatialHash } from '../systems/SpatialHash';

const MAX_ORBS = 8;

/**
 * 副武器：電漿球。幾顆電漿球繞著奶蛙轉，碰到殭屍就電一下（同一隻有命中冷卻）。
 * 省效能：核心＋光暈各一個 InstancedMesh（共 2 次 draw call），沒有粒子；
 * 閃爍、命中亮一下都只改每顆的縮放。
 */
export class OrbitShield {
  /** 由 Abilities.recomputeStats 設定；count = 0 代表還沒取得 */
  readonly stats = { count: 0, damage: CONFIG.orbitShield.damage as number };

  private angle = 0;
  private prevAngle = 0;
  private time = 0;
  private readonly core: THREE.InstancedMesh;
  private readonly glow: THREE.InstancedMesh;
  /** 每顆剛打到殭屍後的閃光剩餘秒數 */
  private readonly flash = new Float32Array(MAX_ORBS);
  private readonly dummy = new THREE.Object3D();
  private readonly buf = new Int32Array(64);
  /** 光暈每個 instance 的亮度（1 = 本體，拖尾越後面越淡）；顆數變了才重填 */
  private readonly fade: THREE.InstancedBufferAttribute;
  private fadeFor = -1;

  constructor(scene: THREE.Scene) {
    const c = CONFIG.orbitShield;
    // 低面數球體就夠（很小顆，又有光暈蓋住邊緣）
    this.core = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(c.size * 0.5, 1),
      new THREE.MeshBasicMaterial({ color: c.coreColor }),
      MAX_ORBS,
    );
    // 光暈：正對鏡頭的地方最亮、往邊緣淡掉（看起來是一團柔光，不是一片圓板）。
    // 拖尾也用同一個 InstancedMesh（排在每顆光暈後面、越後面越小越淡），仍然只有一次 draw call。
    const glowGeo = new THREE.IcosahedronGeometry(c.size * 0.5 * c.glowScale, 2);
    this.fade = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ORBS * (1 + c.trailCount)), 1);
    glowGeo.setAttribute('aFade', this.fade);
    this.glow = new THREE.InstancedMesh(
      glowGeo,
      new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(c.color) }, uOpacity: { value: c.glowOpacity } },
        vertexShader: /* glsl */ `
          attribute float aFade;
          varying vec3 vN;
          varying float vFade;
          void main() {
            vFade = aFade;
            vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
            gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          uniform float uOpacity;
          varying vec3 vN;
          varying float vFade;
          void main() {
            float f = max(normalize(vN).z, 0.0);
            gl_FragColor = vec4(uColor * (f * f * f) * uOpacity * vFade, 1.0);
          }`,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      MAX_ORBS * (1 + c.trailCount),
    );
    for (const m of [this.core, this.glow]) {
      m.count = 0;
      m.frustumCulled = false;
      scene.add(m);
    }
    this.glow.renderOrder = 2;
  }

  update(dt: number, p: Player, enemies: EnemySystem, hash: SpatialHash): boolean {
    const n = Math.min(this.stats.count, MAX_ORBS);
    if (n === 0) return false;
    const c = CONFIG.orbitShield;
    this.prevAngle = this.angle;
    this.angle += c.angularSpeed * dt;
    this.time += dt;

    let hitAny = false;
    const queryR = c.hitRadius + EnemySystem.maxRadius + 0.3;
    for (let k = 0; k < n; k++) {
      if (this.flash[k] > 0) this.flash[k] = Math.max(0, this.flash[k] - dt);
      const a = this.angle + (k / n) * Math.PI * 2;
      const ox = p.x + Math.sin(a) * c.radius;
      const oz = p.z + Math.cos(a) * c.radius;
      const m = hash.query(ox, oz, queryR, this.buf);
      for (let q = 0; q < m; q++) {
        const i = this.buf[q];
        if (i >= enemies.count || enemies.hp[i] <= 0 || enemies.orbCooldown[i] > 0) continue;
        const dx = enemies.x[i] - ox;
        const dz = enemies.z[i] - oz;
        const hitR = c.hitRadius + enemies.rad[i];
        if (dx * dx + dz * dz > hitR * hitR) continue;
        // 往外推
        const ex = enemies.x[i] - p.x;
        const ez = enemies.z[i] - p.z;
        const el = Math.hypot(ex, ez) || 1;
        enemies.hit(i, this.stats.damage, ex / el, ez / el);
        enemies.orbCooldown[i] = c.hitCooldown;
        this.flash[k] = c.flashTime;
        hitAny = true;
      }
    }
    return hitAny;
  }

  render(alpha: number, px: number, pz: number): void {
    const n = Math.min(this.stats.count, MAX_ORBS);
    const c = CONFIG.orbitShield;
    const T = c.trailCount;
    this.core.count = n;
    this.glow.count = n * (1 + T);
    if (n === 0) return;
    if (this.fadeFor !== n) {
      // 前 n 個是本體光暈，後面每 n 個一組是第 j 節拖尾
      this.fadeFor = n;
      const arr = this.fade.array as Float32Array;
      for (let k = 0; k < n; k++) arr[k] = 1;
      for (let j = 1; j <= T; j++) {
        const v = c.trailBrightness * (1 - j / (T + 1)) ** 1.5;
        for (let k = 0; k < n; k++) arr[j * n + k] = v;
      }
      this.fade.needsUpdate = true;
    }
    const base = this.prevAngle + (this.angle - this.prevAngle) * alpha;
    const t = this.time;
    const d = this.dummy;
    for (let k = 0; k < n; k++) {
      const a = base + (k / n) * Math.PI * 2;
      // 上下微浮
      const y = c.height + Math.sin(t * 3 + k * 1.7) * 0.06;
      d.position.set(px + Math.sin(a) * c.radius, y, pz + Math.cos(a) * c.radius);
      d.rotation.set(t * 5 + k, t * 7 + k * 2, 0);
      // 核心：電流般快速、不規則的跳動；命中時脹大
      const f = this.flash[k] / c.flashTime;
      const jitter = 1 + c.flicker * (Math.sin(t * 37 + k * 5.1) * 0.6 + Math.sin(t * 23 + k * 2.3) * 0.4);
      d.scale.setScalar(jitter * (1 + 0.35 * f));
      d.updateMatrix();
      this.core.setMatrixAt(k, d.matrix);
      // 光暈：慢一點的呼吸＋命中閃大
      d.scale.setScalar((1 + 0.12 * Math.sin(t * 9 + k * 1.3)) * (1 + c.flashGlow * f));
      d.updateMatrix();
      this.glow.setMatrixAt(k, d.matrix);
      // 拖尾：沿著繞行的圓弧往後排，越後面越小（亮度在 aFade）
      for (let j = 1; j <= T; j++) {
        const b = a - j * c.trailStep;
        d.position.set(px + Math.sin(b) * c.radius, y, pz + Math.cos(b) * c.radius);
        d.scale.setScalar(1 - (j / (T + 1)) * 0.65);
        d.updateMatrix();
        this.glow.setMatrixAt(j * n + k, d.matrix);
      }
    }
    this.core.instanceMatrix.needsUpdate = true;
    this.glow.instanceMatrix.needsUpdate = true;
  }
}
