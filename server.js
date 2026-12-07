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
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));

    if (url.pathname === '/__proxy') {
      const body = req.method === 'POST' ? await readBody(req) : undefined;
      const request = new Request(url.href, { method: req.method, headers: req.headers, body });
      const response = await handleRelay(request, process.env);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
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
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('server error');
  }
});

server.listen(PORT, () => console.log('Geometry Dash webport on http://localhost:' + PORT));
