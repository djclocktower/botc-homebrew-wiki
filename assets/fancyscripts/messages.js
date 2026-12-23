/* Fancy Scripts — what the page says: the settings note, toasts, the bar over
 * the page and the export's progress line. */

import { $ } from './state.js';
import { fitPreview } from './page.js';
import { EXPORT_BUTTONS, exporting } from './export.js';

/* ── messages ── */
export function note(text, kind) {
  const box = $('fs-note');
  box.textContent = text || '';
  box.className = 'fs-note' + (kind ? ' fs-note-' + kind : '');
  box.hidden = !text;
}

export function showWarnings(list) {
  const box = $('fs-warnings');
  box.textContent = '';
  box.hidden = !list.length;
  for (const w of list) {
    const p = document.createElement('p');
    p.textContent = w;
    box.append(p);
  }
}

export function toast(text) {
  const t = $('fs-toast');
  if (!t) return;
  t.hidden = false;
  t.textContent = text; // after it shows: its live region reads what changes in it
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
}

/* A message over the page with its own actions (the settings note is off
   screen on a phone). `blocking` holds the export buttons until it is
   answered. */
export function alertBar(text, actions, opts) {
  const box = $('fs-alert');
  if (!box) return;
  alertBar.blocking = !!(text && opts && opts.blocking);
  box.textContent = '';
  box.hidden = !text;
  box.className = 'fs-alert' + (opts && opts.err ? ' fs-alert-err' : '');
  for (const id of EXPORT_BUTTONS) if ($(id)) $(id).disabled = alertBar.blocking || exporting;
  if (text) {
    const span = document.createElement('span');
    span.textContent = text;
    box.append(span);
    const all = (actions || []).concat(alertBar.blocking ? [] : [['Dismiss', () => {}]]);
    for (const [label, fn] of all) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sbx-b';
      b.textContent = label;
      b.addEventListener('click', () => { alertBar(''); fn(); });
      box.append(b);
    }
  }
  fitPreview();
}

/* A question in the page's own dialog: `choices` are [value, label], the
   first one the main one. Resolves with the value picked, '' for Cancel. */
export function ask(text, choices) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'sbx-dlg fs-ask';
    const p = document.createElement('p');
    p.textContent = text;
    p.id = 'fs-ask-text';
    dlg.setAttribute('aria-labelledby', p.id);
    const row = document.createElement('div');
    row.className = 'sbx-dlg-btns';
    const button = (value, label, cls) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fs-btn' + cls;
      b.textContent = label;
      b.addEventListener('click', () => { dlg.returnValue = value; dlg.close(value); });
      row.append(b);
    };
    button('', 'Cancel', '');
    choices.slice(1).forEach(([value, label]) => button(value, label, ''));
    button(choices[0][0], choices[0][1], ' sbx-dlg-go');
    dlg.addEventListener('cancel', () => { dlg.returnValue = ''; });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(dlg.returnValue); });
    dlg.append(p, row);
    document.body.append(dlg);
    dlg.showModal();
  });
}

export function progress(text) {
  const p = $('fs-progress');
  if (!p) return;
  p.textContent = text || '';
  p.hidden = !text;
}
