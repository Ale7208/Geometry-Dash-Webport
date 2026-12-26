'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const html = fs.readFileSync('index.html', 'utf8');
function scriptById(id, label) {
  const start = html.indexOf('<script id="' + id + '">');
  assert.notEqual(start, -1, label + ' script must exist');
  const contentStart = html.indexOf('>', start) + 1;
  const end = html.indexOf('</script>', contentStart);
  assert.notEqual(end, -1, label + ' script must close');
  return html.slice(contentStart, end);
}
const transportScript = scriptById('gd-vnet-relay-transport', 'VNET adapter');
const onlineScript = scriptById('gd-cyber-wisp-umd-v4', 'online transport manager');

function loadTransport(fetchImpl) {
  const window = {
    fetch: fetchImpl,
    __gdVnetHostState: Object.create(null),
    __gdVnetActiveRequestByHost: Object.create(null)
  };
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

function waitForEvent(target, type, timeoutMs = 1200) {
  return Promise.race([
    new Promise(resolve => target.addEventListener(type, resolve, { once: true })),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for ' + type)), timeoutMs))
  ]);
}

test('VNET adapter sends raw TCP bytes and records the accepted request id', async (t) => {
  const calls = [];
  const Transport = loadTransport(async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return new Response(Uint8Array.of(9, 8, 7), { status: 200 });
    return new Response(new Uint8Array(0), { status: 200 });
  });
  const win = Transport.__testWindow;
  win.__gdVnetActiveRequestByHost['www.boomlings.com'] = 101;
  const socket = new Transport('wss://gdserver.chedar.dev/ws/www.boomlings.com:443');
  t.after(() => socket.close());
  await waitForEvent(socket, 'open');
  const message = waitForEvent(socket, 'message');
  socket.send(Uint8Array.of(1, 2, 3));
  const received = await message;
  assert.deepEqual(Array.from(new Uint8Array(received.data)), [9, 8, 7]);
  assert.equal(calls[0].url, 'https://gdserver.chedar.dev/vnet');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['X-Vnet-Port'], '443');
  assert.ok(calls[0].init.headers['X-Vnet-Host'].startsWith('www.boomlings.com#raw.tcp.443.'));
  assert.deepEqual(Array.from(new Uint8Array(calls[0].init.body)), [1, 2, 3]);
  assert.equal(win.__gdVnetHostState['www.boomlings.com'].acceptedRequestId, 101);
  assert.equal(win.__gdVnetHostState['www.boomlings.com'].payloadCount, 1);
});

test('VNET network failures are attributed to the active host request and remain ambiguous', async (t) => {
  const Transport = loadTransport(async () => { throw new TypeError('simulated network failure'); });
  const win = Transport.__testWindow;
  win.__gdVnetActiveRequestByHost['www.boomlings.com'] = 202;
  const socket = new Transport('wss://gdserver.chedar.dev/ws/www.boomlings.com:443');
  t.after(() => socket.close());
  await waitForEvent(socket, 'open');
  const failed = waitForEvent(socket, 'error');
  socket.send(Uint8Array.of(4, 5, 6));
  await failed;
  const state = win.__gdVnetHostState['www.boomlings.com'];
  assert.equal(state.payloadCount, 1);
  assert.equal(state.lastFailure.requestId, 202);
  assert.equal(state.lastFailure.status, 0);
  assert.equal(state.lastFailure.retrySafe, false);
  assert.equal(socket.readyState, socket.CLOSED);
});

test('explicit relay rejection HTTP 530 is safe for WISP fallback, unlike upstream HTTP 502', async (t) => {
  for (const item of [{ status: 530, retrySafe: true }, { status: 502, retrySafe: false }]) {
    const host = item.status === 530 ? 'www.boomlings.com' : 'audio.ngfiles.com';
    const requestId = item.status;
    const Transport = loadTransport(async () => new Response('relay rejected', { status: item.status }));
    const win = Transport.__testWindow;
    win.__gdVnetActiveRequestByHost[host] = requestId;
    const socket = new Transport('wss://gdserver.chedar.dev/ws/' + host + ':443');
    t.after(() => socket.close());
    await waitForEvent(socket, 'open');
    const failed = waitForEvent(socket, 'error');
    socket.send(Uint8Array.of(1, 2));
    await failed;
    const state = win.__gdVnetHostState[host];
    assert.equal(state.lastFailure.requestId, requestId);
    assert.equal(state.lastFailure.status, item.status);
    assert.equal(state.lastFailure.retrySafe, item.retrySafe);
  }
});

test('a later HTTP 530 cannot replay bytes already accepted by VNET', async (t) => {
  let calls = 0;
  const Transport = loadTransport(async () => {
    calls++;
    if (calls === 1) return new Response(new Uint8Array(0), { status: 200 });
    return new Response('edge failure', { status: 530 });
  });
  const win = Transport.__testWindow;
  win.__gdVnetActiveRequestByHost['www.boomlings.com'] = 77;
  const socket = new Transport('wss://gdserver.chedar.dev/ws/www.boomlings.com:443');
  t.after(() => socket.close());
  await waitForEvent(socket, 'open');
  const failed = waitForEvent(socket, 'error');
  socket.send(Uint8Array.of(7, 7));
  await failed;
  const state = win.__gdVnetHostState['www.boomlings.com'];
  assert.equal(state.acceptedRequestId, 77);
  assert.equal(state.lastFailure.requestId, 77);
  assert.equal(state.lastFailure.status, 530);
  assert.equal(state.lastFailure.retrySafe, false);
});

test('VNET adapter accepts all configured Geometry Dash, Geode and Newgrounds TLS hosts', async (t) => {
  const hosts = [
    'www.boomlings.com', 'api.geode-sdk.org', 'www.newgrounds.com',
    'audio.ngfiles.com', 'audio-download.ngfiles.com',
    'geometrydashfiles.b-cdn.net', 'api.songfilehub.com',
    'bucket.gdmobilewrlist.com'
  ];
  for (const [index, host] of hosts.entries()) {
    let resolveRequest;
    const requestSeen = new Promise(resolve => { resolveRequest = resolve; });
    const Transport = loadTransport(async (url, init) => {
      resolveRequest({ url, init });
      return new Response(new Uint8Array(0), { status: 200 });
    });
    const win = Transport.__testWindow;
    win.__gdVnetActiveRequestByHost[host] = index + 1;
    const socket = new Transport('wss://gdserver.chedar.dev/ws/' + host + ':443');
    t.after(() => socket.close());
    await waitForEvent(socket, 'open');
    socket.send(Uint8Array.of(1));
    const request = await requestSeen;
    assert.equal(request.url, 'https://gdserver.chedar.dev/vnet');
    assert.equal(request.init.headers['X-Vnet-Port'], '443');
    assert.ok(request.init.headers['X-Vnet-Host'].startsWith(host + '#raw.tcp.443.'));
    assert.equal(win.__gdVnetHostState[host].payloadCount, 1);
  }
});

test('VNET adapter rejects arbitrary hosts and non-443 ports without sending data', async (t) => {
  let requests = 0;
  const Transport = loadTransport(async () => {
    requests++;
    return new Response(new Uint8Array(0), { status: 200 });
  });
  for (const destination of ['example.com:443', 'www.newgrounds.com:80', 'audio.ngfiles.com:8443']) {
    const socket = new Transport('wss://gdserver.chedar.dev/ws/' + destination);
    t.after(() => socket.close());
    await waitForEvent(socket, 'error');
    assert.equal(socket.readyState, socket.CLOSED);
  }
  assert.equal(requests, 0);
});

test('VNET and WISP use isolated libcurl bundles and request-scoped relay state', () => {
  assert.match(onlineScript, /var RelayLibcurlClient=RelayLibcurlNamespace&&RelayLibcurlNamespace\.LibcurlClient/);
  assert.match(onlineScript, /gd-wisp-instance=1/);
  assert.match(onlineScript, /ctor===RelayLibcurlClient/);
  assert.match(onlineScript, /connections:\[60,50,1\]/);
  assert.match(onlineScript, /activeRequests\[host\]=requestId/);
  assert.match(onlineScript, /failure\.requestId===requestId/);
  assert.doesNotMatch(transportScript, /__gdVnetPayloadCount/);
});

test('libcurl transfer completion errors are propagated to response body readers', async () => {
  const start = onlineScript.indexOf('function patchLibcurlTransferErrors');
  assert.notEqual(start, -1, 'transfer error patch must exist');
  const end = onlineScript.indexOf('async function createRelayClient', start + 10);
  assert.notEqual(end, -1, 'transfer error patch must have a following top-level function');
  const patchSource = onlineScript.slice(start, end);
  const patch = vm.runInNewContext(patchSource + ';patchLibcurlTransferErrors', {
    ReadableStream, AbortSignal, DOMException, TypeError
  });
  let callbacks;
  const session = {
    create_request(url, data, end, headers) {
      callbacks = { data, end, headers };
      return 1;
    },
    stream_response() { throw new Error('the patched method should replace this'); }
  };
  patch({ session });
  let responseBody;
  let completionCode;
  session.stream_response('https://audio.ngfiles.com/song.mp3', body => {
    responseBody = body;
  }, code => {
    completionCode = code;
  });
  callbacks.data(Uint8Array.of(1, 2, 3));
  const reader = responseBody.getReader();
  const first = await reader.read();
  assert.deepEqual(Array.from(first.value), [1, 2, 3]);
  callbacks.end(56);
  await assert.rejects(reader.read(), /libcurl transfer failed with error code 56/);
  assert.equal(completionCode, 56);
  assert.equal(session.__gdTransferErrorsPatched, true);
});

test('libcurl successful transfer completion closes the response body normally', async () => {
  const start = onlineScript.indexOf('function patchLibcurlTransferErrors');
  const end = onlineScript.indexOf('async function createRelayClient', start + 10);
  const patch = vm.runInNewContext(onlineScript.slice(start, end) + ';patchLibcurlTransferErrors', {
    ReadableStream, AbortSignal, DOMException, TypeError
  });
  let callbacks;
  const session = {
    create_request(url, data, end) { callbacks = { data, end }; return 1; },
    stream_response() {}
  };
  patch({ session });
  let responseBody;
  session.stream_response('https://audio.ngfiles.com/song.mp3', body => { responseBody = body; }, () => {});
  callbacks.data(Uint8Array.of(4, 5, 6));
  const reader = responseBody.getReader();
  callbacks.end(0);
  assert.deepEqual(Array.from((await reader.read()).value), [4, 5, 6]);
  assert.equal((await reader.read()).done, true);
});

test('ambiguous transport errors are terminal for Fetch, XHR and Newgrounds song refresh', () => {
  assert.match(onlineScript, /if\(isNoReplay\(re\)\)throw re/);
  assert.match(onlineScript, /if\(isNoReplay\(e\)\)/);
  const outerFetch = html.slice(html.indexOf('window.fetch=function(input,init)'), html.indexOf('var nativeOpen=window.__gdWispNativeXhrOpen'));
  assert.match(outerFetch, /__gdWispIsNoReplay&&window\.__gdWispIsNoReplay\(err\)\)throw err/);
  assert.match(html, /if \(window\.__gdWispIsNoReplay && window\.__gdWispIsNoReplay\(error\)\) throw error/);
});

test('Worker score fallback validates the actual request body', () => {
  const start = html.indexOf('window.__gdWispXhrProxyFallback=function');
  const end = html.indexOf('window.fetch=function(input,init)', start);
  const workerFallback = html.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(workerFallback, /fetchMissingScoreSession\(input,init\)/);
  assert.doesNotMatch(workerFallback, /fetchMissingScoreSession\(init&&init\.body\)/);
});

test('response-body timeout and Content-Length validation protect MP3 transfers', () => {
  assert.match(onlineScript, /Online response body timed out/);
  assert.match(onlineScript, /expected!==null&&total!==expected/);
  assert.match(onlineScript, /Incomplete Newgrounds MP3 transfer/);
  assert.match(onlineScript, /markNoReplay\(error\)/);
});

test('HTTP responses from WISP do not cool down shared endpoints', () => {
  const wispRequest = onlineScript.slice(onlineScript.indexOf('for(var hop=0;hop<WISP_POOL.length;hop++)'), onlineScript.indexOf('if(workerResponse)return workerResponse'));
  assert.doesNotMatch(wispRequest, /markBad\(idx,.*status|markBad\(idx,wait/);
  assert.match(wispRequest, /probeWispRoute\(info,u,h,signal\)/);
  assert.match(wispRequest, /if\(m!=='GET'&&m!=='HEAD'\)\{/);
});

function loadOnlineManager(options = {}) {
  const counters = { healthChecks: 0, relayInit: 0, relayFetch: 0, wispInit: 0, wispProbe: 0, wispFetch: 0, wispScriptLoads: 0, workerFetch: 0, relayRequests: [], wispRequests: [] };
  const window = {
    __gdVnetHostState: Object.create(null),
    __gdVnetActiveRequestByHost: Object.create(null),
    __gdRelayAllowedHost: host => host === 'boomlings.com' || host.endsWith('.boomlings.com') || host === 'audio.ngfiles.com' || host === 'audio-download.ngfiles.com',
    __gdWispXhrProxyFallback: async () => { counters.workerFetch++; if (options.workerThrows) throw new TypeError('simulated Worker network failure'); return new Response('worker fallback', { status: options.workerStatus === undefined ? 200 : options.workerStatus }); },
    GDRelayWebSocket: function GDRelayWebSocket() {},
    __gdVnetNativeFetch: async () => { counters.healthChecks++; return new Response('health', { status: options.healthStatus === undefined ? 200 : options.healthStatus }); }
  };
  class RelayClient {
    constructor(config) {
      this.config = config;
      this.ready = false;
      this.session = {
        create_request: () => 1,
        stream_response() {},
        fetch: async (url, init = {}) => {
          counters.relayFetch++;
          counters.relayRequests.push({ url, headers: Object.assign({}, init.headers || {}) });
          const host = new URL(url).hostname;
          const requestId = window.__gdVnetActiveRequestByHost[host];
          const state = window.__gdVnetHostState[host] || (window.__gdVnetHostState[host] = {});
          if (options.relayMode === 'pending-timeout') { state.pendingRequestId = requestId; throw new TypeError('simulated pending relay timeout'); }
          if (options.relayMode === 'redirect-outside') return new Response('redirect', { status: 307, headers: { Location: 'https://example.com/redirect-target' } });
          if (options.relayMode === 'redirect-cross-origin' && host === 'www.boomlings.com') return new Response('redirect', { status: 302, headers: { Location: 'https://audio.ngfiles.com/song.mp3' } });
          if (options.relayMode === 'safe-530') {
            state.lastFailure = { requestId, status: 530, retrySafe: true };
            throw new TypeError('simulated relay HTTP 530');
          }
          if (options.relayMode === 'ambiguous-502') {
            state.acceptedRequestId = requestId;
            state.lastFailure = { requestId, status: 502, retrySafe: false };
            throw new TypeError('simulated relay HTTP 502');
          }
          if (options.relayMode === 'origin-403') return new Response('origin forbidden', { status: 403 });
          if (options.relayMode === 'truncated-mp3') return new Response(Uint8Array.of(1, 2, 3), { status: 200, headers: { 'Content-Length': '6' } });
          return new Response('relay ok', { status: 200 });
        }
      };
    }
    async init() {
      counters.relayInit++;
      if (options.relayMode === 'init-fail') throw new Error('simulated VNET init failure');
      this.ready = true;
    }
  }
  class WispClient {
    constructor(config) {
      this.config = config;
      this.ready = false;
      this.session = {
        create_request: () => 1,
        stream_response() {},
        fetch: async (url, init) => {
          counters.wispRequests.push({ url, headers: Object.assign({}, init.headers || {}) });
          const parsed = new URL(url);
          if (options.wispMode === 'redirect-loop') return new Response('redirect', { status: 302, headers: { Location: url } });
          if (options.wispMode === 'redirect-cross-origin' && parsed.hostname === 'www.boomlings.com') return new Response('redirect', { status: 302, headers: { Location: 'https://audio.ngfiles.com/song.mp3' } });
          if (parsed.pathname === '/' && init.method === 'GET') {
            counters.wispProbe++;
            if (options.wispMode === 'first-probe-fail' && config.wisp === 'wss://cyberacademy.forwarder-soft.com/wisp/') {
              throw new TypeError('simulated first WISP route failure');
            }
            return new Response('probe', { status: 404 });
          }
          counters.wispFetch++;
          if (options.wispMode === 'network-error') throw new TypeError('simulated WISP network failure');
          if (options.wispMode === 'origin-403') return new Response('origin forbidden', { status: 403 });
          return new Response('WISP ok', { status: 200 });
        }
      };
    }
    async init() { counters.wispInit++; this.ready = true; }
  }
  const relayNamespace = { LibcurlClient: RelayClient };
  window.LibcurlTransport = relayNamespace;
  const document = {
    baseURI: 'https://gd-webport.pages.dev/',
    createElement: () => ({}),
    head: {
      appendChild(script) {
        counters.wispScriptLoads++;
        window.LibcurlTransport = { LibcurlClient: WispClient };
        script.onload();
      }
    }
  };
  class FakeXHR extends EventTarget {
    open() {}
    send() {}
    setRequestHeader() {}
    getResponseHeader() { return null; }
    getAllResponseHeaders() { return ''; }
    abort() {}
  }
  const context = {
    window, document, location: { search: '' }, XMLHttpRequest: FakeXHR,
    EventTarget, Event, MessageEvent, CloseEvent: globalThis.CloseEvent,
    Blob, URL, URLSearchParams, ArrayBuffer, Uint8Array, TextEncoder, TextDecoder,
    AbortController, DOMException, Response, Headers, ReadableStream,
    Promise, Date, Math, Object, WeakSet, setTimeout, clearTimeout,
    console
  };
  vm.runInNewContext(onlineScript, context, { filename: 'gd-online-transport-manager.js' });
  return { window, counters, RelayClient, WispClient, relayNamespace };
}

test('gdserver health is checked on every new eligible request', async () => {
  const h = loadOnlineManager({ healthStatus: 530 });
  for (let i = 0; i < 2; i++) {
    const response = await h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
      method: 'POST', body: 'level search ' + i
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'WISP ok');
  }
  assert.equal(h.counters.healthChecks, 2);
  assert.equal(h.counters.relayInit, 0);
  assert.equal(h.counters.relayFetch, 0);
  assert.equal(h.counters.wispProbe, 1, 'the successful route probe is cached briefly for this origin');
  assert.equal(h.counters.wispFetch, 2);
});

test('HTTP 530 relay rejection falls back to an isolated WISP libcurl instance', async () => {
  const h = loadOnlineManager({ relayMode: 'safe-530' });
  const response = await h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'POST', body: 'level search'
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'WISP ok');
  assert.equal(h.counters.healthChecks, 1);
  assert.equal(h.counters.relayFetch, 1);
  assert.equal(h.counters.wispProbe, 1);
  assert.equal(h.counters.wispFetch, 1);
  assert.equal(h.counters.wispScriptLoads, 1);
  assert.notEqual(h.RelayClient, h.WispClient);
  assert.equal(h.window.LibcurlTransport, h.relayNamespace, 'the VNET global namespace must be restored after loading WISP');
});

test('a possibly submitted VNET request is never replayed through WISP', async () => {
  const h = loadOnlineManager({ relayMode: 'ambiguous-502' });
  await assert.rejects(
    h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
      method: 'POST', body: 'level search'
    }),
    error => h.window.__gdWispIsNoReplay(error)
  );
  assert.equal(h.counters.relayFetch, 1);
  assert.equal(h.counters.wispFetch, 0);
  assert.equal(h.counters.wispScriptLoads, 0);
});

test('VNET initialization failure safely enters WISP fallback', async () => {
  const h = loadOnlineManager({ relayMode: 'init-fail' });
  const response = await h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'POST', body: 'level search'
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'WISP ok');
  assert.equal(h.counters.relayFetch, 0);
  assert.equal(h.counters.wispFetch, 1);
});

test('upstream HTTP 403 is returned without marking a WISP endpoint unhealthy', async () => {
  const h = loadOnlineManager({ relayMode: 'init-fail', wispMode: 'origin-403' });
  const response = await h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'POST', body: 'level search'
  });
  assert.equal(response.status, 403);
  assert.equal(await response.text(), 'origin forbidden');
  assert.equal(h.counters.wispFetch, 1);
});

test('VNET preserves upstream HTTP 403 without switching transports', async () => {
  const h = loadOnlineManager({ relayMode: 'origin-403' });
  const response = await h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'POST', body: 'level search'
  });
  assert.equal(response.status, 403);
  assert.equal(await response.text(), 'origin forbidden');
  assert.equal(h.counters.wispFetch, 0);
});

test('truncated Newgrounds MP3 body errors and is marked no-replay', async () => {
  const h = loadOnlineManager({ relayMode: 'truncated-mp3' });
  const response = await h.window.__gdWispFetch('https://audio.ngfiles.com/song.mp3', { method: 'GET' });
  let bodyError;
  await assert.rejects(response.arrayBuffer(), error => {
    bodyError = error;
    return h.window.__gdWispIsNoReplay(error);
  });
  assert.ok(bodyError);
  assert.equal(h.counters.wispFetch, 0);
});

test('WISP preflight skips a dead endpoint before submitting the game POST', async () => {
  const h = loadOnlineManager({ relayMode: 'init-fail', wispMode: 'first-probe-fail' });
  const response = await h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'POST', body: 'level search'
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'WISP ok');
  assert.equal(h.counters.wispProbe, 2);
  assert.equal(h.counters.wispFetch, 1);
  assert.equal(h.window.__gdWispWispURL, 'wss://us-east.wisp.q13x.com/');
});

test('a failed submitted WISP POST is not replayed to another endpoint', async () => {
  const h = loadOnlineManager({ relayMode: 'init-fail', wispMode: 'network-error' });
  await assert.rejects(
    h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
      method: 'POST', body: 'level search'
    }),
    error => h.window.__gdWispIsNoReplay(error)
  );
  assert.equal(h.counters.wispFetch, 1);
});

test('safe VNET initialization or relay rejection can fall back, but confirmed submission cannot replay', () => {
  assert.match(onlineScript, /checkRelayHealth\(\)/);
  assert.match(onlineScript, /VNET initialization failed before submission; using WISP/);
  assert.match(onlineScript, /rejected=failure&&failure\.requestId===requestId&&failure\.retrySafe===true/);
  assert.match(onlineScript, /if\(submitted&&!rejected\)markNoReplay\(re\)/);
  assert.match(onlineScript, /createRelayClient\(\)/);
});

test('already-aborted online requests stop before health checks or transport initialization', async () => {
  const h = loadOnlineManager();
  const controller = new AbortController();
  const reason = new DOMException('cancelled before dispatch', 'AbortError');
  controller.abort(reason);
  await assert.rejects(
    h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
      method: 'POST', body: 'level search', signal: controller.signal
    }),
    error => error === reason
  );
  assert.equal(h.counters.healthChecks, 0);
  assert.equal(h.counters.relayInit, 0);
  assert.equal(h.counters.wispInit, 0);
});

test('libcurl stream patch does not start a request when its signal is already aborted', () => {
  const start = onlineScript.indexOf('function patchLibcurlTransferErrors');
  const end = onlineScript.indexOf('async function createRelayClient', start + 10);
  const patch = vm.runInNewContext(onlineScript.slice(start, end) + ';patchLibcurlTransferErrors', {
    ReadableStream, AbortSignal, DOMException, TypeError
  });
  const controller = new AbortController();
  controller.abort(new DOMException('already cancelled', 'AbortError'));
  let createCalls = 0;
  let completionCode = null;
  const session = {
    create_request() { createCalls++; return 1; },
    stream_response() {}
  };
  patch({ session });
  session.stream_response('https://audio.ngfiles.com/song.mp3', () => {}, code => {
    completionCode = code;
  }, controller.signal);
  assert.equal(createCalls, 0);
  assert.equal(completionCode, -1);
});

test('VNET pending payload delivery is treated as ambiguous and is never replayed', async () => {
  const h = loadOnlineManager({ relayMode: 'pending-timeout' });
  await assert.rejects(
    h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
      method: 'POST', body: 'level search'
    }),
    error => h.window.__gdWispIsNoReplay(error)
  );
  assert.equal(h.counters.relayFetch, 1);
  assert.equal(h.counters.wispFetch, 0);
});

test('VNET redirect policy rejection does not hand the request to WISP', async () => {
  const h = loadOnlineManager({ relayMode: 'redirect-outside' });
  await assert.rejects(
    h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
      method: 'POST', body: 'level search'
    }),
    error => h.window.__gdWispIsNoReplay(error)
  );
  assert.equal(h.counters.wispFetch, 0);
});

test('WISP redirect loops terminate after the independent redirect limit', async () => {
  const h = loadOnlineManager({ healthStatus: 530, wispMode: 'redirect-loop' });
  await assert.rejects(
    h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', { method: 'GET' }),
    error => h.window.__gdWispIsNoReplay(error)
  );
  assert.equal(h.counters.wispRequests.length, 6);
});

test('Worker HTTP errors for mutations are returned without submitting the mutation again through WISP', async () => {
  const h = loadOnlineManager({ healthStatus: 530, workerStatus: 503 });
  const response = await h.window.__gdWispFetch('https://api.geode-sdk.org/example/mutation', {
    method: 'POST', body: 'mutation'
  });
  assert.equal(response.status, 503);
  assert.equal(h.counters.workerFetch, 1);
  assert.equal(h.counters.wispFetch, 0);
});

test('Worker network failures for mutations are marked no-replay', async () => {
  const h = loadOnlineManager({ healthStatus: 530, workerThrows: true });
  await assert.rejects(
    h.window.__gdWispFetch('https://api.geode-sdk.org/example/mutation', {
      method: 'POST', body: 'mutation'
    }),
    error => h.window.__gdWispIsNoReplay(error)
  );
  assert.equal(h.counters.wispFetch, 0);
});

test('VNET cross-origin redirects remove caller credentials', async () => {
  const h = loadOnlineManager({ relayMode: 'redirect-cross-origin' });
  const response = await h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'GET', headers: { Authorization: 'Bearer test-token' }
  });
  assert.equal(response.status, 200);
  if (response.body) await response.body.cancel();
  assert.equal(h.counters.relayRequests.length, 2);
  assert.equal(h.counters.relayRequests[0].headers.Authorization, 'Bearer test-token');
  assert.equal(Object.keys(h.counters.relayRequests[1].headers).some(key => key.toLowerCase() === 'authorization'), false);
});

test('WISP cross-origin redirects remove caller credentials', async () => {
  const h = loadOnlineManager({ healthStatus: 530, wispMode: 'redirect-cross-origin' });
  const response = await h.window.__gdWispFetch('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'GET', headers: { Authorization: 'Bearer test-token' }
  });
  assert.equal(response.status, 200);
  if (response.body) await response.body.cancel();
  assert.equal(h.counters.wispRequests.length, 2);
  assert.equal(h.counters.wispRequests[0].headers.Authorization, 'Bearer test-token');
  assert.equal(Object.keys(h.counters.wispRequests[1].headers).some(key => key.toLowerCase() === 'authorization'), false);
});

test('VNET adapter marks payload delivery pending before the relay POST settles', async (t) => {
  let markStarted;
  let finishRequest;
  const started = new Promise(resolve => { markStarted = resolve; });
  const pending = new Promise(resolve => { finishRequest = resolve; });
  const Transport = loadTransport(async () => {
    markStarted();
    await pending;
    return new Response(new Uint8Array(0), { status: 200 });
  });
  const win = Transport.__testWindow;
  win.__gdVnetActiveRequestByHost['www.boomlings.com'] = 303;
  const socket = new Transport('wss://gdserver.chedar.dev/ws/www.boomlings.com:443');
  t.after(() => socket.close());
  await waitForEvent(socket, 'open');
  socket.send(Uint8Array.of(3, 0, 3));
  await started;
  assert.equal(win.__gdVnetHostState['www.boomlings.com'].pendingRequestId, 303);
  finishRequest();
});
