/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Tailwind v4 is CSS-first (config lives in src/index.css via @theme); the Vite
// plugin replaces the old PostCSS flow. The `@/` alias matches the shadcn/ui
// convention and the tsconfig `paths`. PWA (vite-plugin-pwa) is a v2 concern.
// In dev the web app (5173) talks to the Control Plane (3000) through a proxy so
// the browser stays same-origin — session/ceremony cookies work and there's no
// CORS. This also keeps the WebAuthn ceremony origin = the web origin (RP_ORIGIN
// default http://localhost:5173). In production the two are served same-origin
// (tunnel / reverse proxy). The auth client uses relative /auth + /health URLs.
const API_TARGET = 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // noVNC (the remote-desktop client, Story 2.6) ships ESM with a top-level
  // `await` (its WebCodecs H.264 capability probe), so the target must be a
  // TLA-capable baseline — for BOTH the production build AND the dev server's
  // esbuild dependency pre-bundling. es2022 is a fine floor — noVNC itself
  // requires a modern browser, and the app's reach is a same-origin homelab UI.
  build: { target: 'es2022' },
  optimizeDeps: { esbuildOptions: { target: 'es2022' } },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    proxy: {
      '/auth': { target: API_TARGET, changeOrigin: true },
      '/health': { target: API_TARGET, changeOrigin: true },
      // The versioned Secure API surface (Story 1.5): /api/v1/* + /api/v1/ws.
      '/api': { target: API_TARGET, changeOrigin: true, ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
});
