import { defineConfig } from 'vite';

// base: './' 让产物可以用 file:// 直接打开，也能挂在 GitHub Pages 的子路径下
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 4000,
  },
  server: {
    host: '127.0.0.1',
    port: 5210,
  },
});
