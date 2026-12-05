import * as THREE from 'three';

/** 地上的預警／範圍圖形：紅色預警（底色＋隨時間長滿的填色）、震波環、酸液池 */
export type DecalShape = 'circle' | 'lane' | 'cone' | 'ring';

export interface Decal {
  active: boolean;
  shape: DecalShape;
  x: number;
  z: number;
  /** 朝向（跟殭屍 yaw 一樣：sin = x、cos = z） */
  a: number;
  /** 圓／扇形／環的半徑 */
  r: number;
  /** 長條的長度與寬度 */
  len: number;
  w: number;
  /** 扇形半角 */
  half: number;
  /** 填色進度 0..1（< 0 = 不畫填色） */
  fill: number;
  /** 底色不透明度 */
  opacity: number;
  color: number;
  /** 上一次設定的顏色（換色時才寫入材質） */
  shownColor: number;
  /** 0 = 不閃；> 0 = 閃爍速度 */
  pulse: number;
  area: THREE.Mesh;
  fillMesh: THREE.Mesh;
  areaMat: THREE.MeshBasicMaterial;
  fillMat: THREE.MeshBasicMaterial;
}

export const TELE_RED = 0xff2a2a;
export const ACID_GREEN = 0x7dff3a;
export const SHOCK_ORANGE = 0xffb040;
export const STUN_YELLOW = 0xffe14a;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  return g.rotateX(-Math.PI / 2);
}

/**
 * 預警圖形的物件池：要用時 take()、用完 release()，每幀 render() 依狀態擺好位置。
 * 形狀都是半徑 1／長度 1 的幾何，用 scale 放大，所以同一種形狀共用幾何。
 */
export class BossTelegraph {
  private readonly pool: Decal[] = [];
  private readonly circleGeo = flat(new THREE.CircleGeometry(1, 48));
  private readonly ringGeo = flat(new THREE.RingGeometry(0.9, 1, 64));
  // 長條：從原點往 +z 延伸 1
  private readonly laneGeo = flat(new THREE.PlaneGeometry(1, 1)).translate(0, 0, 0.5);
  private readonly coneGeos = new Map<number, THREE.BufferGeometry>();

  constructor(private readonly scene: THREE.Scene) {}

  private coneGeo(half: number): THREE.BufferGeometry {
    const key = Math.round(half * 100);
    let g = this.coneGeos.get(key);
    if (!g) {
      // CircleGeometry 的角度從 +x 往 +y 量；躺平後 +y 變成 -z，所以朝 +z 的扇形中心在 -π/2
      g = flat(new THREE.CircleGeometry(1, 32, -Math.PI / 2 - half, half * 2));
      this.coneGeos.set(key, g);
    }
    return g;
  }

  take(shape: DecalShape, color = TELE_RED): Decal {
    let d = this.pool.find((q) => !q.active);
    if (!d) {
      const mk = (o: number): THREE.MeshBasicMaterial =>
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: o, depthWrite: false, side: THREE.DoubleSide });
      const areaMat = mk(0.2);
      const fillMat = mk(0.38);
      const area = new THREE.Mesh(this.circleGeo, areaMat);
      const fillMesh = new THREE.Mesh(this.circleGeo, fillMat);
      area.renderOrder = 2;
      fillMesh.renderOrder = 3;
      area.visible = fillMesh.visible = false;
      this.scene.add(area, fillMesh);
      d = {
        active: false,
        shape,
        x: 0,
        z: 0,
        a: 0,
        r: 1,
        len: 1,
        w: 1,
        half: 0.5,
        fill: 0,
        opacity: 0.2,
        color,
        shownColor: color,
        pulse: 0,
        area,
        fillMesh,
        areaMat,
        fillMat,
      };
      this.pool.push(d);
    }
    d.active = true;
    d.shape = shape;
    d.fill = shape === 'ring' ? -1 : 0;
    d.opacity = shape === 'ring' ? 0.85 : 0.2;
    d.color = color;
    d.pulse = 0;
    d.a = 0;
    return d;
  }

  release(d: Decal | null): null {
    if (d) {
      d.active = false;
      d.area.visible = d.fillMesh.visible = false;
    }
    return null;
  }

  releaseAll(): void {
    for (const d of this.pool) this.release(d);
  }

  /** 目前畫在地上的圖形（多人同步用） */
  forEachActive(cb: (d: Decal) => void): void {
    for (const d of this.pool) if (d.active) cb(d);
  }

  render(timeSec: number): void {
    for (const d of this.pool) {
      if (!d.active) continue;
      if (d.shownColor !== d.color) {
        d.shownColor = d.color;
        d.areaMat.color.setHex(d.color);
        d.fillMat.color.setHex(d.color);
      }
      const geo =
        d.shape === 'circle' ? this.circleGeo : d.shape === 'ring' ? this.ringGeo : d.shape === 'lane' ? this.laneGeo : this.coneGeo(d.half);
      d.area.geometry = geo;
      d.fillMesh.geometry = geo;
      const y = d.shape === 'ring' ? 0.09 : 0.07;
      d.area.position.set(d.x, y, d.z);
      d.fillMesh.position.set(d.x, y + 0.005, d.z);
      d.area.rotation.set(0, d.a, 0);
      d.fillMesh.rotation.set(0, d.a, 0);
      const f = Math.max(0, Math.min(1, d.fill));
      if (d.shape === 'lane') {
        d.area.scale.set(d.w, 1, d.len);
        d.fillMesh.scale.set(d.w, 1, Math.max(0.001, d.len * f));
      } else {
        d.area.scale.set(d.r, 1, d.r);
        d.fillMesh.scale.set(Math.max(0.001, d.r * f), 1, Math.max(0.001, d.r * f));
      }
      const pulse = d.pulse > 0 ? 0.75 + 0.25 * Math.sin(timeSec * d.pulse) : 1;
      d.areaMat.opacity = d.opacity * pulse;
      d.area.visible = true;
      d.fillMesh.visible = d.fill >= 0;
    }
  }
}
