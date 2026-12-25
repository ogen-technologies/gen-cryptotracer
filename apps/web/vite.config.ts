import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';
import manifest from '../../package.json' with { type: 'json' };
const localServer = 'http://127.0.0.1:' + (process.env.PORT || 4173);
export default defineConfig({
  root: resolve('apps/web'),
  define: { 'import.meta.env.TRACER_VERSION': JSON.stringify(manifest.version) },
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: { '/api': localServer, '/demo.html': localServer },
  },
  build: {
    outDir: resolve('dist/web'),
    emptyOutDir: true,
    license: { fileName: 'dependency-licenses.md' },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith('/locales/en.json')) return 'english';
          // Keep the framework and the renderer cacheable across UI changes.
          if (id.includes('/node_modules/') && /\.[cm]?js$/.test(id)) return 'runtime';
          if (id.endsWith('/map/renderer.ts')) return 'renderer';
        },
      },
    },
  },
});
