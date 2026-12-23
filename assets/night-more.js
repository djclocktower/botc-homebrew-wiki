/* "Acts again the same night": create.html and edit.html.

   A character has one first-night and one other-nights position. One that
   acts, and then does something later the same night, gets a row here for
   each later action: which night, where in the order (the same search as the
   main fields, night-order-picker.js) and its reminder.

   Stored as `nightMore: [{night, at, text}]`. assets/render.js owns the shape
   (nightMore), PageRender.nightItems puts the rows in the night lists.

     var ui = window.NightMore.mount(listEl, addButtonEl, {onChange: fn});
     ui.set(list);
     ui.gather();   // -> [{night, at, text}] */
(function () {
  'use strict';

  var MAX = 6, n = 0;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function mount(list, addBtn, opts) {
    if (!list) return null;
    opts = opts || {};
    function rows() { return Array.prototype.slice.call(list.children); }
    function changed() {
      if (addBtn) addBtn.hidden = rows().length >= MAX;
      if (opts.onChange) opts.onChange();
    }

    function addRow(m) {
      // A new row starts just before dawn: the usual second action.
      m = m || { night: 'other', at: '9998.' + (1000 + Math.floor(Math.random() * 9000)), text: '' };
      var row = document.createElement('div');
      row.className = 'fld nm-row';
      row.innerHTML =
        '<div class="nm-top"><select class="nm-night" aria-label="Which night">' +
          '<option value="other">Other nights</option>' +
          '<option value="first"' + (m.night === 'first' ? ' selected' : '') + '>First night</option></select>' +
        '<button type="button" class="btn btn-ghost btn-sm nm-del" aria-label="Remove this action"><span class="ico ico-x" aria-hidden="true"></span></button></div>' +
        '<input type="number" class="nm-at" min="0" step="0.0001" aria-label="Night order" value="' + esc(m.at) + '">' +
        '<textarea class="nm-text" rows="2" maxlength="500" placeholder="Reminder" aria-label="Reminder">' + esc(m.text) + '</textarea>';
      list.appendChild(row);
      var night = row.querySelector('.nm-night');
      var key = function () { return night.value === 'first' ? 'firstNight' : 'otherNight'; };
      var P = window.NightOrderPicker;
      var picker = P ? P.add(row.querySelector('.nm-at'), key(), 'nm-' + (++n)) : null;
      night.addEventListener('change', function () { if (picker) picker.setKey(key()); });
      row.querySelector('.nm-del').addEventListener('click', function () {
        if (picker) P.remove(picker);
        row.remove();
        changed();
      });
      row.addEventListener('input', changed);
      row.addEventListener('change', changed);
      return row;
    }

    if (addBtn) {
      addBtn.addEventListener('click', function () {
        addRow().querySelector('.nm-night').focus();
        changed();
      });
    }

    return {
      set: function (entries) {
        rows().forEach(function (r) { r.querySelector('.nm-del').click(); });
        (Array.isArray(entries) ? entries : []).slice(0, MAX).forEach(addRow);
        if (addBtn) addBtn.hidden = rows().length >= MAX;
      },
      // A reminder whose number was cleared is kept, last of the night.
      gather: function () {
        return rows().map(function (r) {
          return {
            night: r.querySelector('.nm-night').value,
            at: Number(r.querySelector('.nm-at').value) || 0,
            text: r.querySelector('.nm-text').value.trim()
          };
        }).filter(function (m) {
          if (!(m.at > 0) && m.text) m.at = 9998.5;
          return m.at > 0;
        });
      }
    };
  }

  window.NightMore = { mount: mount };
})();
