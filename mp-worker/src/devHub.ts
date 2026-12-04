/**
 * 本地開發用的傳話站：vite dev／preview 伺服器上掛 /mp/ws，跟 Cloudflare 上的 Durable Object 用同一套 Hub 邏輯。
 * 本機測試時大家都算同一個 Wi-Fi（分組固定 "dev"），方便開兩個分頁互連。
 */
import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { Hub, type ConnInfo, type HubEnv, type StoredRoom } from './hub';

export function attachDevHub(server: HttpServer): void {
  const rooms = new Map<string, StoredRoom>();
  const sockets = new Map<string, WebSocket>();
  const env: HubEnv = {
    getRoom: async (code) => rooms.get(code),
    putRoom: async (room) => {
      rooms.set(room.code, room);
    },
    deleteRoom: async (code) => {
      rooms.delete(code);
    },
    listOpenRooms: async (group) => [...rooms.values()].filter((r) => r.group === group && !r.hidden && !r.started),
    isConnected: (id) => {
      const ws = sockets.get(id);
      return ws !== undefined && ws.readyState === ws.OPEN;
    },
    send: (id, msg) => {
      const ws = sockets.get(id);
      if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    },
    saveConn: () => {},
    now: () => Date.now(),
  };
  const hub = new Hub(env);
  const wss = new WebSocketServer({ noServer: true });
  let seq = 0;

  server.on('upgrade', (req, socket, head) => {
    if (!req.url || !req.url.startsWith('/mp/ws')) return; // 其他（例如 vite HMR）不管
    wss.handleUpgrade(req, socket, head, (ws) => {
      const conn: ConnInfo = { id: 'dev' + ++seq + '-' + Math.random().toString(36).slice(2, 8), group: 'dev' };
      sockets.set(conn.id, ws);
      // 訊息依序處理（Hub 是 async）
      let chain = Promise.resolve();
      ws.on('message', (data) => {
        const text = data.toString();
        if (text === 'ping') {
          if (ws.readyState === ws.OPEN) ws.send('pong');
          return;
        }
        chain = chain.then(() => hub.onMessage(conn, text)).catch(() => {});
      });
      ws.on('close', () => {
        chain = chain.then(() => hub.onClose(conn)).catch(() => {});
        sockets.delete(conn.id);
      });
    });
  });
}
