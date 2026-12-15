
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Forward frontend API requests to the Express backend.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
})
