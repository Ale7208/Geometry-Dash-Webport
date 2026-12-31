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
  const sandbox = { console, URL, URLSearchParams, Headers, Request, Response, AbortController, TextEncoder, TextDecoder, Blob, FormData, DOMException, Event, setTimeout, clearTimeout, Promise, ...context };
  vm.runInNewContext(code, sandbox);
  return sandbox;
}

test('song-list parsing does not split inside an artist ID ending in 1', () => {
  const code = between('function __gdNgCommitSongRecord(', '\n\n/* Capture exact field-10');
  const links = new Map();
  const names = new Map();
  const context = evaluate(code, {
    __gdNgSongInfoLinks: links,
    __gdNgCleanMp3Url: url => url,
    __gdNgSongInfoAt: new Map(),
    __gdNgSongNames: names,
    __gdNgCacheMax: 64
  });
  const link = 'https://audio.ngfiles.com/469000/469775_track.mp3';
  context.__gdNgStoreSongInfoList('1~|~469775~|~2~|~Track~|~3~|~48221~|~4~|~1~|~10~|~' + link);
  assert.equal(links.get('469775'), link);
  assert.equal(names.get('469775'), 'Track');
});

test('Hostless is the only online transport and retired proxies are absent', () => {
  assert.match(html, /__gdHostlessProxyBase\s*=\s*["']https:\/\/gd-odproxy\.hostless\.app\/odproxy\//);
  assert.doesNotMatch(html, /gdwasmproxy\.sutinognic\.workers\.dev|boomlings\.1783206-8bb\.workers\.dev|boomlings\.ivan-makarov12341\.workers\.dev|boomlings\.c22622395\.workers\.dev|boomlings-navy\.vercel\.app|boomlings\.ale7208\.workers\.dev|boomlings\.ale728\.workers\.dev|boomlings\.ale720\.workers\.dev/i);
  assert.doesNotMatch(html, /__gdProxyFallbackBases|__gdAccountProxyBases|__gdProxyBases/);
});

test('Hostless fetch preserves the effective Request body and headers', async () => {
  const code = 'var nativeFetch=window.fetch.bind(window);\n' + between('function scoreAbortReason(', '\nwindow.__gdHostlessFetch=hostlessFetch;');
  let sent;
  const context = evaluate(code, {
    window: {
      fetch: async request => { sent = request; return new Response('ok'); },
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const original = new Request('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'POST', headers: { 'content-type': 'text/plain', 'x-original': 'kept' }, body: 'old=body'
  });
  await context.hostlessFetch(original, { body: 'new=body', signal: null }, original.url);
  assert.equal(sent.url, 'https://gd-odproxy.hostless.app/odproxy/www.boomlings.com/database/getGJLevels21.php');
  assert.equal(sent.method, 'POST');
  assert.equal(await sent.text(), 'new=body');
  assert.equal(sent.headers.get('x-original'), 'kept');
});

test('authenticated score fetch snapshots mutable URLSearchParams before session check', async () => {
  const code = 'var nativeFetch=window.fetch.bind(window);\n' +
    between('function scoreUpdate(', 'function restoreNativeXhrProperties(');
  let sent;
  const context = evaluate(code, {
    window: {
      fetch: async request => { sent = request; return new Response('ok'); },
      __gdProxyTarget: () => 'https://www.boomlings.com/database/updateGJUserScore22.php',
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const body = new URLSearchParams({ accountID: '123', gjp2: 'session', stars: '1' });
  const pending = context.window.fetch('https://www.boomlings.com/database/updateGJUserScore22.php', {
    method: 'POST', body
  });
  body.set('stars', '2');
  await pending;
  assert.equal(sent.url, 'https://gd-odproxy.hostless.app/odproxy/www.boomlings.com/database/updateGJUserScore22.php');
  assert.equal(await sent.text(), 'accountID=123&gjp2=session&stars=1');
});

test('XHR requests are rewritten directly to Hostless without retry state', () => {
  const code = 'function restoreNativeXhrProperties(xhr){}\n' +
    'function scoreUpdate(){return false;}\n' +
    'var nativeOpen=XMLHttpRequest.prototype.open;\n' +
    between('XMLHttpRequest.prototype.open=function(method,url){', '\nfunction localScoreXhr(');
  class FakeXHR { open(method, url) { this.opened = [method, url]; } }
  const context = evaluate(code, {
    XMLHttpRequest: FakeXHR,
    window: {
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyTarget: url => url.startsWith('https://www.boomlings.com/') ? url : null,
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const xhr = new context.XMLHttpRequest();
  xhr.open('GET', 'https://www.boomlings.com/database/getGJLevels21.php');
  assert.equal(xhr.opened[1], 'https://gd-odproxy.hostless.app/odproxy/www.boomlings.com/database/getGJLevels21.php');
  assert.equal(xhr.__gdOriginalRequestUrl, 'https://www.boomlings.com/database/getGJLevels21.php');
  assert.equal(xhr.__gdProxyState, undefined);
});

test('local-score XHR abort emits one abort and loadend after native cleanup', () => {
  const localScore = between('function localScoreXhr(', '\nXMLHttpRequest.prototype.abort=function(){');
  const abortWrapper = between('XMLHttpRequest.prototype.abort=function(){', '\nXMLHttpRequest.prototype.send=function(){');
  const timers = new Map();
  let nextTimer = 1;
  class FakeXHR {
    constructor() { this.events = []; this.__gdProxyScoreTarget = 'https://www.boomlings.com/database/updateGJUserScore22.php'; }
    dispatchEvent(event) { this.events.push(event.type); }
    abortNative() { this.nativeAbortCalls = (this.nativeAbortCalls || 0) + 1; }
  }
  FakeXHR.prototype.abort = FakeXHR.prototype.abortNative;
  const context = evaluate('var nativeAbort=XMLHttpRequest.prototype.abort;\n' + localScore + '\n' + abortWrapper, {
    XMLHttpRequest: FakeXHR,
    setTimeout: callback => { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const xhr = new FakeXHR();
  context.localScoreXhr(xhr, xhr.__gdProxyScoreTarget);
  xhr.abort();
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
  await assert.rejects(context.__gdNgWithDeadline(async signal => {
    capturedSignal = signal;
    return new Promise(() => {});
  }, 10, 'metadata lookup'), /metadata lookup timed out/);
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
  const context = evaluate(html.slice(start, end));
  const response = new Response('{"error":true}', { status: 200, headers: { 'content-type': 'application/problem+json; charset=utf-8' } });
  assert.equal(context.__gdNgLooksLikeSongResponse(response), false);
});

test('Newgrounds MP3 requests use Hostless while preserving the official audio host', () => {
  const code = between('function __gdNgProxyMp3Url(', '\nfunction __gdNgStoreSongInfo');
  const proxyBase = 'https://gd-odproxy.hostless.app/odproxy/';
  const context = evaluate(code, {
    window: {
      __gdHostlessProxyBase: proxyBase,
      __gdProxyBuild(base, target) { const url = new URL(target); return base + url.hostname + url.pathname + url.search; }
    }
  });
  assert.equal(context.__gdNgProxyMp3Url('https://audio.ngfiles.com/469000/469775_track.mp3?f=123'), proxyBase + 'audio.ngfiles.com/469000/469775_track.mp3?f=123');
  assert.equal(context.__gdNgProxyMp3Url('https://audio-download.ngfiles.com/469000/469775_track.mp3'), proxyBase + 'audio-download.ngfiles.com/469000/469775_track.mp3');
  assert.throws(() => context.__gdNgProxyMp3Url('https://example.com/file.mp3'), /official audio host/);
});


test('authenticated score fetch preserves multipart FormData session fields', async () => {
  const code = 'var nativeFetch=window.fetch.bind(window);\n' +
    between('function scoreUpdate(', 'function restoreNativeXhrProperties(');
  let sent;
  const context = evaluate(code, {
    window: {
      fetch: async request => { sent = request; return new Response('ok'); },
      __gdProxyTarget: () => 'https://www.boomlings.com/database/updateGJUserScore22.php',
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const body = new FormData();
  body.set('accountID', '123');
  body.set('gjp2', 'session');
  body.set('stars', '1');
  await context.window.fetch('https://www.boomlings.com/database/updateGJUserScore22.php', {
    method: 'POST', body
  });
  assert.ok(sent, 'authenticated FormData must reach Hostless');
  const received = await sent.formData();
  assert.equal(received.get('accountID'), '123');
  assert.equal(received.get('gjp2'), 'session');
  assert.equal(received.get('stars'), '1');
});

test('authenticated score fetch works when Request.prototype.body is unavailable', async () => {
  const code = 'var nativeFetch=window.fetch.bind(window);\n' +
    between('function scoreUpdate(', 'function restoreNativeXhrProperties(');
  let sent;
  const context = evaluate(code, {
    window: {
      fetch: async request => { sent = request; return new Response('ok'); },
      __gdProxyTarget: () => 'https://www.boomlings.com/database/updateGJUserScore22.php',
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const descriptor = Object.getOwnPropertyDescriptor(Request.prototype, 'body');
  try {
    Object.defineProperty(Request.prototype, 'body', { configurable: true, get() { return undefined; } });
    await context.window.fetch('https://www.boomlings.com/database/updateGJUserScore22.php', {
      method: 'POST',
      body: new URLSearchParams({ accountID: '123', gjp2: 'session', stars: '1' })
    });
  } finally {
    if (descriptor) Object.defineProperty(Request.prototype, 'body', descriptor);
    else delete Request.prototype.body;
  }
  assert.ok(sent, 'Request body getter availability must not classify authenticated data as anonymous');
  assert.equal(await sent.text(), 'accountID=123&gjp2=session&stars=1');
});

test('synthetic score fetch rejects an already-aborted effective Request', async () => {
  const code = 'var nativeFetch=window.fetch.bind(window);\n' +
    between('function scoreUpdate(', 'function restoreNativeXhrProperties(');
  let sent = false;
  const context = evaluate(code, {
    window: {
      fetch: async request => { sent = true; return new Response('ok'); },
      __gdProxyTarget: () => 'https://www.boomlings.com/database/updateGJUserScore22.php',
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const controller = new AbortController();
  const reason = new DOMException('cancelled before inspection', 'AbortError');
  controller.abort(reason);
  await assert.rejects(context.window.fetch('https://www.boomlings.com/database/updateGJUserScore22.php', {
    method: 'POST', body: 'stars=1', signal: controller.signal
  }), error => error === reason);
  assert.equal(sent, false);
});

test('synthetic score fetch rejects if aborted during session inspection', async () => {
  const code = 'var nativeFetch=window.fetch.bind(window);\n' +
    between('function scoreUpdate(', 'function restoreNativeXhrProperties(');
  let sent = false;
  const context = evaluate(code, {
    window: {
      fetch: async request => { sent = true; return new Response('ok'); },
      __gdProxyTarget: () => 'https://www.boomlings.com/database/updateGJUserScore22.php',
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const controller = new AbortController();
  const reason = new DOMException('cancelled during inspection', 'AbortError');
  const originalClone = Request.prototype.clone;
  try {
    Request.prototype.clone = function() {
      return {
        text: () => new Promise(resolve => setTimeout(() => {
          controller.abort(reason);
          resolve('stars=1');
        }, 0))
      };
    };
    await assert.rejects(context.window.fetch('https://www.boomlings.com/database/updateGJUserScore22.php', {
      method: 'POST', body: 'stars=1', signal: controller.signal
    }), error => error === reason);
  } finally {
    Request.prototype.clone = originalClone;
  }
  assert.equal(sent, false);
});

test('local-score XHR abort during readyState 2 stops synthetic success', () => {
  const localScore = between('function localScoreXhr(', '\nXMLHttpRequest.prototype.abort=function(){');
  const abortWrapper = between('XMLHttpRequest.prototype.abort=function(){', '\nXMLHttpRequest.prototype.send=function(){');
  const timers = new Map();
  let nextTimer = 1;
  class FakeXHR {
    constructor() {
      this.events = [];
      this.__gdProxyScoreTarget = 'https://www.boomlings.com/database/updateGJUserScore22.php';
    }
    dispatchEvent(event) {
      this.events.push({ type: event.type, readyState: this.readyState });
      if (event.type === 'readystatechange' && this.readyState === 2) this.abort();
    }
    abortNative() { this.nativeAbortCalls = (this.nativeAbortCalls || 0) + 1; }
  }
  FakeXHR.prototype.abort = FakeXHR.prototype.abortNative;
  const context = evaluate('var nativeAbort=XMLHttpRequest.prototype.abort;\n' + localScore + '\n' + abortWrapper, {
    XMLHttpRequest: FakeXHR,
    setTimeout: callback => { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const xhr = new FakeXHR();
  context.localScoreXhr(xhr, xhr.__gdProxyScoreTarget);
  const timer = [...timers.values()][0];
  timer();
  assert.equal(xhr.readyState, 0);
  assert.deepEqual(xhr.events.map(event => event.type), ['loadstart', 'readystatechange', 'readystatechange', 'abort', 'loadend']);
  assert.equal(xhr.events.some(event => event.type === 'load'), false);
  assert.equal(xhr.events.some(event => event.type === 'readystatechange' && event.readyState === 3), false);
  assert.equal(xhr.events.filter(event => event.type === 'readystatechange').at(-1).readyState, 4);
  assert.equal(xhr.nativeAbortCalls, 1);
});


test('score session body inspection rejects promptly when its Request signal aborts', async () => {
  const code = 'function scoreUpdate(){return true;}\n' + between('function scoreParams(', '\nwindow.__gdHostlessFetch=hostlessFetch;');
  const controller = new AbortController();
  const reason = new DOMException('score body cancelled', 'AbortError');
  const context = evaluate(code);

  const request = new Request('https://www.boomlings.com/database/updateGJUserScore22.php', {
    method: 'POST', body: 'stars=1', signal: controller.signal
  });
  const originalClone = Request.prototype.clone;
  try {
    Request.prototype.clone = function() { return { text: () => new Promise(() => {}) }; };
    const pending = context.fetchMissingScoreSession(request);
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
  } finally {
    Request.prototype.clone = originalClone;
  }
});

test('Hostless Request body buffering rejects promptly when the effective signal aborts', async () => {
  const code = 'var nativeFetch=window.fetch.bind(window);\n' + between('function scoreAbortReason(', '\nwindow.__gdHostlessFetch=hostlessFetch;');
  const controller = new AbortController();
  const reason = new DOMException('request body cancelled', 'AbortError');
  let sent = false;
  const context = evaluate(code, {
    window: {
      fetch: async () => { sent = true; return new Response('ok'); },
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const originalClone = Request.prototype.clone;
  try {
    Request.prototype.clone = function() { return { arrayBuffer: () => new Promise(() => {}) }; };
    const request = new Request('https://www.boomlings.com/database/getGJLevels21.php', {
      method: 'POST', body: 'level=1', signal: controller.signal
    });
    const pending = context.hostlessFetch(request, undefined, request.url);
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
  } finally {
    Request.prototype.clone = originalClone;
  }
  assert.equal(sent, false);
});

test('Hostless Request reconstruction preserves explicit fetch priority', async () => {
  class PriorityRequest extends Request {
    constructor(input, init) {
      super(input, init);
      this.priority = init?.priority ?? input?.priority ?? 'auto';
    }
  }
  let sent;
  const code = 'var nativeFetch=window.fetch.bind(window);\n' + between('function scoreAbortReason(', '\nwindow.__gdHostlessFetch=hostlessFetch;');
  const context = evaluate(code, {
    Request: PriorityRequest,
    window: {
      fetch: async request => { sent = request; return new Response('ok'); },
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const request = new PriorityRequest('https://www.boomlings.com/database/getGJLevels21.php', {
    method: 'POST', body: 'level=1', priority: 'high'
  });
  await context.hostlessFetch(request, undefined, request.url);
  assert.equal(sent.priority, 'high');
});

test('local-score XHR abort at readyState 2 follows the native DONE, abort, loadend sequence', () => {
  const localScore = between('function localScoreXhr(', '\nXMLHttpRequest.prototype.abort=function(){');
  const abortWrapper = between('XMLHttpRequest.prototype.abort=function(){', '\nXMLHttpRequest.prototype.send=function(){');
  const timers = new Map();
  let nextTimer = 1;
  class FakeXHR {
    constructor() {
      this.events = [];
      this.__gdProxyScoreTarget = 'https://www.boomlings.com/database/updateGJUserScore22.php';
    }
    dispatchEvent(event) {
      this.events.push({ type: event.type, readyState: this.readyState, status: this.status });
      if (event.type === 'readystatechange' && this.readyState === 2) this.abort();
    }
    abortNative() { this.nativeAbortCalls = (this.nativeAbortCalls || 0) + 1; }
  }
  FakeXHR.prototype.abort = FakeXHR.prototype.abortNative;
  const context = evaluate('var nativeAbort=XMLHttpRequest.prototype.abort;\n' + localScore + '\n' + abortWrapper, {
    XMLHttpRequest: FakeXHR,
    setTimeout: callback => { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const xhr = new FakeXHR();
  context.localScoreXhr(xhr, xhr.__gdProxyScoreTarget);
  [...timers.values()][0]();
  assert.deepEqual(xhr.events.map(event => [event.type, event.readyState, event.status]), [
    ['loadstart', 1, 0],
    ['readystatechange', 2, 200],
    ['readystatechange', 4, 0],
    ['abort', 4, 0],
    ['loadend', 4, 0]
  ]);
  assert.equal(xhr.readyState, 0);
  assert.equal(xhr.status, 0);
  assert.equal(xhr.events.some(event => event.type === 'load'), false);
  assert.equal(xhr.nativeAbortCalls, 1);
});

test('local-score XHR abort at readyState 4 resets state but preserves load and loadend', () => {
  const localScore = between('function localScoreXhr(', '\nXMLHttpRequest.prototype.abort=function(){');
  const abortWrapper = between('XMLHttpRequest.prototype.abort=function(){', '\nXMLHttpRequest.prototype.send=function(){');
  const timers = new Map();
  let nextTimer = 1;
  class FakeXHR {
    constructor() { this.events = []; this.__gdProxyScoreTarget = 'https://www.boomlings.com/database/updateGJUserScore22.php'; }
    dispatchEvent(event) {
      this.events.push({ type: event.type, readyState: this.readyState, status: this.status });
      if (event.type === 'readystatechange' && this.readyState === 4) this.abort();
    }
    abortNative() { this.nativeAbortCalls = (this.nativeAbortCalls || 0) + 1; }
  }
  FakeXHR.prototype.abort = FakeXHR.prototype.abortNative;
  const context = evaluate('var nativeAbort=XMLHttpRequest.prototype.abort;\n' + localScore + '\n' + abortWrapper, {
    XMLHttpRequest: FakeXHR,
    setTimeout: callback => { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const xhr = new FakeXHR();
  context.localScoreXhr(xhr, xhr.__gdProxyScoreTarget);
  [...timers.values()][0]();
  assert.deepEqual(xhr.events.map(event => event.type), ['loadstart', 'readystatechange', 'readystatechange', 'readystatechange', 'load', 'loadend']);
  assert.equal(xhr.events[3].readyState, 4);
  assert.equal(xhr.events.some(event => event.type === 'abort'), false);
  assert.equal(xhr.events[4].readyState, 0);
  assert.equal(xhr.readyState, 0);
  assert.equal(xhr.nativeAbortCalls || 0, 0);
});

test('local-score XHR stale timer cannot complete a replacement open with the same URL', () => {
  const localScore = between('function localScoreXhr(', '\nXMLHttpRequest.prototype.abort=function(){');
  const openWrapper = between('XMLHttpRequest.prototype.open=function(method,url){', '\nfunction localScoreXhr(');
  const timers = new Map();
  let nextTimer = 1;
  class FakeXHR {
    open(method, url) { this.nativeOpen = [method, url]; }
    dispatchEvent(event) { this.events.push({ type: event.type, readyState: this.readyState }); }
  }
  const context = evaluate('function restoreNativeXhrProperties(){}\nfunction scoreUpdate(){return true;}\nvar nativeOpen=XMLHttpRequest.prototype.open;\n' + openWrapper + '\n' + localScore, {
    XMLHttpRequest: FakeXHR,
    window: {
      __gdProxyTarget: url => url,
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    },
    setTimeout: callback => { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const xhr = new FakeXHR();
  xhr.events = [];
  xhr.open('POST', 'https://www.boomlings.com/database/updateGJUserScore22.php');
  xhr.__gdProxyScoreTarget = 'https://www.boomlings.com/database/updateGJUserScore22.php';
  context.localScoreXhr(xhr, xhr.__gdProxyScoreTarget);
  const stale = [...timers.values()][0];
  xhr.open('POST', 'https://www.boomlings.com/database/updateGJUserScore22.php');
  xhr.__gdProxyScoreTarget = 'https://www.boomlings.com/database/updateGJUserScore22.php';
  context.localScoreXhr(xhr, xhr.__gdProxyScoreTarget);
  stale();
  assert.equal(xhr.events.some(event => event.type === 'load'), false);
});


test('already-aborted Request signals prevent score and Hostless body reads', async () => {
  const code = between('function scoreParams(', '\nwindow.__gdHostlessFetch=hostlessFetch;');
  const context = evaluate('var nativeFetch=window.fetch.bind(window);\n' + code, {
    window: {
      fetch: async () => { throw new Error('native fetch must not run'); },
      __gdHostlessProxyBase: 'https://gd-odproxy.hostless.app/odproxy/',
      __gdProxyBuild: (base, target) => base + new URL(target).hostname + new URL(target).pathname
    }
  });
  const reason = new DOMException('already cancelled', 'AbortError');
  const controller = new AbortController();
  controller.abort(reason);
  const originalClone = Request.prototype.clone;
  let cloneCalls = 0;
  try {
    Request.prototype.clone = function() { cloneCalls++; return { text: async () => 'stars=1', arrayBuffer: async () => new ArrayBuffer(0) }; };
    const scoreRequest = new Request('https://www.boomlings.com/database/updateGJUserScore22.php', {
      method: 'POST', body: 'stars=1', signal: controller.signal
    });
    await assert.rejects(context.fetchMissingScoreSession(scoreRequest), error => error === reason);
    await assert.rejects(context.hostlessFetch(scoreRequest, undefined, scoreRequest.url), error => error === reason);
  } finally {
    Request.prototype.clone = originalClone;
  }
  assert.equal(cloneCalls, 0);
});


test('local-score XHR abort after completion keeps DONE and emits no cancellation events', () => {
  const localScore = between('function localScoreXhr(', '\nXMLHttpRequest.prototype.abort=function(){');
  const abortWrapper = between('XMLHttpRequest.prototype.abort=function(){', '\nXMLHttpRequest.prototype.send=function(){');
  const timers = new Map();
  let nextTimer = 1;
  class FakeXHR {
    constructor() { this.events = []; this.__gdProxyScoreTarget = 'https://www.boomlings.com/database/updateGJUserScore22.php'; }
    dispatchEvent(event) { this.events.push(event.type); }
    abortNative() { this.nativeAbortCalls = (this.nativeAbortCalls || 0) + 1; }
  }
  FakeXHR.prototype.abort = FakeXHR.prototype.abortNative;
  const context = evaluate('var nativeAbort=XMLHttpRequest.prototype.abort;\n' + localScore + '\n' + abortWrapper, {
    XMLHttpRequest: FakeXHR,
    setTimeout: callback => { const id = nextTimer++; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const xhr = new FakeXHR();
  context.localScoreXhr(xhr, xhr.__gdProxyScoreTarget);
  [...timers.values()][0]();
  const completedEvents = [...xhr.events];
  xhr.abort();
  assert.equal(xhr.readyState, 4);
  assert.deepEqual(xhr.events, completedEvents);
  assert.equal(xhr.nativeAbortCalls, 1);
});
