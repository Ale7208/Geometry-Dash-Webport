'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const html = fs.readFileSync('index.html', 'utf8');
const scriptStart = html.indexOf('<script id="gd-vnet-relay-transport">');
assert.notEqual(scriptStart, -1, 'inline gdserver transport script must exist');
const contentStart = html.indexOf('>', scriptStart) + 1;
const scriptEnd = html.indexOf('</script>', contentStart);
assert.notEqual(scriptEnd, -1, 'inline gdserver transport script must close');
const transportScript = html.slice(contentStart, scriptEnd);

function loadTransport(fetchImpl) {
  const window = { fetch: fetchImpl };
  const context = {
    window, EventTarget, Event, MessageEvent,
    CloseEvent: globalThis.CloseEvent, Blob, URL, ArrayBuffer,
    Uint8Array, TextEncoder, AbortController, DOMException,
    Response, crypto: webcrypto, setTimeout, clearTimeout,
    Promise, Date, Math
  };
  vm.runInNewContext(transportScript, context, { filename: 'gd-vnet-relay-transport.js' });
  const Transport = window.GDRelayWebSocket;
  Transport.__testWindow = window;
  return Transport;
}

test('VNET adapter sends raw TCP bytes to /vnet and emits returned bytes', async () => {
  const calls = [];
  const Transport = loadTransport(async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return new Response(Uint8Array.of(9, 8, 7), { status: 200 });
    return new Response(new Uint8Array(0), { status: 200 });
  });
  const socket = new Transport('wss://gdserver.chedar.dev/ws/www.boomlings.com:443');
  const opened = new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  const message = new Promise(resolve => socket.addEventListener('message', event => resolve(event.data), { once: true }));
  await opened;
  socket.send(Uint8Array.of(1, 2, 3));
  const received = await Promise.race([
    message,
    new Promise((_, reject) => setTimeout(() => reject(new Error('VNET response timed out')), 1500))
  ]);
  assert.deepEqual(Array.from(new Uint8Array(received)), [9, 8, 7]);
  assert.equal(calls[0].url, 'https://gdserver.chedar.dev/vnet');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['X-Vnet-Port'], '443');
  assert.ok(calls[0].init.headers['X-Vnet-Host'].startsWith('www.boomlings.com#raw.tcp.443.'));
  assert.deepEqual(Array.from(new Uint8Array(calls[0].init.body)), [1, 2, 3]);
  assert.equal(Transport.__testWindow.__gdVnetPayloadCount, 1);
  socket.close();
});

test('VNET counts submitted bytes even when the relay fetch fails', async () => {
  const Transport = loadTransport(async () => { throw new TypeError('simulated network failure'); });
  const socket = new Transport('wss://gdserver.chedar.dev/ws/www.boomlings.com:443');
  const opened = new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  const failed = new Promise(resolve => socket.addEventListener('error', resolve, { once: true }));
  await opened;
  socket.send(Uint8Array.of(4, 5, 6));
  await Promise.race([
    failed,
    new Promise((_, reject) => setTimeout(() => reject(new Error('expected VNET failure')), 1000))
  ]);
  assert.equal(Transport.__testWindow.__gdVnetPayloadCount, 1);
  assert.equal(socket.readyState, socket.CLOSED);
});

test('VNET adapter accepts approved Geometry Dash and Newgrounds TLS hosts', async () => {
  for (const host of ['www.boomlings.com', 'api.geode-sdk.org', 'www.newgrounds.com', 'audio.ngfiles.com', 'audio-download.ngfiles.com', 'geometrydashfiles.b-cdn.net']) {
    let resolveRequest;
    const requestSeen = new Promise(resolve => { resolveRequest = resolve; });
    const Transport = loadTransport(async (url, init) => {
      resolveRequest({ url, init });
      return new Response(new Uint8Array(0), { status: 200 });
    });
    const socket = new Transport('wss://gdserver.chedar.dev/ws/' + host + ':443');
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('expected approved host to open: ' + host)), { once: true });
    });
    socket.send(Uint8Array.of(1));
    const request = await Promise.race([
      requestSeen,
      new Promise((_, reject) => setTimeout(() => reject(new Error('relay request was not sent for ' + host)), 1000))
    ]);
    assert.equal(request.url, 'https://gdserver.chedar.dev/vnet');
    assert.equal(request.init.headers['X-Vnet-Port'], '443');
    assert.ok(request.init.headers['X-Vnet-Host'].startsWith(host + '#raw.tcp.443.'));
    socket.close();
  }
});

test('VNET adapter rejects arbitrary hosts and non-443 ports', async () => {
  let requests = 0;
  const Transport = loadTransport(async () => {
    requests++;
    return new Response(new Uint8Array(0), { status: 200 });
  });
  for (const destination of ['example.com:443', 'www.newgrounds.com:80', 'audio.ngfiles.com:8443']) {
    const socket = new Transport('wss://gdserver.chedar.dev/ws/' + destination);
    const error = new Promise(resolve => socket.addEventListener('error', resolve, { once: true }));
    await Promise.race([
      error,
      new Promise((_, reject) => setTimeout(() => reject(new Error('expected destination rejection: ' + destination)), 1000))
    ]);
    assert.equal(socket.readyState, socket.CLOSED);
  }
  assert.equal(requests, 0);
});

const onlineScriptStart = html.indexOf('<script id="gd-cyber-wisp-umd-v4">');
assert.notEqual(onlineScriptStart, -1, 'online transport manager script must exist');
const onlineContentStart = html.indexOf('>', onlineScriptStart) + 1;
const onlineScriptEnd = html.indexOf('</script>', onlineContentStart);
assert.notEqual(onlineScriptEnd, -1, 'online transport manager script must close');
const onlineScript = html.slice(onlineContentStart, onlineScriptEnd);

test('ambiguous VNET failures are not replayed through WISP or the XHR Worker fallback', () => {
  assert.ok(transportScript.includes('if (payload.byteLength) window.__gdVnetPayloadCount ='));
  assert.ok(onlineScript.includes('relayPayloadCount=Number(window.__gdVnetPayloadCount)||0'));
  assert.ok(onlineScript.includes('if((Number(window.__gdVnetPayloadCount)||0)>relayPayloadCount)'));
  assert.ok(onlineScript.includes('e.__gdVnetNoReplay=true'));
  const noReplayGuard = onlineScript.indexOf('if(e&&e.__gdVnetNoReplay)');
  const xhrWorkerFallback = onlineScript.indexOf("window.__gdWispXhrProxyFallback==='function'", onlineScript.indexOf('async function finish(x,s,b)'));
  assert.ok(noReplayGuard >= 0 && xhrWorkerFallback > noReplayGuard, 'XHR must stop before its Worker fallback after an ambiguous VNET failure');
});

test('a new eligible online request retries VNET after an earlier failure', () => {
  assert.match(onlineScript, /if\(relayEligible\)\{window\.__gdRelayDisabled=false;var relayPayloadCount=Number\(window\.__gdVnetPayloadCount\)\|\|0;try\{var relayClient=await getRelayClient\(\)/);
  assert.doesNotMatch(onlineScript, /relayDisabled/);
  assert.match(onlineScript, /relayClientPromise=null;window\.__gdRelayClient=null;window\.__gdRelayFailureReason=/);
});
