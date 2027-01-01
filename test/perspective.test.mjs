import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { CORNER_KEYS, measureFace } from '../src/psa.mjs';

// Browser code, as in ruler.test.mjs. Without a page there is no canvas, so the pixels are checked on plain arrays.
registerHooks({ resolve: (name, context, next) => (name === '/psa.mjs' ? next(new URL('../src/psa.mjs', import.meta.url).href, context) : next(name, context)) });
const { DEFAULT_CORNERS, FLATTEN_MARGIN, estimateFlatSize, flattenImage, projectPoint, solveHomography, warpPixels } = await import('../public/perspective.js');

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1], BG = [10, 10, 13, 255];
const rect = (w, h, m = 0) => [[m * w, m * h], [(1 - m) * w, m * h], [(1 - m) * w, (1 - m) * h], [m * w, (1 - m) * h]];
const near = (a, b, by, why) => a.forEach((n, i) => assert.ok(Math.abs(n - b[i]) < by, `${why}: ${a} is not ${b}`));
/** A picture whose color at each pixel is given by paint(x, y). */
const picture = (w, h, paint) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : paint((i >> 2) % w, Math.floor((i >> 2) / w))[i % 4]));
const pixel = (data, w, x, y) => [...data.slice((y * w + x) * 4, (y * w + x) * 4 + 4)];

test('the map back to the photo: identity, a known perspective, and every corner where it belongs', () => {
  near(solveHomography(rect(100, 140), rect(100, 140)), IDENTITY, 1e-9, 'identity');
  // Worked out by hand: (x, y) goes to (x, y) / (1 + y), so a square becomes a shape that narrows downward.
  const H = solveHomography([[1, 0], [2, 0], [1, 0.5], [0.5, 0.5]], [[1, 0], [2, 0], [2, 1], [1, 1]]); near(H, [1, 0, 0, 0, 1, 0, 0, 1, 1], 1e-9, 'known'); near(projectPoint(H, 3, 2), [1, 2 / 3], 1e-9, 'a point in between');
  for (const src of [[[520, 300], [1900, 410], [2150, 2700], [180, 2480]], [[0.2, 0.1], [0.85, 0.15], [1, 0.9], [0, 0.95]]]) for (const dst of [rect(1000, 1400, FLATTEN_MARGIN), rect(1, 1)]) { const G = solveHomography(src, dst); dst.forEach(([x, y], i) => near(projectPoint(G, x, y), src[i], 1e-6, `corner ${i}`)); }
});
test('a card whose horizon runs through the corner of the flat picture is flattened like any other', () => {
  const src = [[0.12, 0.12], [0.88, 0.12], [0.52, 0.88], [0.48, 0.88]], dst = [[0.05, 0.05], [0.95, 0.05], [0.95, 0.95], [0.05, 0.95]], H = solveHomography(src, dst);
  assert.ok(H); assert.ok(Math.abs(H[8]) < 1e-9, `${H[8]}`); assert.equal(projectPoint(H, 0, 0), null); dst.forEach(([x, y], i) => near(projectPoint(H, x, y), src[i], 1e-6, `corner ${i}`)); // the last number is 0, so it cannot be the one that is fixed at 1
  // In pixels too: red inside the card, blue around it.
  const quad = src.map(([x, y]) => [x * 200, y * 200]), toCard = solveHomography(rect(1, 1), quad), photo = picture(200, 200, (x, y) => { const at = projectPoint(toCard, x, y); return at?.every((n) => n >= 0 && n <= 1) ? [255, 0, 0] : [0, 0, 255]; });
  const flat = warpPixels(photo, 200, 200, 100, 100, solveHomography(quad, rect(100, 100, FLATTEN_MARGIN))); assert.deepEqual(pixel(flat, 100, 0, 0), BG);
  for (const [x, y] of [[10, 10], [90, 10], [50, 50], [20, 80], [80, 80]]) assert.deepEqual(pixel(flat, 100, x, y), [255, 0, 0, 255], `${x},${y}`);
});
test('no map for points that lie on one line or on one spot, and no place for a point on the horizon', () => {
  const ok = rect(1000, 1400), line = [[0, 0], [500, 500], [1000, 1000], [0, 1400]], spot = Array(4).fill([5, 5]), all = [[0, 0], [1, 1], [2, 2], [3, 3]];
  for (const bad of [line, spot, all, Array(4).fill([0, 0]), [[NaN, 0], ...ok.slice(1)]]) { assert.equal(solveHomography(ok, bad), null, `dst ${bad}`); assert.equal(solveHomography(bad, ok), null, `src ${bad}`); }
  const H = [1, 0, 0, 0, 1, 0, -0.01, 0, 1]; for (const x of [100, 100 + 1e-5, NaN]) assert.equal(projectPoint(H, x, 5), null); assert.deepEqual(projectPoint(IDENTITY, 3, 4), [3, 4]);
});
test('warping: the same picture, one shifted by half a pixel, and the background wherever there is no photo', () => {
  const src = picture(6, 5, (x, y) => [x * 40, y * 50, 7]); assert.deepEqual(warpPixels(src, 6, 5, 6, 5, IDENTITY), src);
  const half = warpPixels(src, 6, 5, 6, 5, [1, 0, 0.5, 0, 1, 0.5, 0, 0, 1]); assert.deepEqual([pixel(half, 6, 0, 0), pixel(half, 6, 3, 2)], [[20, 25, 7, 255], [140, 125, 7, 255]]); assert.deepEqual([pixel(half, 6, 5, 0), pixel(half, 6, 0, 4)], [BG, BG]);
  const off = warpPixels(src, 6, 5, 4, 4, [1, 0, -2, 0, 1, 0, 0, 0, 1], [1, 2, 3]); assert.deepEqual([pixel(off, 4, 1, 0), pixel(off, 4, 2, 0)], [[1, 2, 3, 255], [0, 0, 7, 255]]);
  const horizon = warpPixels(src, 6, 5, 4, 1, [1, 0, 0, 0, 1, 0, -0.5, 0, 1]); assert.deepEqual([pixel(horizon, 4, 0, 0), pixel(horizon, 4, 2, 0)], [[0, 0, 7, 255], BG]); // the divisor is exactly 0 at x = 2
  for (const H of [Array(9).fill(NaN), Array(9).fill(0)]) assert.deepEqual(new Set(warpPixels(src, 6, 5, 3, 3, H)), new Set(BG));
});
test('a card photographed at an angle comes out straight, with each quarter in its own corner', () => {
  // The photo is painted with the map the other way around: red, green, blue and white quarters inside the quad, black around it.
  const quad = [[60, 30], [140, 50], [180, 190], [20, 170]], toCard = solveHomography(rect(1, 1), quad), colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
  const src = picture(200, 200, (x, y) => { const [u, v] = projectPoint(toCard, x, y) ?? [-1, -1]; return u < 0 || v < 0 || u > 1 || v > 1 ? [0, 0, 0] : colors[v < 0.5 ? (u < 0.5 ? 0 : 1) : u < 0.5 ? 3 : 2]; });
  const flat = warpPixels(src, 200, 200, 100, 140, solveHomography(quad, rect(100, 140, FLATTEN_MARGIN)));
  for (const [x, y, color] of [[15, 15, 0], [45, 65, 0], [55, 65, 1], [85, 15, 1], [85, 125, 2], [55, 76, 2], [45, 76, 3], [15, 125, 3]]) assert.deepEqual(pixel(flat, 100, x, y), [...colors[color], 255], `${x},${y}`);
  assert.deepEqual(pixel(flat, 100, 50, 2), [0, 0, 0, 255]); // the margin shows what was around the card
});
test('the size of the flattened picture does not change the ratios', () => {
  const corners = { tl: [0.2, 0.1], tr: [0.8, 0.14], br: [0.95, 0.9], bl: [0.05, 0.86] }, src = CORNER_KEYS.map((k) => [corners[k][0] * 3000, corners[k][1] * 4000]);
  const printed = [[0.12, 0.1], [0.9, 0.1], [0.9, 0.93], [0.12, 0.93]].map(([x, y]) => projectPoint(solveHomography(src, rect(1, 1)), x, y)); // the printed border as it lies in the photo
  const ratios = ([w, h]) => {
    const back = solveHomography(rect(w, h, FLATTEN_MARGIN), src), [a, , b] = printed.map(([x, y]) => projectPoint(back, x, y)), m = FLATTEN_MARGIN, outer = { left: m, right: 1 - m, top: m, bottom: 1 - m };
    const { lr, tb } = measureFace({ rotation_deg: 0, outer, inner: { left: a[0] / w, right: b[0] / w, top: a[1] / h, bottom: b[1] / h } }, 'front'); return [lr, tb];
  };
  for (const size of [[1000, 1400], [500, 1400], [1000, 300], [1400, 1400]]) assert.deepEqual(ratios(size), [[54.5, 45.5], [58.8, 41.2]], String(size));
});
test('the flattened picture gets the shape of its sides, within limits', () => {
  const box = (w, h) => ({ tl: [0, 0], tr: [w, 0], br: [w, h], bl: [0, h] });
  assert.deepEqual(estimateFlatSize(1000, 1000, box(0.5, 0.7)), { width: 556, height: 778 }); assert.deepEqual(estimateFlatSize(1000, 1000, box(0.7, 0.5)), { width: 778, height: 556 }); assert.deepEqual(estimateFlatSize(6000, 8000, box(1, 1)), { width: 1050, height: 1400 });
  assert.deepEqual(estimateFlatSize(100, 100, box(1, 1)), { width: 200, height: 200 }); assert.deepEqual(estimateFlatSize(4000, 4000, box(0.1, 1)), { width: 490, height: 1400 }); assert.deepEqual(estimateFlatSize(4000, 4000, box(1, 0.1), 700), { width: 700, height: 250 });
  for (const corners of [DEFAULT_CORNERS, { ...DEFAULT_CORNERS, br: [0.1, 0.1] }]) assert.equal(flattenImage({ naturalWidth: 100, naturalHeight: 100 }, corners), null); // no page here, and corners that fold in
});
