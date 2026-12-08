import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import {defineConfig, type Plugin} from 'vite';

function copyRuntimeAssetsPlugin(): Plugin {
  return {
    name: 'copy-runtime-assets-apk',
    closeBundle() {
      const srcAssets = path.resolve(import.meta.dirname, 'assets');
      const destAssets = path.resolve(import.meta.dirname, 'dist-apk', 'assets');
      if (fs.existsSync(srcAssets)) {
        fs.mkdirSync(destAssets, {recursive: true});
        fs.cpSync(srcAssets, destAssets, {recursive: true});
      }
    },
  };
}

export default defineConfig(() => ({
  base: './',
  plugins: [react(), tailwindcss(), copyRuntimeAssetsPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
    },
  },
  build: {
    outDir: 'dist-apk',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(import.meta.dirname, 'index.html'),
        dashboard: path.resolve(import.meta.dirname, 'dashboard.html'),
      },
    },
  },
}));
