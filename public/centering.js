// The centering ruler: one photo, four guides on the card's edges and four on its printed border.
// Guides are shares (0 to 1) of the photo's own frame, with the photo turned around its middle by the straighten angle.
import { MIN_BORDER } from '/psa.mjs';

const COLOR = { outer: '#38d6c4', inner: '#f0c05a' }, CASING = '#0a0a0d', GAP = MIN_BORDER + 0.0002, INNER_MIN = 0.02;
const OPPOSITE = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
const isVertical = (side) => side === 'left' || side === 'right';
const HANDLE_AT = { outer: 1 / 3, inner: 2 / 3 }; // apart from each other, because the two lines often nearly touch
export const GUIDES = ['outer', 'inner'].flatMap((box) => ['left', 'right', 'top', 'bottom'].map((side) => ({ key: `${box}-${side}`, box, side, name: `${box === 'outer' ? 'Outer' : 'Inner'} line: ${side}` })));
const keyOf = (saved) => JSON.stringify(saved ?? null);
const startFace = () => ({ rotation_deg: 0, outer: { left: 0.04, right: 0.96, top: 0.04, bottom: 0.96 }, inner: { left: 0.1, right: 0.9, top: 0.1, bottom: 0.9 } });

/** onChange(moved) runs after everything done by hand, which is only possible once a photo is on screen. moved is false when a guide was only picked or let go,
 * which is the moment to sync() guides that were saved elsewhere while it was held. */
export function createRuler({ canvas, loupe, onChange }) {
  let img = null, face = startFace(), active = GUIDES[0], drag = null, loading = 0, loadedId = null, savedKey = '';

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
    const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
    g.save(); g.translate(ox + w / 2, oy + h / 2); g.rotate((face.rotation_deg * Math.PI) / 180); g.drawImage(img, -w / 2, -h / 2, w, h); g.restore();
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
  const size = () => { const r = canvas.getBoundingClientRect(); return { width: r.width, height: r.height }; };
  function draw() {
    const box = canvas.parentElement.clientWidth; if (!img || !box) return;
    const ratio = img.naturalHeight / img.naturalWidth, width = Math.min(box, Math.max(320, window.innerHeight * 0.72) / ratio), height = width * ratio, scale = width / img.naturalWidth;
    canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
    paint(prepare(canvas, width, height), width, height, scale, 0, 0, true);

    const lw = loupe.clientWidth, lh = loupe.clientHeight; if (!lw || !lh) return;
    const v = isVertical(active.side), at = face[active.box][active.side], along = HANDLE_AT[active.box], zoom = scale * 5;
    const x = (v ? at : along) * img.naturalWidth * zoom, y = (v ? along : at) * img.naturalHeight * zoom;
    paint(prepare(loupe, lw, lh), lw, lh, zoom, lw / 2 - x, lh / 2 - y, false);
  }

  // ---- moving ----
  /** Moves a guide as far as its neighbors allow, so the guides can never cross. */
  function move({ box, side }, to) {
    const { outer, inner } = face, low = side === 'left' || side === 'top'; let min, max;
    if (box === 'outer') [min, max] = low ? [0, inner[side] - GAP] : [inner[side] + GAP, 1];
    else [min, max] = low ? [outer[side] + GAP, inner[OPPOSITE[side]] - INNER_MIN] : [inner[OPPOSITE[side]] + INNER_MIN, outer[side] - GAP];
    face[box][side] = Math.round(Math.min(max, Math.max(min, to)) * 1e6) / 1e6;
  }
  const changed = () => { draw(); onChange(true); };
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
  const REACH = { mouse: 10, pen: 14, touch: 22 };
  canvas.addEventListener('pointerdown', (e) => {
    const p = pointAt(e), guide = img && hit(p, REACH[e.pointerType] ?? 14); if (!guide) return;
    const v = isVertical(guide.side), { width, height } = size();
    active = guide; drag = { id: e.pointerId, x: p.x, y: p.y, moved: false, grab: face[guide.box][guide.side] - (v ? p.x / width : p.y / height) };
    canvas.setPointerCapture(e.pointerId); draw(); onChange(false);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return;
    const p = pointAt(e), v = isVertical(active.side), { width, height } = size(), before = face[active.box][active.side];
    // Some browsers report a move for a pointer that stands still. Moving would round a more precise saved guide, so wait for a real move across the guide.
    if (!drag.moved && (v ? p.x === drag.x : p.y === drag.y)) return;
    drag.moved = true; move(active, (v ? p.x / width : p.y / height) + drag.grab);
    if (face[active.box][active.side] !== before) changed();
  });
  for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, (e) => { if (drag?.id === e.pointerId) { drag = null; onChange(false); } });
  // A finger on a guide moves the guide; anywhere else on the photo it still scrolls the page.
  canvas.addEventListener('touchstart', (e) => { if (img && hit(pointAt(e.touches[0]), REACH.touch)) e.preventDefault(); }, { passive: false });
  /** One pixel of the photo, so that fine placement does not depend on the size on screen. */
  const nudge = (by) => { if (!img) return; const v = isVertical(active.side); move(active, face[active.box][active.side] + by / (v ? img.naturalWidth : img.naturalHeight)); changed(); };
  canvas.addEventListener('keydown', (e) => {
    const by = (isVertical(active.side) ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 })[e.key]; if (!by) return;
    e.preventDefault(); nudge(by * (e.shiftKey ? 10 : 1));
  });
  new ResizeObserver(draw).observe(canvas.parentElement);

  return {
    draw, nudge,
    /** The photo the guides are on, or null while one is still loading. */
    get photoId() { return loadedId; },
    get active() { return active.key; },
    value: () => structuredClone(face),
    select(key) { active = GUIDES.find((g) => g.key === key) ?? active; draw(); },
    rotate(deg) { if (!img) return; face.rotation_deg = Math.min(15, Math.max(-15, Number(deg) || 0)); changed(); },
    /** Shows a photo with the guides not saved yet, else its saved ones, else the guides at their starting place. */
    async load(photoId, url, saved, draft) {
      const mine = ++loading, next = new Image(); img = null; drag = null; loadedId = null;
      for (const el of [canvas, loupe]) el.width = 0; // the photo before must not stay on screen meanwhile
      next.src = url; await next.decode();
      if (mine !== loading) return; // another photo was picked meanwhile
      img = next; loadedId = photoId; savedKey = keyOf(saved); face = structuredClone(draft ?? saved ?? startFace()); draw();
    },
    /** Takes over guides that were saved elsewhere for the photo on screen. Guides moved here and not saved yet always stay. */
    sync(photoId, saved, draft) {
      if (photoId !== loadedId || !img || draft || drag || keyOf(saved) === savedKey) return;
      savedKey = keyOf(saved); face = structuredClone(saved ?? startFace()); draw();
    },
  };
}
