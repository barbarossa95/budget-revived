/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Адрес, на котором слушает API. `localhost` на macOS может резолвиться в `::1`
// и давать отказ в соединении, поэтому по умолчанию — `127.0.0.1`. Префикс без `VITE_`:
// значение не попадает в клиентский бандл.
const apiProxyTarget = process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:8000';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: apiProxyTarget, changeOrigin: true },
    },
  },
  // https://vitest.dev/config/
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
});
