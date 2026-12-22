/* Fancy Scripts — the pictures and fonts of a design too big for localStorage.
 *
 * The autosave and the designs kept beside it live in localStorage, which
 * holds about 5 MB; one design's uploads can be more. When they do not fit,
 * the design is written without them and MARKED (`slim`), and they go into
 * IndexedDB under the id in its `copy`. complete() puts the two together
 * again. A design still missing a picture is never saved over a copy that
 * has it: see missingUploads() and repairUploads() (sync.js).
 */
import { uploadRefs } from './script.js';
import { session } from './state.js';

const KEEP_MS = 30 * 86400000; // a record nothing points at any more goes after this

let opening = null;
function openDb() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = window.indexedDB.open('botc-fancy-uploads', 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('uploads', { keyPath: 'id' }); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return opening;
}
async function inStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('uploads', mode);
    const req = fn(tx.objectStore('uploads'));
    tx.oncomplete = () => resolve(req && req.result);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

/* one record per project per tab, rewritten only when its uploads change */
const kept = new Map(); // project key -> { id, sig }
const sigOf = (d) => Object.keys(d.assets || {}).sort().join() + '|' +
  Object.entries(d.fonts || {}).map(([f, u]) => f + ':' + u.length).sort().join();

/* a copy of the design without its uploads, which go into IndexedDB;
   `stored` settles false when they could not be kept */
export function slimDesign(key, design) {
  const sig = sigOf(design);
  let rec = kept.get(key);
  if (!rec || rec.sig !== sig) {
    rec = { id: rec ? rec.id : crypto.getRandomValues(new Uint32Array(3)).join('-'), sig };
    kept.set(key, rec);
    const mine = rec;
    rec.stored = inStore('readwrite', (s) => s.put({ id: mine.id, owner: session.owner, at: Date.now(), assets: design.assets, fonts: design.fonts }))
      .then(() => true, () => { if (kept.get(key) === mine) mine.sig = ''; return false; });
  }
  return { design: { ...design, assets: {}, fonts: {}, slim: true, copy: rec.id }, stored: rec.stored };
}

/* the design as it was before slimDesign(), or as much of it as was kept */
export async function complete(d) {
  if (!d || !d.slim) return d;
  const rec = d.copy ? await inStore('readonly', (s) => s.get(d.copy)).catch(() => null) : null;
  const out = { ...d };
  delete out.slim;
  delete out.copy;
  if (rec) {
    out.assets = { ...rec.assets, ...d.assets };
    out.fonts = { ...rec.fonts, ...d.fonts };
    kept.set(d.key, { id: rec.id, sig: rec.owner === session.owner ? sigOf(rec) : '', stored: Promise.resolve(true) });
  }
  return out;
}

/* the uploads a design draws and does not carry, as its options name them */
export function missingUploads(d) {
  return uploadRefs(d.options || {}).filter((ref) => (ref.startsWith('asset:')
    ? !(d.assets || {})[ref.slice(6)] : !(d.fonts || {})[ref.slice(7)]));
}

/* records no design in this browser points at, once they are old */
export async function pruneUploads(ids) {
  try {
    const all = await inStore('readonly', (s) => s.getAll());
    const old = all.filter((r) => r.owner === session.owner && !ids.includes(r.id) && Date.now() - r.at > KEEP_MS);
    if (old.length) await inStore('readwrite', (s) => { for (const r of old) s.delete(r.id); });
  } catch { /* no IndexedDB: nothing was kept */ }
}
