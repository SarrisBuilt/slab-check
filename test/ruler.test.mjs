import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { face } from '../support/helpers.mjs';

// The ruler is browser code. The server hands it psa.mjs under this address, and the few browser parts it needs stand in here.
registerHooks({ resolve: (name, context, next) => (name === '/psa.mjs' ? next(new URL('../src/psa.mjs', import.meta.url).href, context) : next(name, context)) });
const pen = new Proxy({}, { get: () => () => {}, set: () => true });
function canvas() { const on = {}; return { on, style: {}, clientWidth: 0, clientHeight: 0, parentElement: { clientWidth: 400 }, getContext: () => pen, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 560 }), addEventListener: (type, fn) => { on[type] = fn; } }; }
const pictures = {}; // address → { show, fail }, to finish loading by hand
globalThis.window = { devicePixelRatio: 1, innerHeight: 900 };
globalThis.ResizeObserver = class { observe() {} };
globalThis.Image = class { naturalWidth = 1000; naturalHeight = 1400; decode() { return new Promise((show, fail) => { pictures[this.src] = { show, fail }; }); } };
const { createRuler } = await import('../public/centering.js');

test('while a photo is still loading nothing can be moved, and guides stay with the photo they were set on', async () => {
  const el = canvas(), drafts = [], ruler = createRuler({ canvas: el, loupe: canvas(), onChange: () => drafts.push([ruler.photoId, ruler.value()]) });
  const everything = () => { ruler.rotate(7); ruler.nudge(1); el.on.keydown({ key: 'ArrowRight', preventDefault() {} }); el.on.pointerdown({ pointerId: 1, pointerType: 'mouse', clientX: 16, clientY: 187 }); el.on.pointermove({ pointerId: 1, clientX: 60, clientY: 187 }); };
  everything(); assert.deepEqual([ruler.photoId, drafts], [null, []]);
  const a = ruler.load('A', '/a'); everything(); assert.deepEqual([ruler.photoId, drafts], [null, []]); pictures['/a'].show(); await a; everything(); assert.equal(ruler.photoId, 'A'); assert.ok(drafts.length >= 4 && drafts.every(([id]) => id === 'A')); assert.equal(ruler.value().rotation_deg, 7);
  // A replacement that takes its time, asked for in the middle of a drag: the old guides are not handed over to it.
  drafts.length = 0; const b = ruler.load('B', '/b', face(60)); everything(); assert.deepEqual([ruler.photoId, drafts], [null, []]); pictures['/b'].show(); await b; assert.deepEqual([ruler.photoId, ruler.value()], ['B', face(60)]); ruler.rotate(3); assert.deepEqual(drafts, [['B', { ...face(60), rotation_deg: 3 }]]);
});
test('guides saved elsewhere show up on the photo that is already open, unless there are unsaved ones here', async () => {
  // The page's side of it, as in app.js: it keeps what the server last said and offers it to the ruler after every sign of life.
  let loads = 0, draft, server = { id: 'P', saved: undefined }; const el = canvas(), offer = () => ruler.sync(server.id, server.saved, draft), ruler = createRuler({ canvas: el, loupe: canvas(), onChange: (moved) => { if (moved) draft = ruler.value(); offer(); } });
  const open = (id, saved, unsaved) => { loads++; server = { id, saved }; const p = ruler.load(id, `/${id}`, saved, unsaved); pictures[`/${id}`].show(); return p; }, refresh = (saved, id = 'P') => { server = { id, saved }; offer(); return ruler.value(); };
  await open('P', face(50)); assert.deepEqual(refresh(face(62)), face(62)); assert.deepEqual(refresh(face(62)), face(62)); assert.equal(loads, 1); // no second load for it
  assert.deepEqual(refresh(face(80), 'other'), face(62)); // another photo's guides are not for this one
  const at = (saved, by = 0) => ({ pointerId: 1, pointerType: 'mouse', clientX: 400 * saved.inner.left + by, clientY: 560 * 2 / 3 }); let now = face(62);
  const precise = face(62); precise.inner.left = 0.062123456789; // more decimals than a move keeps
  for (const release of ['pointerup', 'pointercancel']) { // held while new guides come in, then let go without a move: they show at once, with no further refresh
    const next = face(70); now = refresh(precise); assert.deepEqual(now, precise); el.on.pointerdown(at(now)); el.on.pointermove(at(now)); el.on.pointermove({ ...at(now), clientY: 300 }); // standing still, then only along the guide
    assert.deepEqual([ruler.value(), draft], [precise, undefined], release); assert.deepEqual(refresh(next), now); el.on[release]({ pointerId: 2 }); assert.deepEqual(ruler.value(), now); el.on[release]({ pointerId: 1 }); assert.deepEqual([ruler.value(), draft], [next, undefined], release); now = next;
  }
  for (const [i, release] of ['pointerup', 'pointercancel'].entries()) { // held and moved: that is an edit, and it stays
    el.on.pointerdown(at(now)); el.on.pointermove(at(now, 8)); const dragged = ruler.value(); assert.notDeepEqual(dragged, now); const next = face(57 + i); assert.deepEqual(refresh(next), dragged); el.on[release]({ pointerId: 1 }); assert.deepEqual([ruler.value(), draft], [dragged, dragged], release); draft = undefined; now = refresh(next); assert.deepEqual(now, next);
  }
  for (const release of ['pointerup', 'pointercancel']) { // moved away and back again: the guide follows all the way, and it is still an edit
    now = refresh(precise); el.on.pointerdown(at(now)); el.on.pointermove(at(now, 8)); assert.equal(ruler.value().inner.left, 0.082123); el.on.pointermove(at(now)); const back = ruler.value(); assert.equal(back.inner.left, 0.062123);
    assert.deepEqual(refresh(face(70)), back); el.on[release]({ pointerId: 1 }); assert.deepEqual([ruler.value(), draft], [back, back], release); draft = undefined; assert.deepEqual(refresh(face(70)), face(70));
  }
  ruler.rotate(4); const mine = ruler.value(); assert.deepEqual(refresh(face(55)), mine); assert.deepEqual(refresh(undefined), mine); assert.deepEqual(draft, mine);
  draft = undefined; assert.deepEqual(refresh(mine), mine); assert.deepEqual(refresh(face(55)), face(55)); assert.notDeepEqual(refresh(undefined), face(55)); // saved here, then changed and cleared elsewhere
  draft = face(41); await open('Q', face(50), draft); assert.deepEqual([ruler.value(), refresh(face(52), 'Q')], [face(41), face(41)]); draft = undefined; assert.deepEqual(refresh(face(52), 'Q'), face(52));
});
test('the photo asked for last wins, whichever is ready first, and one that fails leaves nothing to move', async () => {
  const drafts = [], ruler = createRuler({ canvas: canvas(), loupe: canvas(), onChange: () => drafts.push(ruler.photoId) }), slow = ruler.load('slow', '/slow'), quick = ruler.load('quick', '/quick', face(55)); pictures['/quick'].show(); await quick; pictures['/slow'].show(); await slow; assert.deepEqual([ruler.photoId, ruler.value()], ['quick', face(55)]);
  const bad = ruler.load('bad', '/bad'); pictures['/bad'].fail(new Error('broken')); await assert.rejects(bad); ruler.rotate(5); ruler.nudge(1); assert.deepEqual([ruler.photoId, drafts], [null, []]);
});
test('every guide is a bright line on a wider dark one, and no dark one covers a line next to it', async () => {
  const lines = [], el = canvas(), g = { strokeStyle: '', lineWidth: 0, arc() { this.round = true; }, beginPath() { this.round = false; }, stroke() { if (!this.round) lines.push([this.strokeStyle, this.lineWidth]); } };
  el.getContext = () => new Proxy(g, { get: (o, k) => o[k] ?? (() => {}) }); const ruler = createRuler({ canvas: el, loupe: canvas(), onChange() {} }), p = ruler.load('L', '/lines'); pictures['/lines'].show(); await p;
  const dark = lines.slice(0, 8), bright = lines.slice(8); assert.equal(lines.length, 16); assert.deepEqual(new Set(dark.map(([c]) => c)), new Set(['#0a0a0d'])); assert.deepEqual(bright.map(([c]) => c), [...Array(4).fill('#38d6c4'), ...Array(4).fill('#f0c05a')]); assert.ok(bright.every(([, w], i) => dark[i][1] > w));
  const { readFileSync } = await import('node:fs'), css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8'); for (const c of ['--guide-outer:#38d6c4', '--guide-inner:#f0c05a']) assert.ok(css.includes(c)); // the legend shows the colors that are drawn
});
