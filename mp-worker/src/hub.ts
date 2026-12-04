/**
 * 多人模式的「傳話站」邏輯（Cloudflare Durable Object 與本地開發伺服器共用）。
 *
 * 只做三件事，沒有任何遊戲邏輯：
 *  1. 房間列表：只回傳「跟你同一個 Wi-Fi」（對外位址相同）的房間
 *  2. 房號：建房時配一組 4 碼房號，加入時用房號找房主
 *  3. 牽線：轉送 WebRTC 連線資訊（signal），連上之後遊戲資料直接走 Wi-Fi，不經過這裡
 *
 * 訊息都是 JSON：
 *   → { t: 'list' }                                   ← { t: 'rooms', rooms: RoomInfo[] }
 *   → { t: 'host', name, diff, hidden }               ← { t: 'hosted', code, id }
 *   → { t: 'update', name?, diff?, count?, started?, hidden? }（房間資訊有變才更新；保活改走純文字 ping/pong）
 *   → { t: 'join', code }                             ← { t: 'joined', code, id, host } 或 { t: 'error', code: 'no-room' | 'full' | 'started' }
 *   → { t: 'signal', to, data }                       → 對方收到 { t: 'signal', from, data }
 *   ← { t: 'peer-join', id } / { t: 'peer-leave', id }（給房主）
 *   ← { t: 'room-closed' }（給房間裡的其他人，房主離開時）
 */

export interface RoomInfo {
  code: string;
  name: string;
  diff: string;
  count: number;
  max: number;
  started: boolean;
}

export interface StoredRoom extends RoomInfo {
  host: string;
  group: string;
  hidden: boolean;
  members: string[];
  /** 最後一次房主心跳（毫秒）；太久沒心跳的房間視為已關閉 */
  ts: number;
}

/** 一條 WebSocket 連線在傳話站眼中的樣子 */
export interface ConnInfo {
  id: string;
  /** 同 Wi-Fi 判斷用的分組（IPv4 位址，或 IPv6 前 64 位元） */
  group: string;
  /** 自己是哪個房間的房主／成員 */
  room?: string;
  host?: boolean;
  /** 簡單的頻率限制：這個時間窗內已經收到幾則訊息 */
  windowStart?: number;
  windowCount?: number;
}

/** 執行環境要提供的功能（Durable Object 用 SQLite＋getWebSockets；開發伺服器用 Map） */
export interface HubEnv {
  getRoom(code: string): Promise<StoredRoom | undefined>;
  putRoom(room: StoredRoom): Promise<void>;
  deleteRoom(code: string): Promise<void>;
  /** 只查同一分組、未隱藏、未開局的房間（DO 端走 SQLite 索引，避免掃描全球所有房間） */
  listOpenRooms(group: string): Promise<StoredRoom[]>;
  /** 該連線目前是否仍在線上（用來辨識異常斷線殘留的房間，不必靠定時寫 DB 保活） */
  isConnected(connId: string): boolean;
  send(connId: string, msg: unknown): void;
  /** 連線狀態有變時存起來（Durable Object 休眠後才找得回來） */
  saveConn(conn: ConnInfo): void;
  now(): number;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉 I、O、0、1
const ROOM_MAX_AGE_MS = 12 * 3600_000; // 安全上限：超過 12 小時的異常殘留房間視為失效
const MAX_PLAYERS = 4;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX = 200;
const MAX_MSG = 16_000;

function randomCode(): string {
  let s = '';
  for (let i = 0; i < 4; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}

function cleanName(v: unknown): string {
  const s = typeof v === 'string' ? v : '';
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16) || '房間';
}

function info(r: StoredRoom): RoomInfo {
  return { code: r.code, name: r.name, diff: r.diff, count: r.count, max: r.max, started: r.started };
}

/**
 * 從對外位址算出「同 Wi-Fi」分組：IPv4 用整個位址；IPv6 每台裝置位址不同，用前 64 位元（同一台分享器會一樣）。
 */
export function groupOf(ip: string | null | undefined): string {
  if (!ip) return 'unknown';
  if (!ip.includes(':')) return ip;
  const parts = ip.split('::')[0].split(':');
  return parts.slice(0, 4).join(':') + '::/64';
}

export class Hub {
  constructor(private readonly env: HubEnv) {}

  async onMessage(conn: ConnInfo, raw: string): Promise<void> {
    if (raw.length > MAX_MSG) return;
    const now = this.env.now();
    if (!conn.windowStart || now - conn.windowStart > RATE_WINDOW_MS) {
      conn.windowStart = now;
      conn.windowCount = 0;
    }
    conn.windowCount = (conn.windowCount ?? 0) + 1;
    if (conn.windowCount > RATE_MAX) return;

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (msg.t) {
      case 'list': {
        const candidates = await this.env.listOpenRooms(conn.group);
        const rooms: RoomInfo[] = [];
        for (const r of candidates) {
          if (!this.env.isConnected(r.host) || now - r.ts > ROOM_MAX_AGE_MS) {
            await this.env.deleteRoom(r.code);
            continue;
          }
          if (!r.hidden && !r.started) rooms.push(info(r));
        }
        this.env.send(conn.id, { t: 'rooms', rooms });
        break;
      }
      case 'host': {
        if (conn.room) await this.leave(conn);
        let code = randomCode();
        for (let k = 0; k < 8 && (await this.env.getRoom(code)); k++) code = randomCode();
        const room: StoredRoom = {
          code,
          name: cleanName(msg.name),
          diff: typeof msg.diff === 'string' ? msg.diff.slice(0, 12) : 'easy',
          count: 1,
          max: MAX_PLAYERS,
          started: false,
          host: conn.id,
          group: conn.group,
          hidden: msg.hidden === true,
          members: [],
          ts: now,
        };
        await this.env.putRoom(room);
        conn.room = code;
        conn.host = true;
        this.env.saveConn(conn);
        this.env.send(conn.id, { t: 'hosted', code, id: conn.id });
        break;
      }
      case 'update': {
        if (!conn.room || !conn.host) return;
        const room = await this.env.getRoom(conn.room);
        if (!room || room.host !== conn.id) return;
        let changed = false;
        if (typeof msg.name === 'string') {
          const next = cleanName(msg.name);
          if (next !== room.name) {
            room.name = next;
            changed = true;
          }
        }
        if (typeof msg.diff === 'string') {
          const next = msg.diff.slice(0, 12);
          if (next !== room.diff) {
            room.diff = next;
            changed = true;
          }
        }
        if (typeof msg.count === 'number') {
          const next = Math.max(1, Math.min(MAX_PLAYERS, Math.floor(msg.count)));
          if (next !== room.count) {
            room.count = next;
            changed = true;
          }
        }
        if (typeof msg.started === 'boolean' && msg.started !== room.started) {
          room.started = msg.started;
          changed = true;
        }
        if (typeof msg.hidden === 'boolean' && msg.hidden !== room.hidden) {
          room.hidden = msg.hidden;
          changed = true;
        }
        // 欄位沒變動就不寫入資料庫，省下 SQLite Rows Written 額度
        if (changed) {
          room.ts = now;
          await this.env.putRoom(room);
        }
        break;
      }
      case 'join': {
        const code = typeof msg.code === 'string' ? msg.code.toUpperCase().trim() : '';
        const room = await this.env.getRoom(code);
        if (!room || !this.env.isConnected(room.host) || now - room.ts > ROOM_MAX_AGE_MS) {
          if (room) await this.env.deleteRoom(room.code);
          this.env.send(conn.id, { t: 'error', code: 'no-room' });
          return;
        }
        // 遊戲中只接受斷線重連（房主那邊再確認是不是原本的玩家）
        if (room.started && msg.rejoin !== true) {
          this.env.send(conn.id, { t: 'error', code: 'started' });
          return;
        }
        if (room.members.length + 1 >= room.max) {
          this.env.send(conn.id, { t: 'error', code: 'full' });
          return;
        }
        if (conn.room) await this.leave(conn);
        room.members.push(conn.id);
        await this.env.putRoom(room);
        conn.room = code;
        conn.host = false;
        this.env.saveConn(conn);
        this.env.send(conn.id, { t: 'joined', code, id: conn.id, host: room.host });
        this.env.send(room.host, { t: 'peer-join', id: conn.id });
        break;
      }
      case 'signal': {
        // 只能傳給同一個房間的人
        if (!conn.room || typeof msg.to !== 'string') return;
        const room = await this.env.getRoom(conn.room);
        if (!room) return;
        const inRoom = (id: string): boolean => id === room.host || room.members.includes(id);
        if (!inRoom(conn.id) || !inRoom(msg.to)) return;
        this.env.send(msg.to, { t: 'signal', from: conn.id, data: msg.data });
        break;
      }
      case 'leave': {
        await this.leave(conn);
        break;
      }
    }
  }

  async onClose(conn: ConnInfo): Promise<void> {
    await this.leave(conn);
  }

  private async leave(conn: ConnInfo): Promise<void> {
    const code = conn.room;
    conn.room = undefined;
    const wasHost = conn.host === true;
    conn.host = false;
    this.env.saveConn(conn);
    if (!code) return;
    const room = await this.env.getRoom(code);
    if (!room) return;
    if (wasHost && room.host === conn.id) {
      await this.env.deleteRoom(code);
      for (const m of room.members) this.env.send(m, { t: 'room-closed' });
      return;
    }
    const idx = room.members.indexOf(conn.id);
    if (idx >= 0) {
      room.members.splice(idx, 1);
      await this.env.putRoom(room);
      this.env.send(room.host, { t: 'peer-leave', id: conn.id });
    }
  }
}
