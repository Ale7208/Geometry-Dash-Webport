const PREFIX = "/odproxy/";
const ALLOWED_ROOTS = Object.freeze([
  "boomlings.com", "robtopgames.org", "ngfiles.com", "newgrounds.com",
  "geometrydashfiles.b-cdn.net", "geometrydashfiles.com", "geode-sdk.org",
  "songfilehub.com", "gdmobilewrlist.com",
]);
const ALLOWED_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 8;
const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length",
  "accept-encoding", "origin", "referer", "cookie", "cookie2",
]);

export function isAllowedHost(value) {
  let host = String(value || "").toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host || host.length > 253) return false;
  const labels = host.split(".");
  if (labels.some((label) =>
    !label || label.length > 63 || !/^[a-z0-9-]+$/.test(label) ||
    label.startsWith("-") || label.endsWith("-")
  )) return false;
  return ALLOWED_ROOTS.some((root) => host === root || host.endsWith("." + root));
}

export function resolveUpstreamUrl(requestUrl) {
  const incoming = new URL(requestUrl);
  if (!incoming.pathname.startsWith(PREFIX)) {
    throw new TypeError("Request is outside the /odproxy/ route.");
  }
  const remainder = incoming.pathname.slice(PREFIX.length);
  const separator = remainder.indexOf("/");
  const host = (separator < 0 ? remainder : remainder.slice(0, separator)).toLowerCase();
  const path = separator < 0 ? "/" : remainder.slice(separator);
  if (!host || !isAllowedHost(host)) {
    throw new TypeError("The requested upstream host is not allowed.");
  }
  const target = new URL("https://" + host + path + incoming.search);
  if (target.protocol !== "https:" || target.username || target.password || target.port) {
    throw new TypeError("Unsupported upstream URL authority.");
  }
  return target;
}

function allowedOrigin(origin) {
  if (!origin || origin === "null") return true;
  try {
    const parsed = new URL(origin);
    const pagesHost = parsed.hostname === "gd-webport.pages.dev" ||
      parsed.hostname.endsWith(".gd-webport.pages.dev");
    const localHost = (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
      (parsed.protocol === "http:" || parsed.protocol === "https:");
    return (parsed.protocol === "https:" && pagesHost) || localHost;
  } catch {
    return false;
  }
}

function corsHeaders(request) {
  const headers = new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": ALLOWED_METHODS.join(", "),
    "Access-Control-Max-Age": "86400",
    "Access-Control-Expose-Headers": "Content-Type, Content-Length, Location",
  });
  const requested = request.headers.get("Access-Control-Request-Headers");
  if (requested) {
    const names = requested.split(",").map((name) => name.trim().toLowerCase());
    if (names.some((name) => !/^[a-z0-9-]+$/.test(name))) {
      throw new TypeError("Invalid CORS request header name.");
    }
    headers.set("Access-Control-Allow-Headers", names.join(", "));
  } else {
    headers.set("Access-Control-Allow-Headers", "content-type, authorization, x-requested-with");
  }
  return headers;
}

function errorResponse(message, status, request, includeCors = true) {
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (includeCors && request.headers.get("Origin") && allowedOrigin(request.headers.get("Origin"))) {
    headers.set("Access-Control-Allow-Origin", "*");
  }
  return new Response(message, { status, headers });
}

function requestHeaders(request) {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    const lower = name.toLowerCase();
    if (
      HOP_BY_HOP.has(lower) ||
      lower.startsWith("cf-") ||
      lower.startsWith("sec-") ||
      lower.startsWith("x-forwarded-")
    ) headers.delete(name);
  }
  return headers;
}

function responseHeaders(response, request) {
  const headers = new Headers(response.headers);
  for (const name of [...headers.keys()]) {
    const lower = name.toLowerCase();
    if (
      HOP_BY_HOP.has(lower) ||
      lower === "content-encoding" ||
      lower === "set-cookie" ||
      lower === "set-cookie2" ||
      lower.startsWith("cf-")
    ) headers.delete(name);
  }
  if (request.headers.get("Origin") && allowedOrigin(request.headers.get("Origin"))) {
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Access-Control-Expose-Headers", "Content-Type, Content-Length, Location");
  }
  return headers;
}

async function fetchWithRedirects(fetchImpl, initialUrl, method, headers, body, signal) {
  let target = initialUrl;
  let currentMethod = method;
  let currentBody = body;
  let currentHeaders = new Headers(headers);
  for (let redirects = 0; ; redirects++) {
    const response = await fetchImpl(target.href, {
      method: currentMethod,
      headers: currentHeaders,
      body: currentMethod === "GET" || currentMethod === "HEAD" ? undefined : currentBody,
      redirect: "manual",
      signal,
    });
    const location = response.headers.get("Location");
    if (!REDIRECTS.has(response.status) || !location) return response;
    if (redirects >= MAX_REDIRECTS) {
      try { await response.body?.cancel(); } catch {}
      return new Response("Too many upstream redirects.", { status: 508 });
    }
    const next = new URL(location, target);
    if (next.protocol !== "https:" || next.username || next.password || next.port || !isAllowedHost(next.hostname)) {
      try { await response.body?.cancel(); } catch {}
      return new Response("Upstream redirect target is not allowed.", { status: 502 });
    }
    if (next.origin !== target.origin) {
      currentHeaders.delete("authorization");
      currentHeaders.delete("proxy-authorization");
    }
    if (response.status === 303 ||
        ((response.status === 301 || response.status === 302) && currentMethod === "POST")) {
      currentMethod = "GET";
      currentBody = undefined;
      currentHeaders.delete("content-type");
      currentHeaders.delete("content-encoding");
    }
    try { await response.body?.cancel(); } catch {}
    target = next;
  }
}

export function createOdProxyHandler(fetchImpl = globalThis.fetch) {
  return async ({ request }) => {
    const origin = request.headers.get("Origin");
    if (!allowedOrigin(origin)) {
      return errorResponse("Origin is not allowed.", 403, request, false);
    }
    if (request.method === "OPTIONS" && request.headers.has("Access-Control-Request-Method")) {
      const requestedMethod = request.headers.get("Access-Control-Request-Method").toUpperCase();
      if (!ALLOWED_METHODS.includes(requestedMethod)) {
        return errorResponse("Requested method is not allowed.", 405, request);
      }
      try {
        return new Response(null, { status: 204, headers: corsHeaders(request) });
      } catch {
        return errorResponse("Invalid CORS preflight request.", 400, request);
      }
    }
    if (!ALLOWED_METHODS.includes(request.method)) {
      return errorResponse("Method is not allowed.", 405, request);
    }
    let target;
    try {
      target = resolveUpstreamUrl(request.url);
    } catch (error) {
      const status = String(error.message).includes("not allowed") ? 403 : 400;
      return errorResponse(status === 403 ? "Upstream host is not allowed." : "Malformed proxy path.", status, request);
    }
    try {
      const body = request.method === "GET" || request.method === "HEAD" || request.body === null
        ? undefined
        : await request.arrayBuffer();
      const upstream = await fetchWithRedirects(
        fetchImpl, target, request.method, requestHeaders(request), body, request.signal,
      );
      const headers = responseHeaders(upstream, request);
      const responseBody = [204, 205, 304].includes(upstream.status) ? null : upstream.body;
      return new Response(responseBody, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers,
      });
    } catch (error) {
      if (request.signal.aborted || error?.name === "AbortError") throw error;
      return errorResponse("Upstream request failed.", 502, request);
    }
  };
}

export const onRequest = createOdProxyHandler();
