/**
 * playnaiwa.com/mp/* 的 Cloudflare Worker：多人模式的房間列表與牽線（見 hub.ts）。
 *
 * 全部房間放在同一個 Durable Object（量很小），用 WebSocket 休眠 API：
 * 沒有訊息時不計時間費用；連線資訊存在 WebSocket 附件、房間存在 Durable Object 儲存空間，休眠醒來找得回來。
 * 遊戲資料不經過這裡（玩家之間 WebRTC 直連），所以流量只有列房間與牽線。
 */
import { Hub, groupOf, type ConnInfo, type HubEnv, type StoredRoom } from './hub';

// ── 最小限度的 Workers 型別（不另外裝 @cloudflare/workers-types） ──
interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(opts: { prefix: string }): Promise<Map<string, T>>;
}
interface DurableObjectState {
  storage: DurableObjectStorage;
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
}
interface DurableObjectId {
  readonly __id: unique symbol;
}
interface DurableObjectStub {
  fetch(req: Request): Promise<Response>;
}
interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}
interface CfWebSocket extends WebSocket {
  serializeAttachment(v: unknown): void;
  deserializeAttachment(): unknown;
}
declare const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } };

interface Env {
  HUB: DurableObjectNamespace;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/mp/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      const stub = env.HUB.get(env.HUB.idFromName('hub'));
      return stub.fetch(req);
    }
    if (url.pathname === '/mp/health') return new Response('ok');
    return new Response('not found', { status: 404 });
  },
};

export class HubObject {
  private readonly hub: Hub;

  constructor(private readonly state: DurableObjectState) {
    const st = state.storage;
    const env: HubEnv = {
      getRoom: (code) => st.get<StoredRoom>('room:' + code),
      putRoom: (room) => st.put('room:' + room.code, room),
      deleteRoom: async (code) => {
        await st.delete('room:' + code);
      },
      listRooms: async () => [...(await st.list<StoredRoom>({ prefix: 'room:' })).values()],
      send: (id, msg) => {
        for (const ws of this.state.getWebSockets(id)) {
          try {
            ws.send(JSON.stringify(msg));
          } catch {
            // 對方剛斷線，忽略
          }
        }
      },
      saveConn: (conn) => {
        for (const ws of this.state.getWebSockets(conn.id)) (ws as CfWebSocket).serializeAttachment(conn);
      },
      now: () => Date.now(),
    };
    this.hub = new Hub(env);
  }

  async fetch(req: Request): Promise<Response> {
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1] as CfWebSocket;
    const id = crypto.randomUUID();
    const conn: ConnInfo = { id, group: groupOf(req.headers.get('CF-Connecting-IP')) };
    this.state.acceptWebSocket(server, [id]);
    server.serializeAttachment(conn);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: WebSocket });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    const conn = (ws as CfWebSocket).deserializeAttachment() as ConnInfo;
    await this.hub.onMessage(conn, message);
    (ws as CfWebSocket).serializeAttachment(conn);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const conn = (ws as CfWebSocket).deserializeAttachment() as ConnInfo;
    await this.hub.onClose(conn);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }
}
