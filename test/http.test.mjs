import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { RESTARTED } from '../src/queue.mjs';
import { PLAY, jobDirs, stub } from '../support/cli-stubs.mjs';
import { KEY, chatReply, dataUrl, errorReply, face, fakeFetch, geminiReply, hang, jpeg, serve, shot, tempDir, until, visionAnswer } from '../support/helpers.mjs';

const count = (a, table) => a.db.get(`SELECT count(*) n FROM ${table}`).n;
/** Guides for the photo that is in this slot now, as the ruler sends them. */
const on = (c, slot, f) => ({ ...f, photo_id: c.photos.find((p) => p.slot === slot).id });
const ranges = (e) => [e.result.approx_min, e.result.approx_max];

test('the guard on the running server, and nothing private in any answer', async (t) => {
  const a = await serve(t), body = JSON.stringify({ title: 'x' }), headers = { 'Content-Type': 'application/json' };
  assert.equal((await a.call('POST', '/api/cards', { title: 'x' }, { Origin: 'http://evil.com' })).status, 403); assert.equal((await fetch(`${a.origin}/api/cards`, { method: 'POST', headers, body })).status, 403); assert.equal((await a.call('POST', '/api/cards', { title: 'x' }, { 'Content-Type': 'text/plain' })).status, 415);
  for (const [m, u, code] of [['GET', '/../package.json', 404], ['GET', '/src/app.mjs', 404], ['GET', '/.env', 404], ['GET', '/media/photos/x', 404], ['GET', '/media/photos/..%2f..%2fslab.db', 404], ['DELETE', '/api/state', 405], ['GET', '/constructor', 404]]) assert.equal((await a.call(m, u)).status, code, u);
  const c = await a.readyCard({ notes: 'private note' }); await a.evaluate(c.id); await a.settle(); for (const u of ['/api/state', `/api/cards/${c.id}`]) { const { text } = await a.call('GET', u); for (const x of [a.dataDir, 'file_path', '.jpg', KEY, 'sha256']) assert.ok(!text.includes(x), `${u} ${x}`); } assert.doesNotMatch(JSON.stringify(a.fetchImpl.calls[0].body), /private note/);
  const page = await a.call('GET', '/');
  assert.match(page.text, /<select data-default="model"><\/select>[\s\S]*id="customModel" maxlength="120"[\s\S]*id="addModel"[\s\S]*id="saveDefault"/); // Enter in the field presses the first submit button of the form
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'; script-src 'self'; style-src 'self';.*frame-ancestors 'none'/); assert.deepEqual(['x-frame-options', 'x-content-type-options', 'referrer-policy'].map((h) => page.headers.get(h)), ['DENY', 'nosniff', 'no-referrer']);
  const link = '<a href="https://github.com/SarrisBuilt/slab-check" target="_blank" rel="noopener noreferrer">'; assert.equal(page.text.split(link).length, 2); // the one address the page may name
  assert.doesNotMatch(page.text.replace(link, ''), /https?:\/\/| style=|<script(?! src=)| on\w+=/); assert.doesNotMatch((await a.call('GET', '/app.js')).text, / style=/); assert.match((await a.call('GET', '/psa.mjs')).headers.get('content-type'), /text\/javascript/);
});
test('body limits by route', async (t) => {
  /** Such a body is not read to the end. Not every system lets the sender still hear why, once the connection is closed. */
  const cut = (e) => { if (process.platform === 'linux') throw e; return { status: 413 }; };
  const a = await serve(t), c = await a.addCard(); assert.equal((await a.call('POST', '/api/auth/login', { password: 'x'.repeat(4100) })).status, 413); assert.equal((await a.call('PATCH', `/api/cards/${c.id}`, { notes: 'x'.repeat(257 * 1024) }).catch(cut)).status, 413); assert.equal((await a.call('PATCH', `/api/cards/${c.id}`, { notes: 'x'.repeat(5000) })).status, 400);
  assert.equal((await a.addPhoto(c.id, 'front', { image: dataUrl(jpeg(900, 900, 12 * 1024 * 1024)) })).status, 201); assert.equal((await a.addPhoto(c.id, 'back', { image: dataUrl(jpeg(900, 900, 12 * 1024 * 1024 + 3)) })).status, 413); assert.equal((await a.addPhoto(c.id, 'back', { image: 'x'.repeat(18 * 1024 * 1024) }).catch(() => ({ status: 413 }))).status, 413);
  const chunked = await new Promise((resolve, reject) => { const r = http.request({ host: '127.0.0.1', port: a.port, method: 'POST', path: '/api/cards', headers: { Origin: a.origin, 'Content-Type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode); }); r.on('error', (e) => { try { resolve(cut(e).status); } catch { reject(e); } }); r.write('x'.repeat(200 * 1024)); r.end('x'.repeat(200 * 1024)); }); assert.equal(chunked, 413); // no length given: counted as it comes in
});
test('cards: add, read, change, log the real grade, delete', async (t) => {
  const a = await serve(t), c = await a.addCard({ title: '  Ace 12 ', category: 'Baseball', set_name: 'Set A', card_year: '1999', is_foil: true, notes: 'n' }), url = `/api/cards/${c.id}`, patch = (b) => a.call('PATCH', url, b); assert.deepEqual([c.title, c.category, c.is_foil, c.notes, c.centering, c.coverage.tier, c.evaluations], ['Ace 12', 'Baseball', true, 'n', { mode: 'unmeasured' }, 'incomplete', []]);
  for (const b of [{}, { title: ' ' }, { title: 'x'.repeat(121) }, { title: 5 }, { title: 'x', is_foil: 'yes' }]) assert.equal((await a.call('POST', '/api/cards', b)).status, 400, JSON.stringify(b)); assert.equal(count(a, 'cards'), 1);
  assert.equal((await patch({ title: 'New', id: 'other', created_at: 1 })).body.title, 'New'); assert.deepEqual([(await a.card(c.id)).category, (await a.card(c.id)).created_at], ['Baseball', c.created_at]);
  for (const g of [1, 8.5, 9, 10]) assert.equal((await patch({ actual_psa_grade: g, actual_psa_notes: 'cert' })).body.actual_psa_grade, g); for (const g of [0, 11, 9.5, 8.2, '9', true, {}]) assert.equal((await patch({ actual_psa_grade: g })).status, 400, String(g));
  const [listed] = (await a.call('GET', '/api/state')).body.cards; assert.deepEqual([listed.title, listed.actual_psa_grade, listed.latest, listed.thumb, listed.notes], ['New', 10, null, null, undefined]); assert.equal((await patch({ actual_psa_grade: null })).body.actual_psa_grade, null);
  assert.equal((await a.call('DELETE', url)).status, 200); for (const m of ['GET', 'DELETE']) assert.equal((await a.call(m, url)).status, 404); assert.equal((await patch({ title: 'x' })).status, 404);
});
test('photos: replacing the front, up to 16, labels, removing, and serving them', async (t) => {
  const a = await serve(t), c = await a.addCard(), first = (await a.addPhoto(c.id, 'front')).body.photos[0], buf = jpeg(1234), again = (await a.addPhoto(c.id, 'front', { image: dataUrl(buf) })).body; assert.deepEqual([again.photos.length, again.photos[0].width, a.onDisk().length], [1, 1234, 1]); assert.equal((await a.call('GET', first.url)).status, 404);
  const img = await a.send(again.photos[0].url), etag = img.headers.get('etag'); assert.deepEqual([img.headers.get('content-type'), Buffer.from(await img.arrayBuffer()).equals(buf), etag, img.headers.get('cache-control')], ['image/jpeg', true, `"${createHash('sha256').update(buf).digest('hex')}"`, 'private, no-cache']); assert.equal((await a.send(again.photos[0].url, { headers: { 'If-None-Match': etag } })).status, 304); assert.equal((await a.send(again.photos[0].url, { method: 'HEAD' })).headers.get('content-length'), '8000');
  for (const b of [{ slot: 'top' }, { slot: undefined }, { image: 'x' }, { image: undefined }, { label: 'x'.repeat(61) }]) assert.equal((await a.addPhoto(c.id, 'edge_side', b)).status, 400, JSON.stringify(b)); assert.equal(a.onDisk().length, 1);
  await a.addPhoto(c.id, 'corner_closeup', { label: ' Back top-right corner ' }); for (let i = 0; i < 13; i++) assert.equal((await a.addPhoto(c.id, 'edge_side')).status, 201); let x = (await a.addPhoto(c.id, 'back')).body; assert.deepEqual([x.photos.length, x.photos[0].slot, x.photos[1].slot, x.photos.at(-1).label, x.coverage.tier], [16, 'front', 'back', 'Back top-right corner', 'standard']);
  const full = await a.addPhoto(c.id, 'front_angled'); assert.deepEqual([full.status, full.body.code], [409, 'photo_limit']); assert.equal(a.onDisk().length, 16);
  for (const slot of ['front', 'back']) { const r = await a.addPhoto(c.id, slot); assert.deepEqual([r.status, r.body.photos.length, a.onDisk().length], [201, 16, 16], slot); } // replacing still works when full
  x = await a.card(c.id); const other = await a.addCard(); assert.equal((await a.call('DELETE', `/api/cards/${other.id}/photos/${x.photos[2].id}`)).status, 404); x = (await a.call('DELETE', `/api/cards/${c.id}/photos/${x.photos[2].id}`)).body; assert.deepEqual([x.photos.length, a.onDisk().length], [15, 15]);
  await a.call('DELETE', `/api/cards/${c.id}`); assert.deepEqual([a.onDisk(), count(a, 'card_photos')], [[], 0]);
});
test('centering: worked out on the server, and gone with the photo it was measured on', async (t) => {
  const a = await serve(t), c = await a.readyCard(), save = (centering) => a.call('PATCH', `/api/cards/${c.id}`, { centering });
  let r = await save({ mode: 'measured', front: { ...on(c, 'front', face(62)), lr: [50, 50] }, back: on(c, 'back', face(80)), centering_ceiling: 10 }); assert.deepEqual([r.body.centering_result.front.lr, r.body.centering_result.centering_ceiling, r.body.centering], [[62, 38], 8, { mode: 'measured', front: on(c, 'front', face(62)), back: on(c, 'back', face(80)) }]); // only the guides are taken from the browser
  for (const bad of [null, 'x', { mode: 'measured' }, { mode: 'measured', front: { ...face(), rotation_deg: 40 } }, { mode: 'measured', front: { ...face(), inner: face().outer } }]) { const no = await save(bad); assert.equal(no.status, 400); assert.match(no.body.error, /centering|Measure/); } assert.equal((await a.call('GET', '/api/state')).body.cards[0].centering_ceiling, 8);
  r = await a.addPhoto(c.id, 'front'); assert.deepEqual([r.body.centering.front, r.body.centering_result.centering_ceiling], [undefined, 9]); r = await a.call('DELETE', `/api/cards/${c.id}/photos/${r.body.photos[1].id}`); assert.deepEqual(r.body.centering, { mode: 'unmeasured' }); assert.deepEqual((await save({ mode: 'borderless' })).body.centering, { mode: 'borderless' });
});

test('an evaluation: photos locked while it runs, the card as it was, outdated after a new shot', async (t) => {
  let go; const a = await serve(t, { fetchImpl: fakeFetch(() => new Promise((r) => { go = r; })) }), c = await a.readyCard({ is_foil: true }); await a.call('PATCH', `/api/cards/${c.id}`, { centering: { mode: 'measured', front: on(c, 'front', face(64)) } });
  const started = await a.evaluate(c.id); assert.deepEqual([started.status, started.body.evaluations.length], [202, 1]); await until(() => go); assert.equal((await a.card(c.id)).evaluations[0].status, 'running'); assert.equal((await a.evaluate(c.id)).body.evaluations.length, 1); // a second tap changes nothing
  for (const r of [await a.addPhoto(c.id, 'edge_side'), await a.addPhoto(c.id, 'front'), await a.call('DELETE', `/api/cards/${c.id}/photos/${c.photos[0].id}`)]) assert.deepEqual([r.status, r.body.error], [409, 'Wait until the current evaluation finishes before changing photos.']);
  await a.call('PATCH', `/api/cards/${c.id}`, { centering: { mode: 'unmeasured' } }); assert.equal((await a.call('GET', '/api/state')).body.active_jobs, 1); // the guides may move; this run keeps what it started with
  const answer = visionAnswer({ corners: [7, 9] }); answer.pillars.corners.findings = [{ photo_id: c.photos[1].id, location: 'top right', description: 'whitening', severity: 'moderate' }, { photo_id: 'made-up', location: 'x', description: 'y', severity: 'minor' }]; go(geminiReply(answer)); await a.settle();
  let [e] = (await a.card(c.id)).evaluations; assert.deepEqual([e.status, ranges(e), e.result.centering_ceiling, e.result.centering_capped, e.result.readiness, e.provider, e.model, e.is_outdated], ['done', [7, 8], 8, true, 'preliminary', 'gemini', 'gemini-3.5-flash-lite', true]); assert.deepEqual(e.result.pillars.corners.findings.map((f) => f.photo_id), [c.photos[1].id, null]); assert.match(e.result.cannot_verify.join(), /Foil/);
  const again = { mode: 'measured', front: on(c, 'front', face(64)) }, outdated = async () => (await a.card(c.id)).evaluations.at(-1).is_outdated; await a.call('PATCH', `/api/cards/${c.id}`, { centering: again }); assert.equal(await outdated(), false);
  await a.call('PATCH', `/api/cards/${c.id}`, { is_foil: false }); assert.equal(await outdated(), true); await a.call('PATCH', `/api/cards/${c.id}`, { is_foil: true }); assert.equal(await outdated(), false);
  const x = (await a.addPhoto(c.id, 'edge_side', { label: 'Top edge' })).body; assert.equal(await outdated(), true); assert.equal((await a.call('GET', '/api/state')).body.cards[0].latest.is_outdated, true); a.fetchImpl.answer(() => geminiReply()); await a.evaluate(c.id); await a.settle(); const both = (await a.card(c.id)).evaluations; assert.deepEqual(both.map((v) => [v.is_outdated, v.photos.length]), [[false, 3], [true, 2]]); assert.match(JSON.stringify(a.fetchImpl.calls.at(-1).body), /Slot: edge_side \| Label: Top edge/);
  await a.call('DELETE', `/api/cards/${c.id}/photos/${x.photos[2].id}`); assert.equal(await outdated(), false); // back to the photos of the first run
});
test('guides set on a photo that was replaced or removed meanwhile are turned away', async (t) => {
  const a = await serve(t), c = await a.readyCard(), url = `/api/cards/${c.id}`, save = (centering, more) => a.call('PATCH', url, { centering, ...more }), front = on(c, 'front', face(50)), back = on(c, 'back', face(70)), stored = async () => (await a.card(c.id)).centering;
  assert.equal((await save({ mode: 'measured', back })).status, 200); await a.addPhoto(c.id, 'front'); // from another window, while the ruler here still shows the old one
  for (const stale of [{ mode: 'measured', front }, { mode: 'measured', front, back }]) { const r = await save(stale, { title: 'Half saved' }); assert.deepEqual([r.status, r.body.code, r.body.error], [409, 'photo_changed', 'That photo changed before your centering guides were saved. Measure the current photo instead.']); } assert.deepEqual([await stored(), (await a.card(c.id)).title], [{ mode: 'measured', back }, 'Test card']); // nothing of it was written
  const now = await a.card(c.id); assert.equal((await save({ mode: 'measured', front: on(now, 'back', face(50)) })).status, 409); assert.equal((await save({ mode: 'measured', front: face(50) })).status, 400); assert.equal((await save({ mode: 'measured', front: on(now, 'front', face(50)), back })).status, 200);
  await a.call('DELETE', `${url}/photos/${back.photo_id}`); assert.equal((await save({ mode: 'measured', back })).status, 409); assert.deepEqual(await stored(), { mode: 'measured', front: on(now, 'front', face(50)) });
});
test('outdated: everything the AI was told counts, what it never sees does not', async (t) => {
  const a = await serve(t), c = await a.readyCard({ category: 'Baseball', set_name: 'Set A', card_year: '1999' }), outdated = async (b) => (await a.call('PATCH', `/api/cards/${c.id}`, b)).body.evaluations[0].is_outdated; await a.evaluate(c.id); await a.settle(); assert.equal((await a.card(c.id)).evaluations[0].is_outdated, false);
  for (const b of [{ notes: 'bought in May' }, { actual_psa_grade: 9 }, { actual_psa_notes: 'cert' }]) assert.equal(await outdated(b), false, JSON.stringify(b)); for (const k of ['title', 'category', 'set_name', 'card_year']) { assert.equal(await outdated({ [k]: 'Other' }), true, k); assert.equal(await outdated({ [k]: c[k] }), false, k); }
  a.db.run("UPDATE card_photos SET label = 'x' WHERE id = ?", c.photos[0].id); assert.equal((await a.card(c.id)).evaluations[0].is_outdated, true);
});
test('evaluate needs both photos and a provider; the ruler needs neither', async (t) => {
  const a = await serve(t), c = await a.addCard(); await a.addPhoto(c.id, 'front'); assert.deepEqual([(await a.evaluate(c.id)).status, (await a.evaluate(c.id)).body.code], [409, 'photos_missing']); assert.equal((await a.evaluate('nope')).status, 404);
  for (const [env, state, words] of [[{}, 'disabled', /Centering-only mode/], [{ GEMINI_API_KEY: 'a', OPENAI_API_KEY: 'b' }, 'invalid', /AI_PROVIDER/]]) { const b = await serve(t, { env }), d = await b.readyCard(), r = await b.evaluate(d.id); assert.deepEqual([r.status, r.body.code], [503, 'not_configured']); assert.match(r.body.error, words); assert.deepEqual([(await b.call('GET', '/api/state')).body.ai.state, count(b, 'jobs')], [state, 0]); assert.equal((await b.call('PATCH', `/api/cards/${d.id}`, { centering: { mode: 'measured', front: on(d, 'front', face(50)) } })).body.centering_result.centering_ceiling, 10); }
});
test('a failed run says why, keeps the older one, and never shows a key', async (t) => {
  const lines = [], a = await serve(t, { log: (l) => lines.push(l) }), c = await a.readyCard(); await a.evaluate(c.id); await a.settle(); a.fetchImpl.answer(() => errorReply(403, `denied for ${KEY}`)); await a.evaluate(c.id); await a.settle(); const [bad, good] = (await a.card(c.id)).evaluations; assert.deepEqual([bad.status, bad.result, good.status], ['failed', null, 'done']); assert.match(bad.error, /refused the API key/); assert.ok(lines.length && !lines.join().includes(KEY)); assert.ok((await a.call('GET', '/api/state')).body.cards[0].latest);
  const over = await serve(t, { monthlyBudgetUsd: 0.0001 }), d = await over.readyCard(); await over.evaluate(d.id); await over.settle(); assert.match((await over.card(d.id)).evaluations[0].error, /budget limit/); assert.equal(over.fetchImpl.calls.length, 0);
});
test('deleting a card stops its run, waits for it, and nothing is written afterwards', async (t) => {
  const a = await serve(t, { fetchImpl: fakeFetch(hang) }), c = await a.readyCard(), keep = await a.readyCard(); await a.evaluate(c.id); await until(() => a.fetchImpl.calls.length === 1); assert.equal((await a.call('DELETE', `/api/cards/${c.id}`)).status, 200); assert.equal(a.fetchImpl.calls[0].init.signal.aborted, true); assert.deepEqual([count(a, 'evaluations'), count(a, 'jobs'), a.onDisk().length, a.db.get('SELECT status FROM spend_events').status], [0, 0, 2, 'reserved']); assert.ok(await a.card(keep.id));
  // A run that finishes its answer although it was told to stop: the answer is dropped, and the card stays locked until then.
  let finish; const b = await serve(t, { evaluate: () => new Promise((r) => { finish = r; }) }), d = await b.readyCard(), seen = []; await b.evaluate(d.id); await until(() => finish); const update = b.db.update; b.db.update = (table, id, set) => { seen.push([table, set]); return update(table, id, set); };
  const going = b.call('DELETE', `/api/cards/${d.id}`); await until(async () => (await b.addPhoto(d.id, 'front')).body.code === 'deleting'); assert.deepEqual([(await b.evaluate(d.id)).status, (await b.call('PATCH', `/api/cards/${d.id}`, { title: 'x' })).status, (await b.call('DELETE', `/api/cards/${d.id}`)).status], [409, 409, 409]); finish({ approx_min: 9, approx_max: 10 }); assert.equal((await going).status, 200); assert.ok(seen.every(([, set]) => !set.result_json && set.status !== 'done')); assert.equal(count(b, 'evaluations'), 0);
});
test('two runs at a time, the rest wait; a queued run of a deleted card is never sent', async (t) => {
  const a = await serve(t, { fetchImpl: fakeFetch(hang) }), cards = [await a.readyCard(), await a.readyCard(), await a.readyCard()]; for (const c of cards) await a.evaluate(c.id); await until(() => a.fetchImpl.calls.length === 2); assert.equal((await a.card(cards[2].id)).evaluations[0].status, 'queued'); await a.call('DELETE', `/api/cards/${cards[2].id}`); await a.call('DELETE', `/api/cards/${cards[0].id}`); assert.equal(a.fetchImpl.calls.length, 2);
});
test('after a restart, a run that was cut off has failed and a waiting one goes on', async (t) => {
  const a = await serve(t), c = await a.readyCard(), d = await a.readyCard(); await a.queue.close(); await a.evaluate(c.id); await a.evaluate(d.id); a.db.run("UPDATE jobs SET status = 'running' WHERE card_id = ?", c.id); a.db.run("UPDATE evaluations SET status = 'running' WHERE card_id = ?", c.id); a.queue.open(); await a.settle(); const [x] = (await a.card(c.id)).evaluations; assert.deepEqual([x.status, x.error, a.fetchImpl.calls.length], ['failed', RESTARTED, 1]); assert.equal((await a.card(d.id)).evaluations[0].status, 'done');
});
test('a waiting run never goes to another provider or address than it was asked for', async (t) => {
  const local = { AI_BASE_URL: 'http://127.0.0.1:1/v1', AI_MODEL: 'm' }, gemini = { GEMINI_API_KEY: KEY };
  for (const [before, after] of [[gemini, { OPENAI_API_KEY: KEY }], [local, { ...local, AI_MODEL: 'other' }], [local, { ...local, AI_BASE_URL: 'http://127.0.0.1:2/v1' }], [gemini, {}], [gemini, { ...gemini, OPENAI_API_KEY: KEY }]]) {
    const dataDir = tempDir(t), a = await serve(t, { env: before, dataDir }), c = await a.readyCard(); await a.queue.close(); await a.evaluate(c.id); assert.equal((await a.card(c.id)).evaluations[0].status, 'queued');
    const b = await serve(t, { env: after, dataDir }); await b.settle(); const [e] = (await b.card(c.id)).evaluations, name = JSON.stringify(Object.keys(after)); assert.deepEqual([e.status, e.error, e.result], ['failed', 'AI provider settings changed since this evaluation was queued. Start a new evaluation.', null], name); assert.deepEqual([b.fetchImpl.calls.length, a.fetchImpl.calls.length, count(b, 'spend_events'), b.db.get('SELECT status FROM jobs').status], [0, 0, 0, 'failed'], name);
  }
  for (const ai of [undefined, null, 'gemini', []]) { // a run from an older version, which did not write down who it was for
    const dataDir = tempDir(t), a = await serve(t, { dataDir }), c = await a.readyCard(); await a.queue.close(); await a.evaluate(c.id); const { id, snapshot_json } = a.db.get('SELECT id, snapshot_json FROM evaluations'); a.db.run('UPDATE evaluations SET snapshot_json = ? WHERE id = ?', JSON.stringify({ ...JSON.parse(snapshot_json), ai }), id);
    for (const env of [gemini, {}]) { a.db.run("UPDATE jobs SET status = 'queued'"); const b = await serve(t, { env, dataDir }); await b.settle(); const [e] = (await b.card(c.id)).evaluations; assert.deepEqual([e.status, e.error, b.fetchImpl.calls.length, count(b, 'spend_events')], ['failed', 'AI provider settings changed since this evaluation was queued. Start a new evaluation.', 0, 0], String(ai)); }
  }
  const dataDir = tempDir(t), a = await serve(t, { dataDir }), c = await a.readyCard(); await a.queue.close(); await a.evaluate(c.id); const same = await serve(t, { dataDir, env: { GEMINI_API_KEY: 'a new key' } }); await same.settle(); assert.equal((await same.card(c.id)).evaluations[0].status, 'done'); // a new key for the same provider is fine
  const saved = same.db.get('SELECT snapshot_json FROM evaluations').snapshot_json; assert.deepEqual(JSON.parse(saved).ai, { mode: 'api', provider: 'gemini', model: 'gemini-3.5-flash-lite', effort: 'default', base_url: '', bin: '' }); assert.ok(!saved.includes(KEY));
});
test('a picked model: checked against the list, and the one that is asked, written down and paid for', async (t) => {
  const a = await serve(t, { env: { GEMINI_API_KEY: KEY, AI_MODELS: 'my-own-model' } }), c = await a.readyCard(), { ai } = (await a.call('GET', '/api/state')).body; assert.deepEqual([ai.model, ai.routes[0].models.map((m) => m.id)], ['gemini-3.5-flash-lite', ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'my-own-model']]);
  for (const model of ['gpt-6-luna', 'gemini-3.8-flash ', 'constructor', 5, true, ['gemini-3.8-flash'], {}]) { const r = await a.evaluate(c.id, { model }); assert.deepEqual([r.status, r.body.error], [400, 'That model is not available for the current AI provider.'], JSON.stringify(model)); } assert.deepEqual([count(a, 'evaluations'), count(a, 'jobs')], [0, 0]);
  assert.equal((await a.call('POST', `/api/cards/${c.id}/evaluate`, { model: 'gemini-3.8-flash' }, { 'Content-Type': 'text/plain' })).status, 415); // never quietly run with the default instead
  const flash = 1000 * 1.5 + 600 * 7.5, lite = 1000 * 0.3 + 600 * 2.5, dear = 1000 * 10 + 600 * 50;
  for (const [sent, model, cost] of [[{ model: 'gemini-3.8-flash' }, 'gemini-3.8-flash', flash], [{ model: 'my-own-model' }, 'my-own-model', dear], [undefined, ai.model, lite], [{}, ai.model, lite], [{ model: '' }, ai.model, lite], [{ model: null }, ai.model, lite]]) {
    assert.equal((await a.evaluate(c.id, sent)).status, 202); await a.settle(); const [e] = (await a.card(c.id)).evaluations, s = a.db.get('SELECT * FROM spend_events WHERE evaluation_id = ?', e.id); assert.deepEqual([e.status, e.model, e.provider_label, s.model, s.status, Math.round(s.actual_usd * 1e6)], ['done', model, 'Gemini API', model, 'settled', cost]); assert.ok(a.fetchImpl.calls.at(-1).url.endsWith(`/${model}:generateContent`));
    assert.equal(JSON.parse(a.db.get('SELECT snapshot_json FROM evaluations WHERE id = ?', e.id).snapshot_json).ai.model, model);
  }
  for (const env of [{}, { AI_PROVIDER: 'grok' }]) { const off = await serve(t, { env }), d = await off.readyCard(); assert.deepEqual([(await off.call('GET', '/api/state')).body.ai.routes, (await off.evaluate(d.id, { model: 'x' })).status], [[], 503]); }
});
test('a waiting run keeps its own model over a restart, for as long as that one is on offer', async (t) => {
  const env = { GEMINI_API_KEY: KEY, AI_MODELS: 'my-own-model' }, picks = ['gemini-3.8-flash', 'my-own-model', 'gemini-3.5-flash-lite'];
  for (const [after, last] of [[env, 'done'], [{ ...env, AI_MODEL: 'new-default' }, 'done'], [{ GEMINI_API_KEY: KEY }, 'failed']]) {
    const dataDir = tempDir(t), a = await serve(t, { env, dataDir }), ids = []; await a.queue.close(); for (const model of picks) { const c = await a.readyCard(); ids.push(c.id); assert.equal((await a.evaluate(c.id, { model })).status, 202); }
    const lines = [], b = await serve(t, { env: after, dataDir, log: (l) => lines.push(l) }); await b.settle(); const runs = await Promise.all(ids.map(async (id) => (await b.card(id)).evaluations[0])); assert.deepEqual(runs.map((e) => [e.model, e.status]), picks.map((m) => [m, m === 'my-own-model' ? last : 'done']), JSON.stringify(after));
    const ran = picks.filter((m) => last === 'done' || m !== 'my-own-model').sort(); assert.deepEqual(b.fetchImpl.calls.map((c) => /models\/(.*):/.exec(c.url)[1]).sort(), ran); assert.deepEqual(b.db.all('SELECT model FROM spend_events').map((s) => s.model).sort(), ran);
    if (last === 'failed') { assert.match(runs[1].error, /provider settings changed/); assert.match(lines.join(), /provider_changed/); }
  }
});
test('two agy runs that wait with different models both go on after a restart', async (t) => {
  const cli = stub(tempDir(t), 'agy', { ...PLAY.agy(visionAnswer()), models: [{ name: 'Gemini Helium (High)', modelId: 'gemini-helium-high' }, { name: 'Gemini Neon (High)', modelId: 'gemini-neon-high' }] }), env = { AI_PROVIDER: 'agy', AGY_BIN: cli.bin }, dataDir = tempDir(t), a = await serve(t, { env, dataDir }), c = await a.readyCard(), d = await a.readyCard();
  await a.queue.close(); await a.evaluate(c.id); await a.evaluate(d.id, { model: 'Gemini Neon (High)' }); const b = await serve(t, { env, dataDir }); await b.settle(); assert.deepEqual([(await b.card(c.id)).evaluations[0].status, (await b.card(d.id)).evaluations[0].status], ['done', 'done']);
  assert.deepEqual(cli.got().filter((m) => m.method === 'session/set_model').map((m) => m.params.modelId).sort(), ['gemini-helium-high', 'gemini-neon-high']);
});
test('a subscription CLI: no spend, no monthly limit, and nothing about the machine in any answer', async (t) => {
  for (const [who, label] of [['agy', 'Antigravity CLI'], ['claude', 'Claude CLI'], ['codex', 'Codex CLI']]) {
    const cli = stub(tempDir(t), who, PLAY[who](visionAnswer())), a = await serve(t, { env: { AI_PROVIDER: who, [`${who.toUpperCase()}_BIN`]: cli.bin, GEMINI_API_KEY: KEY }, monthlyBudgetUsd: 0.0001, childEnv: { GEMINI_API_KEY: KEY } }), c = await a.readyCard();
    assert.equal((await a.evaluate(c.id)).status, 202); await a.settle(); const [e] = (await a.card(c.id)).evaluations; assert.deepEqual([e.status, e.error, count(a, 'spend_events'), a.fetchImpl.calls.length], ['done', null, 0, 0], who); assert.deepEqual(jobDirs(a.dataDir), []); assert.ok(!JSON.stringify(cli.log()).includes(KEY));
    const state = await a.call('GET', '/api/state'); assert.deepEqual([state.body.ai.billing, state.body.ai.label, state.body.budget.spent_usd], ['subscription', label, 0]); for (const { text } of [state, await a.call('GET', `/api/cards/${c.id}`)]) assert.ok(!text.includes(cli.bin) && !text.includes(a.dataDir));
  }
  assert.equal((await (await serve(t)).call('GET', '/api/state')).body.ai.billing, 'api'); assert.equal((await (await serve(t, { env: {} })).call('GET', '/api/state')).body.ai.billing, null);
});
test('a waiting run never goes to another program than it was asked for', async (t) => {
  const dir = tempDir(t), other = tempDir(t), agy = stub(dir, 'agy', PLAY.agy(visionAnswer())), agy2 = stub(other, 'agy', PLAY.agy(visionAnswer())), claude = stub(tempDir(t), 'claude', PLAY.claude(visionAnswer())), env = { AI_PROVIDER: 'agy', AGY_BIN: agy.bin };
  for (const [after, status] of [[{ AI_PROVIDER: 'claude', CLAUDE_BIN: claude.bin }, 'failed'], [{ ...env, AGY_BIN: agy2.bin }, 'failed'], [{ GEMINI_API_KEY: KEY }, 'failed'], [{ ...env, AI_MODEL: 'gemini-helium-high' }, 'done'], [env, 'done']]) {
    const dataDir = tempDir(t), a = await serve(t, { env, dataDir }), c = await a.readyCard(); await a.queue.close(); await a.evaluate(c.id); assert.deepEqual(JSON.parse(a.db.get('SELECT snapshot_json FROM evaluations').snapshot_json).ai, { mode: 'subscription', provider: 'agy', model: 'Gemini Helium (High)', effort: null, base_url: '', bin: agy.bin });
    const b = await serve(t, { env: after, dataDir }); await b.settle(); const [e] = (await b.card(c.id)).evaluations; assert.equal(e.status, status, JSON.stringify(after)); if (status === 'failed') { assert.match(e.error, /provider settings changed/); assert.deepEqual([agy, agy2, claude].map((s) => s.asked()), [0, 0, 0]); assert.equal(b.fetchImpl.calls.length, 0); }
  }
});
test('a run over HTTP that was waiting during the update still runs, a CLI run without its program does not', async (t) => {
  const wait = async (env, change) => { const dataDir = tempDir(t), a = await serve(t, { env, dataDir }), c = await a.readyCard(); await a.queue.close(); await a.evaluate(c.id); const { snapshot_json } = a.db.get('SELECT snapshot_json FROM evaluations'), s = JSON.parse(snapshot_json); change(s.ai); a.db.run('UPDATE evaluations SET snapshot_json = ?', JSON.stringify(s)); return async (after = env, fetchImpl) => { const b = await serve(t, { env: after, dataDir, ...(fetchImpl && { fetchImpl }) }); await b.settle(); return [(await b.card(c.id)).evaluations[0].status, b.fetchImpl.calls.length]; }; };
  const old = (ai) => { assert.equal(ai.bin, ''); for (const k of ['bin', 'mode', 'effort']) delete ai[k]; }, gemini = { GEMINI_API_KEY: KEY }, local = { AI_BASE_URL: 'http://127.0.0.1:1/v1', AI_MODEL: 'm' };
  assert.deepEqual(await (await wait(gemini, old))(), ['done', 1]); assert.deepEqual(await (await wait(local, old))(local, fakeFetch(() => chatReply())), ['done', 1]);
  assert.deepEqual(await (await wait(local, old))({ ...local, AI_MODEL: 'other' }), ['failed', 0]); assert.deepEqual(await (await wait(gemini, (ai) => { ai.bin = 'agy'; }))(), ['failed', 0]);
  for (const who of ['agy', 'claude', 'codex']) for (const change of [(ai) => { delete ai.bin; }, (ai) => { ai.bin = ''; }]) { const cli = stub(tempDir(t), who, PLAY[who](visionAnswer())); assert.deepEqual(await (await wait({ AI_PROVIDER: who, [`${who.toUpperCase()}_BIN`]: cli.bin }, change))(), ['failed', 0]); assert.equal(cli.asked(), 0); }
});
test('deleting a card stops its CLI and everything it started', async (t) => {
  const cli = stub(tempDir(t), 'claude', { stay: true, lines: [] }), a = await serve(t, { env: { AI_PROVIDER: 'claude', CLAUDE_BIN: cli.bin } }), c = await a.readyCard(); await a.evaluate(c.id); await until(() => cli.runs().length); assert.equal(jobDirs(a.dataDir).length, 1);
  assert.equal((await a.call('DELETE', `/api/cards/${c.id}`)).status, 200); assert.deepEqual(jobDirs(a.dataDir), []);
});
test('the database keeps one front and one back per card by itself', async (t) => {
  const a = await serve(t), c = await a.readyCard(), row = a.db.photos(c.id)[0]; assert.throws(() => a.db.insert('card_photos', { ...row, id: randomUUID() }), /UNIQUE/); await Promise.all([a.addPhoto(c.id, 'front', { image: shot() }), a.addPhoto(c.id, 'front', { image: shot() })]); assert.deepEqual([(await a.card(c.id)).photos.length, a.onDisk().length], [2, 2]);
});
