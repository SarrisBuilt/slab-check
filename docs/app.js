const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/* Centering ceiling calculator */

// PSA's published centering limits, copied from src/psa.mjs: the larger share of
// the worse axis, in percent, that each grade allows. Best grade first.
const LIMITS = [
  { grade: 10, front: 55, back: 75 },
  { grade: 9, front: 60, back: 90 },
  { grade: 8, front: 65, back: 90 },
  { grade: 7, front: 70, back: 90 },
  { grade: 6, front: 80, back: 90 },
  { grade: 5, front: 85, back: 90 },
  { grade: 4, front: 85, back: 90 },
  { grade: 3, front: 90, back: 90 },
];
const FLOOR = 3;
const QUALIFIER_ABOVE = 90;
const ceilingFor = (side, worst) => LIMITS.find((limit) => worst <= limit[side])?.grade ?? FLOOR;

// Left and top border shares, in percent.
const PRESETS = {
  even: { front: { lr: 54, tb: 52 }, back: { lr: 60, tb: 55 } },
  front: { front: { lr: 64, tb: 57 }, back: { lr: 70, tb: 60 } },
  back: { front: { lr: 52, tb: 51 }, back: { lr: 80, tb: 62 } },
  worst: { front: { lr: 92, tb: 60 }, back: { lr: 75, tb: 55 } },
};

// The other three pillars of the sample estimate. Made up for this page.
const SAMPLE = {
  corners: { min: 8, max: 9, note: 'Light whitening on the back top-right corner.' },
  edges: { min: 9, max: 10, note: 'No chipping visible in these photos.' },
  surface: { min: 9, max: 10, note: 'Clean under the lamp on the front. The back was not shot at an angle.' },
};

const SIDES = ['front', 'back'];
const AXES = { lr: ['left', 'right'], tb: ['top', 'bottom'] };
const dials = $$('[data-dial]');
const presetButtons = $$('[data-preset]');
const demoStatus = $('#demo-status');
const ratio = (share) => `${share}/${100 - share}`;
const range = ({ min, max }) => (min === max ? `${max}` : `${min} - ${max}`);

function readDials() {
  const shares = { front: {}, back: {} };
  for (const { dataset, value } of dials) shares[dataset.side][dataset.dial] = Number(value);
  return shares;
}

function measure(side, shares) {
  const larger = (axis) => Math.max(shares[axis], 100 - shares[axis]);
  const axis = larger('tb') > larger('lr') ? 'tb' : 'lr';
  const worst = larger(axis);
  return { side, axis, worst, ceiling: ceilingFor(side, worst) };
}

// Same rule as the app: the weakest pillar sets the range, and measured centering can only lower it.
function renderEstimate(shares, ceiling) {
  const pillars = { centering: { min: ceiling - 1, max: ceiling }, ...SAMPLE };
  const max = Math.min(...Object.values(pillars).map((pillar) => pillar.max));
  const min = Math.min(max, ...Object.values(pillars).map((pillar) => pillar.min));
  const weakest = Object.keys(pillars).filter((name) => pillars[name].max === max).join(' and ');

  $('#report-range').textContent = `Approx. ${range({ min, max })}`;
  $('#report-why').textContent = `The weakest pillar decides. Here that is ${weakest}.`;
  $('#report-centering').textContent = range(pillars.centering);
  $('#report-measured').textContent = `Measured: front ${ratio(shares.front.lr)} and ${ratio(shares.front.tb)}, back ${ratio(shares.back.lr)} and ${ratio(shares.back.tb)}.`;
}

// Redraws the exhibit and returns a one-line summary for screen readers.
function renderRuler() {
  const shares = readDials();

  for (const dial of dials) {
    const share = Number(dial.value);
    const [first, second] = AXES[dial.dataset.dial];
    $('.dial-ratio', dial.parentElement).textContent = ratio(share);
    dial.setAttribute('aria-valuetext', `${share} ${first}, ${100 - share} ${second}`);
  }

  const measured = SIDES.map((side) => measure(side, shares[side]));
  for (const { side, ceiling } of measured) {
    // Both borders of an axis add up to 40 units of the 250 by 350 card.
    $(`#art-${side}`).setAttribute('transform', `translate(${shares[side].lr * 0.4} ${shares[side].tb * 0.4})`);
    $(`#limit-${side}`).textContent = `PSA ${ceiling}`;
  }

  const [front, back] = measured;
  const limiting = back.ceiling < front.ceiling ? back : front;
  const { side, axis, worst, ceiling } = limiting;
  const offCenter = measured.some((face) => face.worst > QUALIFIER_ABOVE);
  const grade = ceiling === 10 ? 'Up to PSA 10' : `Capped at PSA ${ceiling}`;

  $('#verdict-grade').textContent = grade;
  $('#verdict-why').textContent = ceiling === 10
    ? 'Front and back are both inside the limits for a 10: 55/45 on the front, 75/25 on the back.'
    : `The ${side}'s ${AXES[axis].join('/')} split is ${ratio(worst)}. PSA ${ceiling + 1} allows up to ${ratio(LIMITS.find((limit) => limit.grade === ceiling + 1)[side])} on the ${side}.`;
  $('#verdict-warn').hidden = !offCenter;
  renderEstimate(shares, ceiling);

  const current = JSON.stringify(shares);
  for (const button of presetButtons) {
    button.setAttribute('aria-pressed', JSON.stringify(PRESETS[button.dataset.preset]) === current);
  }
  return `${grade}.${offCenter ? ' Off-center qualifier warning.' : ''}`;
}

for (const dial of dials) {
  dial.disabled = false;
  dial.addEventListener('input', renderRuler);
  // Spoken once a slider is let go, not on every step.
  dial.addEventListener('change', () => { demoStatus.textContent = renderRuler(); });
}

for (const button of presetButtons) {
  button.disabled = false;
  button.addEventListener('click', () => {
    const preset = PRESETS[button.dataset.preset];
    for (const dial of dials) dial.value = preset[dial.dataset.side][dial.dataset.dial];
    demoStatus.textContent = renderRuler();
  });
}

renderRuler();

/* Sample estimate */

const cardToggle = $('.card-toggle');
const sampleEstimate = $('#sample-estimate');

cardToggle.addEventListener('click', () => {
  sampleEstimate.hidden = !sampleEstimate.hidden;
  cardToggle.setAttribute('aria-expanded', !sampleEstimate.hidden);
});

/* Quickstart tabs */

const tabs = $$('[role="tab"]');

function selectTab(selected) {
  for (const tab of tabs) {
    const on = tab === selected;
    tab.setAttribute('aria-selected', on);
    tab.tabIndex = on ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !on;
  }
}

tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    selectTab(target);
    target.focus();
  });
});

/* Copy buttons */

const copyStatus = $('#copy-status');

function legacyCopy(text, button) {
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.style.cssText = 'position:fixed;top:0;left:-9999px;font-size:16px';
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    // Blocked by the browser: the caller selects the text instead.
  }
  area.remove();
  button.focus({ preventScroll: true });
  return copied;
}

async function copyText(text, button) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied: try the older route.
  }
  return legacyCopy(text, button);
}

for (const button of $$('.copy')) {
  const label = $('.copy-text', button);
  const pre = $('pre', button.closest('.code'));
  let timer;

  button.addEventListener('click', async () => {
    const copied = await copyText(pre.textContent, button);
    if (!copied) getSelection().selectAllChildren(pre);

    label.textContent = copied ? 'Copied' : 'Select text';
    button.classList.toggle('is-copied', copied);
    copyStatus.textContent = copied
      ? 'Copied to clipboard.'
      : 'Copying is blocked. The text is selected, so you can copy it yourself.';

    clearTimeout(timer);
    timer = setTimeout(() => {
      label.textContent = 'Copy';
      button.classList.remove('is-copied');
      copyStatus.textContent = '';
    }, 2000);
  });
}
