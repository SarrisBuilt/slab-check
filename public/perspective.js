// Flattening for the centering ruler: turns a card photographed at an angle into a straight rectangle. Plain math and one canvas, and the photo itself is never changed.
import { CORNER_KEYS, isValidCorners } from '/psa.mjs';

/** The strip left around the flattened card on every side, as a share of the picture, so that its edges stay visible. */
export const FLATTEN_MARGIN = 0.05;
export const DEFAULT_CORNERS = { tl: [0.08, 0.08], tr: [0.92, 0.08], br: [0.92, 0.92], bl: [0.08, 0.92] };
const MAX_SOURCE = 2200; // longest side of the photo that is read, to keep huge phone photos quick

/** Points around their middle, scaled to about 1, with what it takes to get back. */
function centered(points) {
  const [cx, cy] = [0, 1].map((k) => points.reduce((sum, p) => sum + p[k], 0) / points.length), scale = Math.max(...points.flatMap(([x, y]) => [Math.abs(x - cx), Math.abs(y - cy)]));
  return { cx, cy, scale, at: points.map(([x, y]) => [(x - cx) / scale, (y - cy) / scale]) };
}
/**
 * The projective map from four dst points back to four src points, 9 numbers with the largest at 1 or -1. Null when there is none, e.g. with three points on one line.
 * Solved around the middle of both sets with the last number fixed at 1. That is safe there, because the horizon never crosses the middle of the card;
 * it can go right through dst (0, 0), and then the last number of the result is 0. The scaling makes the pivot limit mean the same for shares and for pixels.
 */
export function solveHomography(srcPts, dstPts) {
  const s = centered(srcPts), d = centered(dstPts);
  const m = d.at.flatMap(([x, y], i) => { const [u, v] = s.at[i]; return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]]; });
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    if (Math.abs(m[c][c]) < 1e-10) return null;
    for (let r = 0; r < 8; r++) if (r !== c) { const f = m[r][c] / m[c][c]; for (let k = c; k < 9; k++) m[r][k] -= f * m[c][k]; }
  }
  const h = m.map((row, i) => row[8] / row[i]);
  // Back from around the middle: first the dst side of each row, then the src side.
  const [U, V, W] = [h.slice(0, 3), h.slice(3, 6), [h[6], h[7], 1]].map(([a, b, c]) => [a / d.scale, b / d.scale, c - (a * d.cx + b * d.cy) / d.scale]);
  const full = [...U.map((n, i) => s.scale * n + s.cx * W[i]), ...V.map((n, i) => s.scale * n + s.cy * W[i]), ...W], top = Math.max(...full.map(Math.abs)), H = full.map((n) => n / top);
  // Three src points on one line can still solve, but then one of the dst points has no place to go.
  return H.every(Number.isFinite) && dstPts.every(([x, y]) => projectPoint(H, x, y)) ? H : null;
}

/** Where a dst point lies in the source, or null on the horizon, where there is no such place. */
export function projectPoint(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-6) return null;
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** Size of the flattened picture. The shape is an estimate from the side lengths; the left/right and top/bottom ratios do not depend on it. */
export function estimateFlatSize(natW, natH, corners, maxDim = 1400) {
  const side = (a, b) => Math.hypot((corners[a][0] - corners[b][0]) * natW, (corners[a][1] - corners[b][1]) * natH);
  const avgW = (side('tl', 'tr') + side('bl', 'br')) / 2, avgH = (side('tl', 'bl') + side('tr', 'br')) / 2;
  const aspect = Math.min(2.8, Math.max(0.35, avgW / Math.max(1, avgH)));
  const long = Math.min(maxDim, Math.max(200, Math.round(Math.max(avgW, avgH) / (1 - 2 * FLATTEN_MARGIN))));
  return aspect >= 1 ? { width: long, height: Math.round(long / aspect) } : { width: Math.round(long * aspect), height: long };
}

/** Looks every dst pixel up in the source, mixed from its four neighbors. RGBA in and out; what lies outside the source gets the bg color. */
export function warpPixels(srcData, srcW, srcH, dstW, dstH, H, bg = [10, 10, 13]) {
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let dy = 0, o = 0; dy < dstH; dy++) for (let dx = 0; dx < dstW; dx++, o += 4) {
    // projectPoint by hand: an array for each of two million pixels would be slow.
    const w = H[6] * dx + H[7] * dy + H[8], sx = (H[0] * dx + H[1] * dy + H[2]) / w, sy = (H[3] * dx + H[4] * dy + H[5]) / w;
    if (!(Math.abs(w) >= 1e-6 && sx >= 0 && sy >= 0 && sx <= srcW - 1 && sy <= srcH - 1)) { out[o] = bg[0]; out[o + 1] = bg[1]; out[o + 2] = bg[2]; out[o + 3] = 255; continue; }
    const x = Math.floor(sx), y = Math.floor(sy), fx = sx - x, fy = sy - y;
    const a = (y * srcW + x) * 4, b = x + 1 < srcW ? a + 4 : a, down = y + 1 < srcH ? srcW * 4 : 0;
    for (let k = 0; k < 4; k++) out[o + k] = (srcData[a + k] * (1 - fx) + srcData[b + k] * fx) * (1 - fy) + (srcData[a + down + k] * (1 - fx) + srcData[b + down + k] * fx) * fy;
  }
  return out;
}

function canvasOf(width, height) { const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; return canvas; }
/** The card inside the corners as a straight picture: { canvas, width, height }. Null when the corners cannot be flattened, or where there is no page to draw on. */
export function flattenImage(img, corners, { margin = FLATTEN_MARGIN, maxDim = 1400, bg = [10, 10, 13] } = {}) {
  if (!isValidCorners(corners) || typeof document === 'undefined') return null;
  const { width, height } = estimateFlatSize(img.naturalWidth, img.naturalHeight, corners, maxDim);
  const shrink = Math.min(1, MAX_SOURCE / Math.max(img.naturalWidth, img.naturalHeight)), srcW = Math.max(1, Math.round(img.naturalWidth * shrink)), srcH = Math.max(1, Math.round(img.naturalHeight * shrink));
  const near = margin, far = 1 - margin, H = solveHomography(CORNER_KEYS.map((k) => [corners[k][0] * srcW, corners[k][1] * srcH]), [[near, near], [far, near], [far, far], [near, far]].map(([x, y]) => [x * width, y * height]));
  if (!H) return null;
  const source = canvasOf(srcW, srcH).getContext('2d', { willReadFrequently: true }); source.drawImage(img, 0, 0, srcW, srcH);
  const canvas = canvasOf(width, height);
  canvas.getContext('2d').putImageData(new ImageData(warpPixels(source.getImageData(0, 0, srcW, srcH).data, srcW, srcH, width, height, H, bg), width, height), 0, 0);
  return { canvas, width, height };
}
