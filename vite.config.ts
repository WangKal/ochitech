/// <reference types="vite/client" />
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// Forward frontend API requests to the Express backend.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  return {
    // Keep your existing configuration here
    plugins: [react()],
    server: {
      proxy: {
        '/api': {
          target: env.VITE_API_BASE_URL || 'http://localhost:3001',
          changeOrigin: true,
        },
      },
    },
  };
});