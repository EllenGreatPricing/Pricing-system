import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Serves the built web app (apps/web/dist) from the API's own origin, so one
 * service answers both the pages and /v1. Unknown page addresses get index.html
 * and the app's router takes over; anything under /v1 or /health stays a JSON 404.
 * Returns null when the request is not for the web app.
 */
export function webAppServer(distDir: string) {
  const root = path.resolve(distDir);
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return null;
    const pathname = decodeURIComponent(req.url.split('?')[0]!);
    if (pathname === '/v1' || pathname.startsWith('/v1/') || pathname === '/health') return null;

    const file = path.resolve(root, '.' + pathname);
    const inside = file === root || file.startsWith(root + path.sep);
    const isFile = inside && (await stat(file).catch(() => null))?.isFile();
    if (isFile) {
      // Vite names build assets by content hash, so they never change under the same name.
      const immutable = pathname.startsWith('/assets/');
      return reply
        .code(200)
        .type(TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream')
        .header('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=300')
        .send(await readFile(file));
    }
    // A missing asset is a real 404; any other page address is a route inside the app.
    if (path.extname(pathname)) return null;
    return reply
      .code(200)
      .type(TYPES['.html']!)
      .header('cache-control', 'no-cache')
      .send(await readFile(path.join(root, 'index.html')));
  };
}
