/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    // Same-origin API in development, mirroring production (Django serves the SPA).
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 1500, // map libraries are large but lazy-loaded
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    css: false,
  },
})
