import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createFiles, decodeUpload, sniff } from '../src/files.mjs';
import { PRIVATE, SLOW, WINDOWS, dataUrl, jpeg, tempDir } from '../support/helpers.mjs';

function png(w, h) { const b = Buffer.alloc(64); b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; }
function webp(kind, w, h) {
  const b = Buffer.alloc(64); b.write('RIFF', 0, 'latin1'); b.write(`WEBP${kind}`, 8, 'latin1');
  if (kind === 'VP8 ') { b.writeUInt16LE(w, 26); b.writeUInt16LE(h, 28); } else if (kind === 'VP8L') { b[20] = 0x2f; b.writeUInt32LE(((w - 1) | ((h - 1) << 14)) >>> 0, 21); } else { b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3); }
  return b;
}
test('JPEG, PNG and all three kinds of WebP are known by their bytes', () => {
  assert.deepEqual(sniff(jpeg(640, 480)), { mime: 'image/jpeg', width: 640, height: 480 }); assert.deepEqual(sniff(png(300, 400)), { mime: 'image/png', width: 300, height: 400 });
  for (const kind of ['VP8 ', 'VP8L', 'VP8X']) assert.deepEqual(sniff(webp(kind, 1000, 700)), { mime: 'image/webp', width: 1000, height: 700 }, kind);
  for (const b of [Buffer.alloc(0), Buffer.alloc(31, 0xff), Buffer.alloc(64), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"/>'), webp('ABCD', 1, 1), Buffer.from(`GIF89a${'x'.repeat(60)}`)]) assert.equal(sniff(b), null);
});
test('a broken JPEG is turned away quickly and never read past its end', () => {
  const head = [0xff, 0xd8], fill = (bytes, size = 64) => Buffer.concat([Buffer.from([...head, ...bytes]), Buffer.alloc(size)]);
  for (const [name, b] of Object.entries({
    'segment length 0': fill([0xff, 0xe0, 0, 0]), 'segment length 1': fill([0xff, 0xe0, 0, 1]), 'length past the end': fill([0xff, 0xe0, 0xff, 0xff]), 'data before the header': fill([0xff, 0xda, 0, 8]), 'ends at once': fill([0xff, 0xd9]),
    'only fill bytes': Buffer.concat([Buffer.from(head), Buffer.alloc(11 * 1024 * 1024, 0xff)]), 'endless empty segments': Buffer.concat([Buffer.from(head), Buffer.from('ffe00002'.repeat(500_000), 'hex')]), 'endless restarts': Buffer.concat([Buffer.from(head), Buffer.from('ffd0'.repeat(500_000), 'hex')]),
    'cut in the header': Buffer.concat([Buffer.from(head), Buffer.from('ffe0001a', 'hex'), Buffer.alloc(24), Buffer.from('ffc000110804', 'hex')]),
  })) { const from = performance.now(); assert.equal(sniff(b), null, name); assert.ok(performance.now() - from < 100 * SLOW, name); }
  for (let n = 0; n < 60; n++) assert.doesNotThrow(() => sniff(jpeg().subarray(0, n)));
});
test('uploads: only real pictures, of a sensible size, with their hash', () => {
  const buf = jpeg(900, 1200), up = decodeUpload(dataUrl(buf)); assert.deepEqual([up.mime, up.width, up.height, up.buf.equals(buf), up.sha256], ['image/jpeg', 900, 1200, true, createHash('sha256').update(buf).digest('hex')]);
  assert.equal(decodeUpload(dataUrl(png(300, 300), 'image/jpeg')).mime, 'image/png'); // the bytes decide, not the name they came with
  for (const v of [undefined, null, 5, '', 'x', 'data:image/jpeg;base64,', 'data:image/gif;base64,AAAA', 'data:image/svg+xml;base64,AAAA', `${dataUrl(buf)}!`, `${dataUrl(buf)}\n`, dataUrl(buf).replace('base64,', 'base64,%'), dataUrl(Buffer.alloc(100)), ` ${dataUrl(buf)}`]) assert.throws(() => decodeUpload(v), { status: 400 }, String(v).slice(0, 40));
  for (const [w, h] of [[199, 900], [900, 199], [8001, 900], [900, 8001], [0, 0]]) assert.throws(() => decodeUpload(dataUrl(jpeg(w, h))), { status: 400, message: /between 200 and 8000/ }); for (const [w, h] of [[200, 8000], [8000, 200]]) assert.ok(decodeUpload(dataUrl(jpeg(w, h))));
  assert.ok(decodeUpload(dataUrl(jpeg(900, 900, 12 * 1024 * 1024)))); assert.throws(() => decodeUpload(dataUrl(jpeg(900, 900, 12 * 1024 * 1024 + 1))), { status: 413 });
});
test('files stay private and inside the data folder', (t) => {
  const dir = tempDir(t), files = createFiles(path.join(dir, 'data')), rel = files.savePhoto('abc', decodeUpload(dataUrl(jpeg()))); assert.equal(rel, 'photos/abc.jpg'); assert.equal(files.read(rel).length, 8000);
  assert.equal(statSync(files.abs(rel)).mode & 0o777, PRIVATE); if (!WINDOWS) assert.equal(statSync(path.join(files.root, 'photos')).mode & 0o777, 0o700); assert.deepEqual(readdirSync(path.join(files.root, 'photos')), ['abc.jpg']); // nothing half-written left over
  writeFileSync(path.join(dir, 'secret'), 'x'); writeFileSync(path.join(dir, 'data-other'), 'x'); for (const bad of ['../secret', '../data-other', '/etc/passwd', process.execPath, 'photos/../../secret', 'photos\\..\\..\\secret', '', '.', 'photos/..']) for (const fn of ['read', 'remove', 'abs']) assert.throws(() => files[fn](bad), /outside/, `${fn} ${bad}`);
  assert.throws(() => files.savePhoto('../../x', decodeUpload(dataUrl(jpeg()))), /outside/); assert.ok(existsSync(path.join(dir, 'secret'))); files.remove(rel); files.remove(rel); assert.ok(!existsSync(files.abs(rel)));
});
