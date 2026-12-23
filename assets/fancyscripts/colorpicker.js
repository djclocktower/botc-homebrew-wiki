import { hexToRgb, rgbToHex, rgbToHsv, hsvToRgb } from './util.js';

/* ── colour picker ──────────────────────────────────────────────────────
   Hand-rolled: a saturation/value square, a hue slider and a hex box in a
   little popover. Exists because <input type="color"> on Android Chrome is
   a grid of ~20 preset swatches with no free choice at all — the one place
   the owner actually reviews from. */
const RECENT_COLORS = [];
function rememberColor(hex) {
  const i = RECENT_COLORS.indexOf(hex);
  if (i >= 0) RECENT_COLORS.splice(i, 1);
  RECENT_COLORS.unshift(hex);
  if (RECENT_COLORS.length > 10) RECENT_COLORS.pop();
}

let openPickerClose = null; // at most one popover open at a time
export function closePicker() { if (openPickerClose) openPickerClose(); }

/* `label` names the colour it sets, for a screen reader */
export function createColorPicker(label, initial, onChange, onDone) {
  const root = document.createElement('div');
  root.className = 'fs-cp';
  const swatch = document.createElement('button');
  swatch.type = 'button';
  swatch.className = 'fs-cp-swatch';
  swatch.setAttribute('aria-label', label);
  swatch.setAttribute('aria-expanded', 'false');
  const pop = document.createElement('div');
  pop.className = 'fs-cp-pop';
  pop.hidden = true;
  pop.setAttribute('role', 'group');
  pop.setAttribute('aria-label', label);
  // a slider to a screen reader: up and down is brightness, left and right
  // saturation, and the value read out says both
  const sv = document.createElement('div');
  sv.className = 'fs-cp-sv';
  sv.tabIndex = 0;
  sv.setAttribute('role', 'slider');
  sv.setAttribute('aria-label', 'Saturation and brightness');
  sv.setAttribute('aria-valuemin', '0');
  sv.setAttribute('aria-valuemax', '100');
  const dot = document.createElement('div');
  dot.className = 'fs-cp-dot';
  sv.append(dot);
  const hue = document.createElement('input');
  hue.type = 'range';
  hue.className = 'fs-cp-hue';
  hue.min = 0; hue.max = 360; hue.step = 1;
  hue.setAttribute('aria-label', 'Hue');
  const row = document.createElement('div');
  row.className = 'fs-cp-row';
  const hex = document.createElement('input');
  hex.type = 'text';
  hex.className = 'fs-cp-hex';
  hex.spellcheck = false;
  hex.setAttribute('aria-label', 'Hex colour');
  hex.autocapitalize = 'off';
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'fs-cp-done';
  done.textContent = 'Done';
  row.append(hex, done);
  const recent = document.createElement('div');
  recent.className = 'fs-cp-recent';
  pop.append(sv, hue, row, recent);
  root.append(swatch, pop);

  const state = rgbToHsv(...(hexToRgb(initial) || [16, 16, 46]));

  const current = () => rgbToHex(...hsvToRgb(state.h, state.s, state.v));
  const paint = (skipHex) => {
    const c = current();
    swatch.style.background = c;
    sv.style.backgroundColor = 'hsl(' + Math.round(state.h) + ', 100%, 50%)';
    dot.style.left = (state.s * 100) + '%';
    dot.style.top = ((1 - state.v) * 100) + '%';
    sv.setAttribute('aria-valuenow', String(Math.round(state.v * 100)));
    sv.setAttribute('aria-valuetext', 'Saturation ' + Math.round(state.s * 100) + '%, brightness ' + Math.round(state.v * 100) + '%');
    hue.value = state.h;
    if (!skipHex) hex.value = c;
  };
  const paintRecent = () => {
    recent.textContent = '';
    for (const c of RECENT_COLORS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fs-cp-chip';
      b.style.background = c;
      b.title = c;
      b.setAttribute('aria-label', c);
      b.addEventListener('click', () => {
        Object.assign(state, rgbToHsv(...hexToRgb(c)));
        emit();
      });
      recent.append(b);
    }
  };
  const emit = (skipHex) => { paint(skipHex); onChange(current()); };

  const svPick = (ev) => {
    const r = sv.getBoundingClientRect();
    state.s = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    state.v = Math.min(1, Math.max(0, 1 - (ev.clientY - r.top) / r.height));
    emit();
  };
  sv.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    sv.setPointerCapture(ev.pointerId);
    svPick(ev);
  });
  sv.addEventListener('pointermove', (ev) => {
    if (sv.hasPointerCapture(ev.pointerId)) svPick(ev);
  });
  sv.addEventListener('pointerup', () => { if (onDone) onDone(); });
  sv.addEventListener('keydown', (ev) => {
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[ev.key];
    if (!move) return;
    ev.preventDefault();
    ev.stopPropagation(); // the arrows nudge the selected element otherwise
    const step = ev.shiftKey ? 0.1 : 0.02;
    state.s = Math.min(1, Math.max(0, state.s + move[0] * step));
    state.v = Math.min(1, Math.max(0, state.v + move[1] * step));
    emit();
  });
  sv.addEventListener('keyup', (ev) => { if (/^Arrow/.test(ev.key) && onDone) onDone(); });
  hue.addEventListener('input', () => {
    state.h = Number(hue.value);
    emit();
  });
  hue.addEventListener('change', () => { if (onDone) onDone(); });
  hex.addEventListener('input', () => {
    const rgb = hexToRgb(hex.value);
    if (rgb) {
      Object.assign(state, rgbToHsv(...rgb));
      emit(true); // keep the half-typed text as the user wrote it
    }
  });
  hex.addEventListener('change', () => { if (onDone) onDone(); });

  const close = () => {
    pop.hidden = true;
    swatch.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    if (openPickerClose === close) openPickerClose = null;
    rememberColor(current());
    if (onDone) onDone();
  };
  const onOutside = (ev) => { if (!root.contains(ev.target)) close(); };
  swatch.addEventListener('click', () => {
    if (!pop.hidden) return close();
    if (openPickerClose) openPickerClose();
    openPickerClose = close;
    paint();
    paintRecent();
    pop.hidden = false;
    swatch.setAttribute('aria-expanded', 'true');
    // keep the popover on screen for swatches near the right edge
    pop.style.left = '0';
    pop.style.right = 'auto';
    const pr = pop.getBoundingClientRect();
    if (pr.right > document.documentElement.clientWidth - 4) {
      pop.style.left = 'auto';
      pop.style.right = '0';
    }
    document.addEventListener('pointerdown', onOutside, true);
  });
  const back = () => { close(); swatch.focus({ preventScroll: true }); };
  done.addEventListener('click', back);
  pop.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    ev.stopPropagation(); // the picker closes, not the settings sheet round it
    back();
  });

  paint();
  return {
    root,
    set(hexValue) {
      const rgb = hexToRgb(hexValue);
      if (rgb) Object.assign(state, rgbToHsv(...rgb));
      paint();
    },
  };
}
