import * as THREE from 'three';
import { CONFIG } from '../config';
import { damp } from '../core/math';

/** 俯瞰鏡頭：平滑跟隨玩家，奔跑時稍微往前看 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  private readonly baseOffY: number;
  private readonly baseOffZ: number;
  private zoomMult = 1;
  private offY: number;
  private offZ: number;
  private lookY = 0;
  private lookOffX = 0;
  private menuMode = false;
  private menuTime = 0;
  private tx = 0;
  private tz = 0;
  private leadX = 0;
  private leadZ = 0;
  private readonly tmp = new THREE.Vector3();
  /**
   * 震動強度 0~1（「創傷值」做法）：受傷時加上去、隨時間衰減。
   * 實際晃動幅度用平方，小傷輕輕一抖、重傷或連續挨打才會猛晃。
   */
  private trauma = 0;
  private shakeTime = 0;

  constructor(aspect: number) {
    const c = CONFIG.camera;
    this.camera = new THREE.PerspectiveCamera(c.fov, aspect, 0.5, 200);
    const pitch = THREE.MathUtils.degToRad(c.pitchDeg);
    this.baseOffY = this.offY = Math.sin(pitch) * c.distance;
    this.baseOffZ = this.offZ = Math.cos(pitch) * c.distance;
  }

  /** 除錯用：把鏡頭拉遠 mult 倍 */
  setZoom(mult: number): void {
    this.zoomMult = mult;
    this.offY = this.baseOffY * mult;
    this.offZ = this.baseOffZ * mult;
    this.camera.far = 200 * mult;
    this.camera.updateProjectionMatrix();
    this.apply();
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  snap(x: number, z: number): void {
    this.menuMode = false;
    this.tx = x;
    this.tz = z;
    this.leadX = 0;
    this.leadZ = 0;
    this.offY = this.baseOffY * this.zoomMult;
    this.offZ = this.baseOffZ * this.zoomMult;
    this.lookY = 0;
    this.lookOffX = 0;
    this.trauma = 0;
    this.apply();
  }

  /** 主畫面特寫展示視角：拉近壓低角度，把角色擺在畫面偏左、右半部留給角色卡與開始鈕 */
  snapMenu(x: number, z: number): void {
    this.menuMode = true;
    this.menuTime = 0;
    this.tx = x;
    this.tz = z;
    this.leadX = 0;
    this.leadZ = 0;
    this.offY = 2.85;
    this.offZ = 5.6;
    this.lookY = 0.88;
    this.lookOffX = 1.15;
    this.trauma = 0;
    this.apply();
  }

  /** 切換主畫面特寫 ↔ 戰鬥 55° 俯視（按開始遊戲時鏡頭會平滑拉遠） */
  setMenuMode(on: boolean): void {
    this.menuMode = on;
    if (on) {
      this.trauma = 0;
      this.leadX = 0;
      this.leadZ = 0;
    }
  }

  /** 加一點震動（0~1，會累加，上限 1） */
  addTrauma(amount: number): void {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  update(px: number, pz: number, moveX: number, moveZ: number, running: boolean, frameDt: number): void {
    const c = CONFIG.camera;
    if (this.menuMode) {
      this.menuTime += frameDt;
      this.tx = damp(this.tx, px, 6, frameDt);
      this.tz = damp(this.tz, pz, 6, frameDt);
      this.offY = damp(this.offY, 2.85, 6, frameDt);
      this.offZ = damp(this.offZ, 5.6, 6, frameDt);
      this.lookY = damp(this.lookY, 0.88, 6, frameDt);
      this.lookOffX = damp(this.lookOffX, 1.15, 6, frameDt);
      this.apply();
      return;
    }
    const lead = running ? c.runLeadDist : 0;
    this.leadX = damp(this.leadX, moveX * lead, c.leadSharpness, frameDt);
    this.leadZ = damp(this.leadZ, moveZ * lead, c.leadSharpness, frameDt);
    this.tx = damp(this.tx, px + this.leadX, c.followSharpness, frameDt);
    this.tz = damp(this.tz, pz + this.leadZ, c.followSharpness, frameDt);
    this.offY = damp(this.offY, this.baseOffY * this.zoomMult, 6.5, frameDt);
    this.offZ = damp(this.offZ, this.baseOffZ * this.zoomMult, 6.5, frameDt);
    this.lookY = damp(this.lookY, 0, 6.5, frameDt);
    this.lookOffX = damp(this.lookOffX, 0, 6.5, frameDt);
    this.trauma = Math.max(0, this.trauma - c.shakeDecay * frameDt);
    this.shakeTime += frameDt;
    this.apply();
  }

  /** 世界座標的點（殭屍腰部高度）是否在畫面內；marginNdc 是額外多留的邊 */
  isOnScreen(x: number, z: number, marginNdc: number): boolean {
    const v = this.tmp.set(x, 0.5, z).project(this.camera);
    if (v.z > 1) return false; // 在鏡頭後方
    const m = 1 + marginNdc;
    return v.x > -m && v.x < m && v.y > -m && v.y < m;
  }

  /**
   * 指向箭頭用：從 (fromX, fromZ) 沿地面往目標走最多 maxDist 公尺，投影那個點。
   * 地面上的直線投影到螢幕還是直線，所以「從起點往這個點」的螢幕方向跟往真正目標一樣，
   * 但這個點一定在鏡頭前面、也不會因為太遠被透視壓扁（遠處目標直接投影方向會偏）。
   * maxDist 要比畫面半寬大（才不會把畫面外的目標誤判成在畫面內），也要小於約 30（鏡頭後方的距離）。
   */
  toScreenToward(
    fromX: number,
    fromZ: number,
    tx: number,
    tz: number,
    y: number,
    maxDist: number,
    out: { x: number; y: number },
  ): void {
    const dx = tx - fromX;
    const dz = tz - fromZ;
    const d = Math.hypot(dx, dz);
    const k = d > maxDist ? maxDist / d : 1;
    this.toScreen(fromX + dx * k, y, fromZ + dz * k, out);
  }

  /**
   * 世界座標 → 螢幕像素座標（浮動文字、指向箭頭用）。
   * 鏡頭是斜俯視，畫面下方（靠鏡頭那側）約 30 公尺外的點會跑到鏡頭後面，
   * 直接投影上下左右會整個顛倒 → 先把它推到鏡頭前一點點再投影：位置會在很遠的畫面外，但方向正確。
   */
  toScreen(x: number, y: number, z: number, out: { x: number; y: number }): void {
    const cam = this.camera;
    const v = this.tmp.set(x, y, z).applyMatrix4(cam.matrixWorldInverse);
    if (v.z > -0.01) v.z = -0.01; // 鏡頭空間看向 -Z；z ≥ 0 = 在鏡頭後方
    v.applyMatrix4(cam.projectionMatrix);
    out.x = (v.x * 0.5 + 0.5) * window.innerWidth;
    out.y = (-v.y * 0.5 + 0.5) * window.innerHeight;
  }

  private apply(): void {
    const sway = this.menuMode ? Math.sin(this.menuTime * 0.65) * 0.28 : 0;
    this.camera.position.set(this.tx + this.lookOffX + sway, this.offY, this.tz + this.offZ);
    this.camera.lookAt(this.tx + this.lookOffX, this.lookY, this.tz);
    if (this.trauma > 0) {
      // 震動：位置左右上下晃＋鏡頭微微歪斜。用幾個不同頻率的正弦疊出不規則的抖動（不用亂數，畫面才不會一格一格跳）
      const c = CONFIG.camera;
      const s = this.trauma * this.trauma;
      const t = this.shakeTime;
      const nx = Math.sin(t * 47) * 0.6 + Math.sin(t * 89 + 1.3) * 0.4;
      const ny = Math.sin(t * 53 + 2.1) * 0.6 + Math.sin(t * 97 + 0.4) * 0.4;
      const nr = Math.sin(t * 61 + 3.7) * 0.7 + Math.sin(t * 113) * 0.3;
      this.camera.translateX(nx * s * c.shakeMaxOffset);
      this.camera.translateY(ny * s * c.shakeMaxOffset);
      this.camera.rotateZ(nr * s * c.shakeMaxRoll);
    }
    this.camera.updateMatrixWorld(); // 讓 isOnScreen 在第一次渲染前就能用
  }
}
