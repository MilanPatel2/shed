import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // The engine and protocol live above this directory and are shared with
  // the worker, so the dev server needs permission to read them.
  server: {
    fs: { allow: ['..'] },
    proxy: {
      '/api': { target: 'http://localhost:8787', ws: true, changeOrigin: true },
    },
  },
  build: { outDir: '../dist', emptyOutDir: true },
});
