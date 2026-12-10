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

function isBrowserNavigation(request) {
  const mode = (request.headers.get('sec-fetch-mode') || '').toLowerCase();
  const dest = (request.headers.get('sec-fetch-dest') || '').toLowerCase();
  const accept = (request.headers.get('accept') || '').toLowerCase();
  return mode === 'navigate' || dest === 'document' || (accept.includes('text/html') && !accept.includes('application/json'));
}
function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}
function diagnosticPage(proxyStatus, upstreamStatus, reason, upstreamType, upstreamBody, proxyBody) {
  const upstreamLabel = upstreamStatus == null ? 'N/A — unable to establish a connection' : 'HTTP ' + upstreamStatus;
  const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GD Proxy — Diagnostics</title>' +
    '<style>body{margin:0;padding:22px;background:#101827;color:#e5e7eb;font:15px system-ui,sans-serif}main{max-width:850px;margin:auto}h1{font-size:22px}section{background:#1f2937;border:1px solid #475569;border-radius:10px;padding:14px;margin:12px 0}strong{color:#93c5fd}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:45vh;overflow:auto;background:#111827;padding:12px;border-radius:6px}p{overflow-wrap:anywhere}.muted{color:#9ca3af}</style><main><h1>Geometry Dash Webport — Proxy Diagnostics</h1>' +
    '<section><p><strong>GD Proxy:</strong> HTTP ' + escapeHtml(proxyStatus) + '</p><p><strong>Boomlings:</strong> ' + escapeHtml(upstreamLabel) + '</p><p><strong>Response type:</strong> ' + escapeHtml(upstreamType || 'N/A') + '</p><p><strong>Reason:</strong> ' + escapeHtml(reason || 'Request completed') + '</p></section>' +
    '<section><h2>Boomlings Response</h2><pre>' + escapeHtml(upstreamBody || 'Not available') + '</pre></section>' +
    '<section><h2>GD Proxy Response</h2><pre>' + escapeHtml(proxyBody || 'Not available') + '</pre></section><p class="muted">This report is shown when the proxy URL is opened directly. Game requests receive the normal response.</p></main></html>';
  return new Response(html, { status: proxyStatus, headers: { 'Content-Type': 'text/html; charset=UTF-8', 'Cache-Control': 'no-store' } });
}
function reply(body, status, extra) {
  return new Response(body, { status, headers: Object.assign({
    'Content-Type': 'text/plain; charset=UTF-8',
    'Cache-Control': 'no-store',
    'X-GD-Relay': '1',
    'X-Content-Type-Options': 'nosniff',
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
function isCloudflareAsnBlock(status, type, bytes) {
  if (status !== 403) return false;
  const head = new TextDecoder().decode(bytes.slice(0, 8192));
  return /\b1005\b/.test(head) && (type.includes('html') || /cloudflare/i.test(head));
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
    if (!next) { try { await res.body?.cancel(); } catch {} throw new Error('REDIRECT_HOST_NOT_ALLOWED'); }
    if (new URL(url).protocol === 'https:' && next.protocol !== 'https:') {
      try { await res.body?.cancel(); } catch {}
      throw new Error('REDIRECT_HTTPS_DOWNGRADE');
    }
    try { await res.body?.cancel(); } catch {}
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
  // The relay is same-origin by default. Cross-origin use requires explicit operator approval.
  const requestOrigin = new URL(request.url).origin;
  const callerOrigin = request.headers.get('origin');
  const allowedOrigins = String(env?.GD_ALLOWED_ORIGINS || '').split(',').map(v => v.trim()).filter(Boolean);
  if ((callerOrigin && callerOrigin !== requestOrigin && !allowedOrigins.includes(callerOrigin)) ||
      (request.headers.get('sec-fetch-site') === 'cross-site' && !allowedOrigins.includes(callerOrigin || ''))) {
    return reply('cross-origin relay requests are not allowed', 403);
  }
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
      upstreamPreview = decodedBody.slice(0, 240).replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7E]/g, '?').trim();
      if (!result.refused) {
        let via = 'direct';
        if (!attempt.direct) { try { via = new URL(attempt.via).hostname; } catch { via = 'upstream'; } }
        if (isBrowserNavigation(request)) {
          const upstreamText = request.method === 'HEAD' ? '' : new TextDecoder().decode(result.bytes.slice(0, 8192));
          return diagnosticPage(result.status, result.status, 'Boomlings responded successfully.', result.type || 'unknown', upstreamText, 'The proxy received a response from Boomlings.');
        }
        const unsafeDocument = result.type.includes('text/html') || result.type.includes('image/svg+xml') || result.type.includes('application/xhtml+xml');
        const emptyStatus = result.status === 204 || result.status === 205;
        return reply(request.method === 'HEAD' || emptyStatus ? null : result.bytes, result.status, {
          'Content-Type': unsafeDocument ? 'text/plain; charset=UTF-8' : (result.type || 'text/plain; charset=UTF-8'),
          ...(unsafeDocument ? { 'Content-Disposition': 'attachment; filename="upstream-response.txt"', 'Content-Security-Policy': 'sandbox' } : {}),
          'X-GD-Relay-Via': via,
          'X-GD-Upstream-Status': String(result.status),
          'X-GD-Upstream-Type': result.type || 'unknown',
        });
      }
      upstreamDiagnostic = isCloudflareAsnBlock(result.status, result.type, result.bytes)
        ? `Cloudflare Error 1005: Boomlings rejected the hosting provider's ASN (HTTP ${result.status}). This is an upstream access restriction, not a browser CORS or JavaScript error.`
        : `upstream HTTP ${result.status}; content-type=${result.type || 'unknown'}; refused=${result.refused}${upstreamPreview ? `; body-preview=${upstreamPreview}` : ''}`;
      lastError = new Error('UPSTREAM_REFUSED');
    } catch (error) {
      lastError = error;
      upstreamDiagnostic = `direct fetch failed; ${error && error.name ? error.name : 'Error'}: ${error && error.message ? String(error.message).slice(0, 180) : 'unknown error'}`;
    }
  }
  if (lastError && lastError.message === 'BODY_TOO_LARGE') return reply('upstream response too large', 502);
  if (lastError && (lastError.message === 'RELAY_TIMEOUT' || lastError.name === 'TimeoutError' || lastError.name === 'AbortError')) return reply('relay timed out', 504);
  if (lastError && lastError.message === 'REDIRECT_HTTPS_DOWNGRADE') return reply('HTTPS redirect downgrade is not allowed', 502);
  if (lastError && lastError.message === 'REDIRECT_HOST_NOT_ALLOWED') return reply('redirect host not allowed', 502);
  const failureReason = upstreamDiagnostic || 'Direct fetch failed before an upstream response was received';
  if (isBrowserNavigation(request)) {
    return diagnosticPage(502, upstreamStatus, failureReason, upstreamType, upstreamPreview, failureReason);
  }
  return reply(failureReason, 502, {
    'X-GD-Upstream-Status': upstreamStatus === null ? 'unavailable' : String(upstreamStatus),
    'X-GD-Upstream-Type': upstreamType || 'unavailable',
    'X-GD-Upstream-Preview': upstreamPreview,
    'X-GD-Upstream-Error-Code': upstreamErrorCode,
  });
}
