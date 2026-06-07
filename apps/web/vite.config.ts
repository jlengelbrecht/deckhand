import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// PWA config (vite-plugin-pwa) for the v2 mobile surface + web push is added later.
export default defineConfig({
  plugins: [react()],
});
