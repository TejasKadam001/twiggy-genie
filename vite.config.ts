import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = `http://localhost:${process.env.PORT ?? 8787}`;

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist' },
  server: {
    port: 5180,
    proxy: Object.fromEntries(['/api', '/mcp', '/oauth', '/.well-known', '/healthz'].map((path) => [path, api])),
  },
});
