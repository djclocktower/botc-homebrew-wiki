/* The "Wiki rules" card on the admin dashboard: write, reorder and remove the
   rules shown on /rules, on the homepage and in the agreement on Create and
   Edit (assets/rules-gate.js). Nothing is sent until Save.

   Reads GET /api/rules, saves through POST /api/admin/rules. `base` is the
   stamp the card was loaded with, so a save over another admin's newer one is
   refused. The Worker holds the limits (worker/rules.js); the maxlengths here
   are the same numbers. Browser only. Styles are .ra-* in dashboard.html. */
(function () {
  'use strict';

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(cls, text, onClick) {
    var b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function mount(root) {
    if (!root) return;
    var base = '';
    var list = el('div', 'ra-list');
    var bar = el('div', 'act-filters');
    var ask = el('input'); ask.type = 'checkbox';
    var askLabel = el('label', 'ra-ask');
    askLabel.appendChild(ask);
    askLabel.appendChild(el('span', '', 'Ask everyone to agree again'));
    var toast = el('div', 'toast');
    toast.setAttribute('role', 'status');
    var save = button('small-btn', 'Save rules', submit);
    var add = button('small-btn alt', 'Add a rule', function () {
      var row = rule({});
      list.appendChild(row);
      renumber();
      row.querySelector('input').focus();
    });
    var view = el('a', 'ra-view', 'View the page');
    view.href = 'rules';
    [add, save, view].forEach(function (n) { bar.appendChild(n); });

    function say(ok, text) {
      toast.className = 'toast ' + (ok ? 'ok' : 'err');
      toast.textContent = text;
    }

    function rule(r) {
      var row = el('div', 'ra-rule');
      var head = el('div', 'ra-head');
      var title = el('input', 'ra-title');
      title.type = 'text'; title.maxLength = 200; title.value = r.title || '';
      title.placeholder = 'Title';
      var body = el('textarea', 'adm-textarea ra-body');
      body.maxLength = 5000; body.rows = 3; body.value = r.body || '';
      body.placeholder = 'Text. Link with [words](address).';
      function move(step) {
        var other = step < 0 ? row.previousElementSibling : row.nextElementSibling;
        if (!other) return;
        list.insertBefore(row, step < 0 ? other : other.nextElementSibling);
        renumber();
      }
      var up = button('small-btn alt ra-up', '▲', function () { move(-1); });
      var down = button('small-btn alt ra-down', '▼', function () { move(1); });
      var remove = button('small-btn alt', 'Remove', function () {
        if ((title.value.trim() || body.value.trim()) && !confirm('Remove this rule?')) return;
        row.remove();
        renumber();
      });
      head.appendChild(el('span', 'ra-num'));
      [up, down, remove].forEach(function (n) { head.appendChild(n); });
      row.appendChild(head);
      row.appendChild(title);
      row.appendChild(body);
      return row;
    }

    function renumber() {
      Array.prototype.forEach.call(list.children, function (row, i) {
        var n = i + 1;
        row.querySelector('.ra-num').textContent = 'Rule ' + n;
        row.querySelector('.ra-title').setAttribute('aria-label', 'Title of rule ' + n);
        row.querySelector('.ra-body').setAttribute('aria-label', 'Text of rule ' + n);
        var up = row.querySelector('.ra-up'), down = row.querySelector('.ra-down');
        up.setAttribute('aria-label', 'Move rule ' + n + ' up');
        down.setAttribute('aria-label', 'Move rule ' + n + ' down');
        up.disabled = i === 0;
        down.disabled = i === list.children.length - 1;
      });
    }

    function read() {
      return Array.prototype.map.call(list.children, function (row) {
        return { title: row.querySelector('.ra-title').value, body: row.querySelector('.ra-body').value };
      });
    }
    var guard = window.Unsaved ? window.Unsaved.watch(function () { return { rules: read(), ask: ask.checked }; }) : null;

    function submit() {
      var m = guard && guard.mark();
      save.disabled = true;
      fetch('/api/admin/rules', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules: read(), base: base, ask: ask.checked })
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (b) {
          if (!r.ok) throw new Error(b.error || 'Failed.');
          base = b.at;
          say(true, ask.checked ? 'Saved. Everyone will be asked to agree again.' : 'Saved.');
          if (guard) guard.saved(m);
          ask.checked = false;
        });
      }).catch(function (e) {
        say(false, (e && e.message) || 'Failed.');
      }).then(function () { save.disabled = false; });
    }

    // Nothing can be saved until the rules as they stand have loaded, or an
    // empty card could replace them.
    fetch('/api/rules', { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error();
      return r.json();
    }).then(function (d) {
      base = d.at || '';
      d.rules.forEach(function (r) { list.appendChild(rule(r)); });
      renumber();
      [list, askLabel, bar, toast].forEach(function (n) { root.appendChild(n); });
      if (guard) guard.saved();
    }).catch(function () {
      root.textContent = 'The rules could not be loaded. Please refresh.';
    });
  }

  window.RulesAdmin = { mount: mount };
  function auto() { mount(document.getElementById('rules-admin')); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', auto);
  else auto();
})();
