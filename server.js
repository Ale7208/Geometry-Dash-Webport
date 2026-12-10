// Standalone server: serves the game and the relay at /__proxy.
//   node server.js            (PORT defaults to 8080)
// Run it on a machine whose network can reach boomlings.com (a cloud host
// such as Render, Railway or a VPS). Running it on a computer inside a network
// that blocks boomlings.com will not help, because the relay's own requests
// would be blocked too.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleRelay } from './proxy/relay.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8080;
const STATIC = new Set(['/index.html', '/sw.js']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

async function readBody(req) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 5 * 1024 * 1024) {
      // Drain the complete request before returning 413.
      tooLarge = true;
      continue;
    }
    if (!tooLarge) chunks.push(chunk);
  }
  if (tooLarge) throw new Error('BODY_TOO_LARGE');
  return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));

    if (url.pathname === '/__proxy') {
      const body = req.method === 'POST' ? await readBody(req) : undefined;
      const request = new Request(url.href, { method: req.method, headers: req.headers, body });
      const response = await handleRelay(request, process.env);
      const headers = Object.fromEntries(response.headers);
      res.writeHead(response.status, headers);
      try {
        const bytes = await response.arrayBuffer();
        res.end(Buffer.from(bytes));
      } catch (error) {
        // Headers are already committed; never attempt a second writeHead.
        if (!res.destroyed) res.destroy(error);
      }
      return;
    }

    const path = url.pathname === '/' ? '/index.html' : normalize(url.pathname);
    if (!STATIC.has(path)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    const data = await readFile(join(ROOT, path));
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    if (res.headersSent) {
      if (!res.destroyed) res.destroy(e);
      return;
    }
    if (res.destroyed) return;
    const status = e && e.message === 'BODY_TOO_LARGE' ? 413 : 500;
    res.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end(status === 413 ? 'request body too large' : 'server error');
  }
});

server.listen(PORT, () => console.log('Geometry Dash webport on http://localhost:' + PORT));
