// Vercel Node.js Function adapter for the shared Fetch-based relay.
import { handleRelay } from '../proxy/relay.js';

export const config = { api: { bodyParser: false } };
export const maxDuration = 10;
const MAX_REQUEST_BYTES = 5 * 1024 * 1024;

async function readBody(req) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) {
      // Drain the complete request before returning 413.
      tooLarge = true;
      continue;
    }
    if (!tooLarge) chunks.push(chunk);
  }
  if (tooLarge) throw new Error('BODY_TOO_LARGE');
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  try {
    const host = req.headers.host;
    if (!host) {
      res.statusCode = 400;
      res.end('missing host');
      return;
    }
    const url = new URL(req.url || '/__proxy', 'https://' + host);
    const method = (req.method || 'GET').toUpperCase();
    const body = method === 'POST' ? await readBody(req) : undefined;
    const request = new Request(url, { method, headers: req.headers, body });
    const response = await handleRelay(request, process.env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    try {
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      if (!res.destroyed) res.destroy(error);
    }
  } catch (error) {
    if (res.headersSent) {
      if (!res.destroyed) res.destroy(error);
      return;
    }
    if (res.destroyed) return;
    const status = error && error.message === 'BODY_TOO_LARGE' ? 413 : 500;
    res.statusCode = status;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(status === 413 ? 'request body too large' : 'relay server error');
  }
}
