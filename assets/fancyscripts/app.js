/* Fancy Scripts — the page: boot, and the wiring of the fixed buttons.
 *
 * The controller is split by job: state.js (what everything shares),
 * messages.js, page.js (undo, render loop, tabs, zoom), projects.js (loading,
 * kept designs), picker.js (the wiki list), sync.js (autosave, the account),
 * uploads.js (files too big for it), controls.js and colorpicker.js (inputs), cards.js and panels.js (the settings),
 * select.js (drag, keyboard) and export.js. The pages themselves are sheet.js
 * (the script sheet), night.js (night order + jinx pages) and back.js (the
 * back cover); parsing, the option model and geometry are script.js.
 *
 * No top-level await in any of them: Safari runs a second importer of a
 * module that awaits before it has finished. boot() awaits instead.
 */

import {
  setOfficialRoster, setSaoCompare, SHEET_W, normalizeOptions, withBootlegger, deepMerge, pageKey,
} from './script.js';
import {
  $, rawJson, options, zoom, lastScale, openSession, session, set, scriptKey, pages, derived, layouts,
} from './state.js';
import { note, toast, alertBar } from './messages.js';
import {
  requestRender, undo, redo, setZoom, fitPreview, reparse, seededBack, pushHistory, afterOptionsReplaced, render,
} from './page.js';
import {
  loadFile, loadJson, saveToWiki, wikiSaved, loadWikiScript, keyFor, related, readRecent,
  applyDesignData, keepRecent,
} from './projects.js';
import { mountScriptPicker, fillScriptPicker } from './picker.js';
import { complete, pruneUploads } from './uploads.js';
import { readAutosave, cloudStart, autosave } from './sync.js';
import { syncControls, readImageFile, readAsDataURL, buildFontSelects, useFontFile } from './controls.js';
import {
  buildScriptOpts, buildPagesCard, buildTitleCard, buildLayoutCard, buildColorsCard, buildFontsCard, buildBgCard,
  buildNightCard, buildAppCard, buildJinxCard, buildExportCard,
} from './cards.js';
import { buildBackPanel, buildCharPanel, buildElementPanel, addSticker, findSticker } from './panels.js';
import { mountPreviewDrag, onKey, setSelected, cancelDrag } from './select.js';
import { withExport, exportShare, exportPNG, exportPDF, exportPrint, exportAll, copyImage, snapshotPages } from './export.js';
import { backCanvas } from './back.js';
import { onArtTrimmed, clamp, fontsChanged, warmFonts } from './util.js';
import { pixelWorkerActive } from './jobs.js';
import { SNAP } from './state.js';

/* ── what a first visit shows before a script is picked ── */
const SAMPLE_TROUBLE_BREWING = [
  { id: '_meta', name: 'Trouble Brewing', author: 'The Pandemonium Institute' },
  'washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortuneteller',
  'undertaker', 'monk', 'ravenkeeper', 'virgin', 'slayer', 'soldier', 'mayor',
  'butler', 'drunk', 'recluse', 'saint',
  'poisoner', 'spy', 'scarletwoman', 'baron', 'imp',
];

/* ── boot ── */
async function boot() {
  await openSession();
  onArtTrimmed(requestRender);
  buildScriptOpts();
  buildPagesCard();
  buildTitleCard();
  buildLayoutCard();
  buildColorsCard();
  buildFontsCard();
  buildBgCard();
  buildNightCard();
  buildAppCard();
  buildJinxCard();
  buildExportCard();
  buildBackPanel();
  buildCharPanel();
  buildElementPanel();
  syncControls();
  mountPreviewDrag();
  document.addEventListener('keydown', onKey);

  // the official roster: roles.json + the site's jinx list + the night
  // positions, handed to the engine
  try {
    const [roles, jinxes, night] = await Promise.all([
      fetch('assets/roles.json').then((r) => r.json()),
      fetch('assets/official-jinxes.json').then((r) => r.json()),
      fetch('assets/night-order.json').then((r) => r.json()),
    ]);
    setOfficialRoster(roles, jinxes, night);
  } catch {
    note('Could not load the official roster. Official ids will show as plain text.', 'err');
  }
  if (window.saoCompare) setSaoCompare(window.saoCompare);

  // wire the static inputs
  $('fs-file').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) loadFile(f);
    e.target.value = '';
  });
  $('fs-upload-btn').addEventListener('click', () => $('fs-file').click());
  $('fs-paste-toggle').addEventListener('click', () => {
    const box = $('fs-paste-box');
    box.hidden = !box.hidden;
    $('fs-paste-toggle').textContent = box.hidden ? '…or paste JSON directly' : 'Hide the paste box';
  });
  $('fs-paste-load').addEventListener('click', () => {
    try {
      loadJson(JSON.parse($('fs-paste-text').value), 'the pasted JSON');
      $('fs-paste-box').hidden = true;
      $('fs-paste-toggle').textContent = '…or paste JSON directly';
    } catch {
      note('Pasted text is not valid JSON.', 'err');
    }
  });
  const wikiSaveClick = (remove) => async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try { await saveToWiki(remove); } catch (err) { note(err.message, 'err'); } finally { btn.disabled = false; }
  };
  $('fs-wiki-save-btn').addEventListener('click', wikiSaveClick(false));
  $('fs-wiki-unsave-btn').addEventListener('click', (e) => {
    if (confirm('Remove the design saved to this ' + wikiSaved.type + '?')) wikiSaveClick(true)(e);
  });
  mountScriptPicker((v) => {
    const i = v.indexOf(':');
    loadWikiScript(v.slice(i + 1), false, v.slice(0, i));
  });

  $('fs-export-share').addEventListener('click', (e) => withExport(e.currentTarget, exportShare));
  // The way back: the roster goes to the Script Builder the same way it
  // came (localStorage, read once), so the characters can be changed there
  // and the sheet re-pressed.
  $('fs-to-builder').addEventListener('click', () => {
    if (rawJson == null) { note('Load a script first.', 'err'); return; }
    // with the Bootlegger if it is ticked: it is on the roster the reader is
    // looking at, and a round trip that quietly dropped it would come back
    // with the box unticked
    toBuilder(false);
  });
  $('fs-to-builder-copy').addEventListener('click', () => toBuilder(true));
  $('fs-export-png').addEventListener('click', (e) => withExport(e.currentTarget, exportPNG));
  $('fs-export-pdf').addEventListener('click', (e) => withExport(e.currentTarget,
    options.exportOpts.pdfMode === 'image' ? exportPDF : exportPrint));
  $('fs-export-all').addEventListener('click', (e) => withExport(e.currentTarget, exportAll));
  $('fs-export-copy').addEventListener('click', (e) => withExport(e.currentTarget, async () => {
    try { await copyImage(); } catch (err) { note((err && err.message) || 'Could not copy.', 'err'); }
  }));
  $('fs-undo').addEventListener('click', undo);
  $('fs-redo').addEventListener('click', redo);
  const zoomTo = (z) => setZoom(clamp(z, 0.15, 3));
  const zoomNow = () => (zoom === 'fit' ? lastScale : zoom);
  $('fs-zoom-in').addEventListener('click', () => zoomTo(zoomNow() * 1.25));
  $('fs-zoom-out').addEventListener('click', () => zoomTo(zoomNow() / 1.25));
  $('fs-zoom-fit').addEventListener('click', () => setZoom('fit'));
  $('fs-zoom-width').addEventListener('click', () => setZoom(Math.min(1, ($('fs-preview').clientWidth - 12) / SHEET_W)));
  // ctrl+wheel and pinch zoom the preview
  $('fs-preview').addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    zoomTo(zoomNow() * (ev.deltaY < 0 ? 1.1 : 0.9));
  }, { passive: false });
  const spread = ({ touches: [a, b] }) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  $('fs-preview').addEventListener('touchstart', (ev) => {
    if (ev.touches.length !== 2) return;
    cancelDrag(); // the first finger may have landed on something movable
    const d0 = spread(ev), z0 = zoomNow();
    // listened for on what the fingers are on: a redraw takes that off the
    // page, and its events then reach nothing above it
    const on = new Set([...ev.touches].map((x) => x.target));
    const move = (e) => { if (e.touches.length === 2) zoomTo(z0 * (spread(e) / d0)); };
    const end = () => {
      for (const n of on) { n.removeEventListener('touchmove', move); n.removeEventListener('touchend', end); n.removeEventListener('touchcancel', end); }
    };
    for (const n of on) { n.addEventListener('touchmove', move, { passive: true }); n.addEventListener('touchend', end); n.addEventListener('touchcancel', end); }
  }, { passive: true });

  new ResizeObserver(fitPreview).observe($('fs-preview'));
  if ($('fs-scroll')) new ResizeObserver(fitPreview).observe($('fs-scroll'));
  // on a phone the page tabs wrap: the page above the strip ends where it does
  new ResizeObserver(() => {
    const h = $('fs-splitbar').offsetHeight;
    if (h) document.documentElement.style.setProperty('--fs-split-h', h + 'px');
  }).observe($('fs-splitbar'));

  // the settings drawer on a phone (the builder's: .sbx-side.on + the scrim)
  // a closed drawer is off screen: it is taken out of the Tab order too
  const drawerInert = () => { $('sbx-side').inert = window.innerWidth <= 900 && !$('sbx-side').classList.contains('on'); };
  const side = (on) => {
    const was = $('sbx-side').classList.contains('on');
    $('sbx-side').classList.toggle('on', on);
    $('sbx-scrim').classList.toggle('on', on);
    document.documentElement.classList.toggle('sbx-locked', on);
    // on a phone the page moves above the settings sheet (fancyscripts.html)
    split(on && window.innerWidth <= 900);
    drawerInert();
    if (window.innerWidth > 900 || on === was) return;
    if (on) $('sbx-close').focus(); else $('sbx-open').focus();
  };
  drawerInert();
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || window.innerWidth > 900 || !$('sbx-side').classList.contains('on')) return;
    if (document.querySelector('dialog[open]')) return;
    side(false);
  });
  // In the split the preview covers the bar, so the page tabs and undo/redo
  // move to a strip between the page and the sheet, and back again after.
  const split = (on) => {
    document.documentElement.classList.toggle('fs-split', on);
    const bar = $('fs-splitbar');
    bar.hidden = !on;
    const zb = document.querySelector('.fs-zoombar');
    // the zoom buttons ride on the page's corner: the fitted page is too
    // small to judge a fine change by
    if (on) { bar.append($('fs-tabs'), $('fs-undo'), $('fs-redo')); $('fs-scroll').append(zb); }
    else if (bar.firstChild) {
      document.querySelector('.fs-tabrow').prepend($('fs-tabs'));
      document.querySelector('.fs-tabrow').append(zb);
      document.querySelector('.sbx-bar .sbx-acts').prepend($('fs-undo'), $('fs-redo'));
    }
    fitPreview();
  };
  // the bar's More menu (the builder's .sbx-menu)
  const menu = (on) => { $('fs-more-menu').classList.toggle('on', on); $('fs-more').setAttribute('aria-expanded', String(on)); };
  $('fs-more').addEventListener('click', (e) => { e.stopPropagation(); menu(!$('fs-more-menu').classList.contains('on')); });
  document.addEventListener('click', () => menu(false));
  $('sbx-open').addEventListener('click', () => side(true));
  $('sbx-close').addEventListener('click', () => side(false));
  $('sbx-scrim').addEventListener('click', () => side(false));
  window.addEventListener('resize', () => {
    split(window.innerWidth <= 900 && $('sbx-side').classList.contains('on'));
    drawerInert();
  });

  // drop a file anywhere: a script or design JSON loads, an image becomes
  // a sticker on the page being shown, a font joins the font menus
  document.addEventListener('dragover', (ev) => { ev.preventDefault(); });
  document.addEventListener('drop', async (ev) => {
    ev.preventDefault();
    const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (!f) return;
    try {
      if (/json$/i.test(f.name) || /json/i.test(f.type)) loadFile(f);
      else if (/^image\//.test(f.type)) addSticker('image', await readImageFile(f), f.name);
      else if (/\.(ttf|otf|woff2?)$/i.test(f.name) || /font/i.test(f.type)) {
        useFontFile(f, await readAsDataURL(f));
      } else note('Drop a script or design .json, an image, or a font file.', 'err');
    } catch { note('Could not read that file.', 'err'); }
  });
  // double-click a text sticker or a back-cover word to edit its words
  $('fs-sheet-wrap').addEventListener('dblclick', (ev) => {
    const node = ev.target.closest && ev.target.closest('[data-fs-drag]');
    if (!node) return;
    const id = node.dataset.fsDrag;
    if (!(id.startsWith('back:') || (id.startsWith('custom:') && findSticker(id) && findSticker(id).type === 'text'))) return;
    setSelected(id);
    const card = $('fs-elements-box').closest('details');
    if (card) card.open = true;
    const field = $('fs-elements-box').querySelector('textarea');
    if (field) { field.focus(); field.select(); field.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  });
  // wraps and the title width both change once the real fonts arrive
  document.fonts.ready.then(() => { fontsChanged(); reparse(); requestRender(); });
  // and warm the sheet's faces so the first render already measures right.
  // OptimusPrinceps is the night columns style's names and headings: missed
  // here, it arrived after fonts.ready and every name stayed measured in the
  // narrower fallback, so a name sized to fit ran past its column. Once they
  // are all in, the widths are measured again.
  warmFonts().then(() => { fontsChanged(); requestRender(); });

  // ?s={slug} / ?c={id} deep links — the "Fancy Sheet" buttons on /s/ and
  // /collection/ pages — and ?from=builder, the Script Builder's hand-off
  // (the roster waits in localStorage, written by script.html)
  const params = new URLSearchParams(location.search);
  const slug = params.get('s');
  const coll = params.get('c');
  const wikiKey = slug ? 'wiki:' + slug : coll ? 'wiki:c:' + coll : '';
  fillScriptPicker();
  const saved = await complete(readAutosave());
  let incoming = null;
  if (params.get('from') === 'builder') {
    try {
      const raw = localStorage.getItem(session.key('botc_fancy_incoming'));
      if (raw) { incoming = JSON.parse(raw); localStorage.removeItem(session.key('botc_fancy_incoming')); }
    } catch { incoming = null; }
  }
  if (incoming) {
    const builderKey = incoming.id && Array.isArray(incoming.script) ? 'builder:' + incoming.id : '';
    if (builderKey) incoming = incoming.script;
    // Older handoffs without a library ID need the name and roster check.
    const same = !!(saved && (builderKey ? saved.key === builderKey :
      saved.key === keyFor(incoming, '') && related(incoming, saved.script)));
    // the sheet made for this script: the autosave, or one kept from an earlier visit
    const kept = !same && builderKey && readRecent().find((d) => d.key === builderKey);
    const mine = same ? saved : kept ? await complete(kept.design) : null;
    if (mine) applyDesignData(mine);
    loadJson(incoming, 'your Script Builder roster', '', !!mine, builderKey);
    if (mine) buildFontSelects();
  } else if (wikiKey) {
    const same = !!(saved && saved.key === wikiKey);
    const type = slug ? 'script' : 'collection';
    if (same) applyDesignData(saved);
    const fromSaved = await loadWikiScript(slug || coll, same, type);
    if (rawJson != null) {
      if (same && !fromSaved) { buildFontSelects(); toast('Your last design for this ' + type + ' is back'); }
    } else {
      /* The link's script did not load. Never the sample dressed as the
         answer: say which script failed, and hold the export buttons until
         the reader has chosen what to do. */
      const offline = same && saved.script;
      if (offline) { loadJson(saved.script, '', wikiKey.slice(5), true); buildFontSelects(); }
      else { set({ options: normalizeOptions({}) }); loadJson(SAMPLE_TROUBLE_BREWING); }
      const failed = () => alertBar('Could not load “' + (slug || coll) + '” from the wiki. ' +
        (offline ? 'This is the copy kept in this browser.' : 'This is the Trouble Brewing sample, not that ' + type + '.'),
        [['Retry', async () => {
          alertBar('Loading…', [], { blocking: true });
          alertBar.loading = true;
          await loadWikiScript(slug || coll, !!offline, type);
          alertBar.loading = false;
          if (loadWikiScript.failed) failed(); else if (alertBar.blocking) alertBar('');
        }], [offline ? 'Use this copy' : 'Use the sample', () => {}]], { blocking: true, err: true });
      failed();
    }
  } else if (saved && saved.script) {
    applyDesignData(saved);
    loadJson(saved.script, saved.sourceLabel || 'your last session', saved.key && saved.key.startsWith('wiki:') ? saved.key.slice(5) : '', true, saved.key);
    buildFontSelects();
    note('Restored your last design. Pick a script to start fresh.', 'ok');
  }
  if (rawJson == null) loadJson(SAMPLE_TROUBLE_BREWING);
  // the autosave held another project than the one this visit opened: it is
  // kept, not replaced
  if (saved && saved.script && saved.key && saved.key !== scriptKey) {
    const meta = Array.isArray(saved.script) && saved.script.find((e) => e && e.id === '_meta');
    keepRecent(saved.key, String((saved.options && saved.options.titleOverride) || (meta && meta.name) || 'Untitled'), saved);
  }
  set({ booted: true });
  cloudStart(!incoming && !wikiKey, saved);
  if (!SNAP) pruneUploads([readAutosave()].concat(readRecent().map((d) => d.design)).map((d) => d && d.copy));

  // the back cover's pattern is a 1.4 MB tile plus a worker pass; fetch
  // and build it once the page is idle, so the first tab switch (and the
  // PDF, which always needs it) does not wait on it
  if (!SNAP) setTimeout(() => {
    // not on a metered or data-saving connection: the tab fetches it when opened
    const conn = navigator.connection || {};
    if (conn.saveData || /2g/.test(conn.effectiveType || '')) return;
    const warm = () => { if (options.exportOpts.pages.back) backCanvas(seededBack(), requestRender); };
    if (window.requestIdleCallback) window.requestIdleCallback(warm, { timeout: 4000 }); else warm();
  }, 3500);
}

/* The way back to the Script Builder. The roster goes as it was loaded, with
   the id of the builder script it came from, so the builder reopens that
   script instead of making a second one; `copy` sends no id, which makes a
   new script there. What was changed on the sheet stays on the sheet, and
   the reader is told so before leaving. */
function toBuilder(copy) {
  if (rawJson == null) { note('Load a script first.', 'err'); return; }
  const edits = [];
  if ((options.titleOverride || '').trim() || (options.authorOverride || '').trim()) edits.push('the title');
  const ch = Object.values(options.chars || {});
  if (ch.some((c) => c && c.hidden)) edits.push('hidden characters');
  if (ch.some((c) => c && (c.name || c.ability || c.team))) edits.push('renamed or reworded characters');
  if (edits.length && !confirm('Changed here and kept on this sheet only: ' + edits.join(', ') + '.\n\nThe Script Builder gets the script as it was loaded.')) return;
  const id = !copy && scriptKey.startsWith('builder:') ? scriptKey.slice(8) : null;
  try {
    localStorage.setItem(session.key('botc_builder_incoming'),
      JSON.stringify({ v: 2, id, script: withBootlegger(rawJson, options.bootlegger) }));
  } catch { note('Could not open the Script Builder. The browser blocked storage.', 'err'); return; }
  autosave(); // this sheet is what the builder's Fancy Scripts button comes back to
  window.open('script?from=fancy', '_blank');
}

/* a small handle for the console and the render harness: read or patch
   the options, load a script, jump to a page, select an element */
window.FancyScripts = {
  options: () => options,
  patch(p) { set({ options: normalizeOptions(deepMerge(options, p)) }); pushHistory(); afterOptionsReplaced(); },
  load: (json, label) => loadJson(json, label),
  page(key) { set({ currentKey: key, selectedId: '' }); requestRender(); },
  pages: () => pages.map(pageKey),
  select: (id) => setSelected(id),
  render: () => render(),
  derived: () => derived,
  layouts: () => layouts,
  workerActive: () => pixelWorkerActive(),
  // what script-image.js asks a ?snap=1 frame for, once `ready` settles
  snapshot: () => snapshotPages(),
  wiki: () => ({ ...wikiSaved, failed: loadWikiScript.failed || null }),
};

window.FancyScripts.ready = boot();
