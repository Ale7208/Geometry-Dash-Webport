'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const html = fs.readFileSync('index.html', 'utf8');

function extractFunction(name) {
  const signature = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const match = signature.exec(html);
  assert.ok(match, 'Could not find ' + name + ' in index.html');
  const start = match.index;
  const open = html.indexOf('{', match.index);
  assert.notEqual(open, -1, 'Could not find body for ' + name);

  let depth = 0;
  let state = 'code';
  let quote = '';
  let escaped = false;
  for (let i = open; i < html.length; i++) {
    const ch = html[i];
    const next = html[i + 1];
    if (state === 'string') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) state = 'code';
      continue;
    }
    if (state === 'line-comment') {
      if (ch === '\n') state = 'code';
      continue;
    }
    if (state === 'block-comment') {
      if (ch === '*' && next === '/') { state = 'code'; i++; }
      continue;
    }
    if (ch === '"' || ch === "'") {
      state = 'string';
      quote = ch;
    } else if (ch === '/' && next === '/') {
      state = 'line-comment';
      i++;
    } else if (ch === '/' && next === '*') {
      state = 'block-comment';
      i++;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  throw new Error('Unterminated function: ' + name);
}

const sandbox = vm.createContext({ Response, Uint8Array, ArrayBuffer, Promise });
vm.runInContext(
  extractFunction('__gdIsValidMp3Bytes') + '\n' +
  extractFunction('__gdNgLooksLikeSongResponse') +
  '\nthis.isValidMp3 = __gdIsValidMp3Bytes; this.validateResponse = __gdNgLooksLikeSongResponse;',
  sandbox
);

function mpegFrame() {
  const bytes = new Uint8Array(417);
  bytes.set([0xff, 0xfb, 0x90, 0x64], 0);
  return bytes;
}

function id3Mp3() {
  const bytes = new Uint8Array(427);
  bytes.set([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 0);
  bytes.set(mpegFrame(), 10);
  return bytes;
}

test('accepts an MP3 MPEG frame with an audio MIME type', async () => {
  const response = new Response(mpegFrame(), {
    status: 200,
    headers: { 'content-type': 'audio/mpeg' }
  });
  assert.equal(await sandbox.validateResponse(response, 'GET'), true);
});

test('accepts an MP3 with an ID3v2 header and generic binary MIME type', async () => {
  const response = new Response(id3Mp3(), {
    status: 200,
    headers: { 'content-type': 'application/octet-stream' }
  });
  assert.equal(await sandbox.validateResponse(response, 'GET'), true);
});

test('rejects the Newgrounds hotlink HTML page even when served as binary', async () => {
  const response = new Response('<html><body>Hotlinking from this site has been disabled</body></html>', {
    status: 200,
    headers: { 'content-type': 'application/octet-stream' }
  });
  assert.equal(await sandbox.validateResponse(response, 'GET'), false);
});

test('rejects text and JSON error bodies', async () => {
  const textResponse = new Response('Hotlinking disabled', {
    status: 200,
    headers: { 'content-type': 'text/plain' }
  });
  const jsonResponse = new Response('{"error":"blocked"}', {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
  assert.equal(await sandbox.validateResponse(textResponse, 'GET'), false);
  assert.equal(await sandbox.validateResponse(jsonResponse, 'GET'), false);
});

test('rejects a truncated MPEG frame header', () => {
  assert.equal(sandbox.isValidMp3(Uint8Array.from([0xff, 0xfb, 0x90, 0x64])), false);
});

test('rejects an ID3 marker without a valid MPEG frame', async () => {
  const response = new Response(Uint8Array.from([
    0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
  ]), {
    status: 200,
    headers: { 'content-type': 'audio/mpeg' }
  });
  assert.equal(await sandbox.validateResponse(response, 'GET'), false);
});

test('rejects non-success HTTP responses even if their body looks like MP3', async () => {
  const response = new Response(mpegFrame(), {
    status: 404,
    headers: { 'content-type': 'audio/mpeg' }
  });
  assert.equal(await sandbox.validateResponse(response, 'GET'), false);
});

test('validates a cloned body without consuming the original response', async () => {
  const bytes = mpegFrame();
  const response = new Response(bytes, {
    status: 200,
    headers: { 'content-type': 'audio/mpeg' }
  });
  assert.equal(await sandbox.validateResponse(response, 'GET'), true);
  assert.equal(response.bodyUsed, false);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});

test('allows a successful HEAD response without an audio body', async () => {
  const response = new Response(null, {
    status: 200,
    headers: { 'content-type': 'audio/mpeg' }
  });
  assert.equal(await sandbox.validateResponse(response, 'HEAD'), true);
});

test('accepts valid cached MP3 bytes and rejects cached HTML bytes', () => {
  assert.equal(sandbox.isValidMp3(mpegFrame()), true);
  assert.equal(sandbox.isValidMp3(id3Mp3()), true);
  assert.equal(
    sandbox.isValidMp3(new TextEncoder().encode('<html>hotlink disabled</html>')),
    false
  );
});
