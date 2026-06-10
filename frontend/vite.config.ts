import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:8000',
    },
  },
  build: {
    outDir: 'dist',
    // three.js is large and only needed by the lazy-loaded 3D preview tab —
    // keep it in its own chunk so the main bundle stays lean. The chunk is
    // ~574 kB raw / ~148 kB gzip and fetched on demand; the default 500 kB
    // warning threshold is raised just past it deliberately.
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.replace(/\\/g, '/').includes('node_modules/three')) return 'three';
          return undefined;
        },
      },
    },
  },
});
