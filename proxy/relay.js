/* Same-origin Geometry Dash relay shared by Pages, Vercel and Node. */
const ALLOWED_HOSTS = [
  /(^|\.)boomlings\.com$/i,
  /(^|\.)robtopgames\.(com|net|org)$/i,
  /(^|\.)geometrydashfiles\.b-cdn\.net$/i,
  /(^|\.)ngfiles\.com$/i,
  /(^|\.)newgrounds\.com$/i,
];
// Temporary direct-only mode: contact the requested Boomlings URL without proxy fallbacks.
const MAX_REQUEST_BYTES = 5 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TOTAL_TIMEOUT_MS = 8500;
const ATTEMPT_TIMEOUT_MS = 2500;
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Expose-Headers': 'X-GD-Relay, X-GD-Relay-Via, X-GD-Upstream-Status, X-GD-Upstream-Type, X-GD-Upstream-Preview, X-GD-Upstream-Error-Code',
  'Access-Control-Max-Age': '86400',
};

function reply(body, status, extra) {
  return new Response(body, { status, headers: Object.assign({
    'Content-Type': 'text/plain; charset=UTF-8',
    'Cache-Control': 'no-store',
    'X-GD-Relay': '1',
  }, CORS_HEADERS, extra || {}) });
}
function allowedTarget(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') ||
      !ALLOWED_HOSTS.some(re => re.test(url.hostname))) return null;
  return url;
}
async function readLimited(stream, limit) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('BODY_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}
function refused(status, type, bytes) {
  if (status === 403 || status === 429 || status >= 500 || (status >= 300 && status < 400)) return true;
  const head = new TextDecoder().decode(bytes.slice(0, 4096)).trim();
  if (/^(forbidden|access denied|request blocked)(\b|[.:])/i.test(head)) return true;
  if (type.includes('html') && /you have been blocked|cloudflare|cf-error|error code:?\s*10\d\d|attention required/i.test(head)) return true;
  return false;
}
async function fetchWithSafeRedirects(startUrl, method, contentType, body, direct, deadline) {
  let url = startUrl;
  let currentMethod = method;
  let currentBody = body;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('RELAY_TIMEOUT');
    const headers = { Accept: '*/*' };
    if (contentType && currentMethod !== 'GET' && currentMethod !== 'HEAD') headers['Content-Type'] = contentType;
    const res = await fetch(url, {
      method: currentMethod,
      headers,
      body: currentMethod === 'GET' || currentMethod === 'HEAD' ? undefined : currentBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.min(ATTEMPT_TIMEOUT_MS, remaining)),
    });
    if (![301,302,303,307,308].includes(res.status)) return res;
    const location = res.headers.get('location');
    if (!location || !direct || hop === MAX_REDIRECTS) return res;
    const next = allowedTarget(new URL(location, url).href);
    if (!next) throw new Error('REDIRECT_HOST_NOT_ALLOWED');
    url = next.href;
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
      currentMethod = 'GET';
      currentBody = undefined;
    }
  }
  throw new Error('TOO_MANY_REDIRECTS');
}
async function tryFetch(url, method, contentType, body, direct, deadline) {
  const res = await fetchWithSafeRedirects(url, method, contentType, body, direct, deadline);
  const type = (res.headers.get('content-type') || '').toLowerCase();
  const bytes = method === 'HEAD' ? new Uint8Array() : await readLimited(res.body, MAX_RESPONSE_BYTES);
  return { status: res.status, type, bytes, refused: refused(res.status, type, bytes) };
}
export async function handleRelay(request, env) {
  if (request.method === 'OPTIONS') return reply(null, 204);
  if (!['GET','POST','HEAD'].includes(request.method)) return reply('method not allowed', 405);
  const raw = new URL(request.url).searchParams.get('url');
  if (!raw) return reply('gd relay ok', 200);
  const target = allowedTarget(raw);
  if (!target) return reply('target host not allowed', 400);
  let body;
  if (request.method === 'POST') {
    const length = Number(request.headers.get('content-length') || 0);
    if (length > MAX_REQUEST_BYTES) return reply('request body too large', 413);
    try { body = await readLimited(request.body, MAX_REQUEST_BYTES); }
    catch (error) {
      if (error.message === 'BODY_TOO_LARGE') return reply('request body too large', 413);
      return reply('could not read request body', 400);
    }
  }
  const contentType = request.headers.get('content-type') || '';
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  const attempts = [{ via: 'direct', url: target.href, direct: true }];
  let lastError = null;
  let upstreamDiagnostic = null;
  let upstreamStatus = null;
  let upstreamType = null;
  let upstreamPreview = '';
  let upstreamErrorCode = '';
  for (const attempt of attempts) {
    if (Date.now() >= deadline) break;
    try {
      const result = await tryFetch(attempt.url, request.method, contentType, body, attempt.direct, deadline);
      upstreamStatus = result.status;
      upstreamType = result.type || 'unknown';
      const decodedBody = new TextDecoder().decode(result.bytes.slice(0, 4096));
      const codeMatch = decodedBody.match(/\b(?:error\s*code\s*[:#]?\s*|error\s+)(1\d{3})\b/i);
      upstreamErrorCode = codeMatch ? codeMatch[1] : '';
      upstreamPreview = decodedBody.slice(0, 240).replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ').trim();
      if (!result.refused) {
        let via = 'direct';
        if (!attempt.direct) { try { via = new URL(attempt.via).hostname; } catch { via = 'upstream'; } }
        return reply(request.method === 'HEAD' ? null : result.bytes, result.status, {
          'Content-Type': result.type || 'text/plain; charset=UTF-8',
          'X-GD-Relay-Via': via,
          'X-GD-Upstream-Status': String(result.status),
          'X-GD-Upstream-Type': result.type || 'unknown',
        });
      }
      upstreamDiagnostic = `upstream HTTP ${result.status}; content-type=${result.type || 'unknown'}; refused=${result.refused}${upstreamPreview ? `; body-preview=${upstreamPreview}` : ''}`;
      lastError = new Error('UPSTREAM_REFUSED');
    } catch (error) {
      lastError = error;
      upstreamDiagnostic = `direct fetch failed; ${error && error.name ? error.name : 'Error'}: ${error && error.message ? String(error.message).slice(0, 180) : 'unknown error'}`;
    }
  }
  if (lastError && lastError.message === 'BODY_TOO_LARGE') return reply('upstream response too large', 502);
  if (lastError && lastError.message === 'RELAY_TIMEOUT') return reply('relay timed out', 504);
  if (lastError && lastError.message === 'REDIRECT_HOST_NOT_ALLOWED') return reply('redirect host not allowed', 502);
  return reply(upstreamDiagnostic || 'direct fetch failed before an upstream response was received', 502, {
    'X-GD-Upstream-Status': upstreamStatus === null ? 'unavailable' : String(upstreamStatus),
    'X-GD-Upstream-Type': upstreamType || 'unavailable',
    'X-GD-Upstream-Preview': upstreamPreview,
    'X-GD-Upstream-Error-Code': upstreamErrorCode,
  });
}
