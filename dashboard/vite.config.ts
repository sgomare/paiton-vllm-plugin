import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The dashboard host (server/index.mjs) owns every /api route; in dev Vite proxies them to it
// so the page is single-origin in development exactly as it is when packaged.
const host = process.env.PAITON_HOST ?? 'http://127.0.0.1:8891';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5188,
    strictPort: true,
    proxy: {
      '/api': { target: host, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});