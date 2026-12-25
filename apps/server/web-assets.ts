import type { FastifyInstance } from 'fastify';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const consolePolicy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'";
// The offline reader embeds its scripts and database. Keep the same network
// restrictions when opening the synthetic demo from the local console.
export const readerPolicy =
  "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; worker-src blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function registerWebAssets(api: FastifyInstance, root: string) {
  const dist = resolve(root);
  api.get('/*', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (path.startsWith('/api/')) return reply.code(404).send({ error: 'Route inconnue.' });
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : decodeURIComponent(path)));
    if (!file.startsWith(dist + sep) || !(await stat(file).catch(() => null))?.isFile())
      return reply.code(404).send({ error: 'Ressource introuvable.' });

    // Only the content-addressed Vite bundles can outlive a deployment.
    const versioned = /^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css|woff2|webp|png|svg)$/.test(path);
    const policy = file === resolve(dist, 'demo.html') ? readerPolicy : consolePolicy;
    return reply
      .header('Cache-Control', versioned ? 'private, max-age=31536000, immutable' : 'no-cache')
      .header('Content-Security-Policy', policy + "; frame-ancestors 'none'")
      .type(types[extname(file)] || 'application/octet-stream')
      .send(createReadStream(file));
  });
}
