import { CONFIG } from '../config';
import type { DifficultyId } from '../systems/Difficulty';
import { Peer, type PeerSignal } from './Peer';
import { Signaling, type HubMessage, type RoomInfo } from './Signaling';

/**
 * 多人模式的房間（大廳＋遊戲中的連線管理）。
 *
 * 星狀連線：房主跟每個隊友各一條 WebRTC 直連，隊友之間不直接連。
 * 大廳狀態由房主決定（名字重複加 #2、顏色不能重複、誰在哪一格），改完廣播給所有人。
 *
 * 保證送達的 JSON 訊息（遊戲中的事件也走這條，由 Game 處理）：
 *   隊友 → 房主：hello { name, char, color, token } / set { color?, char?, ready? }
 *   房主 → 隊友：welcome { slot, lobby, resume } / lobby { lobby } / start { seed, lobby } / kicked { reason } / closed / room
 */

export interface LobbyPlayer {
  slot: number;
  name: string;
  color: string;
  char: string;
  ready: boolean;
  online: boolean;
}

export interface LobbyState {
  code: string;
  name: string;
  diff: DifficultyId;
  hidden: boolean;
  started: boolean;
  players: LobbyPlayer[];
}

export type SessionRole = 'host' | 'client';

interface HostConn {
  id: string;
  peer: Peer;
  slot: number;
  token: string;
}

const NAME_KEY = 'naiwa-vs-zombies.mp.name';
const COLOR_KEY = 'naiwa-vs-zombies.mp.color';

export function loadMpName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}
export function saveMpName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // ignore
  }
}
export function loadMpColor(): string {
  try {
    return localStorage.getItem(COLOR_KEY) ?? CONFIG.multiplayer.colors[0].id;
  } catch {
    return CONFIG.multiplayer.colors[0].id;
  }
}
export function saveMpColor(id: string): void {
  try {
    localStorage.setItem(COLOR_KEY, id);
  } catch {
    // ignore
  }
}

/** 名字清理：去掉控制字元與頭尾空白，最多 nameMaxLen 個字 */
export function cleanPlayerName(v: unknown): string {
  const s = typeof v === 'string' ? v : '';
  // eslint-disable-next-line no-control-regex
  return [...s.replace(/[\u0000-\u001f\u007f<>&"']/g, '').trim()].slice(0, CONFIG.multiplayer.nameMaxLen).join('');
}

export function colorHex(id: string): string {
  return CONFIG.multiplayer.colors.find((c) => c.id === id)?.hex ?? '#ffffff';
}

function isColorId(v: unknown): v is string {
  return typeof v === 'string' && CONFIG.multiplayer.colors.some((c) => c.id === v);
}

function randomToken(): string {
  return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

/** 房主跟傳話站斷線時的重連上限 */
const HUB_MAX_RETRIES = 12;
const HUB_RETRY_MAX_MS = 60_000;

export class Session {
  readonly signaling = new Signaling();
  role: SessionRole = 'host';
  mySlot = 0;
  lobby: LobbyState;
  private hostId = '';
  private hostPeer: Peer | null = null;
  private readonly conns = new Map<string, HostConn>();
  private readonly graceTimers = new Map<number, number>();
  private heartbeat = 0;
  private readonly token = randomToken();
  private closed = false;
  private rejoining = false;
  /** 房主跟傳話站斷線後的重連次數（指數退避用；連上就歸零） */
  private hubRetries = 0;
  private hubRetryTimer = 0;

  /** 大廳有變（誰加入、改顏色、按準備…） */
  onLobby: ((lobby: LobbyState) => void) | null = null;
  /** 房主按下開始（含所有人）／斷線重連回到進行中的遊戲（resume = true） */
  onStart: ((seed: number, lobby: LobbyState, resume: boolean) => void) | null = null;
  /** 遊戲中的事件（slot = 誰送來的；隊友端永遠是 0 = 房主） */
  onGameJson: ((slot: number, msg: Record<string, unknown>) => void) | null = null;
  onGameBinary: ((slot: number, buf: ArrayBuffer) => void) | null = null;
  /** 房主端：某位玩家斷線／回來（遊戲中保留位置等重連） */
  onPlayerStatus: ((slot: number, online: boolean) => void) | null = null;
  /** 房主端：某位玩家斷線太久，從遊戲裡移除 */
  onPlayerGone: ((slot: number) => void) | null = null;
  /** 房間結束（房主離開、被踢、連不上…），reason 是給玩家看的說明 */
  onClosed: ((reason: string) => void) | null = null;
  /** 隊友端：跟房主的直連斷了，正在重連 */
  onReconnecting: ((on: boolean) => void) | null = null;

  private constructor(lobby: LobbyState) {
    this.lobby = lobby;
    this.signaling.onMessage = (m) => this.handleHub(m);
    this.signaling.onDisconnect = () => this.handleHubDisconnect();
  }

  // ── 房間列表（還沒進房間時用） ──

  static async listRooms(sig: Signaling): Promise<RoomInfo[]> {
    await sig.connect();
    return new Promise<RoomInfo[]>((resolve) => {
      const prev = sig.onMessage;
      const timer = window.setTimeout(() => {
        sig.onMessage = prev;
        resolve([]);
      }, 4000);
      sig.onMessage = (m) => {
        if (m.t === 'rooms') {
          window.clearTimeout(timer);
          sig.onMessage = prev;
          resolve(m.rooms);
        } else prev?.(m);
      };
      sig.send({ t: 'list' });
    });
  }

  // ── 建房 ──

  static async host(name: string, char: string, color: string, diff: DifficultyId, hidden: boolean): Promise<Session> {
    const s = new Session({
      code: '',
      name: `${name}的房間`,
      diff,
      hidden,
      started: false,
      players: [{ slot: 0, name, color: isColorId(color) ? color : CONFIG.multiplayer.colors[0].id, char, ready: true, online: true }],
    });
    s.role = 'host';
    s.mySlot = 0;
    await s.signaling.connect();
    await s.hubHost();
    // 只送純文字 ping 保活（邊緣自動回 pong，不寫資料庫）；房間欄位有變才由 pushRoomInfo() 送 update
    s.heartbeat = window.setInterval(() => s.signaling.ping(), 25_000);
    return s;
  }

  private hubHost(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('timeout')), 5000);
      this.pendingHosted = (code) => {
        window.clearTimeout(timer);
        this.lobby.code = code;
        resolve();
      };
      this.signaling.send({ t: 'host', name: this.lobby.name, diff: this.lobby.diff, hidden: this.lobby.hidden });
    });
  }
  private pendingHosted: ((code: string) => void) | null = null;

  // ── 加入 ──

  static async join(code: string, name: string, char: string, color: string): Promise<Session> {
    const s = new Session({ code, name: '', diff: 'easy', hidden: false, started: false, players: [] });
    s.role = 'client';
    s.myHello = { name, char, color };
    await s.signaling.connect();
    await s.connectToHost(code, false);
    return s;
  }
  private myHello = { name: '', char: '', color: '' };

  /** 隊友端：透過傳話站找到房主並建立直連，直到收到 welcome 才算成功 */
  private connectToHost(code: string, rejoin: boolean): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let done = false;
      const fail = (msg: string): void => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        reject(new Error(msg));
      };
      // 傳話站沒回應、或房主一直沒送連線資訊：時間到就放棄
      const timer = window.setTimeout(() => {
        this.hostPeer?.close();
        fail(this.hostId ? 'p2p' : 'timeout');
      }, (CONFIG.multiplayer.connectTimeout + 4) * 1000);
      this.pendingJoin = (hostId) => {
        this.hostId = hostId;
        const peer = new Peer(false);
        this.hostPeer?.close();
        this.hostPeer = peer;
        peer.onSignal = (sig) => this.signaling.send({ t: 'signal', to: hostId, data: sig });
        peer.onOpen = () => peer.sendJson({ t: 'hello', ...this.myHello, token: this.token, rejoin });
        peer.onFail = () => fail('p2p');
        peer.onClose = () => this.handleHostPeerClose();
        peer.onJson = (msg) => {
          if (msg.t === 'welcome' && !done) {
            done = true;
            window.clearTimeout(timer);
            resolve();
          }
          if (msg.t === 'kicked' && !done) {
            done = true;
            reject(new Error(String(msg.reason ?? 'kicked')));
            return;
          }
          this.handleFromHost(msg);
        };
        peer.onBinary = (buf) => this.onGameBinary?.(0, buf);
      };
      this.pendingJoinError = (c) => fail(c);
      this.signaling.send({ t: 'join', code, rejoin });
    });
  }
  private pendingJoin: ((hostId: string) => void) | null = null;
  private pendingJoinError: ((code: string) => void) | null = null;

  // ── 傳話站訊息 ──

  private handleHub(m: HubMessage): void {
    switch (m.t) {
      case 'hosted':
        this.pendingHosted?.(m.code);
        this.pendingHosted = null;
        break;
      case 'joined':
        this.pendingJoin?.(m.host);
        this.pendingJoin = null;
        break;
      case 'error':
        this.pendingJoinError?.(m.code);
        this.pendingJoinError = null;
        break;
      case 'peer-join':
        if (this.role === 'host') this.acceptPeer(m.id);
        break;
      case 'peer-leave': {
        // 只是跟傳話站斷了，直連可能還在；直連斷了才算真的離開（見 Peer.onClose）
        const c = this.conns.get(m.id);
        if (c && !c.peer.open) this.dropConn(c);
        break;
      }
      case 'signal': {
        const data = m.data as PeerSignal;
        if (this.role === 'host') this.conns.get(m.from)?.peer.handleSignal(data);
        else if (m.from === this.hostId) void this.hostPeer?.handleSignal(data);
        break;
      }
      case 'room-closed':
        // 房主跟傳話站斷了；直連還在就繼續玩
        if (this.role === 'client' && !this.hostPeer?.open) this.finish('房主已經離開房間');
        break;
    }
  }

  private handleHubDisconnect(): void {
    if (this.closed || this.role !== 'host' || this.hubRetryTimer) return;
    // 跟傳話站斷了：重新連上並重開房間（房號會換），已經連上的隊友不受影響。
    // 指數退避 2、4、8…最多 60 秒，最多試 HUB_MAX_RETRIES 次（約 10 分鐘），
    // 避免伺服器額度用完時每 2 秒打一次、或額度重置瞬間所有房主同時湧入。
    if (this.hubRetries >= HUB_MAX_RETRIES) return; // 放棄：直連的隊友照常玩，只是新的人看不到這間房
    const base = Math.min(HUB_RETRY_MAX_MS, 2000 * 2 ** this.hubRetries);
    const delay = base * (0.75 + Math.random() * 0.5); // 加一點亂數，錯開大家重連的時間
    this.hubRetries++;
    this.hubRetryTimer = window.setTimeout(() => {
      this.hubRetryTimer = 0;
      if (this.closed) return;
      this.signaling
        .connect()
        .then(() => this.hubHost())
        .then(() => {
          this.hubRetries = 0;
          this.pushRoomInfo();
          this.broadcastLobby();
        })
        .catch(() => this.handleHubDisconnect());
    }, delay);
  }

  // ── 房主端 ──

  private acceptPeer(id: string): void {
    const peer = new Peer(true);
    const conn: HostConn = { id, peer, slot: -1, token: '' };
    this.conns.set(id, conn);
    peer.onSignal = (sig) => this.signaling.send({ t: 'signal', to: id, data: sig });
    peer.onJson = (msg) => this.handleFromClient(conn, msg);
    peer.onBinary = (buf) => {
      if (conn.slot >= 0) this.onGameBinary?.(conn.slot, buf);
    };
    peer.onClose = () => this.dropConn(conn);
    peer.onFail = () => this.dropConn(conn);
    void peer.start();
  }

  private handleFromClient(conn: HostConn, msg: Record<string, unknown>): void {
    if (msg.t === 'hello') {
      this.handleHello(conn, msg);
      return;
    }
    if (conn.slot < 0) return;
    if (msg.t === 'set') {
      if (this.lobby.started) return;
      const p = this.lobby.players.find((q) => q.slot === conn.slot);
      if (!p) return;
      if (isColorId(msg.color) && !this.lobby.players.some((q) => q !== p && q.color === msg.color)) p.color = msg.color;
      if (typeof msg.char === 'string') p.char = msg.char.slice(0, 16);
      if (typeof msg.ready === 'boolean') p.ready = msg.ready;
      this.broadcastLobby();
      return;
    }
    if (msg.t === 'leave') {
      this.dropConn(conn, true);
      return;
    }
    this.onGameJson?.(conn.slot, msg);
  }

  private handleHello(conn: HostConn, msg: Record<string, unknown>): void {
    const token = typeof msg.token === 'string' ? msg.token.slice(0, 64) : '';
    conn.token = token;
    if (this.lobby.started) {
      // 遊戲中只接受斷線重連（同一個 token、位置還保留著）
      const slot = this.slotOfToken(token);
      const p = slot >= 0 ? this.lobby.players.find((q) => q.slot === slot) : undefined;
      if (!p || p.online) {
        conn.peer.sendJson({ t: 'kicked', reason: 'started' });
        window.setTimeout(() => conn.peer.close(), 300);
        return;
      }
      conn.slot = slot;
      p.online = true;
      window.clearTimeout(this.graceTimers.get(slot));
      this.graceTimers.delete(slot);
      conn.peer.sendJson({ t: 'welcome', slot, lobby: this.lobby, resume: true });
      this.onPlayerStatus?.(slot, true);
      this.broadcastLobby();
      return;
    }
    if (this.lobby.players.length >= CONFIG.multiplayer.maxPlayers) {
      conn.peer.sendJson({ t: 'kicked', reason: 'full' });
      window.setTimeout(() => conn.peer.close(), 300);
      return;
    }
    let slot = 0;
    while (this.lobby.players.some((q) => q.slot === slot)) slot++;
    // 名字重複就加 #2、#3
    const base = cleanPlayerName(msg.name) || `玩家${slot + 1}`;
    let name = base;
    for (let k = 2; this.lobby.players.some((q) => q.name === name); k++) name = `${base}#${k}`;
    let color = isColorId(msg.color) ? msg.color : '';
    if (!color || this.lobby.players.some((q) => q.color === color)) {
      color = CONFIG.multiplayer.colors.find((c) => !this.lobby.players.some((q) => q.color === c.id))!.id;
    }
    const char = typeof msg.char === 'string' ? msg.char.slice(0, 16) : 'naiwa';
    conn.slot = slot;
    this.tokens.set(slot, token);
    this.lobby.players.push({ slot, name, color, char, ready: false, online: true });
    this.lobby.players.sort((a, b) => a.slot - b.slot);
    conn.peer.sendJson({ t: 'welcome', slot, lobby: this.lobby, resume: false });
    this.broadcastLobby();
    this.pushRoomInfo();
  }
  private readonly tokens = new Map<number, string>();

  private slotOfToken(token: string): number {
    if (!token) return -1;
    for (const [slot, t] of this.tokens) if (t === token) return slot;
    return -1;
  }

  private dropConn(conn: HostConn, voluntary = false): void {
    if (this.conns.get(conn.id) !== conn) return;
    this.conns.delete(conn.id);
    conn.peer.close();
    const slot = conn.slot;
    if (slot < 0) return;
    const p = this.lobby.players.find((q) => q.slot === slot);
    if (!p) return;
    if (this.lobby.started && !voluntary) {
      // 遊戲中斷線：保留位置 30 秒等重連
      p.online = false;
      this.onPlayerStatus?.(slot, false);
      this.broadcastLobby();
      this.graceTimers.set(
        slot,
        window.setTimeout(() => this.removePlayer(slot), CONFIG.multiplayer.reconnectGrace * 1000),
      );
      return;
    }
    this.removePlayer(slot);
  }

  private removePlayer(slot: number): void {
    window.clearTimeout(this.graceTimers.get(slot));
    this.graceTimers.delete(slot);
    this.tokens.delete(slot);
    const idx = this.lobby.players.findIndex((q) => q.slot === slot);
    if (idx < 0) return;
    this.lobby.players.splice(idx, 1);
    for (const c of this.conns.values()) {
      if (c.slot === slot) {
        this.conns.delete(c.id);
        c.peer.close();
      }
    }
    if (this.lobby.started) this.onPlayerGone?.(slot);
    this.broadcastLobby();
    this.pushRoomInfo();
  }

  /** 房主：改難度／隱藏房間 */
  hostSet(opts: { diff?: DifficultyId; hidden?: boolean }): void {
    if (this.role !== 'host' || this.lobby.started) return;
    if (opts.diff) this.lobby.diff = opts.diff;
    if (opts.hidden !== undefined) this.lobby.hidden = opts.hidden;
    this.broadcastLobby();
    this.pushRoomInfo();
  }

  kick(slot: number): void {
    if (this.role !== 'host' || slot === 0) return;
    for (const c of this.conns.values()) {
      if (c.slot === slot) {
        c.peer.sendJson({ t: 'kicked', reason: 'kick' });
        const cc = c;
        window.setTimeout(() => this.dropConn(cc, true), 200);
      }
    }
  }

  get canStart(): boolean {
    const ps = this.lobby.players;
    return this.role === 'host' && !this.lobby.started && ps.length >= 2 && ps.every((p) => p.ready && p.online);
  }

  /** 房主：開始遊戲（地圖種子一起送，大家用同一張地圖） */
  startGame(seed: number): void {
    if (!this.canStart) return;
    this.lobby.started = true;
    for (const p of this.lobby.players) if (p.slot !== 0) p.ready = false;
    this.broadcast({ t: 'start', seed, lobby: this.lobby });
    this.pushRoomInfo();
    this.onStart?.(seed, this.lobby, false);
  }

  /** 房主：結算後大家回到房間 */
  backToRoom(): void {
    if (this.role !== 'host') return;
    this.lobby.started = false;
    for (const [slot] of this.graceTimers) this.removePlayer(slot);
    this.lobby.players = this.lobby.players.filter((p) => p.online);
    for (const p of this.lobby.players) p.ready = p.slot === 0;
    this.broadcast({ t: 'room' });
    this.broadcastLobby();
    this.pushRoomInfo();
  }

  private broadcastLobby(): void {
    if (this.role !== 'host') return;
    this.broadcast({ t: 'lobby', lobby: this.lobby });
    this.onLobby?.(this.lobby);
  }

  private pushRoomInfo(): void {
    if (this.role !== 'host' || this.closed) return;
    this.signaling.send({
      t: 'update',
      name: this.lobby.name,
      diff: this.lobby.diff,
      count: this.lobby.players.length,
      started: this.lobby.started,
      hidden: this.lobby.hidden,
    });
  }

  // ── 隊友端 ──

  private handleFromHost(msg: Record<string, unknown>): void {
    switch (msg.t) {
      case 'welcome': {
        const resume = msg.resume === true;
        this.mySlot = Number(msg.slot) || 0;
        this.lobby = msg.lobby as LobbyState;
        if (this.rejoining) {
          this.rejoining = false;
          this.onReconnecting?.(false);
        }
        if (!resume) this.onLobby?.(this.lobby);
        return;
      }
      case 'lobby':
        this.lobby = msg.lobby as LobbyState;
        this.onLobby?.(this.lobby);
        return;
      case 'start':
        this.lobby = msg.lobby as LobbyState;
        this.onStart?.(Number(msg.seed) >>> 0, this.lobby, false);
        return;
      case 'kicked':
        this.finish(msg.reason === 'kick' ? '你被房主請出房間' : msg.reason === 'full' ? '房間已滿' : '遊戲已經開始了');
        return;
      case 'closed':
        this.finish('房主已經關閉房間');
        return;
      default:
        this.onGameJson?.(0, msg);
    }
  }

  private handleHostPeerClose(): void {
    if (this.closed) return;
    if (!this.lobby.started) {
      this.finish('跟房主的連線中斷了');
      return;
    }
    // 遊戲中：試著重連（房主會保留位置 30 秒）
    this.rejoining = true;
    this.onReconnecting?.(true);
    const deadline = performance.now() + CONFIG.multiplayer.reconnectGrace * 1000;
    const attempt = (): void => {
      if (this.closed) return;
      if (performance.now() > deadline) {
        this.finish('跟房主的連線中斷了');
        return;
      }
      this.signaling
        .connect()
        .then(() => this.connectToHost(this.lobby.code, true))
        .catch(() => window.setTimeout(attempt, 2000));
    };
    attempt();
  }

  /** 隊友：改自己的顏色／角色／準備 */
  setMine(opts: { color?: string; char?: string; ready?: boolean }): void {
    if (this.role === 'host') {
      const p = this.lobby.players.find((q) => q.slot === 0)!;
      if (opts.color && isColorId(opts.color) && !this.lobby.players.some((q) => q !== p && q.color === opts.color)) {
        p.color = opts.color;
      }
      if (opts.char) p.char = opts.char;
      this.broadcastLobby();
      return;
    }
    this.hostPeer?.sendJson({ t: 'set', ...opts });
  }

  // ── 遊戲中傳訊 ──

  /** 送 JSON 事件（保證送達）。房主：to = 玩家編號或 'all'；隊友：一律送給房主 */
  send(msg: Record<string, unknown>, to: number | 'all' = 'all'): void {
    if (this.role === 'client') {
      this.hostPeer?.sendJson(msg);
      return;
    }
    for (const c of this.conns.values()) {
      if (c.slot < 0) continue;
      if (to === 'all' || c.slot === to) c.peer.sendJson(msg);
    }
  }

  /** 送快照／狀態等（不保證送達） */
  sendFast(data: ArrayBuffer | string, to: number | 'all' = 'all'): void {
    if (this.role === 'client') {
      this.hostPeer?.sendFast(data);
      return;
    }
    for (const c of this.conns.values()) {
      if (c.slot < 0) continue;
      if (to === 'all' || c.slot === to) c.peer.sendFast(data);
    }
  }

  private broadcast(msg: Record<string, unknown>): void {
    for (const c of this.conns.values()) if (c.slot >= 0) c.peer.sendJson(msg);
  }

  /** 離開房間（房主離開 = 解散房間） */
  leave(): void {
    if (this.closed) return;
    if (this.role === 'host') this.broadcast({ t: 'closed' });
    else this.hostPeer?.sendJson({ t: 'leave' });
    this.closed = true;
    this.cleanup();
  }

  private finish(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.cleanup();
    this.onClosed?.(reason);
  }

  private cleanup(): void {
    window.clearInterval(this.heartbeat);
    window.clearTimeout(this.hubRetryTimer);
    this.hubRetryTimer = 0;
    for (const t of this.graceTimers.values()) window.clearTimeout(t);
    this.graceTimers.clear();
    // 等一下再關，讓最後的訊息送得出去
    const peers = [...this.conns.values()].map((c) => c.peer);
    const hp = this.hostPeer;
    window.setTimeout(() => {
      for (const p of peers) p.close();
      hp?.close();
    }, 200);
    this.conns.clear();
    this.hostPeer = null;
    this.signaling.close();
  }

  get isClosed(): boolean {
    return this.closed;
  }
}
