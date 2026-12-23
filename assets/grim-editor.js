/* "On the Grimoire" in Advanced Options — create.html and edit.html.

   What the Storyteller does when this character acts, as up to three plain
   steps: pick 1 to 3 players, who get a reminder, which may end at the next
   dusk or dawn, with an optional line to read. /grimoire offers each step in
   the character's seat menu and, when a reminder's time is up, offers to
   take it off. It only ever offers: nothing here runs by itself.

   assets/render.js owns the shape (grimPickValue); this only collects.
     var ui = window.GrimEditor.mount(listEl, addButtonEl, {onChange: fn});
     ui.set(list); ui.gather();   // -> [{n, reminder, until?, prompt?}] or null
*/
(function () {
  'use strict';
  var MAX = 3;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function sentence(p) {
    if (!p.reminder) return '';
    return 'Pick ' + p.n + (p.n === 1 ? ' player: ' : ' players: ') + p.reminder +
      (p.until === 'dusk' ? ', until dusk' : p.until === 'dawn' ? ', until dawn' : '') + '.';
  }
  function mount(list, add, opts) {
    opts = opts || {};
    function changed() { sync(); if (opts.onChange) opts.onChange(); }
    function rows() { return [].slice.call(list.querySelectorAll('.gp-row')); }
    function read(row) {
      return { n: +row.querySelector('.gp-n').value, reminder: row.querySelector('.gp-rem').value.replace(/\s+/g, ' ').trim(),
        until: row.querySelector('.gp-until').value, prompt: row.querySelector('.gp-prompt').value.replace(/\s+/g, ' ').trim() };
    }
    function sync() {
      rows().forEach(function (row) {
        // A text node's .data: rewriting markup per keystroke ends the box's undo step.
        var out = row.querySelector('.gp-says');
        var t = sentence(read(row));
        if (out.firstChild) out.firstChild.data = t; else out.appendChild(document.createTextNode(t));
      });
      add.hidden = rows().length >= MAX;
    }
    function addRow(p) {
      p = p || {};
      var row = document.createElement('div');
      row.className = 'special-row gp-row';
      row.style.cssText = 'grid-template-columns:auto minmax(0,1fr) auto;grid-template-areas:none';
      row.innerHTML =
        '<select class="gp-n" aria-label="How many players" style="width:auto"><option value="1">1 player</option><option value="2">2 players</option><option value="3">3 players</option></select>' +
        '<input type="text" class="gp-rem" maxlength="40" placeholder="Reminder, e.g. Poisoned" aria-label="Reminder they get">' +
        '<button type="button" class="btn btn-ghost btn-sm sp-del" style="grid-area:1 / 3" aria-label="Remove this step"><span class="ico ico-x" aria-hidden="true"></span></button>' +
        '<select class="gp-until" aria-label="How long it lasts" style="grid-column:1 / -1"><option value="">Stays until removed</option><option value="dusk">Ends at the next dusk</option><option value="dawn">Ends at the next dawn</option></select>' +
        '<input type="text" class="gp-prompt" maxlength="120" placeholder="What to say or do (optional)" aria-label="What to say or do" style="grid-column:1 / -1">' +
        '<div class="sub gp-says" style="grid-column:1 / -1;margin:0"></div>';
      row.querySelector('.gp-n').value = String(p.n >= 1 && p.n <= 3 ? p.n : 1);
      row.querySelector('.gp-rem').value = p.reminder || '';
      row.querySelector('.gp-until').value = p.until === 'dusk' || p.until === 'dawn' ? p.until : '';
      row.querySelector('.gp-prompt').value = p.prompt || '';
      row.addEventListener('input', changed);
      row.addEventListener('change', changed);
      row.querySelector('.sp-del').addEventListener('click', function () { row.remove(); changed(); });
      list.appendChild(row);
    }
    add.addEventListener('click', function () { if (rows().length < MAX) { addRow(); changed(); } });
    return {
      set: function (v) {
        rows().forEach(function (r) { r.remove(); });
        (Array.isArray(v) ? v : v ? [v] : []).slice(0, MAX).forEach(addRow);
        sync();
      },
      gather: function () {
        var out = rows().map(read).filter(function (p) { return p.reminder; });
        return window.grimPickValue ? window.grimPickValue(out) : (out.length ? out : null);
      }
    };
  }
  window.GrimEditor = { mount: mount, sentence: sentence, esc: esc };
})();
