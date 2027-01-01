// Everything on disk: the card photos, all of them under one data folder.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { AppError } from './errors.mjs';
import { inside } from './paths.mjs';

export const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_BYTES = 12 * 1024 * 1024, MIN_SIDE = 200, MAX_SIDE = 8000, MAX_MARKERS = 4096;

/** { mime, width, height } from the bytes themselves, or null when it is not a readable JPEG, PNG or WebP. */
export function sniff(b) {
  if (b.length < 32) return null;
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a && b.toString('latin1', 12, 16) === 'IHDR') return { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8 ') return { mime: 'image/webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') { const n = b.readUInt32LE(21); return { mime: 'image/webp', width: (n & 0x3fff) + 1, height: ((n >>> 14) & 0x3fff) + 1 }; }
    if (kind === 'VP8X') return { mime: 'image/webp', width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    return null;
  }
  return b[0] === 0xff && b[1] === 0xd8 ? sniffJpeg(b) : null;
}
/** Walks the segments up to the frame header. A broken file runs out of markers or bytes; it can never loop. */
function sniffJpeg(b) {
  for (let i = 2, n = 0; n < MAX_MARKERS && i + 4 <= b.length; n++) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; } // fill byte
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // markers without a length
    if (m === 0xd8 || m === 0xd9 || m === 0xda) return null; // the picture data started, or ended, without a frame header
    const length = b.readUInt16BE(i + 2);
    if (length < 2) return null;
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return i + 9 <= b.length ? { mime: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) } : null;
    i += 2 + length;
  }
  return null;
}

/** A photo from the browser, as a data: address, checked by its bytes and not by what it says it is. */
export function decodeUpload(value) {
  const unreadable = () => new AppError(400, 'That photo could not be read. Use a JPEG, PNG or WebP picture.');
  const head = typeof value === 'string' ? /^data:image\/(?:jpeg|png|webp);base64,/.exec(value) : null;
  if (!head) throw unreadable();
  const data = value.slice(head[0].length).replace(/={1,2}$/, '');
  if (!data || /[^A-Za-z0-9+/]/.test(data)) throw unreadable(); // Buffer.from would skip such characters without a word
  const buf = Buffer.from(data, 'base64');
  if (buf.length > MAX_BYTES) throw new AppError(413, 'That photo is too large. Keep it under 12 MB.');
  const info = sniff(buf);
  if (!info) throw new AppError(400, 'That photo is not a JPEG, PNG or WebP picture.');
  if (Math.min(info.width, info.height) < MIN_SIDE || Math.max(info.width, info.height) > MAX_SIDE) throw new AppError(400, `That photo must be between ${MIN_SIDE} and ${MAX_SIDE} pixels on each side.`);
  return { buf, ...info, sha256: createHash('sha256').update(buf).digest('hex') };
}

export function createFiles(dataDir) {
  const root = path.resolve(dataDir);
  for (const d of ['', 'photos']) mkdirSync(path.join(root, d), { recursive: true, mode: 0o700 });
  /** The database holds paths relative to the data folder; nothing outside it can be opened or removed. */
  const abs = (rel) => { if (!inside(root, rel)) throw new Error('path outside the data folder'); return path.resolve(root, rel); };
  return {
    root, abs,
    read: (rel) => readFileSync(abs(rel)),
    remove(...rels) { for (const rel of rels) rmSync(abs(rel), { force: true }); },
    /** Written next to its place and moved there, so a half-written photo is never seen. Returns the path to store. */
    savePhoto(id, up) {
      const rel = `photos/${id}.${EXT[up.mime]}`, to = abs(rel), tmp = `${to}.${randomUUID()}.tmp`;
      try { writeFileSync(tmp, up.buf, { mode: 0o600 }); renameSync(tmp, to); } catch (e) { rmSync(tmp, { force: true }); throw e; }
      return rel;
    },
  };
}
