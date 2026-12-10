// Cloudflare Pages Function: serves the same-origin relay at /__proxy.
import { handleRelay } from '../proxy/relay.js';

export function onRequest(context) {
  return handleRelay(context.request, context.env);
}
