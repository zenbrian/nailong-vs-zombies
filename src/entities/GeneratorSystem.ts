import * as THREE from 'three';
import { CONFIG } from '../config';
import type { ChunkManager } from '../world/ChunkManager';
import type { FlowField } from '../world/FlowField';
import { boltGeometry, outlineMaterial, toonMaterial } from '../world/toon';
import type { Player } from './Player';

const BROKEN = 0;
const REPAIR = 1;
const DONE = 2;

/** 一台發電機（場上最多幾台，直接各自一個 Group，不用合批） */
interface Gen {
  x: number;
  z: number;
  state: number;
  /** 修理進度（秒；有人在圈內才會累積） */
  t: number;
  /** 這一步有沒有人守在圈內（沒有 = 進度暫停） */
  hold: boolean;
  group: THREE.Group;
  bolt: THREE.Mesh;
  ring: THREE.Mesh;
  halo: THREE.Mesh;
  lamp: THREE.Mesh;
  /** 下次冒火花的倒數 */
  sparkT: number;
  /** 還沒開始修時剩幾秒消失（開始修之後不會消失） */
  life: number;
}

export interface GeneratorHooks {
  /** 開始修：Game 開始持續叫殭屍、播廣播 */
  start(x: number, z: number): void;
  /** 修好：Game 給升級、播特效 */
  repaired(x: number, z: number): void;
  /** 壞掉的發電機冒火花 */
  spark(x: number, z: number): void;
}

/**
 * 發電機：像補品一樣，新載入的區塊有機率出現一台壞掉的發電機（暗色、冒火花、頭上有 ⚡）。
 * 走進地上的圓圈就開始修 → 有人站在圈內時進度往前走、離開就暫停（不倒退），同時 Game 在周圍分批叫殭屍（horde = HORDE_GEN）
 * → 守滿 holdTime 秒就修好 → 升一級。一次只能修一台；Boss 戰期間不會生成、不能開始修，進度也不會走。
 */
export class GeneratorSystem {
  private readonly gens: Gen[] = [];
  private readonly pending: number[] = [];
  private lastSpawnAt = -Infinity;
  /** 單人模式才開（Game 設定） */
  enabled = true;

  private readonly mats: {
    base: THREE.Material;
    body: THREE.MeshToonMaterial;
    bodyOn: THREE.MeshToonMaterial;
    tank: THREE.Material;
    pipe: THREE.Material;
    outline: THREE.Material;
    bolt: THREE.Material;
    lampOff: THREE.MeshBasicMaterial;
    lampOn: THREE.MeshBasicMaterial;
    lampDark: THREE.MeshBasicMaterial;
  };
  private readonly geos: {
    base: THREE.BufferGeometry;
    body: THREE.BufferGeometry;
    tank: THREE.BufferGeometry;
    pipe: THREE.BufferGeometry;
    lamp: THREE.BufferGeometry;
    bolt: THREE.BufferGeometry;
    ring: THREE.BufferGeometry;
    halo: THREE.BufferGeometry;
  };

  constructor(
    private readonly scene: THREE.Scene,
    private readonly chunks: ChunkManager,
    private readonly flow?: FlowField,
  ) {
    this.mats = {
      base: toonMaterial(0x2b2f36),
      body: toonMaterial(0x59616b),
      bodyOn: toonMaterial(0xf2c14e),
      tank: toonMaterial(0x8f3a2c),
      pipe: toonMaterial(0x3a3f47),
      outline: outlineMaterial(0x0b0d12),
      bolt: toonMaterial(0xffd23f),
      lampOff: new THREE.MeshBasicMaterial({ color: 0xff3b3b }),
      lampOn: new THREE.MeshBasicMaterial({ color: 0x7dff8a }),
      lampDark: new THREE.MeshBasicMaterial({ color: 0x301012 }),
    };
    const R = CONFIG.generator.ringRadius;
    this.geos = {
      base: new THREE.BoxGeometry(2.3, 0.35, 1.5),
      body: new THREE.BoxGeometry(1.9, 1.1, 1.25),
      tank: new THREE.CylinderGeometry(0.36, 0.36, 1.6, 12).rotateZ(Math.PI / 2),
      pipe: new THREE.CylinderGeometry(0.11, 0.13, 0.8, 8),
      lamp: new THREE.BoxGeometry(0.26, 0.26, 0.06),
      bolt: boltGeometry(0.9),
      ring: new THREE.RingGeometry(R - 0.22, R, 64).rotateX(-Math.PI / 2),
      halo: new THREE.CircleGeometry(R * 0.9, 48).rotateX(-Math.PI / 2),
    };
    chunks.onChunkActivated((cx, cz) => {
      if (this.enabled) this.pending.push(cx, cz);
    });
  }

  reset(): void {
    for (const g of this.gens) this.scene.remove(g.group);
    this.gens.length = 0;
    this.pending.length = 0;
    this.lastSpawnAt = -Infinity;
  }

  /** 正在修的那台（沒有就 null） */
  get repairing(): { readonly x: number; readonly z: number; readonly t: number; readonly hold: boolean } | null {
    for (const g of this.gens) if (g.state === REPAIR) return g;
    return null;
  }

  /** 離 (x, z) 最近、還沒修好的發電機（給畫面邊緣的箭頭）；正在修的優先 */
  nearestBroken(x: number, z: number, out: { x: number; z: number }): boolean {
    let best = Infinity;
    for (const g of this.gens) {
      if (g.state === DONE) continue;
      const d = g.state === REPAIR ? -1 : (g.x - x) ** 2 + (g.z - z) ** 2;
      if (d < best) {
        best = d;
        out.x = g.x;
        out.z = g.z;
      }
    }
    return best < Infinity;
  }

  /** 除錯：在 (x, z) 直接放一台 */
  debugPlace(x: number, z: number): void {
    this.add(x, z);
  }

  /** 離 (x, z) 最近的玩家的距離平方 */
  private nearest2(x: number, z: number, ps: readonly Player[]): number {
    let best = Infinity;
    for (const q of ps) best = Math.min(best, (q.x - x) ** 2 + (q.z - z) ** 2);
    return best;
  }

  /**
   * 每步（單人／房主）：處理新區塊的生成、移除太遠的、判斷有沒有人走進圓圈開始修、修理進度。
   * ps = 線上的玩家（任何一個還站著的人在圈內都算）；
   * canSpawn = 現在能不能生成／開始修／累積進度（Boss 戰期間不行）
   */
  update(dt: number, time: number, ps: readonly Player[], canSpawn: boolean, hooks: GeneratorHooks): void {
    const C = CONFIG.generator;
    // 1. 新區塊擲骰子
    if (canSpawn && C.enabled) this.processChunks(time, ps);
    this.pending.length = 0;

    const R2 = C.ringRadius * C.ringRadius;
    for (let k = this.gens.length - 1; k >= 0; k--) {
      const g = this.gens[k];
      // 2. 還沒修的：生成後 lifetime 秒沒人來修就消失（跟距離無關）；修好的：離所有人都太遠就移除
      if (g.state === BROKEN && canSpawn) g.life -= dt; // Boss 戰期間不能修，也不倒數
      const expired = g.state === BROKEN && g.life <= 0;
      const farDone = g.state === DONE && this.nearest2(g.x, g.z, ps) > C.despawnDist * C.despawnDist;
      if (expired || farDone) {
        this.scene.remove(g.group);
        this.gens.splice(k, 1);
        continue;
      }
      if (g.state === BROKEN) {
        // 3. 有人走進圓圈：開始修（一次只能修一台）
        if (canSpawn && this.inRing(g, ps, R2) && !this.repairing) {
          g.state = REPAIR;
          g.t = 0;
          g.hold = true;
          hooks.start(g.x, g.z);
        }
      } else if (g.state === REPAIR) {
        // 4. 有人守在圈內才累積進度；守滿就修好
        g.hold = canSpawn && this.inRing(g, ps, R2);
        if (g.hold) g.t += dt;
        if (g.t >= C.holdTime) {
          g.state = DONE;
          g.hold = false;
          hooks.repaired(g.x, g.z);
        }
      }
    }
  }

  private inRing(g: Gen, ps: readonly Player[], R2: number): boolean {
    return ps.some((q) => q.targetable && (q.x - g.x) ** 2 + (q.z - g.z) ** 2 <= R2);
  }

  /** 玩家不能穿過發電機本體 */
  collide(p: { x: number; z: number }, radius: number): void {
    const R = CONFIG.generator.bodyRadius + radius;
    for (const g of this.gens) {
      const dx = p.x - g.x;
      const dz = p.z - g.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= R * R) continue;
      const d = Math.sqrt(d2) || 0.0001;
      p.x = g.x + (dx / d) * R;
      p.z = g.z + (dz / d) * R;
    }
  }

  /** 壞掉的發電機冒火花（每台機器自己演，只演自己附近的） */
  tickFx(dt: number, px: number, pz: number, hooks: Pick<GeneratorHooks, 'spark'>): void {
    for (const g of this.gens) {
      if (g.state !== BROKEN) continue;
      g.sparkT -= dt;
      if (g.sparkT > 0) continue;
      g.sparkT = 1.2 + Math.random() * 1.8;
      if ((g.x - px) ** 2 + (g.z - pz) ** 2 < 40 * 40) hooks.spark(g.x, g.z);
    }
  }

  /** 房主 → 隊友：場上的發電機 [x, z, state, 進度秒, 有沒有人守, ...] */
  netView(): number[] {
    const out: number[] = [];
    for (const g of this.gens) {
      out.push(Math.round(g.x * 10) / 10, Math.round(g.z * 10) / 10, g.state, Math.round(g.t * 10) / 10, g.hold ? 1 : 0);
    }
    return out;
  }

  /** 隊友：照房主的清單增減發電機（位置相同的視為同一台） */
  applyNet(v: unknown): void {
    if (!Array.isArray(v)) return;
    const list: { x: number; z: number; s: number; t: number; h: boolean }[] = [];
    for (let k = 0; k + 4 < v.length && list.length < 16; k += 5) {
      const x = Number(v[k]);
      const z = Number(v[k + 1]);
      const s = Number(v[k + 2]) | 0;
      const t = Math.max(0, Math.min(CONFIG.generator.holdTime, Number(v[k + 3]) || 0));
      if (Number.isFinite(x) && Number.isFinite(z) && s >= BROKEN && s <= DONE) list.push({ x, z, s, t, h: v[k + 4] === 1 });
    }
    for (let k = this.gens.length - 1; k >= 0; k--) {
      const g = this.gens[k];
      const m = list.findIndex((q) => Math.abs(q.x - g.x) < 0.3 && Math.abs(q.z - g.z) < 0.3);
      if (m < 0) {
        this.scene.remove(g.group);
        this.gens.splice(k, 1);
        continue;
      }
      g.state = list[m].s;
      g.t = list[m].t;
      g.hold = list[m].h;
      list.splice(m, 1);
    }
    for (const q of list) {
      this.add(q.x, q.z);
      const g = this.gens[this.gens.length - 1];
      g.state = q.s;
      g.t = q.t;
      g.hold = q.h;
    }
  }

  private processChunks(time: number, ps: readonly Player[]): void {
    const C = CONFIG.generator;
    const size = CONFIG.world.chunkSize;
    for (let k = 0; k < this.pending.length; k += 2) {
      if (time < C.firstAt || time - this.lastSpawnAt < C.minGap) return;
      let broken = 0;
      for (const g of this.gens) if (g.state !== DONE) broken++;
      if (broken >= C.maxBroken) return;
      if (Math.random() >= C.chunkChance) continue;
      const cx = this.pending[k];
      const cz = this.pending[k + 1];
      for (let r = 0; r < 10; r++) {
        const x = (cx + (Math.random() - 0.5) * 0.7) * size;
        const z = (cz + (Math.random() - 0.5) * 0.7) * size;
        if (this.nearest2(x, z, ps) < C.minPlayerDist * C.minPlayerDist) continue;
        if (this.chunks.isBlocked(x, z, C.bodyRadius + 1.4)) continue;
        if (this.flow && !this.flow.isReachable(x, z)) continue;
        if (this.gens.some((g) => (g.x - x) ** 2 + (g.z - z) ** 2 < C.minApart * C.minApart)) continue;
        this.add(x, z);
        this.lastSpawnAt = time;
        break;
      }
    }
  }

  private add(x: number, z: number): void {
    const m = this.mats;
    const G = this.geos;
    const group = new THREE.Group();
    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, y: number, outline = true): THREE.Mesh => {
      const o = new THREE.Mesh(geo, mat);
      o.position.y = y;
      group.add(o);
      if (outline) {
        // 描邊掛在本體底下，跟著一起動
        const ol = new THREE.Mesh(geo, m.outline);
        ol.scale.setScalar(1.07);
        o.add(ol);
      }
      return o;
    };
    mesh(G.base, m.base, 0.18);
    const body = mesh(G.body, m.body, 0.9);
    body.name = 'body';
    mesh(G.tank, m.tank, 1.82);
    const pipe = mesh(G.pipe, m.pipe, 1.75);
    pipe.position.set(0.7, 1.75, -0.35);
    const lamp = mesh(G.lamp, m.lampOff, 1.05, false);
    lamp.position.set(-0.55, 1.05, 0.64);
    const bolt = mesh(G.bolt, m.bolt, 3.3);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.6, depthWrite: false });
    const ring = new THREE.Mesh(G.ring, ringMat);
    ring.position.y = 0.06;
    ring.renderOrder = 2;
    group.add(ring);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0xffd23f,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const halo = new THREE.Mesh(G.halo, haloMat);
    halo.position.y = 0.05;
    halo.renderOrder = 1;
    group.add(halo);
    group.position.set(x, 0, z);
    group.rotation.y = Math.random() * Math.PI * 2;
    this.scene.add(group);
    this.gens.push({ x, z, state: BROKEN, t: 0, hold: false, group, bolt, ring, halo, lamp, sparkT: 0.5, life: CONFIG.generator.lifetime });
  }

  render(timeSec: number): void {
    for (const g of this.gens) {
      const ringMat = g.ring.material as THREE.MeshBasicMaterial;
      const haloMat = g.halo.material as THREE.MeshBasicMaterial;
      const body = g.group.getObjectByName('body') as THREE.Mesh;
      if (g.state === BROKEN) {
        // 快消失時 ⚡ 一閃一閃（越接近越快）
        const warn = CONFIG.generator.expireWarn;
        g.bolt.visible = g.life > warn || Math.sin(timeSec * (g.life > warn / 2 ? 10 : 20)) > -0.2;
        g.bolt.rotation.y = timeSec * 2.2;
        g.bolt.position.y = 3.3 + Math.sin(timeSec * 3) * 0.18;
        g.ring.visible = true;
        ringMat.color.setHex(0xffd23f);
        ringMat.opacity = 0.45 + Math.sin(timeSec * 4) * 0.2;
        haloMat.opacity = 0;
        g.halo.scale.setScalar(1);
        // 紅燈一閃一閃
        g.lamp.material = Math.sin(timeSec * 9) > 0 ? this.mats.lampOff : this.mats.lampDark;
      } else if (g.state === REPAIR) {
        g.bolt.visible = true;
        g.bolt.rotation.y = timeSec * 6;
        g.bolt.position.y = 3.3;
        g.ring.visible = true;
        // 地上的光圈從中間往外長，長滿 = 修好；沒人守時圈變紅、光圈變暗
        const frac = Math.min(1, g.t / CONFIG.generator.holdTime);
        g.halo.scale.setScalar(Math.max(0.04, frac) / 0.9);
        ringMat.color.setHex(g.hold ? 0xff8a3a : 0xff3b3b);
        ringMat.opacity = g.hold ? 0.55 + Math.sin(timeSec * 10) * 0.3 : 0.35 + Math.sin(timeSec * 5) * 0.25;
        haloMat.color.setHex(0xffb347);
        haloMat.opacity = g.hold ? 0.22 + Math.sin(timeSec * 10) * 0.05 : 0.1;
        g.lamp.material = Math.sin(timeSec * 18) > 0 ? this.mats.lampOff : this.mats.lampOn;
      } else {
        g.bolt.visible = false;
        g.ring.visible = false;
        body.material = this.mats.bodyOn;
        g.halo.scale.setScalar(1);
        haloMat.color.setHex(0xffd23f);
        haloMat.opacity = 0.16 + Math.sin(timeSec * 2) * 0.04;
        g.lamp.material = this.mats.lampOn;
      }
    }
  }
}
