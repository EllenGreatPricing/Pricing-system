import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the API runs on :4000 and is proxied, so the app and API share an origin.
// In production, serve both behind one origin (reverse proxy: /v1 → API, everything else → this build).
export default defineConfig({
  plugins: [react()],
  server: { port: 3000, proxy: { '/v1': 'http://localhost:4000' } },
});
