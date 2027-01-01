import test from 'node:test';
import assert from 'node:assert/strict';
import { createSaves } from '../public/saves.js';
import { serve } from '../support/helpers.mjs';

/** Saves that wait until the test lets them through, in the order they were sent. */
function held(send = async () => {}) {
  const sent = [], gates = [];
  const saves = createSaves((id, field, value) => { sent.push([id, field, value]); return new Promise((ok, no) => gates.push({ ok, no })).then(() => send(id, field, value)); });
  return { saves, sent, next: () => gates.shift().ok(), fail: (e) => gates.shift().no(e) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('edits made during a slow save: the last one is stored, and another card is not held up', async (t) => {
  const a = await serve(t), one = await a.addCard(), two = await a.addCard(), patch = async (id, field, value) => assert.equal((await a.call('PATCH', `/api/cards/${id}`, { [field]: value })).status, 200), { saves, sent, next } = held(patch);
  const first = saves.set(one.id, 'title', 'A'); assert.equal(saves.set(one.id, 'title', 'AB'), null); assert.equal(saves.set(one.id, 'title', 'ABC'), null); assert.equal(saves.pending(one.id, 'title').value, 'ABC'); // what the page shows meanwhile
  const other = saves.set(two.id, 'title', 'Second card'), notes = saves.set(one.id, 'notes', 'n'); assert.deepEqual(sent.map(([id, f, v]) => [id === one.id ? 1 : 2, f, v]), [[1, 'title', 'A'], [2, 'title', 'Second card'], [1, 'notes', 'n']]);
  next(); next(); next(); assert.deepEqual(await Promise.all([other, notes]), [true, true]); while (sent.length < 4) await tick(); assert.equal(saves.pending(one.id, 'title').value, 'ABC'); next(); assert.equal(await first, true);
  assert.deepEqual(sent.map(([, , v]) => v), ['A', 'Second card', 'n', 'ABC']); assert.equal(saves.pending(one.id, 'title'), undefined); assert.deepEqual([(await a.card(one.id)).title, (await a.card(one.id)).notes, (await a.card(two.id)).title], ['ABC', 'n', 'Second card']);
});
test('empty and "not graded" values are edits like any other', async () => { const { saves, next } = held(); for (const v of [null, '', false]) { const p = saves.set('c', 'f', v); assert.deepEqual([saves.pending('c', 'f').value, saves.pending('c', 'f').running], [v, true]); next(); await p; assert.equal(saves.pending('c', 'f'), undefined); } });
test('a failed save keeps what was typed and can be tried again; a newer value makes up for a failure', async () => {
  const { saves, sent, next, fail } = held(), p = saves.set('c', 'title', 'x'); fail(new Error('offline')); await assert.rejects(p, /offline/); assert.deepEqual([saves.pending('c', 'title').value, saves.pending('c', 'title').running], ['x', false]); const again = saves.set('c', 'title', 'x'); next(); assert.equal(await again, true); assert.equal(saves.pending('c', 'title'), undefined);
  const q = saves.set('c', 'title', 'y'); saves.set('c', 'title', 'z'); fail(new Error('offline')); await tick(); next(); assert.equal(await q, true); assert.deepEqual(sent.map(([, , v]) => v), ['x', 'x', 'y', 'z']);
});
test('a deleted card takes its waiting saves with it, and only its own', async () => {
  const { saves, sent, next, fail } = held(), gone = saves.set('c', 'title', 'x'), late = saves.set('c', 'notes', 'n'), kept = saves.set('cc', 'title', 'k'); saves.set('c', 'title', 'y'); saves.set('cc', 'title', 'kk'); saves.cancel('c'); assert.equal(saves.pending('c', 'title'), undefined);
  next(); fail(new Error('not here any more')); next(); assert.deepEqual([await gone, await late], [false, false]); await tick(); next(); assert.equal(await kept, true); assert.deepEqual(sent.map(([id, , v]) => [id, v]), [['c', 'x'], ['c', 'n'], ['cc', 'k'], ['cc', 'kk']]);
});
