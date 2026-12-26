import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: {
    fs: { allow: ['.', '../games/werewolf/roles.js'] },
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8085',
    },
  },
  build: {
    outDir: '../public',
    emptyOutDir: true,
  },
})
