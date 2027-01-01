import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { isValidCorners, measureFace } from '../src/psa.mjs';
import { face } from '../support/helpers.mjs';

// The ruler is browser code. The server hands it these files under these addresses, and the few browser parts it needs stand in here.
const SERVED = { '/psa.mjs': '../src/psa.mjs', '/perspective.js': '../public/perspective.js' };
registerHooks({ resolve: (name, context, next) => next(SERVED[name] ? new URL(SERVED[name], import.meta.url).href : name, context) });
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
  const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8'); for (const c of ['--guide-outer:#38d6c4', '--guide-inner:#f0c05a']) assert.ok(css.includes(c)); // the legend shows the colors that are drawn
});

/** A ruler with a photo open. edits counts what would become an unsaved draft. */
async function opened(id, saved) {
  const el = canvas(), glass = canvas(), seen = { edits: 0, looks: 0 }, ruler = createRuler({ canvas: el, loupe: glass, onChange: (moved) => { seen[moved ? 'edits' : 'looks']++; } }), p = ruler.load(id, `/${id}`, saved); pictures[`/${id}`].show(); await p;
  const at = (x, y, pointerType = 'mouse') => ({ pointerId: 1, pointerType, clientX: x, clientY: y }), untouched = (face, why) => assert.deepEqual([ruler.value(), seen.edits], [face, 0], why);
  return { ruler, seen, at, untouched, on: el.on, glass: glass.on, key: (key, shiftKey = false) => el.on.keydown({ key, shiftKey, preventDefault() {} }) };
}
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
test('the magnifier looks anywhere along a guide, by slider, by pointer and by pulling its picture, and no guide moves', async () => {
  const { ruler, seen, at, on, glass, untouched } = await opened('look', face(62)); assert.deepEqual([ruler.active, ruler.along, ruler.zoom], ['outer-left', 1 / 3, 3]); ruler.select('inner-top'); assert.equal(ruler.along, 2 / 3);
  for (const [t, now] of [[0.9, 0.9], [7, 1], [-1, 0], [NaN, 0]]) { ruler.lookAt(t); assert.equal(ruler.along, now); } for (const [z, now] of [[5, 5], [4, 5], [2, 2]]) { ruler.setZoom(z); assert.equal(ruler.zoom, now); }
  ruler.select('inner-left'); assert.equal(ruler.along, 2 / 3); ruler.select('inner-top'); assert.equal(ruler.along, 0); untouched(face(62), 'slider and zoom'); // each guide has its own place
  const x = 400 * 0.062; on.pointerdown(at(x, 140)); assert.deepEqual([ruler.active, ruler.along], ['inner-left', 0.25]); on.pointermove(at(x, 420)); assert.equal(ruler.along, 0.75); on.pointermove(at(x, 9999)); assert.equal(ruler.along, 1); on.pointerup(at(x, 420)); untouched(face(62), 'along the guide'); assert.ok(seen.looks >= 4); // the slider on the page follows
  ruler.lookAt(0.5); glass.pointermove(at(0, 50)); assert.equal(ruler.along, 0.5); // nothing is held yet
  glass.pointerdown(at(0, 50)); glass.pointermove(at(30, 106)); close(ruler.along, 0.5 - 56 / (560 * 2)); ruler.setZoom(5); glass.pointermove(at(30, 50)); close(ruler.along, 0.45 + 56 / (560 * 5)); glass.pointerup(at(30, 50)); const stays = ruler.along; glass.pointermove(at(30, 90)); assert.equal(ruler.along, stays);
  ruler.select('outer-top'); ruler.lookAt(0.5); glass.pointerdown(at(100, 50)); glass.pointermove(at(60, 90)); close(ruler.along, 0.5 + 40 / (400 * 5)); glass.pointercancel(at(60, 90)); untouched(face(62), 'in the magnifier');
  on.pointerdown(at(x, 140)); on.pointermove(at(x + 8, 280)); assert.equal(ruler.along, 0.5); assert.notDeepEqual(ruler.value(), face(62)); // across the guide is an edit, and the magnifier comes along
});
test('placing the corners changes nothing until it is applied, and can be called off', async () => {
  const { ruler, seen, at, on, key, untouched } = await opened('pins', face(62)); assert.deepEqual([ruler.mode, ruler.isFlattened, ruler.cornersValid, ruler.applyFlatten().ok, seen.looks], ['measure', false, false, false, 0]);
  ruler.startFlatten(); assert.deepEqual([ruler.mode, ruler.activeCorner, ruler.cornersValid, seen.looks], ['flatten', 'tl', true, 1]); ruler.nudge(5); ruler.rotate(5); ruler.nudgeCorner(3, 3); key('ArrowLeft'); key('ArrowDown', true);
  on.pointerdown(at(200, 280)); on.pointermove(at(210, 290)); assert.equal(ruler.activeCorner, 'tl'); on.pointerdown(at(368 - 25, 44.8)); assert.equal(ruler.activeCorner, 'tl'); // no pin that close for a mouse
  on.pointerdown(at(368 - 25, 44.8, 'touch')); assert.equal(ruler.activeCorner, 'tr'); on.pointermove(at(300, 90, 'touch')); on.pointerup(at(300, 90)); untouched(face(62), 'while placing'); seen.looks = 0; ruler.cancelFlatten(); assert.equal(seen.looks, 1); assert.deepEqual([ruler.mode, ruler.isFlattened], ['measure', false]); untouched(face(62), 'called off');
  ruler.removeFlatten(); untouched(face(62), 'nothing to remove'); ruler.nudge(1); assert.notDeepEqual(ruler.value(), face(62)); // measuring goes on
});
test('applying the corners starts the guides over on the flat card, and removing them starts over on the photo', async () => {
  const saved = { ...face(62, 50, 4), photo_id: 'flat' }, { ruler, seen, at, on, key } = await opened('flat', saved); ruler.startFlatten();
  on.pointerdown(at(32, 44.8)); on.pointermove(at(72, 72.8)); on.pointerup(at(72, 72.8)); key('ArrowRight'); key('ArrowUp', true); ruler.selectCorner('br'); ruler.nudgeCorner(999, 999); // one photo pixel is 1/1000 and 1/1400
  assert.deepEqual([ruler.applyFlatten(), ruler.mode, ruler.isFlattened, seen.edits], [{ ok: true }, 'measure', true, 1]);
  assert.deepEqual(ruler.value(), { photo_id: 'flat', rotation_deg: 0, outer: { left: 0.05, right: 0.95, top: 0.05, bottom: 0.95 }, inner: { left: 0.11, right: 0.89, top: 0.11, bottom: 0.89 }, corners: { tl: [0.181, 0.122857], tr: [0.92, 0.08], br: [1, 1], bl: [0.08, 0.92] } });
  ruler.startFlatten(); assert.equal(ruler.activeCorner, 'tl'); ruler.nudgeCorner(1, 0); ruler.applyFlatten(); assert.deepEqual(ruler.value().corners.tl, [0.182, 0.122857]); // edited from where they were
  ruler.startFlatten(); ruler.removeFlatten(); const now = ruler.value(); assert.deepEqual([ruler.mode, ruler.isFlattened, 'corners' in now, now.rotation_deg, now.outer.left, now.inner.right, seen.edits], ['measure', false, false, 0, 0.04, 0.9, 3]);
});
test('corners that fold in or cross are not applied, and the pins stay where they are to be put right', async () => {
  const { ruler, at, on, untouched } = await opened('fold', face(62)); ruler.startFlatten(); on.pointerdown(at(32, 44.8)); on.pointermove(at(300, 400)); assert.equal(ruler.cornersValid, false);
  const no = ruler.applyFlatten(); assert.equal(no.ok, false); assert.match(no.error, /without crossing/); assert.equal(ruler.mode, 'flatten'); untouched(face(62), 'refused');
  on.pointermove(at(40, 50)); on.pointerup(at(40, 50)); assert.equal(ruler.cornersValid, true); ruler.nudgeCorner(700, 980); assert.equal(ruler.cornersValid, false); ruler.nudgeCorner(-700, -980); assert.equal(ruler.applyFlatten().ok, true);
  // Just valid as placed, just not once rounded to what is stored: never applied, or the server and the readout would refuse it.
  const thin = { tl: [0, 0], tr: [0.0999994, 0], br: [0.0999994, 0.0500004], bl: [0, 0.5] }; assert.ok(isValidCorners(thin)); const edge = (await opened('thin', { ...face(62), corners: thin })).ruler; edge.startFlatten(); assert.deepEqual([edge.cornersValid, edge.applyFlatten().ok], [false, false]);
});
test('a photo that was flattened before opens measured and flat, also when that was done elsewhere', async () => {
  const corners = { tl: [0.1, 0.1], tr: [0.9, 0.15], br: [0.95, 0.9], bl: [0.05, 0.9] }, flat = { ...face(58), corners }, { ruler, untouched } = await opened('saved', flat); assert.deepEqual([ruler.mode, ruler.isFlattened], ['measure', true]); untouched(flat, 'opened');
  ruler.sync('saved', face(50)); assert.equal(ruler.isFlattened, false); ruler.sync('saved', flat); assert.equal(ruler.isFlattened, true); untouched(flat, 'synced'); ruler.startFlatten(); const p = ruler.load('next', '/next'); assert.deepEqual([ruler.mode, ruler.isFlattened], ['measure', false]); pictures['/next'].show(); await p; assert.equal(ruler.mode, 'measure');
});

const CORNERS = { tl: [0.1, 0.1], tr: [0.9, 0.15], br: [0.95, 0.9], bl: [0.05, 0.9] };
/** A page to flatten on. made counts the flattened pictures; with broken set there is no memory for another one. */
function flatPage(t) {
  const page = { made: 0, broken: false }; t.after(() => { delete globalThis.document; delete globalThis.ImageData; });
  globalThis.ImageData = class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };
  globalThis.document = { createElement: () => { const c = { getContext: () => ({ drawImage() {}, getImageData: (x, y, w, h) => { if (page.broken) throw new RangeError('out of memory'); return { data: new Uint8ClampedArray(w * h * 4).fill(200) }; }, putImageData(image) { c.image = image; page.made++; } }) }; return c; } };
  return page;
}
/** A canvas that takes up space on screen and remembers what is drawn on it: [what, ...numbers]. */
function screen(width, height) {
  const el = canvas(), calls = []; el.clientWidth = width; el.clientHeight = height; el.calls = calls;
  el.getContext = () => new Proxy({}, { get: (_, name) => (...args) => { if (['drawImage', 'translate', 'strokeRect'].includes(name)) calls.push([name, ...args]); }, set: () => true });
  el.last = (name) => calls.findLast(([n]) => n === name)?.slice(1); return el;
}
async function onScreen(id, saved, ...more) { const el = screen(0, 0), glass = screen(260, 112), ruler = createRuler({ canvas: el, loupe: glass, onChange() {} }), p = ruler.load(id, `/${id}`, saved, ...more); pictures[`/${id}`].show(); await p; return { ruler, el, glass }; }
const nearly = (got, want, why) => { assert.equal(got?.length, want.length, why); got.forEach((n, i) => assert.ok(Math.abs(n - want[i]) < 1e-6, `${why}: ${got} is not ${want}`)); };
test('the magnifier shows the spot it looks at, and a frame on the photo shows which part that is', async () => {
  const { ruler, el, glass } = await onScreen('glass', face(62)), [W, H] = [400, 560]; // the photo as it is on screen
  const shows = (x, y, zoom, why) => { // the picture is drawn around its own middle, so that is where the pen is moved to
    nearly(glass.last('drawImage').slice(1), [-W * zoom / 2, -H * zoom / 2, W * zoom, H * zoom], `${why}, size`); nearly(glass.last('translate'), [130 - x * W * zoom + W * zoom / 2, 56 - y * H * zoom + H * zoom / 2], `${why}, place`);
    nearly(el.last('strokeRect'), [x * W - 130 / zoom, y * H - 56 / zoom, 260 / zoom, 112 / zoom], `${why}, frame`);
  };
  const { outer, inner } = face(62); shows(outer.left, 1 / 3, 3, 'at first'); ruler.lookAt(0.9); shows(outer.left, 0.9, 3, 'further along'); ruler.setZoom(5); shows(outer.left, 0.9, 5, 'closer'); ruler.select('inner-bottom'); shows(2 / 3, inner.bottom, 5, 'a guide that lies flat');
  ruler.setZoom(2); ruler.startFlatten(); el.calls.length = 0; ruler.selectCorner('br'); nearly(glass.last('drawImage').slice(1), [130 - 0.92 * W * 2, 56 - 0.92 * H * 2, W * 2, H * 2], 'a pin'); assert.equal(el.last('strokeRect'), undefined);
});
test('the guides lie on the flattened picture, which is made once for each set of corners and never stands in for the photo', async (t) => {
  const page = flatPage(t);
  const { ruler, el, glass } = await onScreen('warp', face(62)), shown = () => el.last('drawImage')[0], photo = shown(), isFlat = () => { assert.notEqual(shown(), photo); assert.equal(glass.last('drawImage')[0], shown()); assert.deepEqual([shown().image.width, shown().image.height], [shown().width, shown().height]); return shown(); };
  ruler.startFlatten(); ruler.nudgeCorner(20, 20); assert.deepEqual([shown(), page.made], [photo, 0]); assert.ok(ruler.applyFlatten().ok); const first = isFlat(); assert.equal(page.made, 1);
  const before = ruler.value().outer.left; ruler.nudge(1); assert.ok(Math.abs(ruler.value().outer.left - before - 1 / first.width) < 1e-6); ruler.rotate(1); assert.deepEqual([shown(), page.made], [first, 1]); // a step is one pixel of the flat picture
  ruler.startFlatten(); assert.equal(shown(), photo); ruler.cancelFlatten(); assert.deepEqual([shown(), page.made], [first, 1]); ruler.removeFlatten(); assert.deepEqual([shown(), glass.last('drawImage')[0]], [photo, photo]);
  // Saved elsewhere: another set of corners, then only other guides on the same ones, then none.
  const flat = { ...face(58), corners: CORNERS }; ruler.sync('warp', flat); const second = isFlat(); assert.equal(page.made, 2); ruler.sync('warp', { ...flat, rotation_deg: 2 }); assert.deepEqual([shown(), page.made], [second, 2]); ruler.sync('warp', face(50)); assert.equal(shown(), photo);
  const again = await onScreen('warp2', flat); assert.equal(page.made, 3); assert.ok(again.el.last('drawImage')[0].image); // opened with saved corners: flat from the first time it is drawn
  assert.ok(again.el.calls.filter(([n]) => n === 'drawImage').every(([, what]) => what.image));
  ruler.startFlatten(); page.broken = true; const was = ruler.value(), no = ruler.applyFlatten(); assert.deepEqual([no.ok, ruler.mode, ruler.value()], [false, 'flatten', was]); // never flat guides on the photo
  await assert.rejects(onScreen('warp3', flat)); page.broken = false; assert.ok(ruler.applyFlatten().ok); isFlat();
});
test('after flattening, or taking it back, the guides wait to be moved before they count as measured', async () => {
  const { ruler, at, on, key } = await opened('wait', face(62)), flatten = () => { ruler.startFlatten(); assert.ok(ruler.applyFlatten().ok); assert.equal(ruler.needsMeasure, true); }; assert.equal(ruler.needsMeasure, false);
  const x = () => 400 * ruler.value().outer.left;
  for (const [why, measure] of Object.entries({ nudge: () => ruler.nudge(1), key: () => key('ArrowRight'), rotate: () => ruler.rotate(1), drag: () => { on.pointerdown(at(x(), 187)); on.pointermove(at(x() + 5, 187)); on.pointerup(at(0, 0)); } })) { flatten(); measure(); assert.equal(ruler.needsMeasure, false, why); }
  flatten(); ruler.lookAt(0.8); ruler.setZoom(5); ruler.select('outer-left'); on.pointerdown(at(x(), 187)); on.pointermove(at(x(), 300)); on.pointerup(at(x(), 300)); ruler.startFlatten(); ruler.nudgeCorner(2, 2); ruler.cancelFlatten(); assert.equal(ruler.needsMeasure, true); // looking is not measuring
  ruler.nudge(1); ruler.removeFlatten(); assert.equal(ruler.needsMeasure, true); const draft = ruler.value(), open = async (id, ...more) => { const p = ruler.load(id, `/${id}`, ...more); assert.equal(ruler.needsMeasure, true, 'until it is open'); pictures[`/${id}`].show(); await p; return ruler.needsMeasure; };
  assert.equal(await open('back', face(50), draft, true), true); assert.deepEqual(ruler.value(), draft); assert.equal(await open('done', face(50), draft, false), false); flatten(); assert.equal(await open('saved', face(50)), false); flatten(); ruler.sync('saved', face(61)); assert.equal(ruler.needsMeasure, false);
});
test('a second finger never takes over, and a drag stays with what it grabbed', async () => {
  const { ruler, at, on, glass, untouched } = await opened('two', face(62)), second = (x, y) => ({ ...at(x, y, 'touch'), pointerId: 2 }), pins = () => { ruler.applyFlatten(); return ruler.value().corners; };
  const x = 400 * 0.062; on.pointerdown(at(x, 140)); on.pointerdown(second(400 * face(62).inner.right, 373)); on.pointermove(second(200, 373)); on.pointerup(second(200, 373)); assert.equal(ruler.active, 'inner-left'); untouched(face(62), 'the second finger');
  ruler.select('outer-top'); on.pointermove(at(x + 8, 280)); const now = ruler.value(); assert.equal(now.inner.left, 0.082); assert.deepEqual([now.outer, now.inner.right], [face(62).outer, face(62).inner.right]); on.pointerup(at(x + 8, 280)); on.pointermove(at(x + 90, 280)); assert.deepEqual(ruler.value(), now);
  ruler.select('inner-left'); ruler.lookAt(0.5); glass.pointerdown(at(50, 50)); glass.pointerdown(second(50, 90)); glass.pointermove(second(50, 20)); assert.equal(ruler.along, 0.5); glass.pointerup(second(50, 20)); glass.pointermove(at(50, 106)); close(ruler.along, 0.5 - 56 / (560 * 3)); glass.lostpointercapture(at(50, 106)); glass.pointerdown(second(50, 50)); glass.pointermove(second(50, 106)); close(ruler.along, 0.5 - 112 / (560 * 3));
  ruler.startFlatten(); on.pointerdown(at(32, 44.8)); on.pointerdown(second(368, 44.8)); assert.equal(ruler.activeCorner, 'tl'); on.pointermove(second(200, 200)); ruler.selectCorner('br'); on.pointermove(at(72, 72.8)); on.lostpointercapture(at(72, 72.8)); on.pointermove(at(150, 150));
  on.pointerdown(second(368, 44.8)); assert.equal(ruler.activeCorner, 'tr'); assert.deepEqual(pins(), { tl: [0.18, 0.13], tr: [0.92, 0.08], br: [0.92, 0.92], bl: [0.08, 0.92] }); // free again, even for a pointer that was only lost
});
test('the photo and the magnifier take one pointer between them, whichever was held first', async () => {
  const { ruler, at, on, glass, untouched } = await opened('both', face(62)), second = (x, y) => ({ ...at(x, y, 'touch'), pointerId: 2 }), x = 400 * 0.062;
  on.pointerdown(at(x, 140)); glass.pointerdown(second(50, 50)); glass.pointermove(second(50, 106)); assert.equal(ruler.along, 0.25); on.pointermove(at(x, 280)); glass.pointermove(second(50, 20)); assert.equal(ruler.along, 0.5); glass.pointerup(second(50, 20)); on.pointerup(at(x, 280)); untouched(face(62), 'the photo first');
  glass.pointerdown(at(50, 50)); on.pointerdown(second(400 * face(62).inner.right, 373)); on.pointermove(second(200, 373)); assert.deepEqual([ruler.active, ruler.along], ['inner-left', 0.5]); glass.pointermove(at(50, 106)); close(ruler.along, 0.5 - 56 / (560 * 3)); on.pointerup(second(200, 373)); untouched(face(62), 'the magnifier first');
  glass.pointerup(at(50, 106)); on.pointerdown(second(x, 140)); on.pointermove(second(x + 8, 140)); assert.equal(ruler.value().inner.left, 0.082); // free again
});
/** The page's own functions, as they are in app.js, with a ruler behind them. */
function rulerPage(card) {
  const lines = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8').split(/\r?\n/), own = (name) => { const from = lines.findIndex((l) => new RegExp(`^(function|const) ${name}\\b`).test(l)); assert.ok(from >= 0, name); const to = /[;}]$/.test(lines[from]) ? from : lines.findIndex((l, i) => i > from && l.startsWith('}')); return lines.slice(from, to + 1).join('\n'); };
  const els = { '#canvas': canvas(), '#loupe': canvas() }, controls = [{}, {}], $ = (s) => (els[s] ??= { replaceChildren() {} }), $$ = (s) => (s.startsWith('#ruler ') ? controls : []), sent = [];
  const page = new Function('createRuler', 'measureFace', '$', '$$', 'card', 'sent', `const ui = { face: 'front', busy: new Set(), drafts: new Map(), shown: null }, drawn = new WeakMap(), put = (el, html) => { el.innerHTML = html; }, drawMode = () => {}, drawCeiling = () => {}, toast = () => {};
    const act = (name, work) => work(), patch = async (id, body) => { sent.push(body); card.centering = body.centering; };
    ${['esc', 'ruler', 'facePhoto', 'currentFace', 'drawRuler', 'drawReadout', 'saveCentering'].map(own).join('\n')}
    return { ui, ruler, drawRuler, drawReadout, saveCentering };`)(createRuler, measureFace, $, $$, card, sent);
  return { ...page, $, sent, controls, turn: async (side) => { page.ui.face = side; page.drawRuler(); pictures[card.photos.find((p) => p.slot === side).url].show(); await new Promise(setImmediate); } };
}
test('corners saved elsewhere that cannot be shown here: an error in place of their ratios, and nothing to edit until they can', async (t) => {
  const world = flatPage(t), card = { centering: { mode: 'measured', front: face(62) }, photos: [{ id: 'S', slot: 'front', url: '/S' }] }, page = rulerPage(card), { ruler, $ } = page, el = $('#canvas'), glass = $('#loupe'), flat = { ...face(58), corners: CORNERS };
  const news = (front) => { card.centering = { mode: 'measured', front }; page.drawRuler(); return $('#readout').innerHTML; }, off = () => [...page.controls.map((c) => c.disabled), $('#saveCentering').disabled], at = (x, y) => ({ pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y });
  await page.turn('front'); assert.match($('#readout').innerHTML, /62 \/ 38/); assert.deepEqual(off(), [false, false, true]); ruler.startFlatten(); world.broken = true;
  const shown = news(flat); assert.match(shown, /^<p class="err" role="alert">Saved flatten corners could not be rendered/); assert.doesNotMatch(shown, /58|PSA/); assert.deepEqual(off(), [true, true, true]); assert.equal(ruler.mode, 'measure'); // where the error can be seen
  assert.equal(ruler.sync('S', flat), false); assert.ok(ruler.syncError); const { along } = ruler;
  ruler.nudge(1); ruler.rotate(3); ruler.startFlatten(); ruler.removeFlatten(); el.on.keydown({ key: 'ArrowRight', preventDefault() {} }); el.on.pointerdown(at(400 * 0.062, 140)); el.on.pointermove(at(60, 200)); glass.on.pointerdown(at(50, 50)); glass.on.pointermove(at(50, 100));
  assert.deepEqual([ruler.value(), ruler.mode, ruler.along, page.ui.drafts.size], [face(62), 'measure', along, 0]); await page.saveCentering(); assert.equal(page.sent.length, 0);
  assert.match(news(face(62)), /62 \/ 38/); assert.deepEqual([ruler.syncError, off()], [null, [false, false, true]]); // back to what is on screen anyway
  assert.match(news(flat), /role="alert"/); world.broken = false; assert.match(news(flat), /58 \/ 42/); assert.deepEqual([ruler.syncError, ruler.isFlattened, ruler.value(), off()], [null, true, flat, [false, false, true]]); ruler.nudge(1); assert.equal(page.ui.drafts.size, 1);
  page.ui.drafts.clear(); world.broken = true; assert.equal(ruler.sync('S', { ...flat, corners: { ...CORNERS, tl: [0.2, 0.1] } }), false); const p = ruler.load('T', '/T'); assert.equal(ruler.syncError, null); pictures['/T'].show(); await p; ruler.nudge(1); assert.notEqual(ruler.value().outer.left, 0.04); // another photo starts clean
});
test('the page shows no ratio and saves nothing until a guide was moved on the new frame, also after looking at the other side', async () => {
  const { ruler, turn, sent, $, ...page } = rulerPage({ centering: { mode: 'measured', front: face(62) }, photos: [{ id: 'F', slot: 'front', url: '/F' }, { id: 'B', slot: 'back', url: '/B' }] });
  const waits = async (why) => { assert.match($('#readout').innerHTML, /Guides reset for the new frame/, why); assert.deepEqual([$('#saveCentering').disabled, $('#saveCentering').textContent], [true, 'Move guides to measure'], why); await page.saveCentering(); assert.equal(sent.length, 0, why); };
  await turn('front'); assert.match($('#readout').innerHTML, /62 \/ 38/); ruler.startFlatten(); ruler.applyFlatten(); await waits('applied'); page.drawRuler(); await waits('after news from the server'); await turn('back'); assert.match($('#readout').innerHTML, /Move the guides to see/); await turn('front'); assert.equal(ruler.isFlattened, true); await waits('back on this side');
  ruler.removeFlatten(); await waits('taken back'); ruler.startFlatten(); ruler.applyFlatten(); ruler.nudge(1); assert.match($('#readout').innerHTML, /PSA .*not saved/); assert.deepEqual([$('#saveCentering').disabled, $('#saveCentering').textContent], [false, 'Save front centering']);
  await page.saveCentering(); page.drawReadout(); assert.deepEqual(sent[0].centering.front, { ...ruler.value(), photo_id: 'F' }); assert.ok(sent[0].centering.front.corners); assert.deepEqual([page.ui.drafts.size, $('#saveCentering').textContent], [0, 'Centering saved']);
});
