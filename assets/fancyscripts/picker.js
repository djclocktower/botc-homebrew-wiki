/* Fancy Scripts — the wiki script picker: a search box over every published
 * script and collection. A combobox: type to narrow the list, up and down to
 * move, Enter to load, Escape to close.
 */
import { $ } from './state.js';

let rows = [];   // { value: 'script:slug' | 'collection:id', group, label, find }
let picked = ''; // the value of the script being shown, '' for anything else
let shown = [], at = -1;

const fold = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase();
const labelOf = (value) => { const r = rows.find((x) => x.value === value); return r ? r.label : ''; };

/* name the script on the sheet, from its project key; blank for any other */
export function showPicked(scriptKey) {
  picked = !scriptKey.startsWith('wiki:') ? ''
    : scriptKey.startsWith('wiki:c:') ? 'collection:' + scriptKey.slice(7) : 'script:' + scriptKey.slice(5);
  const input = $('fs-wiki-script');
  if (input && $('fs-wiki-list').hidden) input.value = labelOf(picked);
}

function mark(i) {
  const input = $('fs-wiki-script'), opts = $('fs-wiki-list').querySelectorAll('[role="option"]');
  if (opts[at]) opts[at].classList.remove('on');
  at = i;
  if (!opts[i]) { input.removeAttribute('aria-activedescendant'); return; }
  opts[i].classList.add('on');
  opts[i].scrollIntoView({ block: 'nearest' });
  input.setAttribute('aria-activedescendant', opts[i].id);
}

function paint(query) {
  const list = $('fs-wiki-list');
  const words = fold(query).split(/\s+/).filter(Boolean);
  // the start of a word before the middle of one: "the" is not first of all
  // somebody's surname
  const starts = (r) => words.every((w) => (' ' + r.find).includes(' ' + w));
  shown = rows.filter((r) => words.every((w) => r.find.includes(w)));
  if (words.length) shown.sort((a, b) => (a.group === b.group ? starts(b) - starts(a) : 0));
  list.textContent = '';
  let group = '';
  shown.forEach((r, i) => {
    if (r.group !== group) {
      group = r.group;
      const h = document.createElement('div');
      h.className = 'fs-pick-group';
      h.setAttribute('role', 'presentation');
      h.textContent = group;
      list.append(h);
    }
    const o = document.createElement('div');
    o.className = 'fs-pick-opt';
    o.id = 'fs-pick-' + i;
    o.setAttribute('role', 'option');
    o.setAttribute('aria-selected', String(r.value === picked));
    o.dataset.value = r.value;
    o.textContent = r.label;
    list.append(o);
  });
  if (!shown.length) {
    const none = document.createElement('div');
    none.className = 'fs-pick-group';
    none.textContent = rows.length ? 'No match' : 'The list could not be loaded';
    list.append(none);
  }
  at = -1;
  mark(words.length && shown.length ? 0 : shown.findIndex((r) => r.value === picked));
}

function open(on) {
  const input = $('fs-wiki-script'), list = $('fs-wiki-list');
  if (on === !list.hidden) return;
  list.hidden = !on;
  input.setAttribute('aria-expanded', String(on));
  if (on) paint('');
  else { input.removeAttribute('aria-activedescendant'); input.value = labelOf(picked); }
}

export function mountScriptPicker(onPick) {
  const input = $('fs-wiki-script'), list = $('fs-wiki-list'), box = input.parentElement;
  const choose = (value) => {
    const again = value === picked;
    open(false);
    if (!again) onPick(value);
  };
  input.addEventListener('focus', () => { open(true); input.select(); });
  input.addEventListener('click', () => open(true));
  input.addEventListener('input', () => { open(true); paint(input.value); });
  input.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    const n = shown.length;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (list.hidden) { open(true); return; }
      if (n) mark(ev.key === 'ArrowDown' ? (at + 1) % n : (at <= 0 ? n : at) - 1);
    } else if (ev.key === 'Enter' && !list.hidden) {
      ev.preventDefault();
      if (shown[at]) choose(shown[at].value);
    } else if (ev.key === 'Escape' && !list.hidden) {
      ev.stopPropagation(); // the list closes, not the settings sheet round it
      open(false);
    }
  });
  list.addEventListener('mousedown', (ev) => ev.preventDefault()); // the box keeps the focus
  list.addEventListener('click', (ev) => {
    const o = ev.target.closest('[role="option"]');
    if (o) choose(o.dataset.value);
  });
  box.addEventListener('focusout', (ev) => { if (!box.contains(ev.relatedTarget)) open(false); });
}

/* every published script and collection on the wiki, by name */
export async function fillScriptPicker() {
  const feed = (url) => fetch(url).then((r) => r.json()).catch(() => []);
  const [scripts, colls] = await Promise.all([feed('/scripts.json'), feed('/collections.json')]);
  const row = (group, type, key, name, author) => {
    const label = (name || key) + (author ? ' by ' + author : '');
    return { value: type + ':' + key, group, label, find: fold(label) };
  };
  const byLabel = (a, b) => a.label.localeCompare(b.label);
  rows = scripts.filter((s) => s.slug).map((s) => row('Scripts', 'script', s.slug, s.name, s.author)).sort(byLabel)
    .concat(colls.filter((c) => c.id || c.slug).map((c) => row('Collections', 'collection', c.id || c.slug, c.displayName, c.author)).sort(byLabel));
  const input = $('fs-wiki-script');
  if (!$('fs-wiki-list').hidden) paint(input.value);
  else input.value = labelOf(picked);
}
