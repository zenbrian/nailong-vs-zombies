/**
 * 多人模式的二進位封包（走「不保證送達」的資料通道，丟了就等下一份）。
 *
 * 房主 → 隊友：快照（每秒 20 次）
 *   u8 1 | u32 seq | f32 time | f32 ox | f32 oz | u8 flags(bit0 屍潮預告) | u8 nPlayers | u16 nPickups | u16 nEnemies
 *   玩家 × n：u8 slot | f32 x | f32 z | u8 yaw | u8 flags | u8 hp | u8 energy | u8 revive | u8 downCount | i8 moveX | i8 moveZ | i8 aimX | i8 aimZ | u16 level | u16 kills
 *   補給 × n：u8 type | i16 x | i16 z（相對 ox/oz，×16）
 *   殭屍 × n：u32 id | i16 x | i16 z | u8 yaw | u8 kind | u8 flags | u8 hp | u8 anim（13 bytes）
 *
 * 隊友 → 房主：自己的狀態（每秒 30 次）
 *   u8 2 | f32 x | f32 z | u8 yaw | u8 flags | f32 hp | f32 maxHp | u8 energy | u8 downCount | i8 moveX | i8 moveZ | i8 aimX | i8 aimZ | u16 level | u16 kills
 *
 * 玩家 flags：bit0 倒地、1 選卡中、2 奔跑、3 瞄準、4 移動中、5 斷線中
 */

export const PKT_SNAPSHOT = 1;
export const PKT_STATE = 2;

export const PF_DOWNED = 1;
export const PF_CHOOSING = 2;
export const PF_RUNNING = 4;
export const PF_AIMING = 8;
export const PF_MOVING = 16;
export const PF_OFFLINE = 32;

const POS_SCALE = 16; // 1/16 公尺；i16 → ±2047 公尺

export interface NetPlayerState {
  slot: number;
  x: number;
  z: number;
  yaw: number;
  flags: number;
  /** 0~1 */
  hpFrac: number;
  energyFrac: number;
  revive: number;
  downCount: number;
  moveX: number;
  moveZ: number;
  aimX: number;
  aimZ: number;
  level: number;
  kills: number;
}

export function createPlayerState(): NetPlayerState {
  return {
    slot: 0,
    x: 0,
    z: 0,
    yaw: 0,
    flags: 0,
    hpFrac: 1,
    energyFrac: 1,
    revive: 0,
    downCount: 0,
    moveX: 0,
    moveZ: 0,
    aimX: 0,
    aimZ: 0,
    level: 1,
    kills: 0,
  };
}

const TAU = Math.PI * 2;
function yawToByte(yaw: number): number {
  const u = (((yaw % TAU) + TAU) % TAU) / TAU;
  return Math.round(u * 256) & 255;
}
function byteToYaw(b: number): number {
  const y = (b / 256) * TAU;
  return y > Math.PI ? y - TAU : y;
}
function toI8(v: number): number {
  return Math.max(-127, Math.min(127, Math.round(v * 127)));
}
function toU8Frac(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}
function toI16(v: number): number {
  return Math.max(-32767, Math.min(32767, Math.round(v * POS_SCALE)));
}

/** 快照寫入器：重複使用同一塊緩衝區，零配置 */
export class SnapshotWriter {
  private buf = new ArrayBuffer(16384);
  private view = new DataView(this.buf);
  private off = 0;
  private ox = 0;
  private oz = 0;
  private countsAt = 0;
  private nPlayers = 0;
  private nPickups = 0;
  private nEnemies = 0;

  begin(seq: number, time: number, ox: number, oz: number, flags: number): void {
    this.ox = Math.round(ox);
    this.oz = Math.round(oz);
    const v = this.view;
    v.setUint8(0, PKT_SNAPSHOT);
    v.setUint32(1, seq >>> 0);
    v.setFloat32(5, time);
    v.setFloat32(9, this.ox);
    v.setFloat32(13, this.oz);
    v.setUint8(17, flags);
    this.countsAt = 18;
    this.off = 18 + 5; // u8 + u16 + u16
    this.nPlayers = this.nPickups = this.nEnemies = 0;
  }

  private ensure(n: number): void {
    if (this.off + n <= this.buf.byteLength) return;
    const nb = new ArrayBuffer(this.buf.byteLength * 2);
    new Uint8Array(nb).set(new Uint8Array(this.buf));
    this.buf = nb;
    this.view = new DataView(nb);
  }

  /** 玩家要在補給與殭屍之前寫 */
  player(p: NetPlayerState): void {
    this.ensure(24);
    const v = this.view;
    let o = this.off;
    v.setUint8(o, p.slot);
    v.setFloat32(o + 1, p.x);
    v.setFloat32(o + 5, p.z);
    v.setUint8(o + 9, yawToByte(p.yaw));
    v.setUint8(o + 10, p.flags);
    v.setUint8(o + 11, toU8Frac(p.hpFrac));
    v.setUint8(o + 12, toU8Frac(p.energyFrac));
    v.setUint8(o + 13, toU8Frac(p.revive));
    v.setUint8(o + 14, Math.min(255, p.downCount));
    v.setInt8(o + 15, toI8(p.moveX));
    v.setInt8(o + 16, toI8(p.moveZ));
    v.setInt8(o + 17, toI8(p.aimX));
    v.setInt8(o + 18, toI8(p.aimZ));
    v.setUint16(o + 19, Math.min(65535, p.level));
    v.setUint16(o + 21, Math.min(65535, p.kills));
    o += 23;
    this.off = o;
    this.nPlayers++;
  }

  pickup(type: number, x: number, z: number): void {
    this.ensure(5);
    const v = this.view;
    v.setUint8(this.off, type);
    v.setInt16(this.off + 1, toI16(x - this.ox));
    v.setInt16(this.off + 3, toI16(z - this.oz));
    this.off += 5;
    this.nPickups++;
  }

  enemy(id: number, x: number, z: number, yaw: number, kind: number, flags: number, hpFrac: number, anim: number): void {
    this.ensure(13);
    const v = this.view;
    const o = this.off;
    v.setUint32(o, id >>> 0);
    v.setInt16(o + 4, toI16(x - this.ox));
    v.setInt16(o + 6, toI16(z - this.oz));
    v.setUint8(o + 8, yawToByte(yaw));
    v.setUint8(o + 9, kind);
    v.setUint8(o + 10, flags);
    // 活著的殭屍至少顯示 1，不然隊友那邊會當成已經死了
    v.setUint8(o + 11, Math.max(1, toU8Frac(hpFrac)));
    v.setUint8(o + 12, anim);
    this.off += 13;
    this.nEnemies++;
  }

  /** 結束並回傳這份快照（新的複本，可以直接送出） */
  finish(): ArrayBuffer {
    const v = this.view;
    v.setUint8(this.countsAt, this.nPlayers);
    v.setUint16(this.countsAt + 1, this.nPickups);
    v.setUint16(this.countsAt + 3, this.nEnemies);
    return this.buf.slice(0, this.off);
  }
}

/** 快照讀出來的結果（隊友端重複使用同一份） */
export class SnapshotData {
  seq = 0;
  time = 0;
  flags = 0;
  players: NetPlayerState[] = [];
  nPlayers = 0;
  nPickups = 0;
  pickupType = new Uint8Array(256);
  pickupX = new Float32Array(256);
  pickupZ = new Float32Array(256);
  nEnemies = 0;
  enemyId = new Uint32Array(1024);
  enemyX = new Float32Array(1024);
  enemyZ = new Float32Array(1024);
  enemyYaw = new Float32Array(1024);
  enemyKind = new Uint8Array(1024);
  enemyFlags = new Uint8Array(1024);
  enemyHp = new Uint8Array(1024);
  enemyAnim = new Uint8Array(1024);

  /** 讀入一份快照；格式不對回傳 false */
  read(buf: ArrayBuffer): boolean {
    if (buf.byteLength < 23) return false;
    const v = new DataView(buf);
    if (v.getUint8(0) !== PKT_SNAPSHOT) return false;
    this.seq = v.getUint32(1);
    this.time = v.getFloat32(5);
    const ox = v.getFloat32(9);
    const oz = v.getFloat32(13);
    this.flags = v.getUint8(17);
    const np = v.getUint8(18);
    const nk = v.getUint16(19);
    const ne = v.getUint16(21);
    if (buf.byteLength < 23 + np * 23 + nk * 5 + ne * 13) return false;
    let o = 23;
    while (this.players.length < np) this.players.push(createPlayerState());
    for (let i = 0; i < np; i++) {
      const p = this.players[i];
      p.slot = v.getUint8(o);
      p.x = v.getFloat32(o + 1);
      p.z = v.getFloat32(o + 5);
      p.yaw = byteToYaw(v.getUint8(o + 9));
      p.flags = v.getUint8(o + 10);
      p.hpFrac = v.getUint8(o + 11) / 255;
      p.energyFrac = v.getUint8(o + 12) / 255;
      p.revive = v.getUint8(o + 13) / 255;
      p.downCount = v.getUint8(o + 14);
      p.moveX = v.getInt8(o + 15) / 127;
      p.moveZ = v.getInt8(o + 16) / 127;
      p.aimX = v.getInt8(o + 17) / 127;
      p.aimZ = v.getInt8(o + 18) / 127;
      p.level = v.getUint16(o + 19);
      p.kills = v.getUint16(o + 21);
      o += 23;
    }
    this.nPlayers = np;
    if (this.pickupType.length < nk) {
      this.pickupType = new Uint8Array(nk);
      this.pickupX = new Float32Array(nk);
      this.pickupZ = new Float32Array(nk);
    }
    for (let i = 0; i < nk; i++) {
      this.pickupType[i] = v.getUint8(o);
      this.pickupX[i] = ox + v.getInt16(o + 1) / POS_SCALE;
      this.pickupZ[i] = oz + v.getInt16(o + 3) / POS_SCALE;
      o += 5;
    }
    this.nPickups = nk;
    if (this.enemyId.length < ne) {
      this.enemyId = new Uint32Array(ne);
      this.enemyX = new Float32Array(ne);
      this.enemyZ = new Float32Array(ne);
      this.enemyYaw = new Float32Array(ne);
      this.enemyKind = new Uint8Array(ne);
      this.enemyFlags = new Uint8Array(ne);
      this.enemyHp = new Uint8Array(ne);
      this.enemyAnim = new Uint8Array(ne);
    }
    for (let i = 0; i < ne; i++) {
      this.enemyId[i] = v.getUint32(o);
      this.enemyX[i] = ox + v.getInt16(o + 4) / POS_SCALE;
      this.enemyZ[i] = oz + v.getInt16(o + 6) / POS_SCALE;
      this.enemyYaw[i] = byteToYaw(v.getUint8(o + 8));
      this.enemyKind[i] = v.getUint8(o + 9);
      this.enemyFlags[i] = v.getUint8(o + 10);
      this.enemyHp[i] = v.getUint8(o + 11);
      this.enemyAnim[i] = v.getUint8(o + 12);
      o += 13;
    }
    this.nEnemies = ne;
    return true;
  }
}

/** 隊友 → 房主：自己的狀態 */
export interface ClientState {
  x: number;
  z: number;
  yaw: number;
  flags: number;
  hp: number;
  maxHp: number;
  energyFrac: number;
  downCount: number;
  moveX: number;
  moveZ: number;
  aimX: number;
  aimZ: number;
  level: number;
  kills: number;
}

export function encodeClientState(s: ClientState): ArrayBuffer {
  const buf = new ArrayBuffer(32);
  const v = new DataView(buf);
  v.setUint8(0, PKT_STATE);
  v.setFloat32(1, s.x);
  v.setFloat32(5, s.z);
  v.setUint8(9, yawToByte(s.yaw));
  v.setUint8(10, s.flags);
  v.setFloat32(11, s.hp);
  v.setFloat32(15, s.maxHp);
  v.setUint8(19, toU8Frac(s.energyFrac));
  v.setUint8(20, Math.min(255, s.downCount));
  v.setInt8(21, toI8(s.moveX));
  v.setInt8(22, toI8(s.moveZ));
  v.setInt8(23, toI8(s.aimX));
  v.setInt8(24, toI8(s.aimZ));
  v.setUint16(25, Math.min(65535, s.level));
  v.setUint16(27, Math.min(65535, s.kills));
  return buf;
}

export function decodeClientState(buf: ArrayBuffer, out: ClientState): boolean {
  if (buf.byteLength < 29) return false;
  const v = new DataView(buf);
  if (v.getUint8(0) !== PKT_STATE) return false;
  out.x = v.getFloat32(1);
  out.z = v.getFloat32(5);
  out.yaw = byteToYaw(v.getUint8(9));
  out.flags = v.getUint8(10);
  out.hp = v.getFloat32(11);
  out.maxHp = v.getFloat32(15);
  out.energyFrac = v.getUint8(19) / 255;
  out.downCount = v.getUint8(20);
  out.moveX = v.getInt8(21) / 127;
  out.moveZ = v.getInt8(22) / 127;
  out.aimX = v.getInt8(23) / 127;
  out.aimZ = v.getInt8(24) / 127;
  out.level = v.getUint16(25);
  out.kills = v.getUint16(27);
  return Number.isFinite(out.x) && Number.isFinite(out.z) && Number.isFinite(out.hp);
}

export function createClientState(): ClientState {
  return {
    x: 0,
    z: 0,
    yaw: 0,
    flags: 0,
    hp: 1,
    maxHp: 1,
    energyFrac: 1,
    downCount: 0,
    moveX: 0,
    moveZ: 0,
    aimX: 0,
    aimZ: 0,
    level: 1,
    kills: 0,
  };
}
