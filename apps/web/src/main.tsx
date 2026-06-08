import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Self-hosted Geist (NFR-3 — no external font CDN). These bundle the variable
// font files locally; the family names match --font-sans / --font-mono.
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './index.css';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { queryClient } from '@/lib/query';
import { router } from '@/router';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
