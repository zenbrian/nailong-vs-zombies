import { defineConfig, type Plugin } from 'vite';
import type { Server as HttpServer } from 'node:http';
import { attachDevHub } from './mp-worker/src/devHub';

/** 本地開發時在 /mp/ws 開多人模式傳話站（正式站由 Cloudflare Worker 提供，見 mp-worker/） */
function mpDevHub(): Plugin {
  return {
    name: 'mp-dev-hub',
    configureServer(server) {
      if (server.httpServer) attachDevHub(server.httpServer as HttpServer);
    },
    configurePreviewServer(server) {
      attachDevHub(server.httpServer as HttpServer);
    },
  };
}

export default defineConfig({
  // GitHub Pages 網址是 https://<帳號>.github.io/nailong-vs-zombies/，部署時資源路徑要加上 repo 名稱
  base: process.env.GITHUB_PAGES ? '/nailong-vs-zombies/' : '/',
  // Cloudflare 正式版：編譯期完全關閉並移除所有除錯工具（?debug、快捷鍵、window.game 等）
  define: {
    __ENABLE_DEBUG__: 'false',
  },
  server: { port: 5173 },
  plugins: [mpDevHub()],
  // three.js 本身約 550KB，這是預期大小；正式版關閉 sourcemap
  build: { target: 'es2020', chunkSizeWarningLimit: 800, sourcemap: false },
});
