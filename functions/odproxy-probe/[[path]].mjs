export async function onRequest({ request }) {
  const incoming = new URL(request.url);
  const prefix = "/odproxy-probe/";
  if (!incoming.pathname.startsWith(prefix)) {
    return new Response("Not found", { status: 404 });
  }
  const suffix = incoming.pathname.slice(prefix.length);
  const target = new URL("https://opendashweb.com/odproxy/" + suffix + incoming.search);
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("origin");
  headers.delete("referer");
  headers.delete("content-length");
  const body = ["GET", "HEAD"].includes(request.method) ? undefined : await request.arrayBuffer();
  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      signal: request.signal,
    });
    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.set("Access-Control-Allow-Origin", "*");
    responseHeaders.set("Cache-Control", "no-store");
    return new Response([204, 205, 304].includes(upstream.status) ? null : upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    return new Response("OpenDash upstream fetch failed: " + String(error), {
      status: 502,
      headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "text/plain" },
    });
  }
}
