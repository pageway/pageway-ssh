import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    strictPort: true,
    port: 5173,
    proxy: {
      '/pageway': { target: 'http://127.0.0.1:17173' },
      '/ssh': { target: 'http://127.0.0.1:17173', ws: true },
    },
  },
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: false },
});
