import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const helpersStart = html.indexOf('  function asBytes(value) {');
const helpersEnd = html.indexOf('  var MAX_IMPORT_SIZE =', helpersStart);
const importEnd = html.indexOf('  async function pauseSaves()', helpersEnd);

const context = vm.createContext({
  Uint8Array, ArrayBuffer, DataView, Blob, TextEncoder, TextDecoder,
  ReadableStream, TransformStream, DecompressionStream, CompressionStream,
  Response, atob, btoa, Date, Object, Number, Math, Error, String, RegExp,
  setTimeout, clearTimeout, console,
  URL: { createObjectURL() { throw new Error('URL stub not configured'); }, revokeObjectURL() {} },
  document: { createElement() { return { click() {}, remove() {} }; }, body: { appendChild() {} } },
  readRecords: async () => ({}),
  setStatus: () => {}
});
vm.runInContext(
  html.slice(helpersStart, importEnd) +
  '\nthis.saveImportApi = { asBytes, createLegacyBase64Consumer, createLegacyImportCursor, validateSaveData, validateExportSaveData, parseImport, parseBinaryImport, selectPreviousBackup, exportProgress };',
  context
);
const api = context.saveImportApi;

async function makeSave(xml) {
  const compressedStream = new Blob([xml]).stream().pipeThrough(new CompressionStream('gzip'));
  const compressed = new Uint8Array(await new Response(compressedStream).arrayBuffer());
  let binary = '';
  for (const byte of compressed) binary += String.fromCharCode(byte);
  const base64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const encrypted = new Uint8Array(base64.length);
  for (let i = 0; i < base64.length; i++) encrypted[i] = base64.charCodeAt(i) ^ 0x0b;
  return encrypted;
}

const managerXml = '<?xml version="1.0"?><plist version="1.0"><dict><key>playerUDID</key><string>test</string></dict></plist>';
const levelsXml = '<plist version="1.0"><dict><key>LLM_01</key><dict></dict></dict></plist>';

test('streaming Base64 decoder preserves all bytes across multi-megabyte chunks', () => {
  const original = new Uint8Array(4.5 * 1024 * 1024);
  for (let i = 0; i < original.length; i++)
    original[i] = (i * 73 + Math.floor(i / 251) * 19) & 255;
  let binary = '';
  for (let offset = 0; offset < original.length; offset += 0x8000)
    binary += String.fromCharCode(...original.subarray(offset, offset + 0x8000));
  const encoded = btoa(binary);
  const output = new Uint8Array(original.length);
  const consumer = api.createLegacyBase64Consumer(output);
  for (let offset = 0; offset < encoded.length; offset += 32768)
    consumer.write(encoded.slice(offset, offset + 32768));
  consumer.finish();
  assert.deepEqual(output, original);
});

test('streaming Base64 decoder rejects malformed characters and padding', () => {
  for (const value of ['AA=A', 'A===', 'AAAA====', 'AA==AAAA', 'A']) {
    assert.throws(() => {
      const consumer = api.createLegacyBase64Consumer(null);
      consumer.write(value);
      consumer.finish();
    }, /Invalid Base64/);
  }
});

test('stream validator accepts each expected Geometry Dash save type', async () => {
  const manager = await makeSave(managerXml);
  const levels = await makeSave(levelsXml);
  await assert.doesNotReject(api.validateSaveData(manager, 'CCGameManager.dat'));
  await assert.doesNotReject(api.validateSaveData(levels, 'CCLocalLevels.dat'));
});
test('stream validator accepts a real CCLocalLevels save fixture', async () => {
  const encoded = 'H4sIAAAAAAAAC5WUXW-CMBSGr_VXLN5vUIqIScV0TicCxs051BtilCCCXxRR__38hBK7peOmJ32fkrfvaQ6qH5bhU-JGxF-vaiXwIpbqWhFtQp_E-W2tWEAzfxqf1gIK3KNmmpYjAiSc6_PeXbyqjk9wFKVqAcXRzn0SMiBwREpND9_ERtPI1ALyV7HruZEmI-FeUrBMoySO_JWntWWi49vXgNDa7SHW8aEljgZrR7e9704wx5X9q2SqPTIgQdeZddrvjao1T94aWLfnojkd9bG8NcBwYhPvOFqq6tdzX7FafVIdk-4w6Sbu-FOdWvF2EdiiYi2MuB0Y5Q0cLxRv1YOm89HsEbwjI9w8uajVkHAzR3kvM7z3wsnRjVg0gDRORXrTJcBKTWKmBhQWC9gJi0y2zIYrf5vUcyYjdxJqp99fVpqSHiioMDD4gAEGlbtr9tiuMn25tAliPv8rCbhJiZuE3KTMTZa5SYWbrHCTKjdZ5U_-H03i6RISsnmVllSVTriskb-8-_shJFymplb8ARQM5MJUBQAA';
  const raw = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) raw[i] = encoded.charCodeAt(i) ^ 0x0b;
  await assert.doesNotReject(api.validateSaveData(raw, 'CCLocalLevels.dat'));
});
test('stream validator accepts abbreviated plist tags', async () => {
  const manager = await makeSave('<plist><d><k>playerUDID</k><s>x</s></d></plist>');
  const levels = await makeSave('<plist><d><k>LLM_01</k><d></d></d></plist>');
  await assert.doesNotReject(api.validateSaveData(manager, 'CCGameManager.dat'));
  await assert.doesNotReject(api.validateSaveData(levels, 'CCLocalLevels.dat'));
});

test('stream validator accepts long leading and trailing whitespace', async () => {
  const manager = await makeSave(' '.repeat(2048) + managerXml + ' '.repeat(2048));
  const levels = await makeSave(' '.repeat(2048) + levelsXml + ' '.repeat(2048));
  await assert.doesNotReject(api.validateSaveData(manager, 'CCGameManager.dat'));
  await assert.doesNotReject(api.validateSaveData(levels, 'CCLocalLevels.dat'));
});


test('stream validator accepts legitimate dictionary keys longer than 128 characters', async () => {
  const longKey = 'custom_save_property_'.repeat(16);
  const xml = '<plist><dict><key>playerUDID</key><string>x</string><key>' +
    longKey + '</key><string>y</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator rejects stray text in plist containers and between dictionary entries', async () => {
  const containerText = await makeSave('<plist><dict>stray<key>playerUDID</key><string>x</string></dict></plist>');
  const betweenEntries = await makeSave('<plist><dict><key>playerUDID</key>stray<string>x</string></dict></plist>');
  await assert.rejects(api.validateSaveData(containerText, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(betweenEntries, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
});

test('stream validator rejects undefined XML entities but accepts predefined entities', async () => {
  const invalid = await makeSave('<plist><dict><key>playerUDID</key><string>&bogus;</string></dict></plist>');
  const invalidNumeric = await makeSave('<plist><dict><key>playerUDID</key><string>&#0;</string></dict></plist>');
  const valid = await makeSave('<plist><dict><key>playerUDID</key><string>user&amp;id</string></dict></plist>');
  await assert.rejects(api.validateSaveData(invalid, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(invalidNumeric, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
  await assert.doesNotReject(api.validateSaveData(valid, 'CCGameManager.dat'));
});


test('stream validator rejects literal XML control characters and accepts supplementary Unicode', async () => {
  const invalidText = await makeSave('<plist><dict><key>playerUDID</key><string>user\u0000id</string></dict></plist>');
  const invalidAttribute = await makeSave('<plist version="1.0\u0001"><dict><key>playerUDID</key><string>x</string></dict></plist>');
  const validUnicode = await makeSave('<plist><dict><key>playerUDID</key><string>user😀id</string></dict></plist>');
  await assert.rejects(api.validateSaveData(invalidText, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(invalidAttribute, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
  await assert.doesNotReject(api.validateSaveData(validUnicode, 'CCGameManager.dat'));
});


test('stream validator rejects forbidden XML characters inside comments and processing instructions', async () => {
  const invalidComment = await makeSave('<plist><!--bad\u0000comment--><dict><key>playerUDID</key><string>x</string></dict></plist>');
  const invalidInstruction = await makeSave('<?custom bad\u0001instruction?><plist><dict><key>playerUDID</key><string>x</string></dict></plist>');
  await assert.rejects(api.validateSaveData(invalidComment, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(invalidInstruction, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
});


test('stream validator rejects forbidden characters in tags and comments ending with a hyphen', async () => {
  const invalidClosingTag = await makeSave('<plist><dict><key>playerUDID</key><string>x</string></dict\u000b></plist>');
  const invalidSelfClosingTag = await makeSave('<plist><dict><key>playerUDID</key><string>x</string><key>flag</key><true/\u000b></dict></plist>');
  const invalidComment = await makeSave('<plist><!--bad---><dict><key>playerUDID</key><string>x</string></dict></plist>');
  await assert.rejects(api.validateSaveData(invalidClosingTag, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(invalidSelfClosingTag, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(invalidComment, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
});

test('legacy JSON import decodes escaped application names, filenames and Base64 slashes', async () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let seed = 1234567;
  let noise = '';
  for (let i = 0; i < 8 * 1024 * 1024; ++i) {
    seed = (seed * 16807) % 2147483647;
    noise += alphabet[seed % alphabet.length];
  }
  const manager = await makeSave('<plist><dict><key>playerUDID</key><string>' +
    noise + '</string></dict></plist>');
  const levels = await makeSave(levelsXml);
  const encode = bytes => {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  };
  const managerBase64 = encode(manager);
  assert.ok(managerBase64.length > 6 * 1024 * 1024,
    'legacy save fixture must exceed six MiB of Base64');
  assert.ok(managerBase64.includes('/'), 'fixture must include a Base64 slash');
  let payload = JSON.stringify({
    app: 'GeometryDashWebport',
    version: 1,
    exportedAt: '2026-01-01T00:00:00.000Z',
    files: {
      'CCGameManager.dat': managerBase64,
      'CCLocalLevels.dat': encode(levels)
    }
  });
  payload = payload
    .replace('"app":"GeometryDashWebport"', '"app":"GeometryDash\\u0057ebport"')
    .replace('"CCGameManager.dat":', '"\\u0043CGameManager.dat":')
    .replace('"2026-01-01T00:00:00.000Z"', '"2026\\/01\\/01"')
    .split(managerBase64).join(managerBase64.split('/').join('\\/'));
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = 1024 * 1024;
    const imported = await api.parseImport(new Blob([payload]));
    assert.deepEqual(imported['CCGameManager.dat'], manager);
    assert.deepEqual(imported['CCLocalLevels.dat'], levels);
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

test('legacy JSON import decodes escapes split across input chunks', async () => {
  const manager = await makeSave(managerXml);
  const levels = await makeSave(levelsXml);
  const encode = bytes => {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  };
  const payload = JSON.stringify({
    app: 'GeometryDashWebport',
    version: 1,
    exportedAt: '2026-01-01T00:00:00.000Z',
    files: {
      'CCGameManager.dat': encode(manager),
      'CCLocalLevels.dat': encode(levels)
    }
  }).replace('"app":"GeometryDashWebport"', '"app":"GeometryDash\\u0057ebport"');
  const escapeOffset = payload.indexOf('\\u0057');
  const prefixSpaces = (16 - (escapeOffset % 17) + 17) % 17;
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = 17;
    const imported = await api.parseImport(new Blob([' '.repeat(prefixSpaces), payload]));
    assert.deepEqual(imported['CCGameManager.dat'], manager);
    assert.deepEqual(imported['CCLocalLevels.dat'], levels);
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

test('exportProgress rejects a second export while the first is still preparing', async () => {
  let finishRead;
  const originalReadRecords = context.readRecords;
  context.readRecords = () => new Promise(resolve => { finishRead = resolve; });
  const firstExport = api.exportProgress();
  await assert.rejects(api.exportProgress(), /already in progress/);
  finishRead({});
  await assert.rejects(firstExport, /save file is missing/);
  context.readRecords = originalReadRecords;
  await assert.rejects(api.exportProgress(), /save file is missing/,
    'the export lock must be released after a failed export');
});

test('exportProgress creates a binary archive that parseImport restores byte-for-byte', async () => {
  const manager = await makeSave(managerXml);
  const levels = await makeSave(levelsXml);
  let exportedBlob = null;
  context.readRecords = async () => ({
    'AppData/CCGameManager.dat': manager.buffer,
    'AppData/CCLocalLevels.dat': levels.buffer
  });
  context.URL = {
    createObjectURL(blob) { exportedBlob = blob; return 'blob:save-test'; },
    revokeObjectURL() {}
  };
  context.document = {
    createElement() { return { click() {}, remove() {} }; },
    body: { appendChild() {} }
  };
  await api.exportProgress();
  assert.ok(exportedBlob instanceof Blob);
  const imported = await api.parseImport(exportedBlob);
  assert.deepEqual(imported['CCGameManager.dat'], manager);
  assert.deepEqual(imported['CCLocalLevels.dat'], levels);
});

test('stream validator rejects excessive plist nesting', async () => {
  const nested = '<plist><dict><key>playerUDID</key><string>x</string><key>deep</key>' +
    '<array>'.repeat(520) + '<string>x</string>' + '</array>'.repeat(520) +
    '</dict></plist>';
  const bytes = await makeSave(nested);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'),
    /Invalid Geometry Dash save file/);
});

test('stream validator rejects truncated plist data and mismatched save types', async () => {
  const manager = await makeSave(managerXml);
  const truncated = await makeSave('<plist><dict>');
  await assert.rejects(api.validateSaveData(truncated, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(manager, 'CCLocalLevels.dat'), /Invalid Geometry Dash save file/);
});
test('stream validator rejects malformed nested XML and marker text outside keys', async () => {
  const malformed = await makeSave('<plist><dict><key>playerUDID</key><string>broken</dict></plist>');
  const markerInValue = await makeSave('<plist><dict><key>other</key><string>playerUDID</string></dict></plist>');
  await assert.rejects(api.validateSaveData(malformed, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(markerInValue, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});
test('stream validator requires root-dictionary key/value pairs and save-specific value types', async () => {
  const missingValue = await makeSave('<plist><dict><key>playerUDID</key></dict></plist>');
  const nestedMarker = await makeSave('<plist><dict><key>outer</key><dict><key>playerUDID</key><string>x</string></dict></dict></plist>');
  const managerWrongType = await makeSave('<plist><dict><key>playerUDID</key><integer>42</integer></dict></plist>');
  const levelsWrongType = await makeSave('<plist><dict><key>LLM_01</key><string>not-a-dictionary</string></dict></plist>');
  const unsupportedValue = await makeSave('<plist><dict><key>playerUDID</key><string>x</string><key>other</key><unknown>value</unknown></dict></plist>');
  const unsupportedArrayItem = await makeSave('<plist><dict><key>playerUDID</key><string>x</string><key>other</key><array><unknown /></array></dict></plist>');
  await assert.rejects(api.validateSaveData(missingValue, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(nestedMarker, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(managerWrongType, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(levelsWrongType, 'CCLocalLevels.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(unsupportedValue, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(unsupportedArrayItem, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('export validation applies the same decompressed-size limit as import', async () => {
  const originalMaxDecompressed = context.MAX_DECOMPRESSED_SAVE_SIZE;
  try {
    context.MAX_DECOMPRESSED_SAVE_SIZE = 64 * 1024;
    const oversizedManager = await makeSave(
      '<plist><dict><key>playerUDID</key><string>' + 'x'.repeat(128 * 1024) +
      '</string></dict></plist>'
    );
    const levels = await makeSave(levelsXml);
    await assert.rejects(api.validateExportSaveData(oversizedManager, levels), /Invalid Geometry Dash save file/);
  } finally {
    context.MAX_DECOMPRESSED_SAVE_SIZE = originalMaxDecompressed;
  }
});

test('stream validator stops when decompressed output exceeds its configured ceiling', async () => {
  const originalMaxDecompressed = context.MAX_DECOMPRESSED_SAVE_SIZE;
  try {
    context.MAX_DECOMPRESSED_SAVE_SIZE = 64 * 1024;
    const oversized = await makeSave(
      '<plist><dict><key>playerUDID</key><string>' + 'x'.repeat(128 * 1024) +
      '</string></dict></plist>'
    );
    await assert.rejects(api.validateSaveData(oversized, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  } finally {
    context.MAX_DECOMPRESSED_SAVE_SIZE = originalMaxDecompressed;
  }
});

test('binary import reads slices and never calls File.text()', async () => {
  const manager = await makeSave(managerXml);
  const levels = await makeSave(levelsXml);
  const header = new ArrayBuffer(16);
  const bytes = new Uint8Array(header);
  bytes.set([71, 68, 87, 80]);
  const view = new DataView(header);
  view.setUint32(4, 2, true);
  view.setUint32(8, manager.byteLength, true);
  view.setUint32(12, levels.byteLength, true);
  const blob = new Blob([header, manager, levels]);
  const file = {
    size: blob.size,
    slice: blob.slice.bind(blob),
    text() { throw new Error('binary import must not call File.text()'); }
  };
  const result = await api.parseImport(file);
  assert.equal(result['CCGameManager.dat'].byteLength, manager.byteLength);
  assert.equal(result['CCLocalLevels.dat'].byteLength, levels.byteLength);
});

test('binary import rejects inconsistent file lengths', async () => {
  const manager = await makeSave(managerXml);
  const levels = await makeSave(levelsXml);
  const header = new ArrayBuffer(16);
  new Uint8Array(header).set([71, 68, 87, 80]);
  const view = new DataView(header);
  view.setUint32(4, 2, true);
  view.setUint32(8, manager.byteLength, true);
  view.setUint32(12, levels.byteLength + 1, true);
  const blob = new Blob([header, manager, levels]);
  await assert.rejects(api.parseImport(blob), /Invalid save files/);
});

test('legacy JSON imports remain supported through chunked reads', async () => {
  const manager = await makeSave(managerXml);
  const levels = await makeSave(levelsXml);
  const toBase64 = bytes => {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  };
  const payload = {
    app: 'GeometryDashWebport',
    version: 1,
    exportedAt: new Date().toISOString(),
    files: {
      'CCGameManager.dat': toBase64(manager),
      'CCLocalLevels.dat': toBase64(levels)
    }
  };
  const blob = new Blob([JSON.stringify(payload)]);
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = 17;
    const file = {
      size: blob.size,
      slice: blob.slice.bind(blob),
      text() { throw new Error('legacy JSON import must not call File.text()'); }
    };
    const result = await api.parseImport(file);
    assert.equal(result['CCGameManager.dat'].byteLength, manager.byteLength);
    assert.equal(result['CCLocalLevels.dat'].byteLength, levels.byteLength);
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

test('backup rotation prefers a distinct live save and avoids duplicate backups', () => {
  const imported = new Uint8Array([1, 2, 3]);
  const live = new Uint8Array([4, 5, 6]);
  const currentBackup = { bytes: new Uint8Array([7]).buffer, ts: 1 };
  const previousBackup = { bytes: new Uint8Array([8]).buffer, ts: 2 };

  assert.deepEqual(
    Array.from(new Uint8Array(api.selectPreviousBackup(live, currentBackup, previousBackup, imported).bytes)),
    [4, 5, 6]
  );
  assert.equal(
    api.selectPreviousBackup(imported, currentBackup, previousBackup, imported),
    currentBackup
  );
  const duplicateCurrent = { bytes: imported.buffer, ts: 3 };
  assert.equal(
    api.selectPreviousBackup(imported, duplicateCurrent, previousBackup, imported),
    previousBackup
  );
  assert.equal(
    api.selectPreviousBackup(null, duplicateCurrent, previousBackup, imported),
    previousBackup
  );
  assert.equal(
    api.selectPreviousBackup(new Uint8Array(0), currentBackup, previousBackup, imported),
    currentBackup
  );
});

// --- Regression tests for JSON parser performance (Finding 1) ---

test('readJsonString handles thousands of escaped slashes in a single chunk', async () => {
  const json = '"' + '\\/'.repeat(5000) + '"';
  const blob = new Blob([json]);
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = json.length + 100;
    const cursor = api.createLegacyImportCursor(blob);
    const result = await cursor.readJsonString(null, 20000);
    assert.equal(result, '/'.repeat(5000));
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

test('readJsonString handles escapes distributed across multiple chunks', async () => {
  const json = '"' + '\\/'.repeat(1000) + '"';
  const chunkSize = 50;
  const blob = new Blob([json]);
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = chunkSize;
    const cursor = api.createLegacyImportCursor(blob);
    const result = await cursor.readJsonString(null, 5000);
    assert.equal(result, '/'.repeat(1000));
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

test('readJsonString handles escapes split exactly at chunk boundaries', async () => {
  const json = '"abc\\/def"';
  const blob = new Blob([json]);
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = 5; // Split at "abc\" then "/" then "def"
    const cursor = api.createLegacyImportCursor(blob);
    const result = await cursor.readJsonString(null, 20);
    assert.equal(result, 'abc/def');
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

test('readJsonString rejects malformed escape sequences', async () => {
  const blob = new Blob(['"\\x"']);
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = 100;
    const cursor = api.createLegacyImportCursor(blob);
    await assert.rejects(cursor.readJsonString(null, 20), /Invalid JSON file/);
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

test('readJsonString rejects unterminated strings', async () => {
  const blob = new Blob(['"unterminated']);
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = 100;
    const cursor = api.createLegacyImportCursor(blob);
    await assert.rejects(cursor.readJsonString(null, 20), /Invalid JSON file/);
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

test('readJsonString rejects control characters in strings', async () => {
  const blob = new Blob(['"has\ttab"']);
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = 100;
    const cursor = api.createLegacyImportCursor(blob);
    await assert.rejects(cursor.readJsonString(null, 20), /Invalid JSON file/);
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

test('readJsonString correctly decodes valid legacy save files with many escapes', async () => {
  const manager = await makeSave(managerXml);
  const levels = await makeSave(levelsXml);
  const encode = bytes => {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  };
  const managerBase64 = encode(manager);
  let payload = JSON.stringify({
    app: 'GeometryDashWebport',
    version: 1,
    exportedAt: '2026-01-01T00:00:00.000Z',
    files: {
      'CCGameManager.dat': managerBase64,
      'CCLocalLevels.dat': encode(levels)
    }
  });
  payload = payload
    .replace('"app":"GeometryDashWebport"', '"app":"GeometryDash\\u0057ebport"')
    .replace('"CCGameManager.dat":', '"\\u0043CGameManager.dat":')
    .replace('"2026-01-01T00:00:00.000Z"', '"2026\\/01\\/01"')
    .split(managerBase64).join(managerBase64.split('/').join('\\/'));
  const originalChunkSize = context.LEGACY_READ_CHUNK_SIZE;
  try {
    context.LEGACY_READ_CHUNK_SIZE = 1024 * 1024;
    const imported = await api.parseImport(new Blob([payload]));
    assert.deepEqual(imported['CCGameManager.dat'], manager);
    assert.deepEqual(imported['CCLocalLevels.dat'], levels);
  } finally {
    context.LEGACY_READ_CHUNK_SIZE = originalChunkSize;
  }
});

// --- Regression tests for XML attribute validation (Finding 2) ---

test('stream validator accepts valid quoted attributes in plist tag', async () => {
  const xml = '<?xml version="1.0"?><plist version="1.0"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator accepts single-quoted attributes', async () => {
  const xml = '<plist version=\'1.0\'><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator rejects missing attribute values', async () => {
  const xml = '<plist version="1.0"><dict version><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects unquoted attribute values', async () => {
  const xml = '<plist version=1.0><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects missing closing quotes', async () => {
  const xml = '<plist version="1.0><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects missing assignment operators', async () => {
  const xml = '<plist version "1.0"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects invalid attribute separators', async () => {
  const xml = '<plist version="1.0"encoding="utf-8"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator accepts > characters inside quoted attribute values', async () => {
  const xml = '<plist version="1.0>"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator rejects literal < characters inside quoted attribute values', async () => {
  const xml = '<plist version="1.0<"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects literal > in attributes outside quotes', async () => {
  const xml = '<plist version="1.0" >><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects literal < in attributes outside quotes', async () => {
  const xml = '<plist version="1.0" <<dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator accepts valid plist documents with multiple attributes', async () => {
  const xml = '<?xml version="1.0"?><plist version="1.0" custom="value"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator rejects malformed plist documents with bad attributes', async () => {
  const malformedCases = [
    '<plist version=1.0><dict><key>playerUDID</key><string>test</string></dict></plist>',        // unquoted value
    '<plist version="1.0" extra><dict><key>playerUDID</key><string>test</string></dict></plist>', // attribute without value
    '<plist version="1.0" = "value"><dict><key>playerUDID</key><string>test</string></dict></plist>', // missing attribute name
    '<plist version="1.0" name =><dict><key>playerUDID</key><string>test</string></dict></plist>', // invalid attribute syntax
  ];
  for (const xml of malformedCases) {
    const bytes = await makeSave(xml);
    await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  }
});

// Whitespace around = in attributes (Graphify finding)
test('stream validator accepts whitespace before = in attributes', async () => {
  const xml = '<plist version = "1.0"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator accepts whitespace after = in attributes', async () => {
  const xml = '<plist version= "1.0"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator accepts whitespace on both sides of = in attributes', async () => {
  const xml = '<plist version = "1.0"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

// Entity decoding in attribute values (Codex finding)
test('stream validator accepts valid entity references in attribute values', async () => {
  const xml = '<plist version="1.0&amp;test"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator accepts numeric character references in attribute values', async () => {
  const xml = '<plist version="&#0000000000000065;"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator accepts hex character references in attribute values', async () => {
  const xml = '<plist version="&#x41;"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator rejects undefined entities in attribute values', async () => {
  const xml = '<plist version="&bogus;"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects invalid code points in attribute values', async () => {
  const xml = '<plist version="&#0;"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

// Key comparison with decoded entities (CodeRabbit finding)
test('stream validator accepts exact playerUDID key', async () => {
  const xml = '<plist version="1.0"><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator accepts exact LLM_01 key', async () => {
  const xml = '<plist version="1.0"><dict><key>LLM_01</key><dict></dict></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCLocalLevels.dat'));
});

test('stream validator accepts entity-encoded playerUDID key', async () => {
  const xml = '<plist version="1.0"><dict><key>playerU&#68;ID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator accepts entity-encoded LLM_01 key', async () => {
  const xml = '<plist version="1.0"><dict><key>LLM&#95;01</key><dict></dict></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCLocalLevels.dat'));
});

test('stream validator rejects key with extra whitespace (not decoded)', async () => {
  const xml = '<plist version="1.0"><dict><key> playerUDID </key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects similar but incorrect key names', async () => {
  const xml = '<plist version="1.0"><dict><key>playerUDIDextra</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects key with only entity-encoded whitespace', async () => {
  const xml = '<plist version="1.0"><dict><key>playerUDID&#32;</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});


test('stream validator rejects dangling attribute names after whitespace', async () => {
  const xml = '<plist broken ><dict><key>playerUDID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('stream validator rejects processing instructions without a target', async () => {
  const xml = '<?xml version="1.0"?><plist version="1.0"><dict><key>playerUDID</key><string>test</string></dict></plist><??>';
  const bytes = await makeSave(xml);
  await assert.rejects(api.validateSaveData(bytes, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});


test('stream validator accepts numeric character references with long leading zeros in keys', async () => {
  const xml = '<plist><dict><key>playerU&#0000000000000068;ID</key><string>test</string></dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});

test('stream validator accepts character-reference whitespace in plist containers', async () => {
  const xml = '<plist><dict>&#32;<key>playerUDID</key><string>test</string>&#32;</dict></plist>';
  const bytes = await makeSave(xml);
  await assert.doesNotReject(api.validateSaveData(bytes, 'CCGameManager.dat'));
});
