/* Fancy Scripts — keeping the open design: the autosave in this browser and
 * the copy on the account. */

import {
  session, options, scriptKey, assets, uploadedFonts, rawJson, sourceLabel, parsed, outbox, writeHeaders, $,
  isDataUrl, registerFont, cutText,
} from './state.js';
import { SNAP } from './state.js';
import { toast } from './messages.js';
import { history, afterOptionsReplaced, requestRender } from './page.js';
import { wikiSaved, stashCurrent, loadDesign, applyDesignData } from './projects.js';
import { buildFontSelects } from './controls.js';
import { slimDesign, missingUploads } from './uploads.js';

/* ── autosave ── */
const autosaveKey = () => session.key('botc_fancy_v2');
let autosaveTimer = null;
let autosavePending = false;
export function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosavePending = true;
  autosaveTimer = setTimeout(autosave, 900);
}
// an edit made just before leaving (a reload, switching apps on a phone) is kept
const flushAutosave = () => { if (autosavePending) { clearTimeout(autosaveTimer); autosave(); } cloudPush(true); };
window.addEventListener('pagehide', flushAutosave);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAutosave(); });
export function designObject(includeScript) {
  // only the uploads this design still uses: a replaced or removed one
  // stays in memory for Undo, but is not written out again
  const fontRefs = new Set();
  const used = JSON.stringify(options, (key, value) => {
    if (/font/i.test(key) && typeof value === 'string' && value.startsWith('upload:')) {
      fontRefs.add(value.slice(7));
    }
    return value;
  });
  const o = { v: 2, app: 'fancyscripts', key: scriptKey, options,
    assets: Object.fromEntries([...assets].filter(([id]) => used.includes('asset:' + id))),
    fonts: Object.fromEntries([...uploadedFonts].filter(([family]) => includeScript || fontRefs.has(family))) };
  if (wikiSaved.key && wikiSaved.key === scriptKey) o.serverAt = wikiSaved.at;
  if (includeScript) { o.script = rawJson; o.sourceLabel = sourceLabel; }
  return o;
}
let autosaveWarned = false;
export function autosave() {
  autosavePending = false;
  if (rawJson == null || SNAP) return;
  const full = designObject(true);
  full.resume = { key: cloudKey(), at: cloud.base, rev: cloud.active && cloud.active.rev };
  if (cloud.active) stageSave(full);
  try {
    localStorage.setItem(autosaveKey(), JSON.stringify(full));
  } catch {
    // over quota (uploads are big): the files go into IndexedDB (uploads.js)
    try {
      const slim = slimDesign(scriptKey, full);
      localStorage.setItem(autosaveKey(), JSON.stringify(slim.design));
      slim.stored.then((ok) => {
        if (ok || autosaveWarned) return;
        autosaveWarned = true;
        toast('Uploads are too large to keep in this browser. Save a design file to keep them.');
      });
    } catch { /* storage unavailable — nothing to do */ }
  }
}

/* ── uploads that went missing ──
   A design can come back from this browser without some of its pictures (the
   storage was full, or was cleared). The account's copy still has them, so
   nothing is saved over that copy until they have been fetched from it. */
const lost = new Set(); // refs no copy has any more: waiting on them would save nothing, ever
const missingHere = () => missingUploads({ options, assets: Object.fromEntries(assets), fonts: Object.fromEntries(uploadedFonts) })
  .filter((ref) => !lost.has(ref));
const onAccount = () => !!cloud.base || cloud.list.some((d) => d.key === cloudKey());
const heldBack = () => cloud.active && !cloud.active.design && onAccount() && missingHere().length > 0;
export async function repairUploads() {
  let need = missingHere();
  if (!need.length) return true;
  const before = rawJson, key = cloudKey();
  if (session.owner && onAccount()) {
    let j = null, gone = false;
    try {
      const r = await fetch('/api/my-designs?key=' + encodeURIComponent(key));
      gone = r.status === 404;
      if (r.ok) j = await r.json();
    } catch { j = null; }
    if (before !== rawJson || key !== cloudKey()) return true;
    if (!gone && !(j && j.design)) return false; // unreachable: tried again with the next save
    const theirs = (j && j.design) || {};
    for (const ref of need) {
      const data = ref.startsWith('asset:') ? (theirs.assets || {})[ref.slice(6)] : (theirs.fonts || {})[ref.slice(7)];
      if (!data) continue;
      if (ref.startsWith('asset:')) { if (isDataUrl(data, 'image/')) assets.set(ref.slice(6), data); }
      else registerFont(ref.slice(7), data);
    }
    buildFontSelects();
    requestRender();
    scheduleAutosave();
    need = missingHere();
  }
  for (const ref of need) lost.add(ref);
  if (need.length) toast('Some of this design’s uploads were not kept. Add them again.');
  return true;
}
export function readAutosave() {
  if (SNAP) return null;
  try {
    const raw = localStorage.getItem(autosaveKey());
    if (!raw) return null;
    const d = JSON.parse(raw);
    return d && d.app === 'fancyscripts' ? d : null;
  } catch { return null; }
}
// Keep the version this tab actually read. A later stamp from a different
// tab is not permission to overwrite that tab's work.
export const cloud = { on: false, list: [], timer: 0, chain: Promise.resolve(), full: false,
  open: '', base: '', active: null, pending: new Map(), sending: new Set(), warned: false };
export function cloudKey() { return cloud.open || cutText(scriptKey, 120); }
export function cloudLeave() { stashCurrent(); cloudPush(); }
export function designName() {
  return String((options.titleOverride || '').trim() || (parsed && parsed.meta && parsed.meta.name) || 'Untitled');
}
function revisionId() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-');
}
export function cloudDirty() {
  if (rawJson == null || SNAP) return;
  const key = cloudKey();
  const slot = cloud.active ? cloud.active.slot : revisionId();
  cloud.active = { key, slot, rev: revisionId(), base: cloud.base };
  cloud.full = false;
  paintCloud();
  clearTimeout(cloud.timer);
  if (session.owner) cloud.timer = setTimeout(cloudPush, 15000);
}
function stageSave(full) {
  if (!session.owner || !cloud.active) return;
  const item = cloud.active;
  if (item.design || heldBack()) return;
  const entry = cloud.list.find(d => d.key === item.key);
  item.name = cloud.open && entry ? entry.name : designName();
  const { resume, ...design } = full;
  item.design = JSON.stringify(design);
  cloud.pending.set(item.slot, item);
  if (outbox) outbox.put(item).catch(() => {
    if (!cloud.warned) { cloud.warned = true; toast('Save a design file to keep your changes.'); }
  });
}
let retryTimer, retries = 0;
function retryLater() {
  if (retryTimer || retries >= 4) return;
  retryTimer = setTimeout(retryPending, 20000 * ++retries);
}
function queueSave(item, leaving) {
  if (!cloud.on || cloud.sending.has(item.rev)) return;
  cloud.sending.add(item.rev);
  cloud.chain = cloud.chain.then(async () => {
    const { key, name, slot, rev, base } = item;
    if (cloud.pending.get(slot) !== item) return;
    const body = JSON.stringify({ key, name, base }).slice(0, -1) + ',"design":' + item.design + '}';
    let r, j;
    try {
      r = await fetch('/api/my-designs', { method: 'POST', headers: writeHeaders(), body,
        keepalive: leaving === true && new Blob([body]).size < 60000 });
      j = await r.json();
    } catch { retryLater(); return; }
    if (!r.ok || !j.at) {
      if (r.status >= 500 || r.status === 429) retryLater();
      if (r.status === 401 || j.accountChanged) cloud.on = false;
      if (r.status === 413) toast('This design is too large to keep on your account. It is still kept in this browser.');
      if (j.full && cloudKey() === key) { cloud.full = true; toast(j.error); }
      return;
    }
    retries = 0;
    const next = cloud.pending.get(slot);
    if (next === item) cloud.pending.delete(slot);
    else if (next) next.base = j.at;
    if (cloud.active && cloud.active.slot === slot) {
      cloud.base = j.at;
      if (cloud.active.rev === rev) cloud.active = null;
      else cloud.active.base = j.at;
      const saved = readAutosave();
      if (saved && saved.resume && saved.resume.rev === rev) {
        saved.resume = { key, at: j.at };
        try { localStorage.setItem(autosaveKey(), JSON.stringify(saved)); } catch { /* quota */ }
      }
    }
    if (outbox) await outbox.acknowledge(item, j.at);
    cloud.list = [{ key, name: j.name || name, at: j.at }].concat(cloud.list.filter(d => d.key !== key));
    if (j.copy) {
      toast('Saved. The version from your other device is kept as "' + j.copy + '".');
      cloudList();
    }
  }).catch(() => {}).finally(() => { cloud.sending.delete(item.rev); paintCloud(); });
}
export function cloudPush(leaving) {
  clearTimeout(cloud.timer);
  if (cloud.active && rawJson != null) {
    if (!cloud.active.design) autosave();
    if (cloud.active.design) queueSave(cloud.active, leaving);
    else if (cloud.on && heldBack()) {
      repairUploads().then((ok) => { if (!ok) retryLater(); else if (cloud.active && !heldBack()) cloudPush(); paintCloud(); });
    }
  }
  return cloud.chain;
}
/* one more design on the account, beside the open one */
export async function cloudCopy(key, name, design) {
  const r = await fetch('/api/my-designs', { method: 'POST', headers: writeHeaders(), body: JSON.stringify({ key, name, base: '', design }) });
  if (r.ok) cloudList();
  return r.ok;
}
async function cloudList() {
  try {
    const r = await fetch('/api/my-designs');
    if (!r.ok) return null;
    const j = await r.json();
    if (String(j.owner) !== session.owner) { location.reload(); return null; }
    cloud.list = Array.isArray(j.designs) ? j.designs : [];
    paintCloud();
    return j;
  } catch { return null; }
}
/* Open one of the account's designs. `auto` is the page doing it by itself
   on load, which never replaces a design somebody has started changing. */
export async function openCloudDesign(key, auto, keepRoster) {
  const before = rawJson;
  let j = null;
  try {
    const r = await fetch('/api/my-designs?key=' + encodeURIComponent(key));
    if (r.ok) j = await r.json();
  } catch { j = null; }
  if (!j || !j.design) { if (!auto) toast('Could not open that design.'); paintCloud(); return; }
  if (String(j.owner) !== session.owner || before !== rawJson) return;
  if (auto && (history.stack.length > 1 || cloud.active)) return;
  const d = j.design;
  // the page's owner has saved a design since this one was made: theirs is shown
  if (auto && wikiSaved.key === d.key && wikiSaved.at && (d.serverAt || '') !== wikiSaved.at) return;
  if (keepRoster) {
    d.script = rawJson; d.key = scriptKey; d.sourceLabel = sourceLabel;
  }
  loadDesign(d);
  cloud.base = j.at;
  cloud.open = key !== cutText(scriptKey, 120) ? key : '';
  scheduleAutosave();
  paintCloud();
  if (auto) toast('Opened your saved design');
}
export async function cloudDelete() {
  const key = $('fs-cloud-sel').value;
  const entry = cloud.list.find((d) => d.key === key);
  if (!entry || !confirm('Delete "' + entry.name + '" from your account?')) return;
  try {
    clearTimeout(cloud.timer);
    await cloud.chain;
    const r = await fetch('/api/my-designs', { method: 'POST', headers: writeHeaders(), body: JSON.stringify({ remove: key }) });
    if (!r.ok) throw new Error();
  } catch { toast('Could not delete that design.'); return; }
  cloud.list = cloud.list.filter((d) => d.key !== key);
  cloud.full = false;
  if (cloudKey() === key) { cloud.active = null; cloud.base = ''; }
  for (const [slot, item] of cloud.pending) {
    if (item.key !== key) continue;
    cloud.pending.delete(slot);
    if (outbox) await outbox.acknowledge(item);
  }
  scheduleAutosave();
  paintCloud();
  toast('Deleted');
}
export function paintCloud() {
  const row = $('fs-cloud');
  if (!row) return;
  row.hidden = !cloud.on || !cloud.list.length;
  const unsaved = cloud.on && !cloud.active && !cloud.base && !cloud.full && rawJson != null;
  $('fs-save-hint').textContent = cloud.full ? 'Your account is full. Delete a design to keep more.'
    : cloud.on && heldBack() ? 'Not saved to your account yet: some uploads are missing.'
    : cloud.on && cloud.active ? 'Saving to your account…'
    : cloud.on && cloud.base ? 'Kept on your account.'
    : unsaved ? 'Autosaved in this browser only.' : 'Autosaved in this browser.';
  if ($('fs-cloud-save')) $('fs-cloud-save').hidden = !unsaved;
  const sel = $('fs-cloud-sel'), key = cloudKey();
  sel.textContent = '';
  sel.append(new Option('Open a design…', ''));
  // two designs of one name are told apart by when they were saved
  const twice = (name) => cloud.list.filter((d) => d.name === name).length > 1;
  const when = (at) => { const t = new Date(at); return isNaN(t) ? '' : ' (' + t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + ')'; };
  for (const d of cloud.list) sel.append(new Option(d.name + (twice(d.name) ? when(d.at) : ''), d.key));
  sel.value = cloud.list.some((d) => d.key === key) ? key : '';
  $('fs-cloud-del').disabled = !sel.value;
}
/* Once the page is up: read the account's designs and settle which one
   should be open. `plain` is a visit with no script asked for; `hadLocal`
   says this browser had an autosave to open. */
export async function cloudStart(plain, saved) {
  if (SNAP) return;
  const initial = rawJson;
  const resume = saved && saved.resume;
  if (resume && saved.key === scriptKey) {
    cloud.open = resume.key && resume.key !== cutText(scriptKey, 120) ? resume.key : '';
    cloud.base = resume.at || '';
  }
  if (!session.owner) { repairUploads(); return; }
  const previous = outbox ? await outbox.list().catch(() => []) : [];
  for (const item of previous) {
    if (!cloud.pending.has(item.slot)) cloud.pending.set(item.slot, item);
    if (initial === rawJson && !cloud.active && resume && resume.rev === item.rev && item.key === cloudKey()) {
      cloud.active = item;
      // The outbox has the uploads even if only a slim autosave fitted.
      if (plain) { applyDesignData(JSON.parse(item.design)); buildFontSelects(); afterOptionsReplaced(); }
    }
  }
  if (initial === rawJson && !cloud.active && resume && resume.rev && saved.key === scriptKey && plain) cloudDirty();
  const j = await cloudList();
  if (!j) { retryLater(); return; }
  await repairUploads();
  cloud.on = true;
  for (const item of cloud.pending.values()) queueSave(item);
  paintCloud();
  if (initial !== rawJson || cloud.active) { cloudPush(); return; }
  const key = cloudKey();
  const remote = cloud.list.find(d => d.key === key);
  if (remote && remote.at !== cloud.base) openCloudDesign(key, true, !plain);
  else if (!remote && plain && !saved && cloud.list.length) openCloudDesign(cloud.list[0].key, true);
}
async function retryPending() {
  clearTimeout(retryTimer);
  retryTimer = null;
  if (!session.owner) return;
  if (!await cloudList()) { retryLater(); return; }
  cloud.on = true;
  for (const item of cloud.pending.values()) queueSave(item);
  cloudPush();
}
window.addEventListener('online', retryPending);
