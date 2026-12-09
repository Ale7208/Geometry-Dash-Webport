// Vercel Function: serves the same-origin relay. vercel.json rewrites
// /__proxy to this file, so the page reaches it at <site>/__proxy.
import { handleRelay } from '../proxy/relay.js';

export const maxDuration = 10;

function handle(request) {
  return handleRelay(request, process.env);
}

export const GET = handle;
export const POST = handle;
export const HEAD = handle;
export const OPTIONS = handle;
