import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `--mode online` builds the version that runs entirely in the browser, for static hosting.
export default defineConfig(({ mode }) => ({
  root: 'web',
  base: './',
  plugins: [react()],
  build: { outDir: mode === 'online' ? '../dist-online' : '../dist', emptyOutDir: true },
  server: { host: '127.0.0.1', port: 5180, fs: { allow: ['..'] }, proxy: mode === 'online' ? undefined : { '/api': 'http://127.0.0.1:4100' } },
  preview: { host: '127.0.0.1', port: 4200 },
}));
