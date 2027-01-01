// PSA centering and the pre-screening rules. Pure functions, no I/O: the server and the browser ruler run this same file.
//
// Centering limits follow PSA's published grading standards, as of AS_OF. PSA calls them approximate and also weighs
// overall eye appeal, so a ceiling here is a guide and never a promise.
export const AS_OF = '2026-12-30';
export const SOURCE = 'https://www.psacard.com/gradingstandards';

/** The larger share of the worse axis, in percent, that each grade allows. Best grade first. */
export const CENTERING_LIMITS = [
  { grade: 10, front: 55, back: 75 },
  { grade: 9, front: 60, back: 90 },
  { grade: 8, front: 65, back: 90 },
  { grade: 7, front: 70, back: 90 },
  { grade: 6, front: 80, back: 90 },
  { grade: 5, front: 85, back: 90 },
  { grade: 4, front: 85, back: 90 },
  { grade: 3, front: 90, back: 90 },
];
/** Worse than 90/10 on either side: the ceiling stops here and an off-center (OC) qualifier becomes likely. */
const FLOOR = 3, QUALIFIER_ABOVE = 90;

export const SLOTS = ['front', 'back', 'front_angled', 'back_angled', 'edge_side', 'corner_closeup'];
export const BASELINE_SLOTS = ['front', 'back'];
/** Photos one card can hold. The server enforces it and the browser shows it. */
export const MAX_PHOTOS = 16;
export const PILLARS = ['centering', 'corners', 'edges', 'surface'];
export const MAX_ROTATION = 15, MIN_BORDER = 0.002;

// ---- centering ----
const round1 = (n) => Math.round(n * 10) / 10;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** Two borders as shares of their sum, one decimal, always adding up to 100. */
const split = (a, b) => { const first = round1((a / (a + b)) * 100); return [first, round1(100 - first)]; };

/** The card's corners in a photo taken at an angle, as [x, y] shares of the photo. In this order they go around the card clockwise. */
export const CORNER_KEYS = ['tl', 'tr', 'br', 'bl'];
const MIN_TURN = 0.005, MIN_AREA = 0.01;
/** True for a clockwise, bulging-out shape with no corner nearly flat: anything else has no usable flat picture. */
export function isValidCorners(corners) {
  if (!isObject(corners)) return false;
  const points = CORNER_KEYS.map((k) => corners[k]);
  if (!points.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n) && n >= 0 && n <= 1))) return false;
  // Twice the area of the triangle at each corner; positive is clockwise, because y grows downward.
  const turns = points.map((a, i) => { const b = points[(i + 1) % 4], c = points[(i + 2) % 4]; return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); });
  return turns.every((t) => t >= MIN_TURN) && (turns[0] + turns[2]) / 2 >= MIN_AREA;
}
export function readCorners(corners, bad) {
  if (!isValidCorners(corners)) bad('the four corners must go around the card clockwise, without crossing, folding in or lying too close together');
  return Object.fromEntries(CORNER_KEYS.map((k) => [k, [...corners[k]]]));
}

function readFace(face, name) {
  const bad = (why) => { throw new RangeError(`The ${name} centering guides are not valid: ${why}.`); };
  if (!isObject(face) || !isObject(face.outer) || !isObject(face.inner)) bad('both the card edges and the printed borders are needed');
  const { photo_id, rotation_deg, outer, inner, corners } = face;
  if (photo_id !== undefined && (typeof photo_id !== 'string' || !photo_id)) bad('the photo id must be text');
  if (!Number.isFinite(rotation_deg) || Math.abs(rotation_deg) > MAX_ROTATION) bad(`the rotation must be from -${MAX_ROTATION} to ${MAX_ROTATION} degrees`);
  const pick = (box) => Object.fromEntries(['left', 'right', 'top', 'bottom'].map((k) => {
    if (!Number.isFinite(box[k]) || box[k] < 0 || box[k] > 1) bad('every guide must be a number from 0 to 1');
    return [k, box[k]];
  }));
  const o = pick(outer), i = pick(inner);
  if (i.left >= i.right || i.top >= i.bottom) bad('the printed borders cross each other');
  // The tiny allowance is for decimals that do not survive a round trip, never for a border of zero.
  if ([i.left - o.left, o.right - i.right, i.top - o.top, o.bottom - i.bottom].some((w) => w < MIN_BORDER - 1e-9)) bad('the printed borders must sit inside the card edges');
  return { ...(photo_id && { photo_id }), rotation_deg, outer: o, inner: i, ...(corners !== undefined && { corners: readCorners(corners, bad) }) };
}

/** The centering object in the form it is stored; photo_id says which photo a face was measured on, and with corners its guides are shares of the flattened picture. Throws a RangeError that says what is wrong with it. */
export function readCentering(value) {
  if (!isObject(value) || !['unmeasured', 'borderless', 'measured'].includes(value.mode)) throw new RangeError('The centering mode must be unmeasured, borderless or measured.');
  if (value.mode !== 'measured') return { mode: value.mode };
  const out = { mode: 'measured' };
  for (const side of BASELINE_SLOTS) if (value[side] !== undefined && value[side] !== null) out[side] = readFace(value[side], side);
  if (!out.front && !out.back) throw new RangeError('Measure the front or the back first.');
  return out;
}

/** The best grade this worst-axis share still allows on this side. */
export const ceilingFor = (side, worst) => CENTERING_LIMITS.find((l) => worst <= l[side])?.grade ?? FLOOR;

/** Ratios and ceiling of one side, always worked out from the raw guides. */
export function measureFace(face, side) {
  const { outer, inner } = readFace(face, side);
  const lr = split(inner.left - outer.left, outer.right - inner.right), tb = split(inner.top - outer.top, outer.bottom - inner.bottom);
  const worst = Math.max(...lr, ...tb);
  return { lr, tb, worst, ceiling: ceilingFor(side, worst) };
}

/** What a stored centering object means. The ceiling is null when nothing could be measured. */
export function assessCentering(centering) {
  const c = readCentering(centering ?? { mode: 'unmeasured' });
  const front = c.front ? measureFace(c.front, 'front') : null, back = c.back ? measureFace(c.back, 'back') : null;
  const sides = [front, back].filter(Boolean), notes = [];
  if (c.mode === 'borderless') notes.push('Borderless or full-art card: there is no printed border to measure, so centering has to be judged by eye.');
  if (front && !back) notes.push('Back centering is not measured yet. It could lower this ceiling.');
  if (back && !front) notes.push('Front centering is not measured yet. It could lower this ceiling.');
  return {
    mode: c.mode, front, back,
    front_worst: front?.worst ?? null, back_worst: back?.worst ?? null,
    centering_ceiling: sides.length ? Math.min(...sides.map((s) => s.ceiling)) : null,
    off_center_qualifier_risk: sides.some((s) => s.worst > QUALIFIER_ABOVE),
    notes,
  };
}

// ---- photo coverage ----
const BLIND_SPOTS = [
  ['front', 'The front was not photographed, so nothing on it could be checked.'],
  ['back', 'The back was not photographed, so nothing on it could be checked.'],
  ['front_angled', 'No angled front photo: gloss scratches, print lines and small dimples on the front may not show.'],
  ['back_angled', 'No angled back photo: scratches, scuffs and indentations on the back may not show.'],
  ['edge_side', 'No side or edge photo: dents, warping, creases and lifting layers may not show.'],
  ['corner_closeup', 'No corner close-up: light whitening, softening or fraying on the corners may not show.'],
];
const FOIL_GLARE = 'Foil or chrome finish without an angled photo: glare can hide scratches and print lines on this kind of card.';

/** How much of the card the photos show, and what they leave out. */
export function assessCoverage(photos, isFoil = false) {
  const has = new Set(photos.map((p) => p.slot)), angled = has.has('front_angled') || has.has('back_angled');
  const side = has.has('edge_side'), corner = has.has('corner_closeup');
  const tier = !has.has('front') || !has.has('back') ? 'incomplete'
    : angled && side && corner ? 'thorough'
      : angled || side || corner ? 'standard' : 'baseline';
  const missing_coverage = BLIND_SPOTS.filter(([slot]) => !has.has(slot)).map(([, text]) => text);
  if (isFoil && !angled) missing_coverage.push(FOIL_GLARE);
  return { tier, missing_coverage };
}

// ---- putting it together ----
const clampGrade = (n, otherwise) => (Number.isFinite(n) ? Math.min(10, Math.max(1, Math.round(n))) : otherwise);
function readPillar(p) {
  const approx_max = clampGrade(p.approx_max, 10);
  return { ...p, approx_min: Math.min(clampGrade(p.approx_min, 1), approx_max), approx_max };
}
const GUIDANCE = { strong_candidate: 'Strong Condition Candidate', borderline: 'Borderline (Inspect Closer)', visible_wear: 'Visible Wear Detected' };
export const guidanceFor = (min, max) => (max <= 7 ? 'visible_wear' : max >= 9 && min >= 8 ? 'strong_candidate' : 'borderline');
function dedupe(lines) {
  const seen = new Set();
  return lines.filter((l) => { const k = l.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); return k && !seen.has(k) && seen.add(k); });
}

/**
 * The final range from what the model saw and what the ruler measured.
 *
 * This is this app's own pre-screening heuristic, not a PSA formula: the weakest of the four pillars sets the range,
 * measured centering can only lower it, and thin or blurry evidence never ends in a pinpoint 9 or 10.
 * Always true of the result: 1 <= approx_min <= approx_max <= 10, whole numbers.
 */
export function reconcileEvaluation({ vision, centering, photos, isFoil = false }) {
  const measured = assessCentering(centering), coverage = assessCoverage(photos, isFoil), { centering_ceiling } = measured;
  const pillars = Object.fromEntries(PILLARS.filter((k) => vision.pillars?.[k]).map((k) => [k, readPillar(vision.pillars[k])]));
  const seen = Object.values(pillars);
  const rawMax = Math.min(10, ...seen.map((p) => p.approx_max)), rawMin = seen.length ? Math.min(...seen.map((p) => p.approx_min)) : 1;

  const approx_max = Math.min(rawMax, centering_ceiling ?? 10);
  let approx_min = Math.min(rawMin, approx_max);
  const poorPhotos = !!vision.photo_quality?.blur_detected || !!vision.photo_quality?.glare_detected;
  const thin = poorPhotos || coverage.tier === 'baseline' || coverage.tier === 'incomplete';
  if (thin && approx_min === approx_max && approx_max >= 9) approx_min = approx_max - 1;

  const guidance = guidanceFor(approx_min, approx_max);
  return {
    approx_min, approx_max,
    centering_ceiling, centering_capped: approx_max < rawMax, off_center_qualifier_risk: measured.off_center_qualifier_risk,
    centering: measured, coverage,
    readiness: thin ? 'preliminary' : coverage.tier === 'thorough' ? 'thorough_approximate' : 'moderate',
    guidance, guidance_label: GUIDANCE[guidance],
    pillars,
    photo_quality: vision.photo_quality ?? null,
    summary: vision.summary ?? '',
    cannot_verify: dedupe([...coverage.missing_coverage, ...(vision.cannot_verify ?? [])]),
  };
}
