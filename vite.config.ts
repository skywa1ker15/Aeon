import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Relative base: the same build works on user pages, project pages and local preview.
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
})
