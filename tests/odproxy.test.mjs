import test from "node:test";
import assert from "node:assert/strict";
import { createOdProxyHandler, isAllowedHost, resolveUpstreamUrl } from "../functions/odproxy/[[path]].mjs";

const route = "https://gd-webport.pages.dev/odproxy/";

test("maps OpenDash-style host/path routes to HTTPS and preserves the query", () => {
  const target = resolveUpstreamUrl(route + "www.boomlings.com/database/getGJLevels21.php?type=0&str=featured");
  assert.equal(target.href, "https://www.boomlings.com/database/getGJLevels21.php?type=0&str=featured");
});

test("supports a host-only route as the upstream root", () => {
  assert.equal(resolveUpstreamUrl(route + "boomlings.com").href, "https://boomlings.com/");
});

test("allows Geometry Dash service domains and their subdomains", () => {
  for (const host of [
    "www.boomlings.com", "robtopgames.org", "audio.ngfiles.com",
    "www.newgrounds.com", "geometrydashfiles.b-cdn.net", "api.geode-sdk.org",
    "api.songfilehub.com", "bucket.gdmobilewrlist.com",
  ]) assert.equal(isAllowedHost(host), true, host);
});

test("rejects lookalike hosts and arbitrary hosts", () => {
  for (const host of [
    "evilboomlings.com", "boomlings.com.evil.test", "example.com",
    "bad_host.com", "www.boomlings.com:443", "%2f%2fevil.test",
  ]) assert.equal(isAllowedHost(host), false, host);
  assert.throws(() => resolveUpstreamUrl(route + "evil.test/database/getGJLevels21.php"));
});

test("forwards POST method, form body and relevant headers; preserves upstream response", async () => {
  let captured;
  const handler = createOdProxyHandler(async (url, init) => {
    captured = { url, method: init.method, body: init.body, headers: init.headers };
    return new Response("-1", {
      status: 200,
      headers: {
        "Content-Type": "text/plain",
        "X-Upstream-Test": "preserved",
        "Set-Cookie": "session=bad",
      },
    });
  });
  const request = new Request(route + "www.boomlings.com/database/getGJLevels21.php?type=0", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Origin": "https://gd-webport.pages.dev",
      "X-Forwarded-For": "127.0.0.1",
    },
    body: "gameVersion=22&binaryVersion=51",
  });
  const response = await handler({ request });
  assert.equal(captured.url, "https://www.boomlings.com/database/getGJLevels21.php?type=0");
  assert.equal(captured.method, "POST");
  assert.equal(new TextDecoder().decode(captured.body), "gameVersion=22&binaryVersion=51");
  assert.equal(captured.headers.get("content-type"), "application/x-www-form-urlencoded");
  assert.equal(captured.headers.has("origin"), false);
  assert.equal(captured.headers.has("x-forwarded-for"), false);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "-1");
  assert.equal(response.headers.get("x-upstream-test"), "preserved");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
});

test("answers CORS preflight for the downloaded HTML origin", async () => {
  const handler = createOdProxyHandler(async () => {
    throw new Error("Preflight must not reach the upstream.");
  });
  const request = new Request(route + "www.boomlings.com/database/test.php", {
    method: "OPTIONS",
    headers: {
      "Origin": "null",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  const response = await handler({ request });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.match(response.headers.get("access-control-allow-methods"), /POST/);
  assert.equal(response.headers.get("access-control-allow-headers"), "content-type");
});

test("rejects origins outside the Webport and Pages preview domains", async () => {
  const handler = createOdProxyHandler(async () => new Response("should not run"));
  const request = new Request(route + "www.boomlings.com/database/test.php", {
    headers: { "Origin": "https://attacker.example" },
  });
  const response = await handler({ request });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("follows same-allowlist redirects and applies POST-to-GET semantics", async () => {
  const calls = [];
  const handler = createOdProxyHandler(async (url, init) => {
    calls.push({ url, method: init.method, body: init.body });
    if (calls.length === 1) {
      return new Response(null, { status: 302, headers: { Location: "/database/redirected.php" } });
    }
    return new Response("redirected");
  });
  const response = await handler({ request: new Request(route + "www.boomlings.com/database/start.php", {
    method: "POST",
    body: "payload",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  }) });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "redirected");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://www.boomlings.com/database/redirected.php");
  assert.equal(calls[1].method, "GET");
  assert.equal(calls[1].body, undefined);
});

test("blocks redirects outside the approved upstream hosts", async () => {
  const handler = createOdProxyHandler(async () =>
    new Response(null, { status: 302, headers: { Location: "https://attacker.example/collect" } })
  );
  const response = await handler({ request: new Request(route + "www.boomlings.com/database/start.php") });
  assert.equal(response.status, 502);
  assert.match(await response.text(), /redirect target is not allowed/i);
});

test("rejects unsupported HTTP methods", async () => {
  const handler = createOdProxyHandler(async () => new Response("should not run"));
  const response = await handler({ request: new Request(route + "www.boomlings.com/database/test.php", { method: "PROPFIND" }) });
  assert.equal(response.status, 405);
});
