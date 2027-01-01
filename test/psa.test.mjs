import test from 'node:test';
import assert from 'node:assert/strict';
import { assessCentering, assessCoverage, ceilingFor, measureFace, readCentering, reconcileEvaluation } from '../src/psa.mjs';
import { face, visionAnswer } from '../support/helpers.mjs';

const shots = (...slots) => slots.map((slot, i) => ({ id: `p${i}`, slot })), BASE = shots('front', 'back'), STANDARD = shots('front', 'back', 'corner_closeup'), FULL = shots('front', 'back', 'front_angled', 'edge_side', 'corner_closeup');
const measured = (front, back) => ({ mode: 'measured', ...(front && { front }), ...(back && { back }) });
const reconcile = (ranges, more = {}) => { const { quality, cannot_verify, ...rest } = more; return reconcileEvaluation({ vision: visionAnswer(ranges, { ...(quality && { photo_quality: { blur_detected: false, glare_detected: false, notes: '', ...quality } }), ...(cannot_verify && { cannot_verify }) }), centering: { mode: 'unmeasured' }, photos: FULL, ...rest }); };
const span = (r) => [r.approx_min, r.approx_max];

test('every PSA centering limit, on it and just past it', () => {
  for (const [grade, front] of [[10, 55], [9, 60], [8, 65], [7, 70], [6, 80], [5, 85], [3, 90]]) assert.equal(ceilingFor('front', front), grade, `front ${front}`);
  for (const [past, grade] of [[55.1, 9], [60.1, 8], [65.1, 7], [70.1, 6], [80.1, 5], [85.1, 3], [90.1, 3], [99, 3]]) assert.equal(ceilingFor('front', past), grade, `front ${past}`);
  for (const [back, grade] of [[50, 10], [75, 10], [75.1, 9], [90, 9], [90.1, 3]]) assert.equal(ceilingFor('back', back), grade, `back ${back}`);
});
test('ratios come from the raw guides, one decimal, always adding up to 100', () => {
  assert.deepEqual(measureFace(face(60, 45), 'front'), { lr: [60, 40], tb: [45, 55], worst: 60, ceiling: 9 });
  const third = { rotation_deg: -2.5, outer: { left: 0.1, right: 0.9, top: 0.05, bottom: 0.95 }, inner: { left: 0.12, right: 0.86, top: 0.08, bottom: 0.92 } }, m = measureFace(third, 'back');
  assert.deepEqual([m.lr, m.tb, m.worst], [[33.3, 66.7], [50, 50], 66.7]);
  for (let i = 2; i <= 98; i++) { const { lr } = measureFace(face(i, 50), 'front'); assert.equal((lr[0] * 10 + lr[1] * 10) / 10, 100); }
  assert.deepEqual(measureFace(face(40, 50), 'front').worst, 60); // the larger share counts, whichever side it is on
});
test('front only, back only, both: the stricter side wins, and an unmeasured side is named', () => {
  const front = assessCentering(measured(face(60))); assert.deepEqual([front.front_worst, front.back_worst, front.centering_ceiling, front.off_center_qualifier_risk], [60, null, 9, false]); assert.match(front.notes.join(), /Back centering is not measured/);
  const back = assessCentering(measured(null, face(80))); assert.deepEqual([back.front_worst, back.back_worst, back.centering_ceiling], [null, 80, 9]); assert.match(back.notes.join(), /Front centering is not measured/);
  assert.deepEqual([assessCentering(measured(face(50), face(80))).centering_ceiling, assessCentering(measured(face(68), face(50))).centering_ceiling, assessCentering(measured(face(50), face(70))).centering_ceiling], [9, 7, 10]); assert.deepEqual(assessCentering(measured(face(50), face(50))).notes, []);
  for (const c of [measured(face(91)), measured(face(50), face(50, 8))]) { const r = assessCentering(c); assert.deepEqual([r.centering_ceiling, r.off_center_qualifier_risk], [3, true]); }
  assert.equal(assessCentering(measured(face(90))).off_center_qualifier_risk, false);
});
test('borderless and unmeasured cards have no ceiling', () => {
  for (const mode of ['borderless', 'unmeasured']) { const r = assessCentering({ mode, front: face(90) }); assert.deepEqual([r.mode, r.centering_ceiling, r.front, r.off_center_qualifier_risk], [mode, null, null, false]); }
  assert.match(assessCentering({ mode: 'borderless' }).notes[0], /no printed border/); assert.equal(assessCentering(undefined).mode, 'unmeasured'); assert.deepEqual(readCentering({ mode: 'borderless', front: 'x', extra: 1 }), { mode: 'borderless' });
});
test('guides that make no sense are refused, so nothing is ever divided by zero', () => {
  const bad = (change) => { const f = face(); change(f); assert.throws(() => readCentering(measured(f)), RangeError, JSON.stringify(f)); };
  for (const v of [NaN, Infinity, -0.1, 1.1, '0.1', null, undefined]) bad((f) => { f.inner.left = v; });
  for (const v of [15.1, -16, NaN, '3', undefined]) bad((f) => { f.rotation_deg = v; });
  bad((f) => { f.inner.left = f.outer.left; }); bad((f) => { f.inner.bottom = f.outer.bottom; }); bad((f) => { f.inner.left = 0.0019; }); bad((f) => { f.inner.left = 0.96; }); bad((f) => { f.outer.left = 0.2; }); bad((f) => { f.inner.top = f.inner.bottom; }); bad((f) => { delete f.outer; }); bad((f) => { f.inner = null; });
  for (const c of [null, [], {}, { mode: 'other' }, { mode: 'measured' }, { mode: 'measured', front: null }, { mode: 'measured', front: [] }]) assert.throws(() => readCentering(c), RangeError, JSON.stringify(c));
  const thin = face(); Object.assign(thin.outer, { left: 0.1 }); Object.assign(thin.inner, { left: 0.102 }); assert.ok(readCentering(measured(thin))); // exactly the smallest border, decimals and all
  assert.deepEqual(readCentering(measured({ ...face(), junk: 1 })), measured(face())); assert.equal(readCentering(measured({ ...face(), photo_id: 'p1' })).front.photo_id, 'p1'); for (const v of ['', 5, null, {}]) bad((f) => { f.photo_id = v; }); assert.ok(readCentering(measured(face(50, 50, 15))));
});
test('the corners of a flattened photo: kept as they are, left out when there are none, and refused when nothing usable is between them', () => {
  const corners = { tl: [0.2, 0.1], tr: [0.85, 0.15], br: [1, 0.9], bl: [0, 0.95] }, c = measured({ ...face(60), corners: { ...corners, junk: 1 } });
  assert.deepEqual(readCentering(c), measured({ ...face(60), corners })); assert.equal(assessCentering(c).front_worst, 60); assert.ok(!('corners' in readCentering(measured(face())).front)); assert.ok(!('corners' in readCentering(measured({ ...face(), corners: undefined })).front));
  const box = (l, t, r, b) => ({ tl: [l, t], tr: [r, t], br: [r, b], bl: [l, b] }), { bl, ...three } = corners;
  for (const [why, bad] of Object.entries({
    null: null, text: 'x', list: [], 'a corner missing': three, 'not a pair': { ...corners, tl: 0.2 }, 'three numbers': { ...corners, tl: [0.2, 0.1, 0] }, 'below 0': { ...corners, tl: [-0.01, 0.1] }, 'above 1': { ...corners, br: [1.01, 0.9] }, NaN: { ...corners, tl: [NaN, 0.1] }, Infinity: { ...corners, tl: [0.2, Infinity] }, 'text number': { ...corners, tl: ['0.2', 0.1] },
    'counter-clockwise': { tl: corners.tr, tr: corners.tl, br: corners.bl, bl: corners.br }, 'bow tie': { ...corners, br: corners.bl, bl: corners.br }, 'folded in': { ...corners, br: [0.4, 0.4] }, 'on one line': { tl: [0.1, 0.1], tr: [0.5, 0.1], br: [0.9, 0.1], bl: [0.1, 0.9] }, 'nearly on one line': { tl: [0.1, 0.1], tr: [0.5, 0.1], br: [0.9, 0.105], bl: [0.1, 0.9] },
    tiny: box(0.5, 0.5, 0.55, 0.55), 'small, though every corner turns enough': box(0.5, 0.5, 0.59, 0.59), 'one spot': box(0.5, 0.5, 0.5, 0.5),
  })) assert.throws(() => readCentering(measured({ ...face(), corners: bad })), RangeError, why);
  assert.ok(readCentering(measured({ ...face(), corners: box(0.5, 0.5, 0.61, 0.61) })));
});

test('coverage: what the photos show, and a blind spot for every kind that is missing', () => {
  const tier = (...s) => assessCoverage(shots(...s)).tier; assert.deepEqual([tier(), tier('front'), tier('back', 'edge_side', 'corner_closeup', 'front_angled')], ['incomplete', 'incomplete', 'incomplete']); assert.equal(tier('front', 'back'), 'baseline');
  for (const s of ['front_angled', 'back_angled', 'edge_side', 'corner_closeup']) assert.equal(tier('front', 'back', s), 'standard', s); assert.equal(tier('front', 'back', 'front_angled', 'back_angled', 'edge_side'), 'standard'); for (const s of ['front_angled', 'back_angled']) assert.equal(tier('front', 'back', s, 'edge_side', 'corner_closeup'), 'thorough');
  const missing = (list, foil) => assessCoverage(list, foil).missing_coverage; assert.equal(missing(BASE).length, 4); assert.match(missing(BASE).join(), /gloss scratches.*back.*dents.*whitening/); assert.equal(missing(FULL).length, 1); assert.match(missing(FULL)[0], /angled back/);
  assert.match(missing(BASE, true).at(-1), /Foil/); assert.equal(missing(FULL, true).length, 1); assert.equal(missing([]).length, 6);
});

test('the weakest pillar sets the range', () => {
  assert.deepEqual(span(reconcile({ corners: [6, 8], surface: [7, 7] })), [6, 7]); assert.deepEqual(span(reconcile({})), [9, 10]);
  const r = reconcile({ corners: [5, 9], edges: [6, 7] }); assert.deepEqual([span(r), r.centering_capped, r.centering_ceiling], [[5, 7], false, null]);
});
test('measured centering can only lower the range, and says so', () => {
  let r = reconcile({}, { centering: measured(face(64)) }); assert.deepEqual([span(r), r.centering_capped, r.centering_ceiling], [[8, 8], true, 8]); // both ends were above the ceiling
  r = reconcile({ corners: [4, 6] }, { centering: measured(face(50)) }); assert.deepEqual([span(r), r.centering_capped], [[4, 6], false]);
  r = reconcile({}, { centering: measured(face(95)) }); assert.deepEqual([span(r), r.off_center_qualifier_risk, r.guidance], [[3, 3], true, 'visible_wear']); assert.equal(reconcile({}, { centering: { mode: 'borderless' } }).centering_ceiling, null);
});
test('always 1 <= min <= max <= 10 in whole numbers, whatever goes in', () => {
  const odd = [-5, 0, 1, 4.6, 7, 10, 99, NaN, undefined, '8'];
  for (const lo of odd) for (const hi of odd) for (const front of [50, 58, 72, 95]) for (const photos of [BASE, FULL]) { const r = reconcile({ corners: [lo, hi] }, { centering: measured(face(front)), photos }), [min, max] = span(r); assert.ok(Number.isInteger(min) && Number.isInteger(max) && min >= 1 && min <= max && max <= Math.min(10, r.centering_ceiling), JSON.stringify([lo, hi, front, min, max])); }
  assert.deepEqual(span(reconcileEvaluation({ vision: {}, centering: undefined, photos: FULL })), [1, 10]); // nothing was judged, so nothing is claimed
});
test('thin or blurry evidence never ends in a pinpoint 9 or 10', () => {
  const ten = { centering: [10, 10], corners: [10, 10], edges: [10, 10], surface: [10, 10] }, nine = { corners: [9, 9] };
  assert.deepEqual(span(reconcile(ten, { photos: BASE })), [9, 10]); assert.deepEqual(span(reconcile(nine, { photos: BASE })), [8, 9]); assert.deepEqual(span(reconcile(ten, { quality: { blur_detected: true } })), [9, 10]); assert.deepEqual(span(reconcile(ten, { quality: { glare_detected: true } })), [9, 10]);
  assert.deepEqual(span(reconcile(ten)), [10, 10]); assert.deepEqual(span(reconcile({ corners: [8, 8] }, { photos: BASE })), [8, 8]); assert.deepEqual(span(reconcile(ten, { photos: BASE, centering: measured(face(58)) })), [8, 9]);
});
test('readiness, guidance and what could not be checked', () => {
  assert.deepEqual([reconcile({}, { photos: BASE }).readiness, reconcile({}, { photos: STANDARD }).readiness, reconcile({}).readiness, reconcile({}, { quality: { blur_detected: true } }).readiness, reconcile({}, { photos: STANDARD, quality: { glare_detected: true } }).readiness], ['preliminary', 'moderate', 'thorough_approximate', 'preliminary', 'preliminary']);
  for (const [range, guidance, label] of [[[8, 9], 'strong_candidate', 'Strong Condition Candidate'], [[9, 10], 'strong_candidate'], [[7, 9], 'borderline', 'Borderline (Inspect Closer)'], [[8, 8], 'borderline'], [[5, 10], 'borderline'], [[7, 7], 'visible_wear', 'Visible Wear Detected'], [[1, 4], 'visible_wear']]) { const r = reconcile({ corners: range }); assert.equal(r.guidance, guidance, String(range)); if (label) assert.equal(r.guidance_label, label); }
  const own = assessCoverage(FULL).missing_coverage[0], r = reconcile({}, { cannot_verify: [own.toUpperCase(), 'Card stock', 'card stock.', ''] }); assert.deepEqual(r.cannot_verify, [own, 'Card stock']); assert.doesNotMatch(JSON.stringify(r), /high confidence/i);
});
