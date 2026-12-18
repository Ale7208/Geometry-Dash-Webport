const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function between(start, end) {
  const from = html.indexOf(start);
  assert.notEqual(from, -1, 'source marker found: ' + start);
  const to = html.indexOf(end, from);
  assert.notEqual(to, -1, 'end marker found: ' + end);
  return html.slice(from, to);
}

function makeWispManager() {
  let now = 100000;
  const sandbox = {
    WISP_POOL: ['wss://one.test/wisp/', 'wss://two.test/wisp/', 'wss://three.test/wisp/'],
    wispMetrics: Object.create(null),
    clientFailures: [0, 0, 0],
    clientCooldownUntil: [0, 0, 0],
    currentWispIndex: 0,
    Date: { now: () => now },
    wispDebug: () => false,
    wispDiag: () => {},
    Math,
    Object
  };
  const source = between('function wispMetric(idx)', 'async function createClient(idx)');
  vm.runInNewContext(source + '\nthis.api={score:wispScore,success:recordWispSuccess,bad:markBad,next:nextWispIndex};', sandbox);
  return { api: sandbox.api, setNow: value => { now = value; } };
}

function makeProxyManager() {
  let now = 100000;
  const storage = new Map();
  const sandbox = {
    window: {
      __gdProxyBases: ['https://one.test/?url=', 'https://two.test/?url=', 'https://three.test/?url='],
      __gdProxyFallbackBases: ['https://three.test/?url=']
    },
    workerCooldowns: Object.create(null),
    proxyMetrics: Object.create(null),
    localStorage: {
      getItem: key => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value))
    },
    Date: { now: () => now },
    Object,
    Math,
    accountDebugEnabled: () => false
  };
  const source = between('function fallbackWorker(base)', 'function cloudflareHtml(res)');
  vm.runInNewContext(source + '\nthis.api={score:proxyScore,record:recordProxyResult,cool:coolDown,next:nextProxy};', sandbox);
  return { api: sandbox.api, setNow: value => { now = value; } };
}

test('WISP initially preserves configured priority', () => {
  const { api } = makeWispManager();
  assert.equal(api.next(false, []), 0);
});

test('WISP promotes endpoints with better measured latency', () => {
  const { api } = makeWispManager();
  api.success(2, 120, 200);
  assert.equal(api.next(false, []), 2);
});

test('WISP cools down failed endpoints and skips them', () => {
  const { api, setNow } = makeWispManager();
  api.bad(0, 30000, 'simulated timeout');
  api.bad(1, 100000, 'keep alternate cooling down');
  api.bad(2, 100000, 'keep alternate cooling down');
  assert.notEqual(api.next(false, []), 0);
  setNow(131000);
  assert.equal(api.next(false, []), 0);
});

test('WISP does not reuse an endpoint already attempted in the same request', () => {
  const { api } = makeWispManager();
  assert.equal(api.next(false, [0]), 1);
});

test('proxy selector initially preserves configured priority', () => {
  const { api } = makeProxyManager();
  assert.equal(api.next('https://www.boomlings.com/database/getGJLevels21.php', -1), 0);
});

test('proxy selector promotes the fastest successful endpoint', () => {
  const { api } = makeProxyManager();
  api.record('https://two.test/?url=', true, 90, 200);
  assert.equal(api.next('https://www.boomlings.com/database/getGJLevels21.php', -1), 1);
});

test('proxy selector cools down failed endpoints', () => {
  const { api } = makeProxyManager();
  api.cool('https://one.test/?url=', 60000);
  assert.notEqual(api.next('https://www.boomlings.com/database/getGJLevels21.php', -1), 0);
});

test('proxy selector ranks unreliable endpoints below untested endpoints', () => {
  const { api } = makeProxyManager();
  const failed = 'https://one.test/?url=';
  api.record(failed, false, 300, 503, 'simulated upstream failure');
  assert.notEqual(api.next('https://www.boomlings.com/database/getGJLevels21.php', -1), 0);
});

test('WISP remains primary and proxy fallback is only invoked after WISP rejects', () => {
  assert.match(html, /return window\.__gdWispFetch\(input,init,target\)\.catch\(function\(err\)/);
  assert.match(html, /using Ale proxy fallback/);
});

test('transient proxy statuses are retried without treating 400/401 as transport failures', () => {
  assert.match(html, /function retryable\(st\)\{return st===403\|\|st===408\|\|st===425\|\|st===429\|\|st===500\|\|st===502\|\|st===503\|\|st===504;\}/);
});
