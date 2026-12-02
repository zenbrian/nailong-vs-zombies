import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173 },
  // three.js 本身約 550KB，這是預期大小
  build: { target: 'es2020', chunkSizeWarningLimit: 800 },
});
