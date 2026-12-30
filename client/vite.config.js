import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import i18n from './i18n/vite-plugin-i18n.mjs';
import theme from './theme/vite-plugin-theme.mjs';

export default defineConfig({
  // i18n runs first: it translates the UI to Italian at build time (UI_LANG=en keeps English).
  // theme rewrites the dark hex colours into variables with the same fallback, so the
  // light theme can override them (fork, docs/web-app.md Theme).
  plugins: [i18n(), theme(), react()],
  server: {
    port: 5173,
    // Vite's default (host unset) binds 127.0.0.1 only, which is unreachable through
    // Docker's port publishing from outside the container. VITE_DOCKER_HOST is set only
    // by docker-compose.yml's `dev` profile service — native dev is unaffected and keeps
    // binding to localhost only.
    host: process.env.VITE_DOCKER_HOST ? true : undefined,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
