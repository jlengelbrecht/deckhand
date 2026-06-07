/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Tailwind v4 is CSS-first (config lives in src/index.css via @theme); the Vite
// plugin replaces the old PostCSS flow. The `@/` alias matches the shadcn/ui
// convention and the tsconfig `paths`. PWA (vite-plugin-pwa) is a v2 concern.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
  },
});
