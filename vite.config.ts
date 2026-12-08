import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';

const adminDirEntry = path.resolve(__dirname, 'admin/index.html');
const adminRootEntry = path.resolve(__dirname, 'admin.html');

function copyRuntimeAssetsPlugin(): Plugin {
  return {
    name: 'copy-runtime-assets-web',
    closeBundle() {
      const pairs = [
        [path.resolve(__dirname, 'assets'), path.resolve(__dirname, 'dist', 'assets')],
        [path.resolve(__dirname, 'admin', 'assets'), path.resolve(__dirname, 'dist', 'admin', 'assets')],
      ];
      for (const [src, dest] of pairs) {
        if (fs.existsSync(src)) {
          fs.mkdirSync(dest, {recursive: true});
          fs.cpSync(src, dest, {recursive: true});
        }
      }
    },
  };
}

export default defineConfig(() => {
  const input: Record<string, string> = {
    main: path.resolve(__dirname, 'index.html'),
    dashboard: path.resolve(__dirname, 'dashboard.html'),
  };
  if (fs.existsSync(adminDirEntry)) {
    input.admin = adminDirEntry;
  } else if (fs.existsSync(adminRootEntry)) {
    input.admin = adminRootEntry;
  }

  return {
    base: './',
    plugins: [react(), tailwindcss(), copyRuntimeAssetsPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      rollupOptions: {
        input,
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
