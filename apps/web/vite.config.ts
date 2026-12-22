import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            return undefined;
          }
          if (
            id.includes('react-markdown') ||
            id.includes('remark-') ||
            id.includes('rehype-') ||
            id.includes('unified') ||
            id.includes('mdast') ||
            id.includes('micromark')
          ) {
            return 'markdown';
          }
          if (id.includes('lucide-react')) {
            return 'icons';
          }
          if (id.includes('react-dom') || id.includes('react-router')) {
            return 'react-vendor';
          }
          return undefined;
        },
      },
    },
  },
});
