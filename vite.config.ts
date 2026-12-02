import { defineConfig } from 'vite';

export default defineConfig({
  // GitHub Pages 網址是 https://<帳號>.github.io/nailong-vs-zombies/，部署時資源路徑要加上 repo 名稱
  base: process.env.GITHUB_PAGES ? '/nailong-vs-zombies/' : '/',
  server: { port: 5173 },
  // three.js 本身約 550KB，這是預期大小
  build: { target: 'es2020', chunkSizeWarningLimit: 800 },
});
