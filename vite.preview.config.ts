import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: '/tmp/avatar-build',
    emptyOutDir: true,
    rollupOptions: { input: [path.resolve(__dirname, '__preview/avatar.html'), path.resolve(__dirname, '__preview/camera.html'), path.resolve(__dirname, '__preview/mic.html'), path.resolve(__dirname, '__preview/screens.html')] },
  },
});
