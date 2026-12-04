import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const api = env.YNK_API_URL || 'http://127.0.0.1:4000';

  return {
    plugins: [react()],
    resolve: {
      alias: { '@': path.resolve(__dirname, 'src') },
    },
    server: {
      host: '0.0.0.0',
      port: Number(env.PORT || 3000),
      strictPort: false,
      allowedHosts: env.VITE_ALLOWED_HOSTS ? env.VITE_ALLOWED_HOSTS.split(',') : true,
      proxy: {
        '/api': { target: api, changeOrigin: true },
        '/ws': { target: api, ws: true, changeOrigin: true },
        '/storage': { target: env.YNK_STORAGE_URL || 'http://127.0.0.1:59000', changeOrigin: true, rewrite: (p) => p.replace(/^\/storage/, '') },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks: {
            vendor: ['react', 'react-dom', 'react-router-dom'],
            editor: ['@tiptap/react', '@tiptap/starter-kit', '@tiptap/extension-collaboration', 'yjs'],
            dnd: ['@dnd-kit/core', '@dnd-kit/sortable'],
          },
        },
      },
    },
  };
});
