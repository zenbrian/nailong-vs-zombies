import * as THREE from 'three';
import { CONFIG } from '../config';
import { EnemySystem } from '../entities/EnemySystem';
import type { Player } from '../entities/Player';
import type { SpatialHash } from '../systems/SpatialHash';
import type { SynergyTier } from '../systems/Synergies';

const MAX_ORBS = 8;
const NORMAL_ORB_COLOR = new THREE.Color(CONFIG.orbitShield.color);
const TURBO_ORB_COLOR_1 = new THREE.Color(0xff9c3b);
const TURBO_ORB_COLOR_2 = new THREE.Color(0xffd05a);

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
  private turboBlend = 0;
  private turboRadiusMul = 1;
  private readonly glowMat: THREE.ShaderMaterial;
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
    this.glowMat = new THREE.ShaderMaterial({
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
    });
    this.glow = new THREE.InstancedMesh(glowGeo, this.glowMat, MAX_ORBS * (1 + c.trailCount));
    for (const m of [this.core, this.glow]) {
      m.count = 0;
      m.frustumCulled = false;
      scene.add(m);
    }
    this.glow.renderOrder = 2;
  }

  reset(): void {
    this.angle = 0;
    this.prevAngle = 0;
    this.time = 0;
    this.turboBlend = 0;
    this.turboRadiusMul = 1;
    this.flash.fill(0);
    (this.glowMat.uniforms.uColor.value as THREE.Color).copy(NORMAL_ORB_COLOR);
    this.glowMat.uniforms.uOpacity.value = CONFIG.orbitShield.glowOpacity;
    this.core.count = 0;
    this.glow.count = 0;
  }

  update(dt: number, p: Player, enemies: EnemySystem, hash: SpatialHash, turboTier: SynergyTier = 0): boolean {
    const n = Math.min(this.stats.count, MAX_ORBS);
    if (n === 0) return false;
    const c = CONFIG.orbitShield;
    // 【極速電鋸】（衝撞 + 電漿球）：奔跑時高速超頻、軌道外擴、傷害與擊退大幅強化
    const turboOn = turboTier > 0 && p.running;
    const targetBlend = turboOn ? 1 : 0;
    this.turboBlend += (targetBlend - this.turboBlend) * Math.min(1, dt * 10);
    const speedMul = 1 + (turboTier === 2 ? 1.1 : 0.7) * this.turboBlend;
    this.turboRadiusMul = 1 + (turboTier === 2 ? 0.28 : 0.2) * this.turboBlend;
    const dmgMul = turboOn ? (turboTier === 2 ? 1.65 : 1.35) : 1;
    const kb = CONFIG.enemy.knockback * (turboOn && turboTier === 2 ? 2.2 : turboOn ? 1.35 : 1);
    const orbitRadius = c.radius * this.turboRadiusMul;

    const uColor = this.glowMat.uniforms.uColor.value as THREE.Color;
    uColor.copy(NORMAL_ORB_COLOR).lerp(turboTier === 2 ? TURBO_ORB_COLOR_2 : TURBO_ORB_COLOR_1, this.turboBlend);
    this.glowMat.uniforms.uOpacity.value = c.glowOpacity * (1 + 0.35 * this.turboBlend);

    this.prevAngle = this.angle;
    this.angle += c.angularSpeed * speedMul * dt;
    this.time += dt;

    let hitAny = false;
    const queryR = c.hitRadius + EnemySystem.maxRadius + 0.3;
    for (let k = 0; k < n; k++) {
      if (this.flash[k] > 0) this.flash[k] = Math.max(0, this.flash[k] - dt);
      const a = this.angle + (k / n) * Math.PI * 2;
      const ox = p.x + Math.sin(a) * orbitRadius;
      const oz = p.z + Math.cos(a) * orbitRadius;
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
        enemies.hit(i, this.stats.damage * dmgMul, ex / el, ez / el, kb);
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
    const orbitRadius = c.radius * this.turboRadiusMul;
    const t = this.time;
    const d = this.dummy;
    for (let k = 0; k < n; k++) {
      const a = base + (k / n) * Math.PI * 2;
      // 上下微浮
      const y = c.height + Math.sin(t * 3 + k * 1.7) * 0.06;
      d.position.set(px + Math.sin(a) * orbitRadius, y, pz + Math.cos(a) * orbitRadius);
      d.rotation.set(t * 5 + k, t * 7 + k * 2, 0);
      // 核心：電流般快速、不規則的跳動；命中時脹大
      const f = this.flash[k] / c.flashTime;
      const jitter = 1 + c.flicker * (Math.sin(t * 37 + k * 5.1) * 0.6 + Math.sin(t * 23 + k * 2.3) * 0.4);
      d.scale.setScalar(jitter * (1 + 0.35 * f + 0.16 * this.turboBlend));
      d.updateMatrix();
      this.core.setMatrixAt(k, d.matrix);
      // 光暈：慢一點的呼吸＋命中閃大
      d.scale.setScalar((1 + 0.12 * Math.sin(t * 9 + k * 1.3)) * (1 + c.flashGlow * f + 0.2 * this.turboBlend));
      d.updateMatrix();
      this.glow.setMatrixAt(k, d.matrix);
      // 拖尾：沿著繞行的圓弧往後排，越後面越小（亮度在 aFade）
      for (let j = 1; j <= T; j++) {
        const b = a - j * c.trailStep * (1 + 0.35 * this.turboBlend);
        d.position.set(px + Math.sin(b) * orbitRadius, y, pz + Math.cos(b) * orbitRadius);
        d.scale.setScalar(1 - (j / (T + 1)) * 0.65);
        d.updateMatrix();
        this.glow.setMatrixAt(j * n + k, d.matrix);
      }
    }
    this.core.instanceMatrix.needsUpdate = true;
    this.glow.instanceMatrix.needsUpdate = true;
  }
}
