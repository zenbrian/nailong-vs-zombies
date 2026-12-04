/**
 * 連到傳話站（playnaiwa.com/mp/ws；本地開發時是 vite 伺服器上的 /mp/ws）。
 * 只用來列房間、建房／加入、交換 WebRTC 連線資訊；遊戲資料不走這裡。
 */

export interface RoomInfo {
  code: string;
  name: string;
  diff: string;
  count: number;
  max: number;
  started: boolean;
}

export type HubMessage =
  | { t: 'rooms'; rooms: RoomInfo[] }
  | { t: 'hosted'; code: string; id: string }
  | { t: 'joined'; code: string; id: string; host: string }
  | { t: 'error'; code: string }
  | { t: 'signal'; from: string; data: unknown }
  | { t: 'peer-join'; id: string }
  | { t: 'peer-leave'; id: string }
  | { t: 'room-closed' };

export class Signaling {
  private ws: WebSocket | null = null;
  private opening: Promise<void> | null = null;
  private closedByUser = false;
  onMessage: ((m: HubMessage) => void) | null = null;
  /** 跟傳話站的連線斷了（不是自己關的） */
  onDisconnect: (() => void) | null = null;

  static url(): string {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/mp/ws`;
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  /** 連上傳話站（已經連上就直接回傳）；連不上會丟錯 */
  connect(timeoutMs = 6000): Promise<void> {
    if (this.connected) return Promise.resolve();
    if (this.opening) return this.opening;
    this.closedByUser = false;
    this.opening = new Promise<void>((resolve, reject) => {
      let ws: WebSocket;
      try {
        ws = new WebSocket(Signaling.url());
      } catch (e) {
        this.opening = null;
        reject(e);
        return;
      }
      const timer = window.setTimeout(() => {
        ws.close();
        this.opening = null;
        reject(new Error('timeout'));
      }, timeoutMs);
      ws.onopen = () => {
        window.clearTimeout(timer);
        this.ws = ws;
        this.opening = null;
        resolve();
      };
      ws.onerror = () => {
        window.clearTimeout(timer);
        if (this.ws !== ws) {
          this.opening = null;
          reject(new Error('connect failed'));
        }
      };
      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
          if (!this.closedByUser) this.onDisconnect?.();
        }
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string' || ev.data === 'pong') return;
        try {
          this.onMessage?.(JSON.parse(ev.data) as HubMessage);
        } catch {
          // 格式錯誤的訊息直接忽略
        }
      };
    });
    return this.opening;
  }

  send(msg: Record<string, unknown>): void {
    if (this.connected) this.ws!.send(JSON.stringify(msg));
  }

  /** 純文字 ping：Cloudflare 邊緣自動回 pong，不喚醒 Durable Object、不耗額度 */
  ping(): void {
    if (this.connected) this.ws!.send('ping');
  }

  close(): void {
    this.closedByUser = true;
    if (this.ws) {
      try {
        this.ws.send(JSON.stringify({ t: 'leave' }));
      } catch {
        // ignore
      }
      this.ws.close();
    }
    this.ws = null;
  }
}
