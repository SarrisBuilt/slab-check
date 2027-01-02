// The web side: who may call, what they may ask for, and what they get to see.
import http from 'node:http';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { providerLabel } from './config.mjs';
import { AppError, publicMessage } from './errors.mjs';
import { decodeUpload } from './files.mjs';
import { BASELINE_SLOTS, MAX_PHOTOS, SLOTS, assessCentering, assessCoverage, readCentering } from './psa.mjs';

const asset = (rel, type) => [new URL(`../${rel}`, import.meta.url), type];
const JS = 'text/javascript; charset=utf-8';
const STATIC = {
  '/': asset('public/index.html', 'text/html; charset=utf-8'), '/app.js': asset('public/app.js', JS), '/centering.js': asset('public/centering.js', JS), '/perspective.js': asset('public/perspective.js', JS), '/saves.js': asset('public/saves.js', JS), '/status.js': asset('public/status.js', JS),
  '/psa.mjs': asset('src/psa.mjs', JS), // the ruler uses the server's own rules, so the two cannot drift apart
  '/styles.css': asset('public/styles.css', 'text/css; charset=utf-8'), '/icon.svg': asset('public/icon.svg', 'image/svg+xml'),
  '/manifest.webmanifest': asset('public/manifest.webmanifest', 'application/manifest+json'),
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
};
/** Largest request body, by what it carries. */
const LIMIT = { small: 4096, card: 256 * 1024, photo: 18 * 1024 * 1024 }; // a photo at its limit, as base64, fits

/** Only a proxy on this same machine is believed, and only when TRUST_PROXY says there is one. */
const viaProxy = (req, trustProxy) => trustProxy === true && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
export const isHttps = (req, trustProxy) => viaProxy(req, trustProxy) && req.headers['x-forwarded-proto'] === 'https';
/** Who is asking, for counting wrong passwords. The last address in the list is the one our own proxy added. */
export function clientIp(req, trustProxy) {
  const last = viaProxy(req, trustProxy) ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim() : '';
  return isIP(last) ? last : req.socket?.remoteAddress ?? '';
}
/** null when the request may go on, else why not. */
export function refuse(req, hosts, trustProxy = false) {
  const { host, origin } = req.headers, site = req.headers['sec-fetch-site'];
  if (!hosts.has(host)) return 'This address is not served here. If it is yours, add it to ALLOWED_HOSTS in .env and restart.';
  if (req.method === 'GET' || req.method === 'HEAD') return null;
  const other = 'Requests from other sites are not allowed.';
  if (site !== undefined && site !== 'same-origin') return other;
  if (origin === undefined) return site === 'same-origin' ? null : other; // a browser always sends at least one of the two
  if (origin === `${isHttps(req, trustProxy) ? 'https' : 'http'}://${host}`) return null;
  return origin === `https://${host}` ? 'This page came over HTTPS through a proxy that is not trusted yet. See TRUST_PROXY in the README.' : other;
}

async function readBody(req, max) {
  const tooLarge = () => new AppError(413, 'That is too large to send.');
  if (Number(req.headers['content-length']) > max) throw tooLarge();
  const parts = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw tooLarge(); parts.push(c); }
  return Buffer.concat(parts).toString('utf8');
}
async function readJson(req, max, { optional = false } = {}) {
  const isJson = /^application\/json\b/i.test(req.headers['content-type'] ?? ''), notJson = () => new AppError(415, 'Send JSON.');
  if (!isJson && !optional) throw notJson();
  const sent = await readBody(req, max);
  if (!isJson && sent) throw notJson();
  let body; try { body = JSON.parse(sent || '{}'); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'That request could not be read.');
  return body;
}

// ---- reading a card's fields ----
function text(v, what, max, { required = false } = {}) {
  if (v !== undefined && v !== null && typeof v !== 'string') throw new AppError(400, `${what} must be text.`);
  const s = (v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (!s && required) throw new AppError(400, `${what} is missing.`);
  if (s.length > max) throw new AppError(400, `${what} can have at most ${max} characters.`);
  return s;
}
/** PSA gives whole grades from 1 to 10 and half grades from 1.5 to 8.5. */
function actualGrade(v) {
  if (v === null) return null;
  if (typeof v !== 'number' || v < 1 || v > 10 || !Number.isInteger(v * 2) || v === 9.5) throw new AppError(400, 'The actual PSA grade must be from 1 to 10.');
  return v;
}
function centeringJson(v) {
  let c; try { c = readCentering(v); } catch (e) { throw e instanceof RangeError ? new AppError(400, e.message) : e; }
  for (const slot of BASELINE_SLOTS) if (c[slot] && !c[slot].photo_id) throw new AppError(400, `The ${slot} centering guides need the photo_id of the photo they were set on.`);
  return JSON.stringify(c);
}
const FIELDS = {
  title: (v) => text(v, 'The card name', 120, { required: true }),
  category: (v) => text(v, 'The category', 60),
  set_name: (v) => text(v, 'The set', 120),
  card_year: (v) => text(v, 'The year', 20),
  is_foil: (v) => { if (typeof v !== 'boolean') throw new AppError(400, 'Foil must be yes or no.'); return v ? 1 : 0; },
  notes: (v) => text(v, 'The notes', 4000),
};
const LATER_FIELDS = {
  centering: centeringJson,
  actual_psa_grade: actualGrade,
  actual_psa_notes: (v) => text(v, 'The grading note', 1000),
};
const COLUMN = { centering: 'centering_json' };
const readFields = (body, fields) => Object.fromEntries(Object.entries(fields).filter(([k]) => Object.hasOwn(body, k)).map(([k, read]) => [COLUMN[k] ?? k, read(body[k])]));

/** hosts: every Host header that is answered. */
export function createApp({ db, files, queue, routes, vision, auth, hosts, trustProxy = false, log = console.error }) {
  const need = (row) => { if (!row) throw new AppError(404, 'That is not here any more.'); return row; };
  // Cards on their way out. Nothing may change on them while their work is being stopped.
  const deleting = new Set();
  const card = (id) => need(db.card(id));
  const changeable = (id) => { const c = card(id); if (deleting.has(id)) throw new AppError(409, 'That card is being deleted.', 'deleting'); return c; };
  /** A run reads the photo files, so they stay as they are until it is done. */
  const photosFree = (id) => { if (db.openJobs(id).length) throw new AppError(409, 'Wait until the current evaluation finishes before changing photos.', 'busy'); };
  const update = (id, set) => db.update('cards', id, { ...set, updated_at: Date.now() });

  // ---- what the browser sees: never a file path ----
  const photoUrl = (p) => `/media/photos/${p.id}`;
  /** What the AI is told about the card itself. The notes and the real grade are private and stay here. */
  const sentCard = (c) => ({ title: c.title, category: c.category, set_name: c.set_name, card_year: c.card_year, is_foil: !!c.is_foil });
  /** Whether anything this run was told or shown is different now. */
  function isOutdated(c, photos, snapshot) {
    const pictures = (list) => JSON.stringify(list.map((p) => [p.id, p.slot, p.label, p.sha256]).sort());
    return pictures(photos) !== pictures(snapshot.photos) || c.centering_json !== JSON.stringify(snapshot.centering) || JSON.stringify(sentCard(c)) !== JSON.stringify(snapshot.card);
  }
  function showEvaluation(c, photos, e) {
    const snapshot = JSON.parse(e.snapshot_json);
    return {
      id: e.id, status: e.status, provider: e.provider, provider_label: providerLabel(e.provider), model: routes.shownPast(e.model), effort: snapshot.ai?.effort ?? null, error: e.error, created_at: e.created_at, started_at: e.started_at, finished_at: e.finished_at,
      is_outdated: isOutdated(c, photos, snapshot), photos: snapshot.photos.map(({ id, slot, label }) => ({ id, slot, label })), result: e.result_json && JSON.parse(e.result_json),
    };
  }
  function showCard(c) {
    const photos = db.photos(c.id), centering = JSON.parse(c.centering_json);
    return {
      id: c.id, title: c.title, category: c.category, set_name: c.set_name, card_year: c.card_year, is_foil: !!c.is_foil, notes: c.notes,
      actual_psa_grade: c.actual_psa_grade, actual_psa_notes: c.actual_psa_notes, created_at: c.created_at, updated_at: c.updated_at,
      centering, centering_result: assessCentering(centering), coverage: assessCoverage(photos, !!c.is_foil),
      photos: photos.map((p) => ({ id: p.id, slot: p.slot, label: p.label, width: p.width, height: p.height, url: photoUrl(p) })),
      evaluations: db.evaluations(c.id).map((e) => showEvaluation(c, photos, e)),
    };
  }
  /** The short form for the list. */
  function showListed(c) {
    const { notes, centering, centering_result, coverage, photos, evaluations, actual_psa_notes, ...rest } = showCard(c), done = evaluations.find((e) => e.status === 'done');
    return {
      ...rest, photo_count: photos.length, coverage_tier: coverage.tier, centering_ceiling: centering_result.centering_ceiling,
      thumb: photos.find((p) => p.slot === 'front')?.url ?? null, busy: evaluations.some((e) => ['queued', 'running'].includes(e.status)),
      latest: done ? { approx_min: done.result.approx_min, approx_max: done.result.approx_max, is_outdated: done.is_outdated } : null,
    };
  }
  /** Guides count only for the photo they were set on, which may have been replaced from another window since. */
  function checkMeasuredPhotos(id, centering) {
    const current = db.photos(id);
    for (const slot of BASELINE_SLOTS) {
      if (centering[slot] && centering[slot].photo_id !== current.find((p) => p.slot === slot)?.id) throw new AppError(409, 'That photo changed before your centering guides were saved. Measure the current photo instead.', 'photo_changed');
    }
  }
  /** Guides belong to the photo they were set on: when that photo goes, so do they. */
  function withoutFace(c, slot) {
    const centering = JSON.parse(c.centering_json);
    if (!centering[slot]) return {};
    delete centering[slot];
    return { centering_json: JSON.stringify(centering.front || centering.back ? centering : { mode: 'unmeasured' }) };
  }

  // A fourth entry, true, marks what works without signing in.
  const paths = [
    ['GET', '/healthz', () => ({ status: 200, body: { ok: true } }), true],
    ['GET', '/api/auth/status', (req) => ({ status: 200, body: { auth_required: auth.required, authenticated: auth.signedIn(req) } }), true],
    ['POST', '/api/auth/login', async (req) => {
      const { password } = await readJson(req, LIMIT.small);
      return { status: 200, body: { ok: true }, cookie: auth.required ? auth.login(password, clientIp(req, trustProxy), isHttps(req, trustProxy)) : undefined };
    }, true],
    ['POST', '/api/auth/logout', async (req) => {
      await readBody(req, LIMIT.small);
      return { status: 200, body: { ok: true }, cookie: auth.required ? auth.logout(req, isHttps(req, trustProxy)) : undefined };
    }, true],

    // SHORTCUT: reads every card with all its runs; one joined query if collections of thousands feel slow.
    ['GET', '/api/state', () => ({ status: 200, body: {
      active_jobs: db.get("SELECT count(*) n FROM jobs WHERE status IN ('queued','running')").n, ai: routes.status(), budget: vision.budget(),
      cards: db.all('SELECT * FROM cards ORDER BY created_at DESC, rowid DESC').map(showListed),
    } })],

    // Which programs can be used is looked up at most every 15 seconds, or when somebody asks for it. No question is ever sent for that.
    ['GET', '/api/ai/settings', async () => ({ status: 200, body: await routes.settings() })],
    ['POST', '/api/ai/connections/refresh', async (req) => { await readBody(req, LIMIT.small); return { status: 200, body: await routes.settings(true) }; }],
    ['POST', '/api/ai/settings', async (req) => { await routes.update(await readJson(req, LIMIT.small)); return { status: 200, body: await routes.settings() }; }],

    ['POST', '/api/cards', async (req) => {
      const fields = readFields({ title: '', ...await readJson(req, LIMIT.card) }, FIELDS), id = randomUUID(), at = Date.now();
      db.insert('cards', { id, ...fields, created_at: at, updated_at: at });
      return { status: 201, body: showCard(card(id)) };
    }],
    ['GET', '/api/cards/:id', (req, id) => ({ status: 200, body: showCard(card(id)) })],
    ['PATCH', '/api/cards/:id', async (req, id) => {
      const fields = readFields(await readJson(req, LIMIT.card), { ...FIELDS, ...LATER_FIELDS });
      changeable(id);
      if (Object.keys(fields).length) db.tx(() => { if (fields.centering_json) checkMeasuredPhotos(id, JSON.parse(fields.centering_json)); update(id, fields); });
      return { status: 200, body: showCard(card(id)) };
    }],
    ['DELETE', '/api/cards/:id', async (req, id) => {
      await readBody(req, LIMIT.small); changeable(id);
      deleting.add(id);
      try {
        await queue.cancel(id);
        const trash = db.photos(id).map((p) => p.file_path);
        db.run('DELETE FROM cards WHERE id = ?', id); files.remove(...trash);
      } finally { deleting.delete(id); }
      return { status: 200, body: { ok: true } };
    }],

    ['POST', '/api/cards/:id/photos', async (req, id) => {
      changeable(id); photosFree(id); // early, before a large upload
      const body = await readJson(req, LIMIT.photo);
      if (!SLOTS.includes(body.slot)) throw new AppError(400, 'Pick what this photo shows first.');
      const label = text(body.label, 'The photo label', 60), up = decodeUpload(body.image);
      // Again now that the upload is in. From here to the end nothing else can run in between.
      const c = changeable(id), photos = db.photos(id); photosFree(id);
      const old = BASELINE_SLOTS.includes(body.slot) ? photos.find((p) => p.slot === body.slot) : undefined;
      if (!old && photos.length >= MAX_PHOTOS) throw new AppError(409, `A card can have ${MAX_PHOTOS} photos. Remove one first.`, 'photo_limit');
      const photoId = randomUUID(), file_path = files.savePhoto(photoId, up);
      try {
        db.tx(() => {
          if (old) db.run('DELETE FROM card_photos WHERE id = ?', old.id);
          db.insert('card_photos', { id: photoId, card_id: id, slot: body.slot, label, file_path, mime: up.mime, width: up.width, height: up.height, sha256: up.sha256, created_at: Date.now() });
          update(id, old ? withoutFace(c, body.slot) : {});
        });
      } catch (e) { files.remove(file_path); throw e; }
      if (old) files.remove(old.file_path);
      return { status: 201, body: showCard(card(id)) };
    }],
    ['DELETE', '/api/cards/:id/photos/:photoId', async (req, id, photoId) => {
      await readBody(req, LIMIT.small);
      const c = changeable(id), photo = need(db.get('SELECT * FROM card_photos WHERE id = ? AND card_id = ?', photoId, id)); photosFree(id);
      db.tx(() => { db.run('DELETE FROM card_photos WHERE id = ?', photoId); update(id, withoutFace(c, photo.slot)); });
      files.remove(photo.file_path);
      return { status: 200, body: showCard(card(id)) };
    }],

    ['POST', '/api/cards/:id/evaluate', async (req, id) => {
      const { provider, model, effort } = await readJson(req, LIMIT.small, { optional: true }); changeable(id);
      const route = await routes.pick({ provider, model, effort }), c = changeable(id), photos = db.photos(id); // again: looking at a program can take a while
      if (assessCoverage(photos).tier === 'incomplete') throw new AppError(409, 'Add a flat front and a flat back photo first.', 'photos_missing');
      if (!db.openJobs(id).length) { // a second tap gets the run that is already going
        const evaluationId = randomUUID(), created_at = Date.now();
        const snapshot = {
          ai: route, card: sentCard(c),
          centering: JSON.parse(c.centering_json),
          photos: photos.map(({ id: photo, slot, label, sha256, width, height, mime, file_path }) => ({ id: photo, slot, label, sha256, width, height, mime, file_path })),
        };
        db.tx(() => {
          db.insert('evaluations', { id: evaluationId, card_id: id, status: 'queued', provider: route.provider, model: route.model, snapshot_json: JSON.stringify(snapshot), created_at });
          db.insert('jobs', { id: randomUUID(), kind: 'evaluate', target_id: evaluationId, card_id: id, status: 'queued', created_at });
        });
        queue.pump();
      }
      return { status: 202, body: showCard(card(id)) };
    }],

    ['GET', '/media/photos/:photoId', (req, photoId) => ({ photo: need(db.get('SELECT * FROM card_photos WHERE id = ?', photoId)) })],
  ].map(([method, pattern, run, open = false]) => ({ method, run, open, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '([\\w-]{1,64})')}$`) }));

  /** The browser may keep a photo but has to ask each time, so signing out also ends access to it. */
  function sendPhoto(req, res, photo) {
    const file = files.abs(photo.file_path), st = need(statSync(file, { throwIfNoEntry: false })), ETag = `"${photo.sha256}"`;
    const headers = { ...HEADERS, 'Cache-Control': 'private, no-cache', ETag };
    if (req.headers['if-none-match'] === ETag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, { ...headers, 'Content-Type': photo.mime, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const json = (status, body, cookie) => { if (res.headersSent) return res.destroy(); const s = JSON.stringify(body); res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s), ...(cookie ? { 'Set-Cookie': cookie } : {}) }); res.end(req.method === 'HEAD' ? undefined : s); };
    try {
      const why = refuse(req, hosts, trustProxy); if (why) throw new AppError(403, why);
      if (!URL.canParse(req.url, 'http://x')) throw new AppError(400, 'That request could not be read.');
      const { pathname } = new URL(req.url, 'http://x'), method = req.method === 'HEAD' ? 'GET' : req.method;
      if (method === 'GET' && Object.hasOwn(STATIC, pathname)) {
        const [file, type] = STATIC[pathname], body = readFileSync(file);
        res.writeHead(200, { ...HEADERS, 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Length': body.length }); return res.end(req.method === 'HEAD' ? undefined : body);
      }
      const here = paths.map((r) => ({ r, m: r.re.exec(pathname) })).filter((x) => x.m);
      const hit = here.find((x) => x.r.method === method);
      // Before 404 and 405, so that someone who is not signed in learns nothing about what exists.
      if (!hit?.r.open && !auth.signedIn(req)) throw new AppError(401, 'Sign in first.', 'auth');
      if (!here.length) throw new AppError(404, 'There is nothing here.');
      if (!hit) throw new AppError(405, 'That is not possible here.');
      const out = await hit.r.run(req, ...hit.m.slice(1));
      if (out.photo) return sendPhoto(req, res, out.photo);
      json(out.status, out.body, out.cookie);
    } catch (e) {
      if (!(e instanceof AppError)) log(`${req.method} ${req.url}: ${e.stack}`);
      if (!req.complete && !res.headersSent) res.setHeader('Connection', 'close');
      json(e instanceof AppError ? e.status : 500, { error: publicMessage(e), code: e instanceof AppError ? e.code : 'server' });
    }
  });
  server.requestTimeout = 120_000;
  return server;
}
