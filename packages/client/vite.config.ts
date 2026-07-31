import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * Multi-page build.
 *
 * The split is not cosmetic: `/controller` runs on whatever phone a visitor
 * happens to be holding, on venue wifi, and must be interactive in under two
 * seconds. It therefore gets its own entry point that never imports Three.js
 * or any stage asset — the manual chunking below exists to keep that true,
 * and `npm run event:preflight` fails the build if it stops being true.
 */
export default defineConfig({
  root: __dirname,
  publicDir: resolve(__dirname, 'public'),
  server: {
    port: 5173,
    host: true,
  },
  preview: { port: 5173, host: true },
  build: {
    target: 'es2022',
    sourcemap: true,
    cssCodeSplit: true,
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'index.html'),
        display: resolve(__dirname, 'display.html'),
        join: resolve(__dirname, 'join.html'),
        controller: resolve(__dirname, 'controller.html'),
        host: resolve(__dirname, 'host.html'),
        leaderboard: resolve(__dirname, 'leaderboard.html'),
        admin: resolve(__dirname, 'admin.html'),
      },
      output: {
        manualChunks(id) {
          // Three.js is heavy and belongs only to the pages that render a
          // 3D scene. Isolating it keeps it out of every other entry's graph.
          if (id.includes('node_modules/three')) return 'three';
          if (id.includes('node_modules/qrcode')) return 'qrcode';
          return undefined;
        },
      },
    },
    chunkSizeWarningLimit: 900,
  },
  resolve: {
    alias: {
      '@riders/shared': resolve(__dirname, '../shared/src/index.ts'),
    },
  },
});
