import { defineConfig } from 'vite';

export default defineConfig({
  // GitHub Pages 網址是 https://<帳號>.github.io/nailong-vs-zombies/，部署時資源路徑要加上 repo 名稱
  base: process.env.GITHUB_PAGES ? '/nailong-vs-zombies/' : '/',
  // Cloudflare 正式版：編譯期完全關閉並移除所有除錯工具（?debug、快捷鍵、window.game 等）
  define: {
    __ENABLE_DEBUG__: 'false',
  },
  server: { port: 5173 },
  // three.js 本身約 550KB，這是預期大小；正式版關閉 sourcemap
  build: { target: 'es2020', chunkSizeWarningLimit: 800, sourcemap: false },
});
