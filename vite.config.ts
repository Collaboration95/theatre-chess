import { defineConfig } from 'vite';
// Dev: Vite on 5101, API/WS server on 5111 (proxied). Prod: server.js serves dist/ on PORT (default 5101).
export default defineConfig({
  server: {
    allowedHosts: ['.ts.net'],
    host: true,
    proxy: {
      '/api': 'http://localhost:5111',
      '/ws': { target: 'ws://localhost:5111', ws: true },
    },
  },
});
