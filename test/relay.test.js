import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRelay } from '../proxy/relay.js';

const originalFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = originalFetch; });

test('health endpoint identifies the relay', async () => {
  const response = await handleRelay(new Request('https://example.test/__proxy'), { GD_UPSTREAM_PROXIES: 'none' });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'gd relay ok');
  assert.equal(response.headers.get('x-gd-relay'), '1');
});

test('rejects non-allowlisted targets without fetching', async () => {
  globalThis.fetch = async () => { throw new Error('fetch must not run'); };
  const response = await handleRelay(new Request('https://example.test/__proxy?url=https://example.org/'), {});
  assert.equal(response.status, 400);
});

test('reports a plain-text Forbidden response without attempting an alternate route', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response('Forbidden', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const response = await handleRelay(new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/getGJLevels21.php'), {
    GD_UPSTREAM_PROXIES: 'not-used-in-direct-only-mode',
  });
  assert.equal(response.status, 502);
  assert.equal(calls.length, 1);
  assert.equal(response.headers.get('x-gd-upstream-status'), '200');
  assert.match(await response.text(), /body-preview=Forbidden/);
});


test('reports Cloudflare ASN Error 1005 explicitly', async () => {
  globalThis.fetch = async () => new Response('<html><title>Error 1005</title><p>Cloudflare</p></html>', {
    status: 403, headers: { 'content-type': 'text/html; charset=UTF-8' },
  });
  const response = await handleRelay(new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/getGJLevels21.php'), {});
  assert.equal(response.status, 502);
  assert.equal(response.headers.get('x-gd-upstream-error-code'), '1005');
  assert.match(await response.text(), /Cloudflare Error 1005/);
});

test('prevents upstream HTML and SVG from executing on the webport origin', async () => {
  globalThis.fetch = async () => new Response('<svg onload="alert(1)"></svg>', {
    status: 200, headers: { 'content-type': 'image/svg+xml' },
  });
  const response = await handleRelay(new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/test.php'), {});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=UTF-8');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('content-security-policy'), 'sandbox');
  assert.match(response.headers.get('content-disposition'), /attachment/);
});

test('does not follow a redirect to a non-allowlisted host', async () => {
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.equal(options.redirect, 'manual');
    return new Response(null, { status: 302, headers: { location: 'https://evil.example/collect' } });
  };
  const response = await handleRelay(new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/test.php'), {
    GD_UPSTREAM_PROXIES: 'none',
  });
  assert.equal(response.status, 502);
  assert.equal(calls, 1);
});

test('rejects oversized POST bodies', async () => {
  const body = new Uint8Array(5 * 1024 * 1024 + 1);
  const request = new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/test.php', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body,
  });
  const response = await handleRelay(request, { GD_UPSTREAM_PROXIES: 'none' });
  assert.equal(response.status, 413);
});


test('maps AbortSignal timeout errors to HTTP 504', async () => {
  globalThis.fetch = async () => {
    const error = new Error('The operation was aborted');
    error.name = 'TimeoutError';
    throw error;
  };
  const response = await handleRelay(new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/test.php'), {});
  assert.equal(response.status, 504);
  assert.match(await response.text(), /timed out/);
});

test('rejects HTTPS redirects that downgrade to HTTP', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: 'http://www.boomlings.com/database/next.php' } });
  };
  const response = await handleRelay(new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/test.php'), {});
  assert.equal(response.status, 502);
  assert.match(await response.text(), /HTTPS redirect downgrade/);
  assert.equal(calls, 1);
});

test('cancels an allowed redirect response body before following it', async () => {
  let cancelled = false;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('redirect')); }, cancel() { cancelled = true; } });
      return new Response(body, { status: 302, headers: { location: 'https://www.boomlings.com/database/next.php' } });
    }
    return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const response = await handleRelay(new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/test.php'), {});
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
  assert.equal(cancelled, true);
});

test('preserves successful bodyless 204 and 205 upstream responses', async () => {
  for (const status of [204, 205]) {
    globalThis.fetch = async () => new Response(null, { status });
    const response = await handleRelay(new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/test.php'), {});
    assert.equal(response.status, status);
    assert.equal(await response.text(), '');
  }
});

test('rejects cross-origin callers unless explicitly allowlisted', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('ok'); };
  const request = new Request('https://webport.example/__proxy?url=https://www.boomlings.com/database/test.php', {
    headers: { origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site' },
  });
  const response = await handleRelay(request, {});
  assert.equal(response.status, 403);
  assert.equal(calls, 0);
});
