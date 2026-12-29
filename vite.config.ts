import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  worker: { format: 'es' },
  // Only the STEP worker uses these; without this the dev server reloads the page during the first upload.
  optimizeDeps: { include: ['occt-import-js', 'three/examples/jsm/exporters/GLTFExporter.js'] },
  build: { chunkSizeWarningLimit: 1500 },
});
