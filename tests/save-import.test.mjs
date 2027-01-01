import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const helpersStart = html.indexOf('  function asBytes(value) {');
const helpersEnd = html.indexOf('  var MAX_IMPORT_SIZE =', helpersStart);
const importEnd = html.indexOf('  async function pauseSaves()', helpersEnd);
assert.ok(helpersStart >= 0 && helpersEnd > helpersStart && importEnd > helpersEnd);

const context = vm.createContext({
  Uint8Array, ArrayBuffer, DataView, Blob, TextEncoder, TextDecoder,
  ReadableStream, TransformStream, DecompressionStream, CompressionStream,
  Response, atob, btoa, Date, Object, Number, Math, Error, String, RegExp,
  setTimeout, clearTimeout, console
});
vm.runInContext(
  html.slice(helpersStart, importEnd) +
  '\nthis.saveImportApi = { asBytes, createLegacyBase64Consumer, validateSaveData, validateExportSaveData, parseImport, parseBinaryImport, selectPreviousBackup };',
  context
);
const api = context.saveImportApi;

async function makeSave(xml) {
  const stream = new CompressionStream('gzip');
  const writer = stream.writable.getWriter();
  await writer.write(new TextEncoder().encode(xml));
  await writer.close();
  const compressed = new Uint8Array(await new Response(stream.readable).arrayBuffer());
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
  await api.validateSaveData(manager, 'CCGameManager.dat');
  await api.validateSaveData(levels, 'CCLocalLevels.dat');
});
test('stream validator accepts a real CCLocalLevels save fixture', async () => {
  const encoded = 'H4sIAAAAAAAAC5WUXW-CMBSGr_VXLN5vUIqIScV0TicCxs051BtilCCCXxRR__38hBK7peOmJ32fkrfvaQ6qH5bhU-JGxF-vaiXwIpbqWhFtQp_E-W2tWEAzfxqf1gIK3KNmmpYjAiSc6_PeXbyqjk9wFKVqAcXRzn0SMiBwREpND9_ERtPI1ALyV7HruZEmI-FeUrBMoySO_JWntWWi49vXgNDa7SHW8aEljgZrR7e9704wx5X9q2SqPTIgQdeZddrvjao1T94aWLfnojkd9bG8NcBwYhPvOFqq6tdzX7FafVIdk-4w6Sbu-FOdWvF2EdiiYi2MuB0Y5Q0cLxRv1YOm89HsEbwjI9w8uajVkHAzR3kvM7z3wsnRjVg0gDRORXrTJcBKTWKmBhQWC9gJi0y2zIYrf5vUcyYjdxJqp99fVpqSHiioMDD4gAEGlbtr9tiuMn25tAliPv8rCbhJiZuE3KTMTZa5SYWbrHCTKjdZ5U_-H03i6RISsnmVllSVTriskb-8-_shJFymplb8ARQM5MJUBQAA';
  const raw = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) raw[i] = encoded.charCodeAt(i) ^ 0x0b;
  await api.validateSaveData(raw, 'CCLocalLevels.dat');
});
test('stream validator accepts abbreviated plist tags', async () => {
  const manager = await makeSave('<plist><d><k>playerUDID</k><s>x</s></d></plist>');
  const levels = await makeSave('<plist><d><k>LLM_01</k><d></d></d></plist>');
  await api.validateSaveData(manager, 'CCGameManager.dat');
  await api.validateSaveData(levels, 'CCLocalLevels.dat');
});

test('stream validator accepts long leading and trailing whitespace', async () => {
  const manager = await makeSave(' '.repeat(2048) + managerXml + ' '.repeat(2048));
  const levels = await makeSave(' '.repeat(2048) + levelsXml + ' '.repeat(2048));
  await api.validateSaveData(manager, 'CCGameManager.dat');
  await api.validateSaveData(levels, 'CCLocalLevels.dat');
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
  const unsupportedValue = await makeSave('<plist><dict><key>playerUDID</key><unknown>value</unknown></dict></plist>');
  const unsupportedArrayItem = await makeSave('<plist><dict><key>playerUDID</key><string>x</string><key>other</key><array><unknown /></array></dict></plist>');
  await assert.rejects(api.validateSaveData(missingValue, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(nestedMarker, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(managerWrongType, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(levelsWrongType, 'CCLocalLevels.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(unsupportedValue, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
  await assert.rejects(api.validateSaveData(unsupportedArrayItem, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
});

test('export validation applies the same decompressed-size limit as import', async () => {
  context.MAX_DECOMPRESSED_SAVE_SIZE = 64 * 1024;
  const oversizedManager = await makeSave(
    '<plist><dict><key>playerUDID</key><string>' + 'x'.repeat(128 * 1024) +
    '</string></dict></plist>'
  );
  const levels = await makeSave(levelsXml);
  await assert.rejects(api.validateExportSaveData(oversizedManager, levels), /Invalid Geometry Dash save file/);
});

test('stream validator stops when decompressed output exceeds its configured ceiling', async () => {
  context.MAX_DECOMPRESSED_SAVE_SIZE = 64 * 1024;
  const oversized = await makeSave(
    '<plist><dict><key>playerUDID</key><string>' + 'x'.repeat(128 * 1024) +
    '</string></dict></plist>'
  );
  await assert.rejects(api.validateSaveData(oversized, 'CCGameManager.dat'), /Invalid Geometry Dash save file/);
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
  context.LEGACY_READ_CHUNK_SIZE = 17;
  const file = {
    size: blob.size,
    slice: blob.slice.bind(blob),
    text() { throw new Error('legacy JSON import must not call File.text()'); }
  };
  const result = await api.parseImport(file);
  assert.equal(result['CCGameManager.dat'].byteLength, manager.byteLength);
  assert.equal(result['CCLocalLevels.dat'].byteLength, levels.byteLength);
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
