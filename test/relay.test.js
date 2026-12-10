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

test('retries a plain-text Forbidden response through the configured upstream', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (calls.length === 1) return new Response('Forbidden', { status: 200, headers: { 'content-type': 'text/plain' } });
    return new Response('-1', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const response = await handleRelay(new Request('https://example.test/__proxy?url=https://www.boomlings.com/database/getGJLevels21.php'), {
    GD_UPSTREAM_PROXIES: 'https://proxy.example/?url=',
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '-1');
  assert.equal(calls.length, 2);
  assert.equal(response.headers.get('x-gd-relay-via'), 'proxy.example');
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
  globalThis.fetch = async () => {
    calls++;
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
