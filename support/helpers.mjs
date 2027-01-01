// Everything the tests share. No test ever reaches a provider: fetch is always the stand-in below.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { createVision } from '../src/ai.mjs';
import { createApp } from '../src/app.mjs';
import { createAuth } from '../src/auth.mjs';
import { readAi } from '../src/config.mjs';
import { openDb } from '../src/db.mjs';
import { createFiles } from '../src/files.mjs';
import { PILLARS } from '../src/psa.mjs';
import { createQueue } from '../src/queue.mjs';
import { createRoutes } from '../src/routes.mjs';
import { createEvaluate } from '../src/worker.mjs';
import { SLOW, codexSignIn, jobDirs, systemEnv, tempDir } from './cli-stubs.mjs';
export { LINKS, PRIVATE, SLOW, WINDOWS, alive, npmShim, startOf, systemEnv, tempDir } from './cli-stubs.mjs';

export const KEY = 'test-key/not real+0123456789';

/** A JPEG header of the given size with padding: enough for every check that reads bytes. */
export function jpeg(width = 900, height = 1260, bytes = 8000) {
  const b = Buffer.alloc(bytes, 7);
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255]).copy(b);
  return b;
}
export const dataUrl = (buf, mime = 'image/jpeg') => `data:${mime};base64,${buf.toString('base64')}`;
/** Every call is a different picture, so that every photo has its own hash. */
let shots = 0;
export const shot = () => dataUrl(jpeg(900 + (shots++ % 500)));

/** Guides that give the front (or back) a left border of `left` percent and a top border of `top` percent. */
export const face = (left = 50, top = 50, rotation_deg = 0) => ({
  rotation_deg, outer: { left: 0, right: 1, top: 0, bottom: 1 },
  inner: { left: left / 1000, right: 1 - (100 - left) / 1000, top: top / 1000, bottom: 1 - (100 - top) / 1000 },
});

/** An answer in the right shape: { corners: [6, 8] } sets one pillar's range. */
export function visionAnswer(ranges = {}, more = {}) {
  const pillars = Object.fromEntries(PILLARS.map((k) => { const [approx_min, approx_max] = ranges[k] ?? [9, 10]; return [k, { approx_min, approx_max, summary: `${k} look fine.`, findings: [] }]; }));
  return { photo_quality: { blur_detected: false, glare_detected: false, notes: '' }, pillars, summary: 'A clean card.', cannot_verify: ['Surface texture under magnification'], ...more };
}
const words = (a) => (typeof a === 'string' ? a : JSON.stringify(a));
export const geminiReply = (a = visionAnswer(), more = {}) => Response.json({ candidates: [{ content: { parts: [{ text: 'thinking {', thought: true }, { text: words(a) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500, thoughtsTokenCount: 100, totalTokenCount: 1600 }, ...more });
export const chatReply = (a = visionAnswer(), more = {}) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: words(a) } }], usage: { prompt_tokens: 1000, completion_tokens: 600, total_tokens: 1600 }, ...more });
export const anthropicReply = (a = visionAnswer(), more = {}) => Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: words(a) }], usage: { input_tokens: 1000, output_tokens: 600 }, ...more });
export const errorReply = (status, message, more = {}) => Response.json({ error: { message, ...more } }, { status });
/** A request that never gets an answer and ends only when it is told to stop, like the real one. */
export const hang = (url, { signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); });

/** fetch without a network. Each answer is a function; the last one repeats. */
export function fakeFetch(...answers) {
  const fake = async (url, init) => {
    const call = { url, init, headers: init.headers, body: JSON.parse(init.body) };
    fake.calls.push(call);
    return (answers.length > 1 ? answers.shift() : answers[0])(url, init, call);
  };
  fake.calls = [];
  fake.answer = (...next) => { answers = next; };
  return fake;
}

/** Programs that are not there, so that no test ever finds a real one. */
export const NO_CLIS = Object.fromEntries(['AGY', 'CLAUDE', 'CODEX'].map((p) => [`${p}_BIN`, `/nowhere/${p.toLowerCase()}`]));
/** The whole app on a loopback port, with a small client that behaves like a browser, cookies included. */
export async function serve(t, { password, trustProxy, moreHosts = [], env = { GEMINI_API_KEY: KEY }, fetchImpl = fakeFetch(() => geminiReply()), monthlyBudgetUsd = 100, evaluate, log = () => {}, dataDir = tempDir(t), childEnv, now } = {}) {
  const files = createFiles(dataDir), db = openDb(path.join(dataDir, 'slab.db')), hosts = new Set(moreHosts);
  const ai = readAi({ ...NO_CLIS, ...env }), home = tempDir(t); codexSignIn(home);
  const routes = createRoutes({ ai, db, dataDir, env: { ...systemEnv(), HOME: home, CODEX_HOME: home, ...childEnv }, log, now }), vision = createVision({ routes, db, secrets: ai.secrets, monthlyBudgetUsd, fetchImpl });
  const queue = createQueue({ db, evaluate: evaluate ?? createEvaluate({ db, files, routes, vision }), log });
  const app = createApp({ db, files, queue, routes, vision, auth: createAuth({ password }), hosts, trustProxy, log });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const { port } = app.address(), origin = `http://127.0.0.1:${port}`; hosts.add(`127.0.0.1:${port}`);
  queue.open();
  t.after(async () => { app.closeAllConnections(); app.close(); await queue.close(); await until(() => !jobDirs(dataDir).some((d) => d.startsWith(`run-${process.pid}-`))); db.close(); });

  const jar = { cookie: '' };
  const send = async (url, o = {}) => {
    const res = await fetch(origin + url, { ...o, headers: { Origin: origin, ...(jar.cookie ? { Cookie: jar.cookie } : {}), ...o.headers } });
    const set = res.headers.get('set-cookie'); if (set) jar.cookie = set.split(';')[0];
    return res;
  };
  const call = async (method, url, body, headers = {}) => {
    const res = await send(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* a file */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  return {
    app, db, files, queue, routes, home, fetchImpl, dataDir, port, origin, jar, send, call,
    card: async (id) => (await call('GET', `/api/cards/${id}`)).body,
    addCard: async (b = {}) => (await call('POST', '/api/cards', { title: 'Test card', ...b })).body,
    addPhoto: (id, slot, b = {}) => call('POST', `/api/cards/${id}/photos`, { slot, image: shot(), ...b }),
    evaluate: (id, body) => call('POST', `/api/cards/${id}/evaluate`, body),
    onDisk: () => readdirSync(path.join(dataDir, 'photos')),
    settle: () => until(() => db.get("SELECT count(*) n FROM jobs WHERE status IN ('queued','running')").n === 0),
    /** A card with a front and a back, ready to be evaluated. */
    async readyCard(b) { const c = await this.addCard(b); await this.addPhoto(c.id, 'front'); return (await this.addPhoto(c.id, 'back')).body; },
  };
}
export async function until(fn, ms = 10_000 * SLOW) { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('waited too long'); }
