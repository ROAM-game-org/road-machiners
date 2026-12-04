import { fileURLToPath } from 'node:url';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('./dashboard', import.meta.url)),
  base: '/factory/',
  plugins: [preact()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    sourcemap: false,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./dashboard/index.html', import.meta.url)),
        home: fileURLToPath(new URL('./dashboard/home.html', import.meta.url)),
      },
    },
  },
});
