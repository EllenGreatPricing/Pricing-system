import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the API runs on :4000 and is proxied, so the app and API share an origin.
// API_PROXY and WEB_PORT let a second copy run beside the first (for example a throwaway demo database).
// In production, serve both behind one origin (reverse proxy: /v1 → API, everything else → this build).
export default defineConfig({
  plugins: [react()],
  server: { port: Number(process.env.WEB_PORT ?? 3000), proxy: { '/v1': process.env.API_PROXY ?? 'http://localhost:4000' } },
});
