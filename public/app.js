// Slab Check in the browser. One state from the server, redrawn piece by piece only where it changed.
import { MAX_PHOTOS, guidanceFor, measureFace } from '/psa.mjs';
import { BAD_CORNERS, GUIDES, createRuler } from '/centering.js';
import { createSaves } from '/saves.js';
import { AI_BADGE, MODEL_EXAMPLE, billingNote, customNote, effortName, keyRows, modelOf, pickRoute, providerOptions, statusHtml } from '/status.js';

const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Dark unless this browser was switched to light before. */
function setTheme(theme) {
  document.documentElement.dataset.theme = theme; $('meta[name=theme-color]').content = theme === 'light' ? '#fcfcfd' : '#0a0a0d';
  for (const b of $$('[data-act=theme]')) b.title = b.ariaLabel = `Switch to ${theme === 'light' ? 'dark' : 'light'} theme`;
}
let theme; try { theme = localStorage.getItem('slab-check-theme'); } catch { /* storage is blocked */ }
setTheme(theme === 'light' ? 'light' : 'dark');

const drawn = new WeakMap();
/** Replaces an element's content only when it is different, so that focus and scrolling survive the polling. */
function put(el, html) { if (drawn.get(el) !== html) { el.innerHTML = html; drawn.set(el, html); } }

const SLOT = {
  front: { name: 'Front (flat)', tip: 'Straight on, even light, no sleeve if it is safe to take it out.' },
  back: { name: 'Back (flat)', tip: 'Straight on, the whole card in the frame.' },
  front_angled: { name: 'Angled front', add: '+ Angled Front (Surface/Gloss)', tip: 'Tilt 30 to 45 degrees under a lamp until the light rakes across the surface.', hint: 'Label, e.g. Top half' },
  back_angled: { name: 'Angled back', add: '+ Angled Back (Surface/Gloss)', tip: 'Same tilt for the back: look for scuffs and dents in the reflection.', hint: 'Label, e.g. Lower left' },
  edge_side: { name: 'Side / edge', add: '+ Side / Edge Profile (Dents/Warp)', tip: 'Look along the edge at eye level to show bowing, dents or lifting layers.', hint: 'Label, e.g. Top edge' },
  corner_closeup: { name: 'Corner close-up', add: '+ Corner Close-up', tip: 'Fill the frame with one corner and tap to focus on its tip.', hint: 'Label, e.g. Back top-right corner' },
};
const DETAIL = ['front_angled', 'back_angled', 'edge_side', 'corner_closeup'];
const TIERS = [['incomplete', 'Incomplete'], ['baseline', 'Baseline (2)'], ['standard', 'Standard'], ['thorough', 'Thorough']];
const TIER_NAME = Object.fromEntries(TIERS);
const READINESS = { preliminary: 'Preliminary estimate', moderate: 'Moderate evidence', thorough_approximate: 'Thorough photos, still approximate' };
const PILLAR = { centering: 'Centering', corners: 'Corners', edges: 'Edges', surface: 'Surface' };
const GRADES = [10, 9, ...Array.from({ length: 15 }, (_, i) => 8.5 - i / 2)];
const NOT_FOUND = '<h2>Card not found</h2><p>It may have been deleted, or the link is not right.</p><button class="btn" data-act="back">Back to cards</button>';
const NO_CEILING = '<p class="hint">Nothing measured yet. Save the guides for the front, then the back, to see the centering ceiling. No AI needed.</p>';

let state = { active_jobs: 0, ai: null, budget: null, cards: [] }, card = null, loaded = false, auth = null;
const ui = { id: location.hash.slice(1), missing: null, run: null, face: 'front', query: '', filter: 'all', busy: new Set(), drafts: new Map(), shown: null, measured: new Map(), filled: null, picks: null, subs: null, want: null, said: null };
const locked = () => !!auth?.auth_required && !auth.authenticated;
const isActive = (e) => e.status === 'queued' || e.status === 'running';
const range = (r) => (r.approx_min === r.approx_max ? `${r.approx_max}` : `${r.approx_min} - ${r.approx_max}`);
const photoName = (p) => SLOT[p.slot].name + (p.label ? `: ${p.label}` : '');

function toast(text, bad = false) {
  const t = document.createElement('div'); t.className = `toast${bad ? ' bad' : ''}`; t.textContent = text; $('#toasts').append(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => t.remove(), bad ? 7000 : 2800);
}

// ---- server ----
async function api(method, url, body) {
  let res;
  try { res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }); } catch { throw new Error('Cannot reach Slab Check. Check that it is running and that this device is on the same network.'); }
  const data = await res.json().catch(() => ({}));
  if (data.code === 'auth') { auth = { auth_required: true, authenticated: false }; state = { ...state, cards: [] }; card = null; draw(); } // the session ended
  if (!res.ok) throw Object.assign(new Error(data.error || 'That did not work. Try again.'), { status: res.status });
  return data;
}
const cardOr404 = (id) => api('GET', `/api/cards/${id}`).catch((e) => { if (e.status === 404) return null; throw e; });
let timer = 0, asking = null, again = false, offline = false, changes = 0;
/** Reads the state now and, while anything is running, again every 2 seconds. Stops when idle or hidden. */
function refresh() {
  if (asking) { again = true; return asking; }
  clearTimeout(timer);
  asking = (async () => {
    do {
      again = false; const at = changes;
      try {
        auth ??= await api('GET', '/api/auth/status');
        if (locked()) { draw(); break; }
        const id = ui.id, next = await api('GET', '/api/state'), open = next.cards.some((c) => c.id === id) ? await cardOr404(id) : null;
        if (at !== changes || id !== ui.id) { again = true; continue; } // out of date before it arrived
        if (!open) next.cards = next.cards.filter((c) => c.id !== id); // deleted between the two reads
        announce(open); state = next; card = open; ui.missing = open ? null : id; loaded = true; offline = false; draw();
      } catch (e) {
        if (locked()) break;
        if (!offline) toast(e.message, true); offline = true;
      }
    } while (again);
  })().finally(() => {
    asking = null;
    if (!document.hidden && !locked() && (state.active_jobs > 0 || offline || state.ai?.routes.some((r) => r.state === 'checking'))) timer = setTimeout(refresh, offline ? 6000 : 2000);
  });
  return asking;
}
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else refresh(); });
/** Says when the run on the open card has ended. */
function announce(next) {
  if (!next || next.id !== card?.id) return;
  for (const e of next.evaluations) {
    if (!card.evaluations.some((was) => was.id === e.id && isActive(was)) || isActive(e)) continue;
    if (e.status === 'done') { ui.run = e.id; toast(`Approximate estimate ready: ${range(e.result)}`); } else toast(e.error, true);
  }
}
/** Runs one action: a second tap while it is on its way does nothing, a failure is shown. */
async function act(key, fn) {
  if (ui.busy.has(key)) return;
  ui.busy.add(key); draw();
  try { await fn(); } catch (e) { if (!locked()) toast(e.message, true); } finally { ui.busy.delete(key); draw(); refresh(); }
}
/** A change to a card. The answer is the whole card, shown at once when that card is still open. */
async function change(method, url, body) {
  changes++;
  try { const out = await api(method, url, body); if (out.id === ui.id) card = out; return out; } finally { changes++; }
}
const patch = (id, fields) => change('PATCH', `/api/cards/${id}`, fields);

// ---- photos ----
/** Any picture the browser can open, upright, as a JPEG without the camera's location data. Only shrunk above 2800 px, so close-ups stay sharp. */
async function prepare(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('That picture could not be opened. Try a JPEG or PNG.'); }
  const k = Math.min(1, 2800 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  return c.toDataURL('image/jpeg', 0.9);
}
function upload(slot, file) {
  const id = ui.id, field = $(`[data-label=${slot}]`), label = field?.value ?? '';
  return act(`photo-${slot}`, async () => {
    await change('POST', `/api/cards/${id}/photos`, { slot, label, image: await prepare(file) });
    if (field) field.value = '';
    toast(`${SLOT[slot].name} added`);
  });
}
function view(photo, text) {
  $('#viewerImg').src = photo.url; $('#viewerImg').alt = photoName(photo); $('#viewerText').textContent = text ?? photoName(photo);
  $('#viewer').showModal();
}
const pickers = (slot, off) => ['Camera', 'Gallery'].map((from, i) => `<label class="btn small${i ? ' ghost' : ''}${off ? ' off' : ''}">${from}<input type="file" accept="image/*"${i ? '' : ' capture="environment"'} data-pick="${slot}" aria-label="${esc(SLOT[slot].name)}: ${from.toLowerCase()}"${off ? ' disabled' : ''}></label>`).join('');
put($('#tiles'), DETAIL.map((slot) => `<div class="tile"><b>${SLOT[slot].add}</b><p class="hint">${SLOT[slot].tip}</p>
  <label class="field"><span class="sr">Label for ${SLOT[slot].name}</span><input data-label="${slot}" maxlength="60" placeholder="${SLOT[slot].hint}" autocomplete="off"></label><div class="row">${pickers(slot, false)}</div></div>`).join(''));

function drawPhotos() {
  const { tier, missing_coverage } = card.coverage, at = TIERS.findIndex(([t]) => t === tier), running = card.evaluations.some(isActive), full = card.photos.length >= MAX_PHOTOS;
  put($('#coverage'), `<ol class="coverage" aria-label="Photo coverage: ${TIER_NAME[tier]}">${TIERS.map(([, name], i) => `<li class="${i <= at ? 'on' : ''}"${i === at ? ' aria-current="step"' : ''}>${name}</li>`).join('')}</ol>
    <p class="count">${card.photos.length} / ${MAX_PHOTOS} photos</p>
    <p class="hint">Flat photos hide a lot. Angled surface shots, side or edge shots and corner close-ups give the check more evidence, so hidden dents, gloss scratches and whitening are easier to catch. More photos do not promise a better or a narrower grade.</p>
    ${missing_coverage.length ? `<details><summary>Blind spots right now (${missing_coverage.length})</summary><ul>${missing_coverage.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></details>` : ''}`);
  $('#photosBusy').hidden = !running;
  put($('#slots'), ['front', 'back'].map((slot) => {
    const p = card.photos.find((x) => x.slot === slot), sending = ui.busy.has(`photo-${slot}`);
    return `<div class="slot"><div class="shot">${p ? `<button data-act="view" data-id="${p.id}" aria-label="View ${SLOT[slot].name}"><img src="${p.url}" alt="${SLOT[slot].name} photo"></button>` : `<span>${sending ? 'Saving...' : `${SLOT[slot].name}<small>${SLOT[slot].tip}</small>`}</span>`}</div>
      <div class="row">${pickers(slot, running || sending || (full && !p))}${p ? `<button class="btn small ghost" data-act="remove-photo" data-id="${p.id}" aria-label="Remove ${SLOT[slot].name}"${running ? ' disabled' : ''}>Remove</button>` : ''}</div></div>`;
  }).join(''));
  put($('#shots'), card.photos.filter((p) => DETAIL.includes(p.slot)).map((p) => `<figure><button data-act="view" data-id="${p.id}" aria-label="View ${esc(photoName(p))}"><img src="${p.url}" alt="${esc(photoName(p))}" loading="lazy"></button>
    <figcaption>${esc(photoName(p))}</figcaption><button class="btn small ghost" data-act="remove-photo" data-id="${p.id}" aria-label="Remove ${esc(photoName(p))}"${running ? ' disabled' : ''}>Remove</button></figure>`).join(''));
  $('#photosFull').hidden = !full; put($('#photosFull'), full ? `${MAX_PHOTOS}-photo limit reached. Remove a photo to add another.` : '');
  for (const input of $$('#tiles [data-pick]')) { input.disabled = running || full || ui.busy.has(`photo-${input.dataset.pick}`); input.parentElement.classList.toggle('off', input.disabled); }
}

// ---- centering ----
// A draft is { face, needsMeasure }. Nothing is drawn when the card was closed under a held pointer.
const ruler = createRuler({ canvas: $('#canvas'), loupe: $('#loupe'), onChange(moved) { if (moved) ui.drafts.set(ruler.photoId, { face: ruler.value(), needsMeasure: ruler.needsMeasure }); if (ui.shown) drawReadout(); } });
put($('#guide'), GUIDES.map((g) => `<option value="${g.key}">${g.name}</option>`).join(''));
const facePhoto = () => card?.photos.find((p) => p.slot === ui.face);
/** The guides of the side on screen: moved by hand, else saved, else none. */
const currentFace = () => ui.drafts.get(ui.shown)?.face ?? card.centering[ui.face] ?? null;

function drawRuler() {
  const photo = facePhoto(), borderless = card.centering.mode === 'borderless', show = !!photo && !borderless;
  for (const b of $$('[data-act=face]')) b.setAttribute('aria-pressed', String(b.dataset.face === ui.face));
  $('#borderless').disabled = ui.busy.has('centering');
  if (!ui.busy.has('centering')) $('#borderless').checked = borderless; // not while the tap that changed it is being saved
  $('#rulerHint').textContent = borderless ? 'No printed border to measure on this card. Centering is judged by eye, and no ceiling applies.'
    : photo ? 'Straighten first if the card is tilted, then drag each line into place.' : `Add a flat ${ui.face} photo to measure its centering.`;
  $('#ruler').hidden = !show;
  if (!show) ui.shown = null;
  else if (ui.shown !== photo.id) {
    const id = ui.shown = photo.id, draft = ui.drafts.get(id);
    $('#readout').replaceChildren(); drawn.delete($('#readout'));
    ruler.load(id, photo.url, card.centering[ui.face], draft?.face, draft?.needsMeasure).then(() => { if (ui.shown === id) drawReadout(); }).catch(() => { if (ui.shown === id) toast('That photo could not be opened in the ruler.', true); });
  }
  if (show) drawReadout(); else $('#rulerHint').hidden = false;
  drawCeiling();
}
function drawReadout() {
  const ready = ui.shown !== null && ruler.photoId === ui.shown; // the photo asked for is the one on screen
  if (ready) ruler.sync(ui.shown, card.centering[ui.face], ui.drafts.get(ui.shown)?.face);
  const usable = ready && !ruler.syncError;
  for (const el of $$('#ruler :is(button, select, input)')) el.disabled = !usable;
  drawMode();
  const face = currentFace(), moved = ui.drafts.has(ui.shown), waiting = !!ui.drafts.get(ui.shown)?.needsMeasure, angle = face?.rotation_deg ?? 0;
  $('#guide').value = ruler.active; $('#angle').value = angle; $('#angleOut').textContent = `${angle.toFixed(1)}°`;
  $('#saveCentering').disabled = !usable || !moved || waiting || ui.busy.has('centering');
  $('#saveCentering').textContent = waiting ? 'Move guides to measure' : face && !moved ? 'Centering saved' : `Save ${ui.face} centering`;
  if (!ready) return put($('#readout'), '<p class="hint">Loading the photo...</p>');
  if (ruler.syncError) return put($('#readout'), `<p class="err" role="alert">${esc(ruler.syncError)}</p>`);
  if (!face) return put($('#readout'), '<p class="hint">Move the guides to see the ratios.</p>');
  if (waiting) return put($('#readout'), '<p class="hint">Guides reset for the new frame. Drag the outer and inner lines onto the card to measure.</p>');
  const m = measureFace(face, ui.face);
  put($('#readout'), `<dl><div><dt>Left / right</dt><dd>${m.lr.join(' / ')}</dd></div><div><dt>Top / bottom</dt><dd>${m.tb.join(' / ')}</dd></div><div><dt>${ui.face === 'front' ? 'Front' : 'Back'} allows up to</dt><dd class="gold">PSA ${m.ceiling}${moved ? ' <small>not saved</small>' : ''}</dd></div></dl>`);
}
/** Measuring, or placing the corner pins: each shows only its own controls. */
function drawMode() {
  const { mode, isFlattened, cornersValid } = ruler, pinning = mode === 'flatten', wrong = pinning && !cornersValid;
  for (const el of $$('#ruler [data-mode]')) el.hidden = el.dataset.mode !== mode;
  $('#rulerHint').hidden = pinning;
  $('#canvas').ariaLabel = pinning ? 'Card photo with a pin for each corner. Pick a corner above, then use the arrow keys.' : 'Card photo with centering guides. Pick a guide above, then use the arrow keys or the nudge buttons.';
  $('#along').value = ruler.along;
  for (const b of $$('[data-act=zoom]')) b.setAttribute('aria-pressed', String(Number(b.dataset.zoom) === ruler.zoom));
  for (const b of $$('[data-act=corner]')) b.setAttribute('aria-pressed', String(b.dataset.corner === ruler.activeCorner));
  $('#flatNote').hidden = $('#removeFlatten').hidden = !isFlattened; $('#startFlatten').textContent = isFlattened ? 'Edit flatten' : 'Flatten angled photo';
  put($('#flattenError'), wrong ? BAD_CORNERS : ''); if (wrong) $('#applyFlatten').disabled = true;
}
/** The button that was pressed is hidden afterwards, so the keyboard goes on with the photo. */
function flattenStep(step) { const out = step(); $('#canvas').focus({ preventScroll: true }); if (out?.error) toast(out.error, true); }
function drawCeiling() {
  const r = card.centering_result;
  if (r.mode === 'borderless') return put($('#ceiling'), '');
  put($('#ceiling'), r.centering_ceiling === null ? NO_CEILING : `<div class="ceiling"><span>PSA centering ceiling</span><strong>${r.centering_ceiling}</strong><p>${['front', 'back'].filter((s) => r[s]).map((s) => `${s === 'front' ? 'Front' : 'Back'}: ${r[s].lr.join('/')} left/right, ${r[s].tb.join('/')} top/bottom.`).join(' ')} ${r.notes.map(esc).join(' ')}
    ${r.off_center_qualifier_risk ? '<b>Worse than 90/10: PSA may add an off-center (OC) qualifier.</b>' : ''} Approximate: PSA also weighs overall eye appeal.</p></div>`);
}
const saveCentering = () => act('centering', async () => {
  const key = ruler.photoId, draft = ui.drafts.get(key), { front, back } = card.centering; if (!draft || draft.needsMeasure || key !== ui.shown) return;
  await patch(ui.id, { centering: { mode: 'measured', front, back, [ui.face]: { ...draft.face, photo_id: key } } });
  if (JSON.stringify(ui.drafts.get(key)) === JSON.stringify(draft)) ui.drafts.delete(key); // unless it was moved again meanwhile
  toast('Centering saved');
});
const setBorderless = (on) => act('centering', async () => {
  const id = ui.id;
  if (on) { ui.measured.set(id, card.centering); await patch(id, { centering: { mode: 'borderless' } }); return; }
  // Back to what was measured before, for the photos that are still the same.
  const was = ui.measured.get(id), faces = Object.fromEntries(['front', 'back'].filter((s) => was?.[s] && card.photos.some((p) => p.id === was[s].photo_id)).map((s) => [s, was[s]]));
  await patch(id, { centering: Object.keys(faces).length ? { mode: 'measured', ...faces } : { mode: 'unmeasured' } });
});

// ---- the estimate ----
const PICKS = 'slab-check-picks';
/** What this browser picked last: { provider, models: { provider: { model, effort } } }. Read from storage once, so it also works where storage is blocked. */
function picks() {
  if (!ui.picks) { let saved = null; try { saved = JSON.parse(localStorage.getItem(PICKS)); } catch { /* blocked, or not ours */ } ui.picks = { provider: typeof saved?.provider === 'string' ? saved.provider : undefined, models: { ...saved?.models } }; }
  return ui.picks;
}
/** What the next run asks for, with what was picked here for that provider. */
const route = () => { const { provider, models } = picks(); return pickRoute(state.ai, { provider, ...models[provider ?? state.ai.provider] }); };
function setPicks(next) { ui.picks = next; try { localStorage.setItem(PICKS, JSON.stringify(next)); } catch { /* blocked: the choice lasts until the page is reloaded */ } draw(); }
/** Another model starts with its own usual effort. */
function setPick(what, value) {
  const { models } = picks(), { provider, model } = route();
  setPicks(what === 'provider' ? { provider: value, models } : { provider, models: { ...models, [provider]: what === 'model' ? { model: value } : { model, effort: value } } });
}
const options = (list, value) => list.map(([v, name]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(name)}</option>`).join('');
/** Fills the lists for provider, model and effort, in the form at `at`. providers: the ones to list. A model or an effort without a choice to make is hidden, and `one` says whether the provider is then too. */
function drawPicks(at, providers, pick, one) {
  const models = pick.route?.models ?? [], efforts = models.find((m) => m.id === pick.model)?.efforts ?? [], known = providers.some((p) => p.provider === pick.provider);
  const fill = (k, html, has, value, shown) => { const el = at.querySelector(`[data-pickroute=${k}],[data-default=${k}]`); put(el, (has ? '' : '<option value="" disabled selected>Pick one</option>') + html); el.value = has ? value : ''; el.closest('label').hidden = !shown; };
  fill('provider', providerOptions(providers, esc, pick.provider), known, pick.provider, !one || !known || providers.length > 1);
  fill('model', options(models.map((m) => [m.id, m.label]), pick.model), models.some((m) => m.id === pick.model), pick.model, models.length > 0);
  fill('effort', options(efforts.map((e) => [e, effortName(e)]), pick.effort), efforts.includes(pick.effort), pick.effort, efforts.length > 1);
}
/** The year only when it is not this one. */
const when = (at) => { const d = new Date(at); return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }); };
/** Ten segments: solid up to the low end of the range, lighter up to the high end. */
const scale = (p) => `<span class="scale" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => `<i class="${i < p.approx_min ? 'on' : i < p.approx_max ? 'maybe' : ''}"></i>`).join('')}</span>`;
function findingHtml(f, evaluation) {
  const at = evaluation.photos.find((p) => p.id === f.photo_id), here = card.photos.find((p) => p.id === f.photo_id);
  const body = `<span class="sev ${f.severity}">${f.severity}</span><span><b>${esc(f.location)}</b> ${esc(f.description)}<small${here ? ' class="chip"' : ''}>${at ? (here ? 'View ' : '') + esc(photoName(at)) + (here ? '' : ' (photo since removed)') : 'No single photo named'}</small></span>`;
  return `<li>${here ? `<button class="finding" data-act="finding" data-id="${here.id}" data-text="${esc(`${f.location}: ${f.description}`)}">${body}</button>` : `<div class="finding">${body}</div>`}</li>`;
}
function resultHtml(e) {
  const r = e.result, cap = r.centering_ceiling;
  return `${e.is_outdated ? '<div class="note warn"><span><b>Outdated:</b> card updated since this run.</span><button class="btn small" data-act="evaluate">Re-evaluate</button></div>' : ''}
  <div class="stamp ${r.guidance}"><span>APPROXIMATE PSA ESTIMATE</span><strong><small>Approx.</small> ${range(r)}</strong>
    <ul class="pills">${[['Coverage', TIER_NAME[r.coverage.tier]], ['Readiness', READINESS[r.readiness]], ['Guidance', esc(r.guidance_label)], ...(cap ? [['Centering ceiling', cap]] : []), ['Model', `${esc(modelOf(e))} &middot; ${esc(e.provider_label)}`]].map(([k, v]) => `<li><small>${k}</small> ${v}</li>`).join('')}</ul></div>
  ${r.centering_capped ? `<p class="note">Measured centering lowered the top of this range to ${cap}. The other pillars looked better than that.</p>` : ''}
  ${r.off_center_qualifier_risk ? '<p class="note warn">Centering is worse than 90/10. PSA may add an off-center (OC) qualifier.</p>' : ''}
  ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
  ${r.photo_quality?.blur_detected || r.photo_quality?.glare_detected ? `<p class="note warn">Photo quality: ${[r.photo_quality.blur_detected && 'blur', r.photo_quality.glare_detected && 'glare'].filter(Boolean).join(' and ')} seen. ${esc(r.photo_quality.notes)}</p>` : ''}
  <div class="pillars">${Object.entries(r.pillars).map(([k, p]) => `<article class="${guidanceFor(p.approx_min, p.approx_max)}"><h4>${PILLAR[k]} <b>${range(p)}</b></h4>${scale(p)}<p>${esc(p.summary)}</p>${p.findings.length ? `<ul>${p.findings.map((f) => findingHtml(f, e)).join('')}</ul>` : '<p class="hint">No flaw pointed out in these photos.</p>'}</article>`).join('')}</div>
  <div class="honest"><h4>What Could Not Be Verified From These Photos</h4><p class="hint">Blind spots to check with the card in hand.</p>${r.cannot_verify.length ? `<ul>${r.cannot_verify.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '<p>No blind spot was named. Photos still cannot replace a look at the card under magnification.</p>'}</div>
  <p class="fine">This is about condition only. Before you submit, compare recent raw and graded sales and add up the grading fees. The range is this app's own estimate, not a PSA grade.</p>`;
}
function drawGrade() {
  const { ai } = state, running = card.evaluations.find(isActive), missing = card.coverage.tier === 'incomplete', last = card.evaluations[0], pick = route();
  $('#evaluate').disabled = !!running || missing || !pick.ready || ui.busy.has('evaluate');
  $('#evaluate').textContent = running ? (running.status === 'queued' ? 'Waiting for its turn...' : 'Inspecting the photos...') : 'Run Approximate Grade';
  $('#evaluate').classList.toggle('running', !!running);
  $('#evaluateHint').textContent = running ? 'This can take a few minutes, longer with more effort. You can leave this page.'
    : !pick.ready ? pick.error : missing ? 'Add a flat front and a flat back photo first.' : `Sends these ${card.photos.length} photos to ${pick.route.label}, ${pick.route.billing === 'subscription' ? 'signed in on the server' : 'on your own key'}.`;
  // The ones that are on, and the one picked here even when it is not: it stays picked until somebody picks another one.
  $('#evalPicks').hidden = !ai.routes.length; drawPicks($('#evalPicks'), ai.providers.filter((p) => p.provider === pick.provider || ai.routes.some((r) => r.provider === p.provider)), pick, true);

  const done = card.evaluations.filter((e) => e.status === 'done'), shown = done.find((e) => e.id === ui.run) ?? done[0];
  put($('#history'), done.length < 2 ? '' : `<label class="field"><span>Evaluation history</span><select id="run">${done.map((e) => `<option value="${e.id}"${e === shown ? ' selected' : ''}>${when(e.created_at)} &middot; Approx. ${range(e.result)} &middot; ${esc(e.provider_label)} &middot; ${esc(modelOf(e))}</option>`).join('')}</select></label>`);
  put($('#result'), (last?.status === 'failed' ? `<p class="note bad" role="alert">The last run (${esc(modelOf(last))}) failed: ${esc(last.error)}</p>` : '') + (shown ? resultHtml(shown) : ''));

  const actual = card.actual_psa_grade, r = shown?.result; $('#compare').hidden = !actual || !r;
  if (actual && r) $('#compare').textContent = `PSA gave ${actual}. The estimate shown above said ${range(r)}: ${actual >= r.approx_min && actual <= r.approx_max ? 'inside the range.' : `${actual > r.approx_max ? 'too low by' : 'too high by'} ${actual > r.approx_max ? actual - r.approx_max : r.approx_min - actual}.`}`;
}

// ---- the rest of the page ----
put($('#log [data-field=actual_psa_grade]'), `<option value="">Not graded yet</option>${GRADES.map((g) => `<option value="${g}">${g}</option>`).join('')}`);
const saves = createSaves((id, field, value) => patch(id, { [field]: value }));
/** Shows what the server has, except where a newer edit is still on its way or the cursor is in the field. */
function fillFields() {
  const sameCard = ui.filled === card.id; ui.filled = card.id;
  for (const el of $$('#workspace [data-field]')) {
    const edit = saves.pending(card.id, el.dataset.field), failed = !!edit && !edit.running;
    el.setAttribute('aria-invalid', String(failed)); el.title = failed ? 'Not saved yet. Leave the field to try again.' : '';
    if (sameCard && el === document.activeElement) continue;
    const v = edit ? edit.value : card[el.dataset.field]; if (el.type === 'checkbox') el.checked = v; else el.value = v ?? '';
  }
}
function saveField(id, field, value) {
  const going = saves.set(id, field, value); if (!going) return;
  going.then((saved) => { if (saved) toast('Saved'); }, (e) => { if (!locked() && !ui.busy.has(`delete-${id}`)) toast(`Not saved: ${e.message}`, true); }).finally(() => { draw(); refresh(); });
}
function drawStatus() { if (state.ai) { const { provider, models } = picks(); put($('#status'), statusHtml(state, esc, { provider, ...models[provider ?? state.ai.provider] })); } }

// ---- settings ----
/** Shows what came of one request next to what was used for it. */
function drawSaid(el, key) { const said = ui.said?.key === key && !ui.busy.has(key) ? ui.said : null; el.textContent = said?.text ?? ''; el.classList.toggle('bad', said?.ok === false); }
function drawSettings() {
  if (!$('#settings').open || !state.ai) return;
  const { ai } = state, looking = ui.busy.has('subs'), [words, tone] = AI_BADGE[ai.state];
  $('#aiBadge').textContent = words; $('#aiBadge').className = `badge ${tone}`;
  $('#aiNote').textContent = ai.state === 'disabled' ? 'Photos, the centering ruler and the PSA centering ceiling all work without AI. To have a card inspected, turn on a subscription CLI, or set up your own API key or a local server such as Ollama.'
    : ai.state === 'paused' ? `${ai.error} Nothing is sent until then.` : ai.state === 'invalid' ? ai.error : '';
  $('#aiNote').classList.toggle('warn', tone === 'warn');

  // None of these is disabled while it is busy, which would take the focus away. A second tap does nothing then.
  $('#refreshSubs').setAttribute('aria-busy', String(looking)); $('#refreshSubs span').textContent = looking ? 'Checking...' : 'Refresh'; drawSaid($('#subsSaid'), 'subs');
  const subs = ai.providers.filter((p) => p.billing === 'subscription');
  put($('#subs'), subs.map(({ provider, label }) => `<li data-row="${provider}"><div class="who"><b>${esc(label)}</b> <span class="badge"></span></div><span class="onoff" aria-hidden="true"></span><button type="button" class="switch" role="switch" data-act="sub" data-sub="${provider}" aria-label="Use ${esc(label)}" aria-describedby="note-${provider}"></button><p class="fine" id="note-${provider}"></p><p class="said" role="status"></p></li>`).join(''));
  for (const { provider } of subs) { // set here and not in the HTML above, so that a switch keeps the focus when it is used
    const row = $(`#subs [data-row=${provider}]`), s = ui.subs?.find((x) => x.provider === provider), on = isOn(provider), badge = $('.badge', row), button = $('.switch', row);
    row.classList.toggle('muted', !s?.connected && !on);
    badge.textContent = s ? (s.connected ? 'Connected' : 'Not connected') : looking ? 'Checking...' : 'Not checked'; badge.className = `badge ${s?.connected ? 'yes' : s && on ? 'warn' : ''}`;
    $('.onoff', row).textContent = on ? 'On' : 'Off'; button.setAttribute('aria-checked', String(on)); button.setAttribute('aria-busy', String(ui.busy.has(`sub-${provider}`)));
    button.disabled = !on && !s?.connected; // one that is on can always be turned off, whatever is wrong with it
    $('.fine', row).textContent = s && !s.connected ? (s.status === 'not_signed_in' ? s.hint : `${s.status_text}. ${s.hint}`) : ''; drawSaid($('.said', row), `sub-${provider}`);
  }
  put($('#keys'), keyRows(ai.providers, esc));

  const pick = pickRoute(ai, ui.want ?? {}); drawPicks($('#defaultForm'), ai.providers, pick, false);
  $('#billingNote').textContent = billingNote(ai.providers.find((p) => p.provider === pick.provider)?.billing) || (ai.routes.length ? '' : 'None can be picked yet. Turn on a connected subscription CLI, or set up an API provider.');
  $('#saveDefault').disabled = !pick.ready; $('#saveDefault').textContent = ui.busy.has('default') ? 'Saving...' : 'Save'; drawSaid($('#saveSaid'), 'default');
  const own = pick.route?.billing === 'api' && pick.route.state === 'ready'; $('#customBox').hidden = !own; $('#addModel').disabled = !own; $('#removeModel').hidden = !own || !isAdded(pick); // a subscription has the models its CLI takes
  if (own) { $('#customModel').placeholder = `e.g. ${MODEL_EXAMPLE[pick.provider]}`; $('#customNote').textContent = customNote(pick.provider); $('#addModel').textContent = ui.busy.has('custom') ? 'Saving...' : 'Add & use'; drawSaid($('#customSaid'), 'custom'); }
}
/** Whether the model was added in Settings, so that it can be removed there. */
const isAdded = ({ route: from, model }) => from.models.find((m) => m.id === model)?.source === 'settings';
const isOn = (provider) => state.ai.routes.some((r) => r.provider === provider);
/** One request from the Settings page. What came of it is said there, because a dialog covers the messages below it. said: the words for when it worked. */
const settingsCall = (key, method, url, body, said = () => '') => act(key, async () => {
  ui.said = null; changes++;
  try { const out = await api(method, url, body); ui.subs = out.subscriptions; state = { ...state, ai: out.ai }; ui.said = { key, ok: true, text: said(out) }; } catch (e) { if (!locked()) ui.said = { key, ok: false, text: e.message }; } finally { changes++; }
});
/** The same with a default in it. Once that is saved it counts here too, not what was picked before. Resolves to whether it worked. */
const saveDefault = (key, body, said) => settingsCall(key, 'POST', '/api/ai/settings', body, () => said).then(() => { if (ui.said?.key !== key || !ui.said.ok) return false; ui.want = null; setPicks({ provider: undefined, models: {} }); return true; });
function addModel() {
  const field = $('#customModel'), id = field.value.trim(), pick = pickRoute(state.ai, ui.want ?? {}), { provider } = pick; if (pick.route?.billing !== 'api' || pick.route.state !== 'ready') return;
  if (!id) return field.focus();
  saveDefault('custom', { api_models: { [provider]: { add: id } }, default: { provider, model: id } }, 'Added. New runs use this.').then((ok) => { if (ok) field.value = ''; });
}
function removeModel() {
  const pick = pickRoute(state.ai, ui.want ?? {}), { provider, model } = pick; if (!pick.ready || !isAdded(pick)) return;
  settingsCall('custom', 'POST', '/api/ai/settings', { api_models: { [provider]: { remove: model } } }, () => 'Removed.').then(() => {
    if (ui.said?.key !== 'custom' || !ui.said.ok) return;
    ui.want = { provider }; draw(); // what was picked on the card page stays: if that is the one that is gone, the next run waits until somebody picks another one
    $('#defaultForm [data-default=model]').focus(); // the button that was used is gone
  });
}
function drawList() {
  const words = ui.query.toLowerCase().split(/\s+/).filter(Boolean), keep = { all: () => true, estimated: (c) => c.latest, open: (c) => !c.latest, graded: (c) => c.actual_psa_grade }[ui.filter];
  const list = state.cards.filter((c) => keep(c) && words.every((w) => `${c.title} ${c.category} ${c.set_name} ${c.card_year}`.toLowerCase().includes(w)));
  $('.find').hidden = !state.cards.length;
  put($('#cards'), list.map((c) => `<li><button class="item" data-act="open" data-id="${c.id}"${c.id === ui.id ? ' aria-current="true"' : ''}>
    <span class="thumb">${c.thumb ? `<img src="${c.thumb}" alt="" loading="lazy">` : ''}</span>
    <span class="info"><b>${esc(c.title)}</b><small>${esc([c.card_year, c.set_name, c.category].filter(Boolean).join(' | ')) || 'No details yet'}</small>
    <span class="badges">${c.busy ? '<i class="tag live">Running</i>' : ''}${c.latest ? `<i class="tag est">Approx. ${range(c.latest)}${c.latest.is_outdated ? ' (outdated)' : ''}</i>` : c.centering_ceiling ? `<i class="tag cap">Centering ceiling ${c.centering_ceiling}</i>` : ''}${c.actual_psa_grade ? `<i class="tag psa">PSA ${c.actual_psa_grade}</i>` : ''}</span></span></button></li>`).join('')
    || `<li class="hint none">${state.cards.length ? 'No card matches.' : 'No cards yet.'}</li>`);
}
function draw() {
  $('#login').hidden = !locked(); $('#signOut').hidden = !auth?.auth_required || locked(); $('#openSettings').hidden = locked();
  if (locked()) { ui.shown = null; for (const d of $$('dialog[open]')) d.close(); $('#workspace').hidden = true; put($('#cards'), ''); put($('#empty'), ''); put($('#status'), ''); if (document.activeElement !== $('#password')) $('#password').focus(); return; }
  if (!loaded) return;
  drawStatus(); drawList(); drawSettings();
  const open = card?.id === ui.id ? card : null; document.body.dataset.view = ui.id ? 'card' : 'list';
  $('#workspace').hidden = !open; $('#empty').hidden = !!open;
  if (!open) ui.shown = null;
  if (!open) return put($('#empty'), ui.id ? (ui.missing === ui.id ? NOT_FOUND : '<p>Opening...</p>') : state.cards.length ? '<p class="pick">Pick a card from the list.</p>'
    : `<span class="mark"><svg aria-hidden="true"><use href="#emblem"/></svg></span><h2>Check a card before you send it in</h2>
      <ol class="flow"><li><span class="step">1</span> Snap front, back &amp; angle shots</li><li><span class="step">2</span> Measure exact borders</li><li><span class="step">3</span> Get an honest approximate range</li></ol>
      <button class="btn primary big" data-act="new">+ New Card</button>${state.ai.state === 'ready' ? '' : '<p class="hint">The centering ruler works without any AI key.</p>'}`);
  $('#cardTitle').textContent = card.title;
  drawPhotos(); drawRuler(); drawGrade(); fillFields();
}

function openCard(id) { if (id === ui.id) return; document.activeElement?.blur(); ui.id = id; ui.missing = null; ui.run = null; ui.face = 'front'; if (card?.id !== id) card = null; draw(); refresh(); scrollTo(0, 0); }
addEventListener('hashchange', () => openCard(location.hash.slice(1)));
/** Asks before something is deleted for good. */
function ask(text, yes) { $('#askText').textContent = text; $('#askYes').onclick = () => { $('#ask').close(); yes(); }; $('#ask').showModal(); }

const ACTIONS = {
  new: () => { $('#newForm').reset(); $('#newDialog').showModal(); },
  open: (el) => { location.hash = el.dataset.id; },
  back: () => { location.hash = ''; },
  'close-dialog': (el) => el.closest('dialog').close(),
  signout: () => act('signout', async () => { await api('POST', '/api/auth/logout'); location.reload(); }),
  view: (el) => view(card.photos.find((p) => p.id === el.dataset.id)),
  finding: (el) => view(card.photos.find((p) => p.id === el.dataset.id), el.dataset.text),
  'remove-photo': (el) => { const id = ui.id, photo = card.photos.find((p) => p.id === el.dataset.id); ask(`Remove this photo (${photoName(photo)})?`, () => act(`remove-${photo.id}`, () => change('DELETE', `/api/cards/${id}/photos/${photo.id}`))); },
  'delete-card': () => { const { id, title } = card; ask(`Delete "${title}" with all its photos and estimates? This cannot be undone.`, () => act(`delete-${id}`, async () => { await change('DELETE', `/api/cards/${id}`); saves.cancel(id); if (ui.id === id) location.hash = ''; toast('Card deleted'); })); },
  face: (el) => { ui.face = el.dataset.face; draw(); },
  theme: () => { const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; setTheme(next); try { localStorage.setItem('slab-check-theme', next); } catch { /* blocked: the choice lasts until the page is reloaded */ } },
  nudge: (el) => ruler.nudge(Number(el.dataset.by)),
  'save-centering': saveCentering,
  zoom: (el) => { ruler.setZoom(Number(el.dataset.zoom)); drawMode(); },
  corner: (el) => { ruler.selectCorner(el.dataset.corner); drawMode(); },
  'start-flatten': () => flattenStep(ruler.startFlatten),
  'apply-flatten': () => flattenStep(ruler.applyFlatten),
  'cancel-flatten': () => flattenStep(ruler.cancelFlatten),
  'remove-flatten': () => flattenStep(ruler.removeFlatten),
  evaluate: () => { const id = ui.id, { ready, provider, model, effort } = route(); if (ready) act('evaluate', async () => { await change('POST', `/api/cards/${id}/evaluate`, { provider, model, effort }); ui.run = null; }); },
  settings: () => { ui.want = null; $('#settings').showModal(); settingsCall('subs', 'GET', '/api/ai/settings'); },
  'refresh-subs': () => settingsCall('subs', 'POST', '/api/ai/connections/refresh', {}, (out) => `Checked just now: ${out.subscriptions.filter((s) => s.connected).length} connected.`),
  'remove-model': removeModel,
  sub: ({ dataset: { sub } }) => settingsCall(`sub-${sub}`, 'POST', '/api/ai/settings', { subscriptions: { [sub]: !isOn(sub) } }),
};
document.addEventListener('click', (e) => { const el = e.target.closest('[data-act]'); if (el && !el.disabled) ACTIONS[el.dataset.act](el); });
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.pick) { const [file] = t.files; if (file) upload(t.dataset.pick, file); t.value = ''; } else if (t.id === 'borderless') setBorderless(t.checked);
  else if (t.id === 'run') { ui.run = t.value; draw(); } else if (t.dataset.pickroute) setPick(t.dataset.pickroute, t.value);
  else if (t.dataset.default) { const { provider, model } = pickRoute(state.ai, ui.want ?? {}), k = t.dataset.default; ui.want = k === 'provider' ? { provider: t.value } : k === 'model' ? { provider, model: t.value } : { provider, model, effort: t.value }; draw(); }
  else if (t.id === 'filter') { ui.filter = t.value; draw(); } else if (t.id === 'guide') { ruler.select(t.value); drawMode(); }
  else if (t.dataset.field) {
    const k = t.dataset.field, v = t.type === 'checkbox' ? t.checked : k === 'actual_psa_grade' ? (t.value ? Number(t.value) : null) : t.value;
    if (t.reportValidity()) saveField(ui.filled, k, v); // the card the field was filled for, even if another was opened just now
  }
});
document.addEventListener('focusout', (e) => { const k = e.target.dataset?.field, edit = k && saves.pending(ui.filled, k); if (edit && !edit.running) saveField(ui.filled, k, edit.value); });
$('#search').addEventListener('input', (e) => { ui.query = e.target.value; drawList(); });
$('#angle').addEventListener('input', (e) => ruler.rotate(e.target.value));
$('#along').addEventListener('input', (e) => ruler.lookAt(Number(e.target.value)));
for (const id of ['details', 'log']) $(`#${id}`).addEventListener('submit', (e) => { e.preventDefault(); document.activeElement.blur(); });
$('#defaultForm').addEventListener('submit', (e) => {
  e.preventDefault(); if (e.submitter?.id === 'addModel') return addModel();
  const { ready, provider, model, effort } = pickRoute(state.ai, ui.want ?? {}); if (ready) saveDefault('default', { default: { provider, model, effort } }, 'Saved. New runs use this.');
});
$('#newForm').addEventListener('submit', (e) => {
  e.preventDefault(); const f = e.target.elements;
  act('new', async () => { const made = await change('POST', '/api/cards', { title: f.title.value, category: f.category.value, set_name: f.set_name.value, card_year: f.card_year.value, is_foil: f.is_foil.checked }); $('#newDialog').close(); card = made; location.hash = made.id; });
});
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const err = $('#loginError'); err.hidden = true;
  try { await api('POST', '/api/auth/login', { password: $('#password').value }); $('#password').value = ''; auth = null; refresh(); } catch (x) { err.textContent = x.message; err.hidden = false; }
});
refresh();
