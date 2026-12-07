/* Same-origin relay for the Geometry Dash servers.
 *
 * The page sends every request for boomlings.com (level search, downloads,
 * comments, accounts) to `<page origin>/__proxy?url=<target>`. Because the
 * relay lives on the same site as the game, any network that can load the game
 * can also reach it, even where boomlings.com, vercel.app and workers.dev are
 * blocked. The relay then fetches the target from the server side.
 *
 * Boomlings refuses requests coming from Cloudflare Workers, so when the
 * direct fetch is refused the relay retries through the upstream proxies
 * (server to server, out of reach of the player's network filter).
 *
 * The same handler is used by the Cloudflare Pages Function
 * (functions/__proxy.js), the Vercel function (api/proxy.js) and the
 * standalone Node server (server.js).
 */

// Only Geometry Dash hosts can be relayed, so this is not an open proxy.
const ALLOWED_HOSTS = [
  /(^|\.)boomlings\.com$/i,
  /(^|\.)robtopgames\.(com|net|org)$/i,
  /(^|\.)geometrydashfiles\.b-cdn\.net$/i,
  /(^|\.)ngfiles\.com$/i,
  /(^|\.)newgrounds\.com$/i,
];

// Tried in order when the direct request is refused. Override with the
// GD_UPSTREAM_PROXIES environment variable (comma-separated, each ending in
// "?url=" or similar). Set it to "none" to disable.
const DEFAULT_UPSTREAMS = [
  'https://boomlings-navy.vercel.app/?url=',
  'https://boomlings.ale7208.workers.dev/?url=',
  'https://boomlings.ale728.workers.dev/?url=',
];

const TIMEOUT_MS = 20000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Expose-Headers': 'X-GD-Relay, X-GD-Relay-Via',
  'Access-Control-Max-Age': '86400',
};

function reply(body, status, extra) {
  return new Response(body, {
    status,
    headers: Object.assign({
      'Content-Type': 'text/plain; charset=UTF-8',
      'Cache-Control': 'no-store',
      'X-GD-Relay': '1',
    }, CORS_HEADERS, extra || {}),
  });
}

function upstreamList(env) {
  const raw = env && typeof env.GD_UPSTREAM_PROXIES === 'string' ? env.GD_UPSTREAM_PROXIES.trim() : '';
  if (!raw) return DEFAULT_UPSTREAMS;
  if (raw.toLowerCase() === 'none') return [];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function allowedTarget(value) {
  let url;
  try { url = new URL(value); } catch (e) { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!ALLOWED_HOSTS.some((re) => re.test(url.hostname))) return null;
  return url;
}

// A response from Boomlings that means "this caller is blocked", as opposed to
// a normal game answer (which is plain text such as "-1" or level data).
function refused(status, type, bytes) {
  if (status === 403 || status === 429 || status >= 500) return true;
  if (type.indexOf('html') < 0) return false;
  const head = new TextDecoder().decode(bytes.slice(0, 4096));
  return /you have been blocked|cloudflare|cf-error|error code:?\s*10\d\d|attention required/i.test(head);
}

async function tryFetch(url, method, contentType, body) {
  const headers = { 'Accept': '*/*', 'User-Agent': '' };
  if (contentType) headers['Content-Type'] = contentType;
  const res = await fetch(url, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : body,
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const type = (res.headers.get('content-type') || '').toLowerCase();
  return { status: res.status, type, bytes, refused: refused(res.status, type, bytes) };
}

export async function handleRelay(request, env) {
  if (request.method === 'OPTIONS') return reply(null, 204);
  if (request.method !== 'GET' && request.method !== 'POST' && request.method !== 'HEAD') {
    return reply('method not allowed', 405);
  }

  const params = new URL(request.url).searchParams;
  const raw = params.get('url');
  if (!raw) return reply('gd relay ok', 200);

  const target = allowedTarget(raw);
  if (!target) return reply('target host not allowed', 400);

  const method = request.method;
  const contentType = request.headers.get('content-type') || '';
  const body = method === 'POST' ? new Uint8Array(await request.arrayBuffer()) : undefined;

  const attempts = [{ via: 'direct', url: target.href }]
    .concat(upstreamList(env).map((base) => ({ via: base, url: base + encodeURIComponent(target.href) })));

  let last = null;
  let lastError = null;
  for (const attempt of attempts) {
    try {
      const result = await tryFetch(attempt.url, method, contentType, body);
      last = Object.assign(result, { via: attempt.via });
      if (!result.refused) break;
    } catch (e) {
      lastError = e;
    }
  }

  if (!last) return reply('relay could not reach the server: ' + (lastError && lastError.message), 502);

  let via = 'direct';
  if (last.via !== 'direct') {
    try { via = new URL(last.via).hostname; } catch (e) { via = 'upstream'; }
  }
  return reply(method === 'HEAD' ? null : last.bytes, last.status, {
    'Content-Type': last.type || 'text/plain; charset=UTF-8',
    'X-GD-Relay-Via': via,
  });
}
