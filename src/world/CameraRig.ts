import * as THREE from 'three';
import { CONFIG } from '../config';
import { damp } from '../core/math';

/** 俯瞰鏡頭：平滑跟隨玩家，奔跑時稍微往前看 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  private readonly baseOffY: number;
  private readonly baseOffZ: number;
  private offY: number;
  private offZ: number;
  private tx = 0;
  private tz = 0;
  private leadX = 0;
  private leadZ = 0;
  private readonly tmp = new THREE.Vector3();

  constructor(aspect: number) {
    const c = CONFIG.camera;
    this.camera = new THREE.PerspectiveCamera(c.fov, aspect, 0.5, 200);
    const pitch = THREE.MathUtils.degToRad(c.pitchDeg);
    this.baseOffY = this.offY = Math.sin(pitch) * c.distance;
    this.baseOffZ = this.offZ = Math.cos(pitch) * c.distance;
  }

  /** 除錯用：把鏡頭拉遠 mult 倍 */
  setZoom(mult: number): void {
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
    this.tx = x;
    this.tz = z;
    this.leadX = 0;
    this.leadZ = 0;
    this.apply();
  }

  update(px: number, pz: number, moveX: number, moveZ: number, running: boolean, frameDt: number): void {
    const c = CONFIG.camera;
    const lead = running ? c.runLeadDist : 0;
    this.leadX = damp(this.leadX, moveX * lead, c.leadSharpness, frameDt);
    this.leadZ = damp(this.leadZ, moveZ * lead, c.leadSharpness, frameDt);
    this.tx = damp(this.tx, px + this.leadX, c.followSharpness, frameDt);
    this.tz = damp(this.tz, pz + this.leadZ, c.followSharpness, frameDt);
    this.apply();
  }

  /** 世界座標的點（殭屍腰部高度）是否在畫面內；marginNdc 是額外多留的邊 */
  isOnScreen(x: number, z: number, marginNdc: number): boolean {
    const v = this.tmp.set(x, 0.5, z).project(this.camera);
    if (v.z > 1) return false; // 在鏡頭後方
    const m = 1 + marginNdc;
    return v.x > -m && v.x < m && v.y > -m && v.y < m;
  }

  /** 世界座標 → 螢幕像素座標（給浮動文字用） */
  toScreen(x: number, y: number, z: number, out: { x: number; y: number }): void {
    const v = this.tmp.set(x, y, z).project(this.camera);
    out.x = (v.x * 0.5 + 0.5) * window.innerWidth;
    out.y = (-v.y * 0.5 + 0.5) * window.innerHeight;
  }

  private apply(): void {
    this.camera.position.set(this.tx, this.offY, this.tz + this.offZ);
    this.camera.lookAt(this.tx, 0, this.tz);
    this.camera.updateMatrixWorld(); // 讓 isOnScreen 在第一次渲染前就能用
  }
}
