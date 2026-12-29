import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  worker: { format: 'es' },
  // Only the upload worker uses these; without this the dev server reloads the page during the first upload.
  optimizeDeps: { include: [
    'occt-import-js', 'three/examples/jsm/exporters/GLTFExporter.js', 'meshoptimizer',
    '@gltf-transform/core', '@gltf-transform/extensions', '@gltf-transform/functions',
  ] },
  build: { chunkSizeWarningLimit: 1500 },
});
