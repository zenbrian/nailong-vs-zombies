/**
 * playnaiwa.com/mp/* 的 Cloudflare Worker：多人模式的房間列表與牽線（見 hub.ts）。
 *
 * 全部房間放在同一個 Durable Object（量很小），用 WebSocket 休眠 API：
 * 沒有訊息時不計時間費用；連線資訊存在 WebSocket 附件、房間存在 Durable Object 儲存空間，休眠醒來找得回來。
 * 遊戲資料不經過這裡（玩家之間 WebRTC 直連），所以流量只有列房間與牽線。
 */
import { Hub, groupOf, type ConnInfo, type HubEnv, type StoredRoom } from './hub';

// ── 最小限度的 Workers 型別（不另外裝 @cloudflare/workers-types） ──
interface SqlStorageCursor<T> {
  toArray(): T[];
}
interface SqlStorage {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlStorageCursor<T>;
}
interface DurableObjectStorage {
  sql: SqlStorage;
}
interface DurableObjectState {
  storage: DurableObjectStorage;
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
  setWebSocketAutoResponse(pair: WebSocketRequestResponsePair): void;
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
interface WebSocketRequestResponsePair {
  readonly request: string;
  readonly response: string;
}
declare const WebSocketRequestResponsePair: {
  new (request: string, response: string): WebSocketRequestResponsePair;
};
declare const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } };

interface Env {
  HUB: DurableObjectNamespace;
}

interface RoomRow {
  code: string;
  name: string;
  diff: string;
  count: number;
  max: number;
  started: number;
  host: string;
  grp: string;
  hidden: number;
  members: string;
  ts: number;
}

function rowToRoom(r: RoomRow): StoredRoom {
  let members: string[] = [];
  try {
    const parsed = JSON.parse(r.members) as unknown;
    if (Array.isArray(parsed)) members = parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    // ignore malformed
  }
  return {
    code: r.code,
    name: r.name,
    diff: r.diff,
    count: r.count,
    max: r.max,
    started: r.started !== 0,
    host: r.host,
    group: r.grp,
    hidden: r.hidden !== 0,
    members,
    ts: r.ts,
  };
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
    const sql = state.storage.sql;
    // ping/pong 由邊緣自動回覆，不喚醒 Durable Object、不耗時、不寫資料庫
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    void state.blockConcurrencyWhile(async () => {
      sql.exec(
        `CREATE TABLE IF NOT EXISTS rooms (
          code TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          diff TEXT NOT NULL,
          count INTEGER NOT NULL,
          max INTEGER NOT NULL,
          started INTEGER NOT NULL,
          host TEXT NOT NULL,
          grp TEXT NOT NULL,
          hidden INTEGER NOT NULL,
          members TEXT NOT NULL,
          ts INTEGER NOT NULL
        )`,
      );
      sql.exec('CREATE INDEX IF NOT EXISTS idx_rooms_open ON rooms (grp, hidden, started)');
    });

    const env: HubEnv = {
      getRoom: async (code) => {
        const rows = sql
          .exec<RoomRow>(
            'SELECT code, name, diff, count, max, started, host, grp, hidden, members, ts FROM rooms WHERE code = ?',
            code,
          )
          .toArray();
        return rows.length > 0 ? rowToRoom(rows[0]) : undefined;
      },
      putRoom: async (room) => {
        sql.exec(
          `INSERT OR REPLACE INTO rooms
            (code, name, diff, count, max, started, host, grp, hidden, members, ts)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          room.code,
          room.name,
          room.diff,
          room.count,
          room.max,
          room.started ? 1 : 0,
          room.host,
          room.group,
          room.hidden ? 1 : 0,
          JSON.stringify(room.members),
          room.ts,
        );
      },
      deleteRoom: async (code) => {
        sql.exec('DELETE FROM rooms WHERE code = ?', code);
      },
      listOpenRooms: async (group) =>
        sql
          .exec<RoomRow>(
            'SELECT code, name, diff, count, max, started, host, grp, hidden, members, ts FROM rooms WHERE grp = ? AND hidden = 0 AND started = 0',
            group,
          )
          .toArray()
          .map(rowToRoom),
      isConnected: (id) => this.state.getWebSockets(id).length > 0,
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
    if (message === 'ping') {
      ws.send('pong');
      return;
    }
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
