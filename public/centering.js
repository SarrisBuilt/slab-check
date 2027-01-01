// The centering ruler: one photo, four guides on the card's edges and four on its printed border.
// Guides are shares (0 to 1) of the photo's own frame, with the photo turned around its middle by the straighten angle.
// A photo taken at an angle can be flattened first, by its four corners: then the guides are shares of the flattened picture.
import { CORNER_KEYS, MIN_BORDER, isValidCorners } from '/psa.mjs';
import { DEFAULT_CORNERS, FLATTEN_MARGIN, flattenImage } from '/perspective.js';

const COLOR = { outer: '#38d6c4', inner: '#f0c05a', corner: '#92e393', bad: '#ff7a6b' }, CASING = '#0a0a0d', GAP = MIN_BORDER + 0.0002, INNER_MIN = 0.02;
const OPPOSITE = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
const isVertical = (side) => side === 'left' || side === 'right';
const HANDLE_AT = { outer: 1 / 3, inner: 2 / 3 }; // apart from each other, because the two lines often nearly touch
export const GUIDES = ['outer', 'inner'].flatMap((box) => ['left', 'right', 'top', 'bottom'].map((side) => ({ key: `${box}-${side}`, box, side, name: `${box === 'outer' ? 'Outer' : 'Inner'} line: ${side}` })));
const ZOOMS = [2, 3, 5];
export const BAD_CORNERS = 'Corners must form a four-sided card outline without crossing.';
const clamp01 = (n) => Math.min(1, Math.max(0, n)), round6 = (n) => Math.round(n * 1e6) / 1e6;
const keyOf = (saved) => JSON.stringify(saved ?? null);
const startFace = () => ({ rotation_deg: 0, outer: { left: 0.04, right: 0.96, top: 0.04, bottom: 0.96 }, inner: { left: 0.1, right: 0.9, top: 0.1, bottom: 0.9 } });

const boxAt = (m) => ({ left: round6(m), right: round6(1 - m), top: round6(m), bottom: round6(1 - m) });
const flatFace = () => ({ rotation_deg: 0, outer: boxAt(FLATTEN_MARGIN), inner: boxAt(FLATTEN_MARGIN + 0.06) });

/** onChange(moved) runs after everything done by hand, which is only possible once a photo is on screen. moved is false when no guide changed: one was only picked
 * or let go, which is the moment to sync() guides that were saved elsewhere while it was held, the magnifier looked elsewhere, or a corner pin moved. */
export function createRuler({ canvas, loupe, onChange }) {
  let raw = null, flatCache = null; // the photo and its flattened picture, both { canvas, width, height }
  let face = startFace(), active = GUIDES[0], drag = null, loading = 0, loadedId = null, savedKey = '';
  let mode = 'measure', pending = null, corner = 'tl'; // pending: the corners while they are being placed
  let needsMeasure = false; // the guides were put back to their starting place for another frame, and none was moved since
  let syncError = null; // why the guides saved last cannot be shown; until they can, what is on screen is out of date and stays as it is
  let along = {}, zoom = 3, pan = null; // along: where on each guide the magnifier looks, 0 to 1

  const source = () => (mode === 'measure' && flatCache) || raw;
  /** The flattened picture for these corners. Only the one in use is kept. */
  function flatten(photoId, photo, corners) {
    if (!corners) return null;
    const key = photoId + JSON.stringify(corners); if (flatCache?.key === key) return flatCache;
    const made = flattenImage(photo.canvas, corners); if (made) return { key, ...made };
    if (typeof document !== 'undefined') throw new Error('The corners cannot be flattened.'); // or guides for the flat picture would end up on the photo
    return null; // no page, so nothing is drawn either
  }

  // ---- drawing ----
  /** Fits a canvas to its box on screen, at the screen's own pixel density. */
  function prepare(el, width, height) {
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(width * dpr); el.height = Math.round(height * dpr);
    const g = el.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, width, height);
    return g;
  }
  /** One picture with its guides. `scale` is screen pixels per photo pixel, ox and oy place the photo's top left corner. */
  function paint(g, width, height, scale, ox, oy, handles) {
    const pic = source(), w = pic.width * scale, h = pic.height * scale;
    g.save(); g.translate(ox + w / 2, oy + h / 2); g.rotate((face.rotation_deg * Math.PI) / 180); g.drawImage(pic.canvas, -w / 2, -h / 2, w, h); g.restore();
    const lines = GUIDES.map((guide) => { const v = isVertical(guide.side), at = face[guide.box][guide.side]; return { v, pos: v ? ox + at * w : oy + at * h, color: COLOR[guide.box], along: HANDLE_AT[guide.box] * (v ? height : width), on: guide === active }; });
    // All dark casings go first: they keep the colors readable on a white or yellow border and never cover a line right next to them.
    for (const casing of [true, false]) for (const { v, pos, color, on } of lines) {
      g.strokeStyle = casing ? CASING : color; g.lineWidth = (on ? 2.5 : 1.5) + (casing ? 2 : 0);
      g.beginPath(); if (v) { g.moveTo(pos, 0); g.lineTo(pos, height); } else { g.moveTo(0, pos); g.lineTo(width, pos); } g.stroke();
    }
    if (handles) for (const { v, pos, color, along, on } of lines) {
      g.beginPath(); g.arc(v ? pos : along, v ? along : pos, on ? 11 : 8, 0, 7); g.fillStyle = color; g.fill(); g.lineWidth = 2; g.strokeStyle = CASING; g.stroke();
    }
  }
  /** The untouched photo with the card's outline and a pin on each corner; in the magnifier, a cross in the middle instead of the pins. */
  function paintCorners(g, width, height, scale, ox, oy, handles) {
    const w = raw.width * scale, h = raw.height * scale, at = CORNER_KEYS.map((k) => [ox + pending[k][0] * w, oy + pending[k][1] * h]);
    const outline = () => { at.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };
    g.drawImage(raw.canvas, ox, oy, w, h);
    if (handles) { g.beginPath(); g.rect(0, 0, width, height); outline(); g.fillStyle = 'rgba(10, 10, 13, .5)'; g.fill('evenodd'); }
    for (const [color, wide] of [[CASING, 4], [isValidCorners(pending) ? COLOR.outer : COLOR.bad, 2]]) { g.strokeStyle = color; g.lineWidth = wide; g.beginPath(); outline(); g.stroke(); }
    if (!handles) {
      const x = width / 2, y = height / 2;
      for (const [color, wide] of [[CASING, 3], ['#fff', 1]]) { g.strokeStyle = color; g.lineWidth = wide; g.beginPath(); for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { g.moveTo(x + dx * 4, y + dy * 4); g.lineTo(x + dx * 20, y + dy * 20); } g.stroke(); }
      return;
    }
    const midX = at.reduce((sum, [x]) => sum + x, 0) / 4, midY = at.reduce((sum, [, y]) => sum + y, 0) / 4;
    g.font = '600 13px ui-monospace, monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    CORNER_KEYS.forEach((k, i) => {
      const [x, y] = at[i], on = k === corner, r = on ? 15 : 12, color = on ? COLOR.corner : COLOR.outer, tx = x + Math.sign(midX - x) * 26, ty = y + Math.sign(midY - y) * 26;
      for (const [c, wide] of [[CASING, 5], [color, 2.5]]) { g.beginPath(); g.arc(x, y, r, 0, 7); g.strokeStyle = c; g.lineWidth = wide; g.stroke(); } // open in the middle, so that the corner stays in sight
      g.strokeStyle = CASING; g.lineWidth = 4; g.strokeText(k.toUpperCase(), tx, ty); g.fillStyle = color; g.fillText(k.toUpperCase(), tx, ty);
    });
  }
  const size = () => { const r = canvas.getBoundingClientRect(); return { width: r.width, height: r.height }; };
  function draw() {
    const box = canvas.parentElement.clientWidth; if (!raw || !box) return;
    const pic = source(), pinning = mode === 'flatten', show = pinning ? paintCorners : paint, ratio = pic.height / pic.width, width = Math.min(box, Math.max(320, window.innerHeight * 0.72) / ratio), height = width * ratio, scale = width / pic.width;
    canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
    const g = prepare(canvas, width, height); show(g, width, height, scale, 0, 0, true);

    const lw = loupe.clientWidth, lh = loupe.clientHeight; if (!lw || !lh) return;
    const on = face[active.box][active.side], [x, y] = pinning ? pending[corner] : isVertical(active.side) ? [on, along[active.key]] : [along[active.key], on];
    // The part of the photo that the magnifier shows.
    if (!pinning) for (const [color, wide] of [[CASING, 3], ['#fff', 1]]) { g.strokeStyle = color; g.lineWidth = wide; g.strokeRect(x * width - lw / zoom / 2, y * height - lh / zoom / 2, lw / zoom, lh / zoom); }
    show(prepare(loupe, lw, lh), lw, lh, scale * zoom, lw / 2 - x * width * zoom, lh / 2 - y * height * zoom, false);
  }

  // ---- moving ----
  /** Moves a guide as far as its neighbors allow, so the guides can never cross. */
  function move({ box, side }, to) {
    const { outer, inner } = face, low = side === 'left' || side === 'top'; let min, max;
    if (box === 'outer') [min, max] = low ? [0, inner[side] - GAP] : [inner[side] + GAP, 1];
    else [min, max] = low ? [outer[side] + GAP, inner[OPPOSITE[side]] - INNER_MIN] : [inner[OPPOSITE[side]] + INNER_MIN, outer[side] - GAP];
    face[box][side] = round6(Math.min(max, Math.max(min, to)));
  }
  const changed = (reset = false) => { needsMeasure = reset; draw(); onChange(true); };
  /** After everything that leaves the guides where they were. */
  const looked = () => { draw(); onChange(false); };
  const pointAt = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  /** The guide under a finger or pointer: a handle first, then the closest line. */
  function hit(p, reach) {
    const { width, height } = size(); let best = null, bestScore = Infinity;
    for (const guide of GUIDES) {
      const v = isVertical(guide.side), pos = face[guide.box][guide.side] * (v ? width : height), across = Math.abs((v ? p.x : p.y) - pos), along = Math.abs((v ? p.y : p.x) - HANDLE_AT[guide.box] * (v ? height : width));
      const near = Math.hypot(across, along) <= reach + 6, score = near ? Math.hypot(across, along) - 1000 : across;
      if ((near || across <= reach) && score < bestScore) { best = guide; bestScore = score; }
    }
    return best;
  }
  /** The corner pin closest to a finger or pointer. */
  function hitCorner(p, reach) {
    const { width, height } = size(); let best = null, bestAt = reach;
    for (const k of CORNER_KEYS) { const far = Math.hypot(pending[k][0] * width - p.x, pending[k][1] * height - p.y); if (far <= bestAt) { best = k; bestAt = far; } }
    return best;
  }
  const editable = () => !!raw && !syncError;
  const look = (guide, to) => { along[guide.key] = clamp01(to); };
  const REACH = { mouse: 10, pen: 14, touch: 22 }, CORNER_REACH = { mouse: 18, pen: 18, touch: 34 };
  // One pointer at a time for the photo and the magnifier together, and it moves what it grabbed: a second finger, or another pick in the list, never takes over.
  canvas.addEventListener('pointerdown', (e) => {
    const p = pointAt(e), { width, height } = size(); if (!editable() || drag || pan) return;
    if (mode === 'flatten') {
      const k = hitCorner(p, CORNER_REACH[e.pointerType] ?? 18); if (!k) return;
      corner = k; drag = { id: e.pointerId, key: k, grab: [pending[k][0] - p.x / width, pending[k][1] - p.y / height] };
      canvas.setPointerCapture(e.pointerId); return looked();
    }
    const guide = hit(p, REACH[e.pointerType] ?? 14); if (!guide) return;
    const v = isVertical(guide.side);
    active = guide; drag = { id: e.pointerId, guide, x: p.x, y: p.y, moved: false, grab: face[guide.box][guide.side] - (v ? p.x / width : p.y / height) };
    look(guide, v ? p.y / height : p.x / width);
    canvas.setPointerCapture(e.pointerId); looked();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return;
    const p = pointAt(e), { width, height } = size();
    if (mode === 'flatten') { pending[drag.key] = [clamp01(p.x / width + drag.grab[0]), clamp01(p.y / height + drag.grab[1])]; return looked(); }
    const { guide } = drag, v = isVertical(guide.side), before = face[guide.box][guide.side];
    look(guide, v ? p.y / height : p.x / width); // the magnifier follows the pointer along the guide
    // Some browsers report a move for a pointer that stands still. Moving would round a more precise saved guide, so wait for a real move across the guide.
    if (!drag.moved && (v ? p.x === drag.x : p.y === drag.y)) return looked();
    drag.moved = true; move(guide, (v ? p.x / width : p.y / height) + drag.grab);
    if (face[guide.box][guide.side] !== before) changed(); else looked();
  });
  const LET_GO = ['pointerup', 'pointercancel', 'lostpointercapture']; // the last one in case the other two never come, or nothing could be grabbed again
  for (const type of LET_GO) canvas.addEventListener(type, (e) => { if (drag?.id === e.pointerId) { drag = null; onChange(false); } });
  // A finger on a guide or a pin moves it; anywhere else on the photo it still scrolls the page.
  canvas.addEventListener('touchstart', (e) => { const p = pointAt(e.touches[0]); if (editable() && (mode === 'flatten' ? hitCorner(p, CORNER_REACH.touch) : hit(p, REACH.touch))) e.preventDefault(); }, { passive: false });
  // In the magnifier the picture is pulled along under the guide, and the guide itself stays where it is.
  loupe.addEventListener('pointerdown', (e) => { if (!editable() || drag || pan || mode === 'flatten') return; pan = { id: e.pointerId, guide: active, x: e.clientX, y: e.clientY }; loupe.setPointerCapture(e.pointerId); });
  loupe.addEventListener('pointermove', (e) => {
    if (pan?.id !== e.pointerId) return;
    const { width, height } = size(), by = isVertical(pan.guide.side) ? (e.clientY - pan.y) / height : (e.clientX - pan.x) / width;
    pan.x = e.clientX; pan.y = e.clientY; if (!by) return;
    look(pan.guide, along[pan.guide.key] - by / zoom); looked();
  });
  for (const type of LET_GO) loupe.addEventListener(type, (e) => { if (pan?.id === e.pointerId) pan = null; });
  /** One pixel of the photo, so that fine placement does not depend on the size on screen. */
  const nudge = (by) => { if (!editable() || mode === 'flatten') return; const v = isVertical(active.side); move(active, face[active.box][active.side] + by / (v ? source().width : source().height)); changed(); };
  /** Moves the active pin by pixels of the photo. */
  function nudgeCorner(dx, dy) {
    if (mode !== 'flatten') return;
    const [x, y] = pending[corner]; pending[corner] = [clamp01(x + dx / raw.width), clamp01(y + dy / raw.height)]; looked();
  }
  canvas.addEventListener('keydown', (e) => {
    if (!editable()) return;
    if (mode === 'flatten') {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], far = e.shiftKey ? 10 : 1; if (!step) return;
      e.preventDefault(); return nudgeCorner(step[0] * far, step[1] * far);
    }
    const by = (isVertical(active.side) ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 })[e.key]; if (!by) return;
    e.preventDefault(); nudge(by * (e.shiftKey ? 10 : 1));
  });
  const observer = new ResizeObserver(draw); observer.observe(canvas.parentElement); observer.observe(loupe);

  // ---- flattening ----
  function setMode(next, corners = null) { mode = next; pending = corners; drag = pan = null; }
  const placed = () => pending && Object.fromEntries(CORNER_KEYS.map((k) => [k, pending[k].map(round6)])); // checked as they will be stored
  function applyFlatten() {
    if (mode !== 'flatten') return { ok: false, error: 'No corners are being placed.' };
    const corners = placed(); if (!isValidCorners(corners)) return { ok: false, error: BAD_CORNERS };
    try { flatCache = flatten(loadedId, raw, corners); } catch { return { ok: false, error: 'This photo could not be flattened with these corners. Move the pins a little and try again.' }; }
    Object.assign(face, flatFace(), { corners }); setMode('measure'); changed(true);
    return { ok: true };
  }
  function cancelFlatten() { if (mode !== 'flatten') return; setMode('measure'); looked(); }
  function removeFlatten() {
    if (!editable() || !face.corners) return cancelFlatten();
    delete face.corners; Object.assign(face, startFace()); flatCache = null; setMode('measure'); changed(true);
  }

  return {
    draw, nudge, nudgeCorner, applyFlatten, cancelFlatten, removeFlatten,
    /** The photo the guides are on, or null while one is still loading. */
    get photoId() { return loadedId; },
    get active() { return active.key; },
    value: () => structuredClone(face),
    /** True from applying or removing a flatten until a guide is moved: these guides say nothing about the card yet, so they must not be read or saved. */
    get needsMeasure() { return needsMeasure; },
    /** Why sync() could not show what was saved elsewhere, or null. Nothing can be edited meanwhile. */
    get syncError() { return syncError; },
    select(key) { active = GUIDES.find((g) => g.key === key) ?? active; draw(); },
    get along() { return along[active.key] ?? HANDLE_AT[active.box]; },
    /** Moves the magnifier along the active guide, 0 to 1. Changes no guide. */
    lookAt(t) { if (Number.isFinite(t)) look(active, t); draw(); },
    get zoom() { return zoom; },
    setZoom(z) { if (ZOOMS.includes(z)) zoom = z; draw(); },
    get mode() { return mode; },
    get isFlattened() { return !!raw && !!face.corners; },
    get activeCorner() { return corner; },
    selectCorner(key) { if (CORNER_KEYS.includes(key)) corner = key; draw(); },
    /** Whether the pins, as they are now, can be applied. */
    get cornersValid() { return isValidCorners(placed()); },
    /** Puts four pins on the untouched photo. Nothing about the guides changes until applyFlatten(). */
    startFlatten() { if (!editable() || mode === 'flatten') return; setMode('flatten', structuredClone(face.corners ?? DEFAULT_CORNERS)); corner = 'tl'; looked(); },
    rotate(deg) { if (!editable() || mode === 'flatten') return; face.rotation_deg = Math.min(15, Math.max(-15, Number(deg) || 0)); changed(); },
    /** Shows a photo with the guides not saved yet, else its saved ones, else the guides at their starting place. draftNeedsMeasure is needsMeasure as it was for that draft. */
    async load(photoId, url, saved, draft, draftNeedsMeasure = false) {
      const mine = ++loading, next = new Image(); raw = flatCache = syncError = null; loadedId = null; setMode('measure');
      along = Object.fromEntries(GUIDES.map((g) => [g.key, HANDLE_AT[g.box]]));
      for (const el of [canvas, loupe]) el.width = 0; // the photo before must not stay on screen meanwhile
      next.src = url; await next.decode();
      if (mine !== loading) return; // another photo was picked meanwhile
      const photo = { canvas: next, width: next.naturalWidth, height: next.naturalHeight }, opened = structuredClone(draft ?? saved ?? startFace());
      flatCache = flatten(photoId, photo, opened.corners); raw = photo; loadedId = photoId; savedKey = keyOf(saved); face = opened; needsMeasure = !!draft && draftNeedsMeasure; draw();
    },
    /** Takes over guides that were saved elsewhere for the photo on screen. Guides moved here and not saved yet always stay. False when they cannot be shown: see syncError. */
    sync(photoId, saved, draft) {
      if (photoId !== loadedId || !raw || draft || drag) return true;
      if (keyOf(saved) === savedKey) { syncError = null; return true; }
      try { flatCache = flatten(photoId, raw, saved?.corners); } catch {
        syncError = 'Saved flatten corners could not be rendered on this photo. Reload the page to try again.';
        setMode('measure'); draw(); return false; // pins on an outdated photo are of no use, and the next sync tries again
      }
      savedKey = keyOf(saved); face = structuredClone(saved ?? startFace()); needsMeasure = false; syncError = null; draw(); return true;
    },
  };
}
