import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function between(start, end) {
  const from = html.indexOf(start);
  assert.notEqual(from, -1, `missing source marker: ${start}`);
  const to = html.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing end marker: ${end}`);
  return html.slice(from, to);
}

function evaluate(code, context = {}) {
  const sandbox = { console, URL, URLSearchParams, Headers, Request, Response, AbortController, TextEncoder, TextDecoder, Blob, DOMException, Event, setTimeout, clearTimeout, Promise, ...context };
  vm.runInNewContext(code, sandbox);
  return sandbox;
}

test('song-list parsing does not split inside an artist ID ending in 1', () => {
  const code = between('function __gdNgCommitSongRecord(', '\n\n/* Capture exact field-10');
  const links = new Map();
  const names = new Map();
  const at = new Map();
  const context = evaluate(code, {
    __gdNgSongInfoLinks: links,
    __gdNgCleanMp3Url: url => url,
    __gdNgSongInfoAt: at,
    __gdNgSongNames: names,
    __gdNgCacheMax: 64
  });
  const link = 'https://audio.ngfiles.com/469000/469775_track.mp3';
  context.__gdNgStoreSongInfoList('1~|~469775~|~2~|~Track~|~3~|~48221~|~4~|~1~|~10~|~' + link);
  assert.equal(links.get('469775'), link);
  assert.equal(names.get('469775'), 'Track');
});

test('song resolver rebuilds a consumed Request with its replacement body and metadata', async () => {
  const code = 'var __gdNgNativeFetch = window.__gdNativeFetch || window.fetch;\n' +
    between('var __gdNgOriginalBeforeSongCapture = function(', '\n};\nvar __gdNgWispWithSongCapture') +
    '\n};\nwindow.__gdNgOriginalBeforeSongCapture = __gdNgOriginalBeforeSongCapture;';
  let sent;
  const nativeFetch = async (request, init) => {
    sent = { request, init, body: await request.text() };
    return new Response('ok', { status: 200 });
  };
  const context = evaluate(code, {
    document: { baseURI: 'https://example.test/' },
    window: {
      __gdNativeFetch: nativeFetch,
      __gdProxyTarget: () => null,
      __gdShouldWispFallback: async () => false,
      __gdHasSecretRequest: async () => false,
      __gdIsAccountRequest: () => false,
      __gdWispEligible: () => true,
      __gdWispFetch: async () => new Response('wisp')
    }
  });
  const controller = new AbortController();
  const original = new Request('https://www.boomlings.com/database/getGJSongInfo.php', {
    method: 'POST',
    headers: { 'x-original': 'kept', 'content-type': 'text/plain' },
    body: 'old=body',
    signal: controller.signal
  });
  await original.text();
  await context.window.__gdNgOriginalBeforeSongCapture(original, { body: 'replacement=body' }, original.url);
  assert.equal(sent.request.method, 'POST');
  assert.equal(sent.body, 'replacement=body');
  assert.equal(sent.request.headers.get('x-original'), 'kept');
  assert.equal(sent.request.signal.aborted, false);
  assert.equal(sent.init, undefined);
});

test('an expired metadata signal is not reused for WISP fallback', async () => {
  const code = 'var __gdNgNativeFetch = window.__gdNativeFetch || window.fetch;\n' +
    between('var __gdNgOriginalBeforeSongCapture = function(', '\n};\nvar __gdNgWispWithSongCapture') +
    '\n};\nwindow.__gdNgOriginalBeforeSongCapture = __gdNgOriginalBeforeSongCapture;';
  let wispCalls = 0;
  const context = evaluate(code, {
    document: { baseURI: 'https://example.test/' },
    window: {
      __gdNativeFetch: async () => { throw new Error('aborted metadata fetch'); },
      __gdProxyTarget: () => null,
      __gdHasSecretRequest: async () => false,
      __gdIsAccountRequest: () => false,
      __gdWispEligible: () => true,
      __gdWispFetch: async () => { wispCalls++; return new Response('wisp'); }
    }
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    context.window.__gdNgOriginalBeforeSongCapture('https://www.boomlings.com/database/getGJSongInfo.php', { signal: controller.signal }, 'https://www.boomlings.com/database/getGJSongInfo.php'),
    /aborted metadata fetch/
  );
  assert.equal(wispCalls, 0);
});

test('Hostless HTML error pages trigger WISP fallback even with status 200 or 520', async () => {
  const code = between('function cloudflareHtml(', '\nfunction attempt(');
  const context = evaluate(code, {
    window: {},
    retryable: status => [400, 401, 403, 429, 502, 503, 504].includes(status)
  });
  const okCloudflare = new Response('<html>cloudflare error</html>', {
    status: 200,
    headers: { 'content-type': 'text/html', server: 'cloudflare' }
  });
  const errorCloudflare = new Response('<html>error 520</html>', {
    status: 520,
    headers: { 'content-type': 'text/html', server: 'cloudflare' }
  });
  assert.equal(await context.shouldWispFallback(okCloudflare), true);
  assert.equal(await context.shouldWispFallback(errorCloudflare), true);
  assert.equal(await context.shouldWispFallback(new Response('valid', { status: 200 })), false);
  assert.match(html, /return hostless\.then\(function\(response\)\{return shouldWispFallback\(response\)/);

  const originalCode = 'var __gdNgNativeFetch = window.__gdNativeFetch || window.fetch;\n' +
    between('var __gdNgOriginalBeforeSongCapture = function(', '\n};\nvar __gdNgWispWithSongCapture') +
    '\n};\nwindow.__gdNgOriginalBeforeSongCapture = __gdNgOriginalBeforeSongCapture;';
  for (const status of [200, 520]) {
    let wispCalls = 0;
    const originalContext = evaluate(originalCode, {
      window: {
        __gdNativeFetch: async () => new Response('<html>Cloudflare error</html>', {
          status,
          headers: { 'content-type': 'text/html', server: 'cloudflare' }
        }),
        __gdProxyTarget: () => null,
        __gdHasSecretRequest: async () => false,
        __gdIsAccountRequest: () => false,
        __gdWispEligible: () => true,
        __gdShouldWispFallback: context.shouldWispFallback,
        __gdWispFetch: async () => { wispCalls++; return new Response('fallback'); }
      }
    });
    await originalContext.window.__gdNgOriginalBeforeSongCapture(
      'https://www.boomlings.com/database/getGJLevels21.php',
      undefined,
      'https://www.boomlings.com/database/getGJLevels21.php'
    );
    assert.equal(wispCalls, 1, `expected WISP fallback for Cloudflare HTTP ${status}`);
  }
});

test('XHR WISP fallback does not write withCredentials after DONE and always emits terminal errors', () => {
  const code = between('function retryProxyXhr(', '\nvar nativeAbortForProxy');
  const callbacks = [];
  let opened = 0;
  let wispUrl;
  const context = evaluate(code, {
    window: {
      __gdWispEligible: () => true,
      __gdWispOpen: (...args) => { opened++; wispUrl = args[1]; },
      __gdWispSend: () => { throw new Error('synthetic transport failed'); }
    },
    nextProxy: () => -1,
    proxyXhrShouldRetry: () => true,
    proxyXhrCloudflare: () => false,
    secret: () => false,
    coolDown: () => {},
    setTimeout: callback => { callbacks.push(callback); return callbacks.length; }
  });
  const events = [];
  const xhr = {
    __gdProxyState: {
      target: 'https://www.boomlings.com/database/getGJLevels21.php',
      index: 0,
      openArgs: ['POST', 'https://gd-webport.pages.dev/__proxy?url=https%3A%2F%2Fwww.boomlings.com%2Fdatabase%2FgetGJLevels21.php'],
      headers: [],
      body: 'public=1',
      inFlight: true,
      suppressLoadEnd: false
    },
    status: 503,
    readyState: 4,
    timeout: 0,
    responseType: '',
    set withCredentials(_) { throw new Error('InvalidStateError'); },
    get withCredentials() { return false; },
    setRequestHeader() {},
    dispatchEvent(event) { events.push(event.type); }
  };
  assert.equal(context.retryProxyXhr(xhr, { type: 'load', stopImmediatePropagation() {} }), true);
  assert.equal(callbacks.length, 1);
  let hostlessLoadEndStopped = false;
  assert.equal(context.retryProxyXhr(xhr, { type: 'loadend', stopImmediatePropagation() { hostlessLoadEndStopped = true; } }), true);
  assert.equal(hostlessLoadEndStopped, true);
  assert.doesNotThrow(() => callbacks[0]());
  assert.equal(opened, 1);
  assert.equal(wispUrl, xhr.__gdProxyState.target);
  assert.deepEqual(events, ['error', 'loadend']);
});

test('aborting a synthetic local-score XHR resets state and emits abort/loadend once', () => {
  const localScore = between('function localScoreXhr(', '\nfunction accountResponseValue');
  const abortWrapper = between('var nativeAbortForProxy=XMLHttpRequest.prototype.abort;', '\nXMLHttpRequest.prototype.send=');
  const timers = new Map();
  let nextTimer = 1;
  class FakeXHR {
    constructor() { this.events = []; this.__gdProxyScoreTarget = 'https://www.boomlings.com/database/updateGJUserScore22.php'; }
    dispatchEvent(event) { this.events.push(event.type); }
    abortNative() { this.nativeAbortCalls = (this.nativeAbortCalls || 0) + 1; }
  }
  FakeXHR.prototype.abort = FakeXHR.prototype.abortNative;
  const context = evaluate(localScore + '\n' + abortWrapper, {
    XMLHttpRequest: FakeXHR,
    setTimeout: callback => { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const xhr = new FakeXHR();
  context.localScoreXhr(xhr, xhr.__gdProxyScoreTarget);
  xhr.abort();
  for (const callback of timers.values()) callback();
  assert.equal(xhr.readyState, 0);
  assert.equal(xhr.events.filter(type => type === 'abort').length, 1);
  assert.equal(xhr.events.filter(type => type === 'loadend').length, 1);
  assert.equal(xhr.events.includes('load'), false);
  assert.equal(xhr.nativeAbortCalls, 1);
  assert.equal(timers.size, 0);
});

test('metadata deadline aborts a stalled fetch or response-body read', async () => {
  const code = between('async function __gdNgWithDeadline(', '\nasync function __gdNgGetEmbeddedSongInfo');
  const context = evaluate(code);
  let capturedSignal;
  await assert.rejects(
    context.__gdNgWithDeadline(async signal => {
      capturedSignal = signal;
      return new Promise(() => {});
    }, 10, 'metadata lookup'),
    /metadata lookup timed out/
  );
  assert.equal(capturedSignal.aborted, true);
  const embedded = between('async function __gdNgGetEmbeddedSongInfo(', '\nasync function __gdNgGetSongInfoLink');
  const songInfo = between('async function __gdNgGetSongInfoLink(', '\n/* Newgrounds has');
  assert.match(embedded, /__gdNgWithDeadline[\s\S]*await response\.text\(\)/);
  assert.match(songInfo, /__gdNgWithDeadline[\s\S]*await response\.text\(\)/);
});

test('song response validation rejects application/*+json media types', () => {
  const start = html.indexOf('function __gdNgLooksLikeSongResponse(');
  assert.notEqual(start, -1);
  const end = html.indexOf('\n}\n', start) + 3;
  const code = html.slice(start, end);
  const context = evaluate(code);
  const response = new Response('{"error":true}', {
    status: 200,
    headers: { 'content-type': 'application/problem+json; charset=utf-8' }
  });
  assert.equal(context.__gdNgLooksLikeSongResponse(response), false);
});


test('synchronous XHR does not queue an asynchronous WISP retry after send returns', () => {
  const code = between('function retryProxyXhr(', '\nvar nativeAbortForProxy');
  const callbacks = [];
  const context = evaluate(code, {
    window: { __gdWispEligible: () => true },
    nextProxy: () => -1,
    proxyXhrShouldRetry: () => true,
    proxyXhrCloudflare: () => false,
    secret: () => false,
    coolDown: () => {},
    setTimeout: callback => { callbacks.push(callback); return callbacks.length; }
  });
  const xhr = {
    __gdProxyState: {
      target: 'https://www.boomlings.com/database/getGJLevels21.php',
      index: 0,
      openArgs: ['POST', 'https://gd-webport.pages.dev/__proxy?url=x', false],
      headers: [],
      body: 'public=1',
      inFlight: true,
      suppressLoadEnd: false
    },
    status: 503,
    readyState: 4
  };
  assert.equal(context.retryProxyXhr(xhr, { type: 'load', stopImmediatePropagation() {} }), false);
  assert.equal(callbacks.length, 0);
});

test('local-score abort completes native cleanup before handlers can start a replacement XHR', () => {
  const localScore = between('function localScoreXhr(', '\nfunction accountResponseValue');
  const abortWrapper = between('var nativeAbortForProxy=XMLHttpRequest.prototype.abort;', '\nXMLHttpRequest.prototype.send=');
  const timers = new Map();
  let nextTimer = 1;
  class FakeXHR {
    constructor() {
      this.events = [];
      this.order = [];
      this.__gdProxyScoreTarget = 'https://www.boomlings.com/database/updateGJUserScore22.php';
    }
    dispatchEvent(event) {
      this.events.push(event.type);
      this.order.push(event.type);
      if (event.type === 'abort' && this.onAbort) this.onAbort();
    }
    abortNative() {
      this.nativeAbortCalls = (this.nativeAbortCalls || 0) + 1;
      this.order.push('native-abort');
    }
  }
  FakeXHR.prototype.abort = FakeXHR.prototype.abortNative;
  const context = evaluate(localScore + '\n' + abortWrapper, {
    XMLHttpRequest: FakeXHR,
    setTimeout: callback => { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const xhr = new FakeXHR();
  context.localScoreXhr(xhr, xhr.__gdProxyScoreTarget);
  xhr.onAbort = () => { xhr.__gdProxyState = { id: 'replacement', inFlight: true }; };
  xhr.abort();
  assert.ok(xhr.order.indexOf('native-abort') < xhr.order.indexOf('abort'));
  assert.deepEqual(xhr.__gdProxyState, { id: 'replacement', inFlight: true });
  assert.equal(xhr.readyState, 0);
  assert.equal(xhr.events.filter(type => type === 'abort').length, 1);
  assert.equal(xhr.events.filter(type => type === 'loadend').length, 1);
  assert.equal(xhr.events.includes('load'), false);
  assert.equal(xhr.nativeAbortCalls, 1);
  assert.equal(timers.size, 0);
});

test('an aborted Request input without init does not start WISP fallback', async () => {
  const code = 'var __gdNgNativeFetch = window.__gdNativeFetch || window.fetch;\n' +
    between('var __gdNgOriginalBeforeSongCapture = function(', '\n};\nvar __gdNgWispWithSongCapture') +
    '\n};\nwindow.__gdNgOriginalBeforeSongCapture = __gdNgOriginalBeforeSongCapture;';
  let wispCalls = 0;
  const nativeFetch = request => new Promise((resolve, reject) => {
    request.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  });
  const context = evaluate(code, {
    document: { baseURI: 'https://example.test/' },
    window: {
      __gdNativeFetch: nativeFetch,
      __gdProxyTarget: () => null,
      __gdShouldWispFallback: async () => false,
      __gdHasSecretRequest: async () => false,
      __gdIsAccountRequest: () => false,
      __gdWispEligible: () => true,
      __gdWispFetch: async () => { wispCalls++; return new Response('wisp'); }
    }
  });
  const controller = new AbortController();
  const request = new Request('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'POST', body: 'type=2', signal: controller.signal
  });
  const pending = context.window.__gdNgOriginalBeforeSongCapture(request, undefined, request.url);
  controller.abort();
  await assert.rejects(pending, error => error && error.name === 'AbortError');
  assert.equal(wispCalls, 0);
});

test('WISP doFetch inherits the signal from a Request when init.signal is absent', async () => {
  const code = between('async function doFetch(', '\nvar nativeOpen=');
  let seenSignal;
  const context = evaluate(code, {
    document: { baseURI: 'https://example.test/' },
    WISP_POOL: ['wss://wisp.example/'],
    bodyOf: async () => undefined,
    headerObj: () => ({}),
    getClient: async () => ({
      client: { session: { fetch: async (_url, options) => {
        seenSignal = options.signal;
        return new Response('ok');
      } } },
      index: 0,
      url: 'wss://wisp.example/'
    }),
    timeout: promise => promise,
    rawPairs: () => [],
    respHeaders: () => new Headers(),
    markBad: () => {}
  });
  const request = new Request('https://www.boomlings.com/database/getGJLevels21.php');
  await context.doFetch(request, undefined, request.url);
  assert.equal(seenSignal, request.signal);
});

test('Newgrounds MP3 requests use Hostless OpenDash while preserving the official audio host', () => {
  const code = between('function __gdNgProxyMp3Url(', '\\nfunction __gdNgStoreSongInfo');
  const proxyBase = 'https://gd-odproxy.hostless.app/odproxy/';
  const context = evaluate(code, {
    window: {
      __gdHostlessProxyBase: proxyBase,
      __gdProxyBuild(base, target) {
        const url = new URL(target);
        return base + url.hostname + url.pathname + url.search;
      }
    }
  });
  const canonical = 'https://audio.ngfiles.com/469000/469775_track.mp3?f=123';
  assert.equal(
    context.__gdNgProxyMp3Url(canonical),
    proxyBase + 'audio.ngfiles.com/469000/469775_track.mp3?f=123'
  );
  assert.equal(
    context.__gdNgProxyMp3Url('https://audio-download.ngfiles.com/469000/469775_track.mp3'),
    proxyBase + 'audio-download.ngfiles.com/469000/469775_track.mp3'
  );
  assert.throws(
    () => context.__gdNgProxyMp3Url('https://example.com/file.mp3'),
    /official audio host/
  );
});
