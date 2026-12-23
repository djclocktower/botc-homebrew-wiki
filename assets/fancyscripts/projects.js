/* Fancy Scripts — loading: a wiki script, a file, a paste, a design; the
 * designs kept in this browser; the design saved with a wiki page. */

import { clone, seedBackTexts, normalizeOptions, dropUploads, uploadRefs } from './script.js';
import {
  rawJson, scriptKey, session, hasWork, set, options, parsed, sourceLabel, booted, $, uploadedFonts, clearFonts,
  writeHeaders, assets, isDataUrl, registerFont, cutText,
} from './state.js';
import { toast, alertBar, note, ask, progress } from './messages.js';
import { commit, reparse, resetHistory, requestRender, afterOptionsReplaced } from './page.js';
import {
  cloud, designObject, cloudKey, designName, paintCloud, openCloudDesign, cloudLeave, cloudDirty, readAutosave,
  autosave, repairUploads, cloudCopy,
} from './sync.js';
import { buildFontSelects, syncControls } from './controls.js';
import { buildElementPanel, buildCharPanel, buildBackPanel } from './panels.js';
import { downloadBlob, exportName, snapshotPages } from './export.js';
import { slimDesign, complete, missingUploads } from './uploads.js';
import { showPicked } from './picker.js';

/* ── loading scripts ── */
export function keyFor(json, slug) {
  if (slug) return 'wiki:' + slug;
  const meta = Array.isArray(json) && json.find((e) => e && e.id === '_meta');
  return 'name:' + ((meta && meta.name) || 'untitled');
}

/* ── telling projects apart ──
   An upload is keyed by its name, and two unrelated files can share one
   ("Game Night"). The same name with a different roster is a different
   project and gets a key of its own, so neither replaces the other. */
function idsOf(j) {
  return new Set((Array.isArray(j) ? j : []).map((e) => (typeof e === 'string' ? e : e && e.id))
    .filter((x) => x && String(x).toLowerCase() !== '_meta').map((x) => String(x).toLowerCase()));
}
export function related(a, b) {
  const x = idsOf(a), y = idsOf(b);
  return !!x.size && [...x].filter((i) => y.has(i)).length * 2 >= x.size;
}
function projectKey(json) {
  const key = keyFor(json, '');
  const isIt = (k) => k === key || String(k || '').startsWith(cutText(key, 96) + '#');
  const known = [];
  if (rawJson != null && isIt(scriptKey)) known.push({ key: scriptKey, script: rawJson });
  for (const d of readRecent()) if (isIt(d.key)) known.push({ key: d.key, script: d.design && d.design.script });
  const same = known.find((k) => related(json, k.script));
  if (same) return { key: same.key };
  const saved = cloud.list.find((d) => d.key === key);
  if (known.length || saved) return { key: cutText(key, 96) + '#' + Date.now().toString(36), saved: saved ? key : '' };
  return { key };
}

/* ── the designs this browser was working on ──
   One autosave slot meant that loading another script replaced a guest's
   only copy of the last one. The project being left is kept here, a few of
   them, and offered back: after the switch, and when its script is loaded
   again. */
const recentKey = () => session.key('botc_fancy_recent');
const RECENT_MAX = 4;

let lastLeft = null;  // the project the last switch left: { key, name }
export function readRecent() {
  try {
    const a = JSON.parse(localStorage.getItem(recentKey()) || '[]');
    return Array.isArray(a) ? a.filter((d) => d && d.key && d.design && d.design.script) : [];
  } catch { return []; }
}
function writeRecent(list) {
  list = list.slice(0, RECENT_MAX);
  // over quota: the oldest goes first
  for (; ; list = list.slice(0, -1)) {
    try { localStorage.setItem(recentKey(), JSON.stringify(list)); return list.length > 0; } catch { if (!list.length) return false; }
  }
}
export function keepRecent(key, name, design) {
  // uploads can run to megabytes, and the autosave needs the room more
  if (JSON.stringify(design).length > 400000) design = slimDesign(key, design).design;
  return writeRecent([{ key, name, at: Date.now(), design }].concat(readRecent().filter((d) => d.key !== key)));
}
export function stashCurrent() {
  if (rawJson == null || !hasWork) return;
  const design = designObject(true);
  design.resume = { key: cloudKey(), at: cloud.base };
  const name = designName();
  if (keepRecent(scriptKey, name, design)) lastLeft = { key: scriptKey, name };
}
async function openRecent(key) {
  const d = readRecent().find((x) => x.key === key);
  if (!d) { toast('That design is no longer kept in this browser.'); return; }
  const epoch = loadEpoch;
  const design = await complete(d.design);
  if (epoch !== loadEpoch) return;
  loadDesign(design);
  if (scriptKey !== d.design.key && scriptKey !== key) return;
  const r = d.design.resume;
  if (r) { cloud.open = r.key && r.key !== cutText(scriptKey, 120) ? r.key : ''; cloud.base = r.at || ''; paintCloud(); }
  set({ hasWork: true });
  writeRecent(readRecent().filter((x) => x.key !== key));
  repairUploads();
}

/* what a load has to tell the reader, and what it can give back */
function afterLoad(info) {
  if (alertBar.blocking && !alertBar.loading) { lastLeft = null; return; } // a question is still open
  const text = [], actions = [];
  const left = lastLeft && lastLeft.key !== scriptKey ? lastLeft : null;
  lastLeft = null;
  if (info.carried && info.carried.length) {
    const n = info.carried.length;
    text.push((n === 1 ? 'The text or sticker you added' : 'The ' + n + ' texts and stickers you added') +
      (left ? ' stayed with “' + left.name + '”.' : ' stayed with the last sheet.'));
    actions.push(['Bring ' + (n === 1 ? 'it' : 'them') + ' over', () => {
      for (const [family, data] of info.fonts) registerFont(family, data);
      buildFontSelects();
      options.custom = (options.custom || []).concat(clone(info.carried));
      commit(); buildElementPanel();
    }]);
  }
  if (parsed.unknown && parsed.unknown.length) {
    text.push('Not known characters: ' + parsed.unknown.slice(0, 6).join(', ') + (parsed.unknown.length > 6 ? '…' : '') + '.');
  }
  if (info.saved) {
    text.push('“' + designName() + '” is already in your designs. This one is kept apart.');
    actions.push(['Use the saved design', () => openCloudDesign(info.saved, false, true)]);
  } else if (info.earlier) {
    text.push('This browser kept an earlier design for this script.');
    actions.push(['Restore it', () => openRecent(scriptKey)]);
  }
  if (left) actions.push(['Back to “' + left.name + '”', () => openRecent(left.key)]);
  if (!text.length && !actions.length) { alertBar(''); return; }
  if (!text.length) text.push('Now showing “' + designName() + '”.');
  alertBar(text.join(' '), actions);
}

let offerEarlier = false; // set for one load that opens a page's saved design over the reader's own
let loadEpoch = 0; // moved by every load, so an answer for a project the reader has left is dropped
export function loadJson(json, label, slug, keepDesign, builderKey) {
  if (!keepDesign) cloudLeave();
  const prev = { rawJson, sourceLabel, scriptKey, bootlegger: options.bootlegger };
  const forced = /^builder:[a-z0-9_-]{1,40}$/i.test(builderKey) ||
    (!slug && keepDesign && typeof builderKey === 'string' && builderKey.startsWith(cutText(keyFor(json, ''), 96) + '#'));
  // an upload or a paste: is it the project already here, or another of the same name?
  const fresh = !forced && !slug && !keepDesign && booted ? projectKey(json) : null;
  const earlier = (!keepDesign || offerEarlier) && readRecent().some((d) => d.key === (fresh ? fresh.key : forced ? builderKey : keyFor(json, slug)));
  set({ rawJson: json, sourceLabel: label || '', scriptKey: forced ? builderKey : fresh ? fresh.key : keyFor(json, slug) });
  /* The Bootlegger tick answers for the script in front of it, so a fresh
     load starts it at whether THIS file carries the Fabled already — and it
     has to be settled before the parse, which is what applies it. A design
     being restored keeps its own answer. */
  if (!keepDesign) options.bootlegger = false; // off by default, even when the file carries it
  if (!reparse()) {
    // not a script: keep what was loaded, the error note says why
    set({ rawJson: prev.rawJson, sourceLabel: prev.sourceLabel, scriptKey: prev.scriptKey });
    options.bootlegger = prev.bootlegger;
    lastLeft = null;
    return false;
  }
  loadEpoch++;
  showPicked(scriptKey);
  set({ hasWork: !!keepDesign });
  let carried = [], carriedFonts = [];
  if (!keepDesign) {
    // what was added to the last sheet by hand belongs to that project: a
    // note written for one group must not ride along onto another script
    carried = booted ? (options.custom || []) : [];
    const theirs = uploadRefs(carried);
    carriedFonts = [...uploadedFonts].filter(([family]) => theirs.includes('upload:' + family));
    options.custom = [];
    dropUploads(options);
    if (uploadedFonts.size) { clearFonts(); buildFontSelects(); }
    // a fresh script gets fresh overrides — the old title would stick otherwise
    options.titleOverride = '';
    options.authorOverride = '';
    options.chars = {};
    options.night.order = { first: null, other: null }; // ids belong to the old script
    options.back.texts = seedBackTexts(parsed.meta.name);
    set({ backColorSeeded: false });
  }
  // charFilter: a search typed for the last roster would hide this one
  set({ selectedId: '', charSel: '', charFilter: '', elementPanelStale: true });
  cloud.active = null;
  cloud.open = '';
  cloud.base = '';
  resetHistory();
  syncControls();
  buildCharPanel();
  buildBackPanel();
  buildElementPanel();
  requestRender();
  showWikiSave();
  paintCloud();
  if (label) note('Loaded ' + label + '.', 'ok');
  offerEarlier = false;
  if (booted) afterLoad({ carried, fonts: carriedFonts, earlier, saved: fresh && fresh.saved });
  // an upload goes to the account like any other design, without waiting for a first edit
  if (booted && fresh && !fresh.saved) cloudDirty();
  return true;
}

export function loadFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    let json;
    try { json = JSON.parse(String(reader.result)); }
    catch { note('That file is not valid JSON.', 'err'); return; }
    try {
      if (json && json.app === 'fancyscripts' && json.options) { loadDesign(json); if (rawJson === json.script) cloudDirty(); }
      else loadJson(json, file.name);
    } catch (e) {
      console.error(e);
      note('That file could not be loaded.', 'err');
    }
  };
  reader.readAsText(file);
}

/* a published script (type 'script', by slug) or collection (type
   'collection', by its kebab id) — both come through /api/page-json, the
   same export their Download JSON buttons save */
/* The design saved with the wiki page that is open, if any: what the page's
   "Fancy Sheet" button opens with, and what Save design writes. */
export let wikiSaved = { key: '', type: '', slug: '', canSave: false, sig: '', at: '' };

let wikiLoadSeq = 0;
export async function loadWikiScript(slug, keepDesign, type) {
  const t = type === 'collection' ? 'collection' : 'script';
  const seq = ++wikiLoadSeq; // a slower answer for a script picked earlier is dropped
  if (!keepDesign) cloudLeave();
  const epoch = loadEpoch;   // and so is one that arrives after a file, a paste or a design was loaded
  note('Loading ' + t + '…');
  loadWikiScript.failed = null;
  try {
    const q = '?type=' + t + '&slug=' + encodeURIComponent(slug);
    const [r, saved] = await Promise.all([
      fetch('/api/page-json' + q + '&nights=1'),
      fetch('/api/fancy-design' + q).then((x) => (x.ok ? x.json() : null)).catch(() => null),
    ]);
    if (!r.ok) throw new Error('Could not load that ' + t + ' (HTTP ' + r.status + ').');
    const json = await r.json();
    if (seq !== wikiLoadSeq || epoch !== loadEpoch) return false;
    const key = 'wiki:' + (t === 'collection' ? 'c:' : '') + slug;
    wikiSaved = { key, type: t, slug, canSave: !!(saved && saved.canSave), sig: (saved && saved.sig) || '', at: (saved && saved.design && saved.savedAt) || '' };
    // The page's saved design, unless this browser is already working on it
    // (an autosave made from that same saved version).
    const auto = readAutosave();
    const mine = keepDesign && auto && auto.key === key && (auto.serverAt || '') === wikiSaved.at;
    let fromSaved = false;
    if (saved && saved.design && !mine) { applyDesignData(saved.design); keepDesign = true; fromSaved = true; offerEarlier = booted; }
    loadJson(json, 'the ' + t + ' from this wiki', (t === 'collection' ? 'c:' : '') + slug, keepDesign);
    if (fromSaved) { buildFontSelects(); note('Opened with the design saved to this ' + t + '.', 'ok'); }
    showWikiSave();
    return fromSaved;
  } catch (e) {
    if (seq !== wikiLoadSeq || epoch !== loadEpoch) return false;
    note(e && e.message ? e.message : 'Could not load that ' + t + '.', 'err');
    if (booted) toast('Could not load that ' + t + '.');
    showPicked(scriptKey); // the picker must not name a script that is not the one shown
    loadWikiScript.failed = { slug, type: t, message: e && e.message };
  }
  showWikiSave();
  return false;
}

function showWikiSave() {
  const box = $('fs-wiki-save');
  if (!box) return;
  const on = wikiSaved.canSave && wikiSaved.key === scriptKey;
  box.hidden = !on;
  if (!on) return;
  $('fs-wiki-save-btn').textContent = 'Save design to this ' + wikiSaved.type;
  $('fs-wiki-unsave-btn').hidden = !wikiSaved.at;
}

/* `force` is the answer to the question below: replace what is there now */
export async function saveToWiki(remove, force) {
  const { type, slug, key } = wikiSaved;
  if (!remove && missingUploads(designObject(false)).length) {
    await repairUploads();
    if (missingUploads(designObject(false)).length &&
      !await ask('Some uploads are missing from this design.', [['go', 'Save anyway']])) return;
    if (wikiSaved.key !== key) return;
  }
  const body = remove ? { type, slug, remove: true } : { type, slug, design: designObject(false) };
  body.base = wikiSaved.at;
  if (force) body.force = true;
  if (!remove && !force) {
    // everyone who opens the page's sheet gets these: read them back first
    const added = (options.custom || []).map((s) => (s.type === 'image' ? 'image: ' + (s.name || 'sticker') : '“' + String(s.text || '').slice(0, 80) + '”'));
    if (added.length && !confirm('This design is public. It includes what you added to the sheet:\n\n' + added.join('\n') + '\n\nSave it?')) return;
    const fonts = Object.keys(body.design.fonts);
    if (fonts.length && !confirm('Share these font files with everyone who opens the design?\n' + fonts.join(', '))) return;
  }
  const r = await fetch('/api/fancy-design', {
    method: 'POST', headers: writeHeaders(), body: JSON.stringify(body),
  });
  const out = await r.json().catch(() => ({}));
  if (r.status === 409 && out.conflict) {
    if (wikiSaved.key !== key) return; // another script was opened meanwhile
    const choices = [['go', remove ? 'Remove it' : 'Replace it']];
    if (session.owner) choices.push(['keep', 'Keep a copy first']);
    const answer = await ask('A newer design is saved to this ' + type + '.', choices);
    if (!answer || wikiSaved.key !== key) return;
    if (answer === 'keep') await keepTheirs(type, slug);
    return saveToWiki(remove, true);
  }
  if (!r.ok) throw new Error(out.error || 'Could not save (HTTP ' + r.status + ').');
  if (wikiSaved.key === key) wikiSaved.at = remove ? '' : out.savedAt || '';
  autosave();
  showWikiSave();
  if (type === 'script' && !remove) {
    // the pictures on the script's page are of this design
    progress('Updating the script page…');
    try {
      await saveScriptImages(slug);
      toast('Saved. The script page shows this sheet.');
    } catch (e) {
      console.error(e);
      toast('Design saved. The script page still has its old image.');
    } finally { progress(''); }
    return;
  }
  toast(remove ? 'Saved design removed' : 'Saved. The ' + type + ' page opens this design.');
}
async function saveScriptImages(slug) {
  const { images } = await snapshotPages();
  const r = await fetch('/api/script-image', {
    method: 'POST', headers: writeHeaders(), body: JSON.stringify({ slug, action: 'set', images, sig: wikiSaved.sig }),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
}
/* the design saved to the page by somebody else, put into My designs before
   it is replaced */
async function keepTheirs(type, slug) {
  const r = await fetch('/api/fancy-design?type=' + type + '&slug=' + encodeURIComponent(slug));
  const j = r.ok ? await r.json() : null;
  if (!j || !j.design) throw new Error('Could not read the saved design. Nothing was replaced.');
  const design = { ...j.design, key: scriptKey, script: rawJson, sourceLabel, serverAt: j.savedAt };
  const name = (cutText(parsed.meta.name || 'Untitled', 44) + ' (earlier copy)');
  if (!await cloudCopy(cutText(scriptKey, 96) + '#' + Date.now().toString(36), name, design)) {
    throw new Error('Could not keep a copy. Nothing was replaced.');
  }
}

/* ── design files ── */
export function applyDesignData(d) {
  clearFonts();
  assets.clear();
  for (const [k, v] of Object.entries(d.assets || {})) if (isDataUrl(v, 'image/')) assets.set(k, v);
  for (const [fam, url] of Object.entries(d.fonts || {})) registerFont(fam, url);
  set({ options: normalizeOptions(d.options || {}) });
}
export function loadDesign(d) {
  cloudLeave(); // the design being left is kept in this browser, and goes to the account
  const before = { options, assets: [...assets], fonts: [...uploadedFonts] };
  applyDesignData(d);
  if (d.script) {
    if (!loadJson(d.script, d.sourceLabel || 'the design file', d.key && d.key.startsWith('wiki:') ? d.key.slice(5) : '', true, d.key)) {
      // its script could not be read: nothing changes, and the note says why
      set({ options: before.options });
      clearFonts();
      for (const [family, data] of before.fonts) registerFont(family, data);
      assets.clear();
      for (const [k, v] of before.assets) assets.set(k, v);
      return;
    }
  } else {
    afterOptionsReplaced();
  }
  buildFontSelects();
  note('Design loaded.', 'ok');
}
export function saveDesign() {
  const d = designObject(true);
  const blob = new Blob([JSON.stringify(d)], { type: 'application/json' });
  downloadBlob(blob, exportName('fancy.json', ''));
  toast('Design saved');
}
