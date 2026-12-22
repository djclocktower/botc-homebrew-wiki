/* The "Online play" card on the admin dashboard: whether the Grimoire's online
   rooms are off, open to admins for testing, or on for every member, and
   whether the two pieces behind them (the rooms Worker, voice) are set up.

   Reads GET /api/admin/play and /api/play/status, saves through POST
   /api/admin/play. Browser only. Styles are .pl-* in dashboard.html. */
(function () {
  'use strict';
  var MODES = [['off', 'Off'], ['test', 'Testing: only admins can open rooms, anyone invited can join'], ['on', 'On: any member can open a room']];

  function mount(root) {
    if (!root) return;
    var get = function (path) { return fetch(path, { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error(); return r.json(); }); };
    Promise.all([get('/api/admin/play'), get('/api/play/status').catch(function () { return {}; })]).then(function (got) {
      var now = got[0].mode, st = got[1];
      var rows = [
        'Rooms: ' + (st.ready ? 'running' : 'not set up'),
        'Voice: ' + (st.voice ? 'ready' : 'not set up') + (st.usage ? ', about ' + st.usage.gb + ' GB used this month (stops at ' + st.usage.cap + ')' : '')
      ];
      var list = document.createElement('ul');
      list.className = 'pl-state';
      rows.forEach(function (t) { var li = document.createElement('li'); li.textContent = t; list.appendChild(li); });
      var pick = document.createElement('fieldset'), toast = document.createElement('div');
      pick.className = 'pl-pick';
      pick.setAttribute('aria-label', 'Online play');
      toast.className = 'toast'; toast.setAttribute('role', 'status');
      MODES.forEach(function (m) {
        var label = document.createElement('label'), input = document.createElement('input'), text = document.createElement('span');
        input.type = 'radio'; input.name = 'play-mode'; input.value = m[0]; input.checked = m[0] === now;
        text.textContent = m[1];
        input.addEventListener('change', function () {
          fetch('/api/admin/play', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: m[0] }) })
            .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error); }); })
            .then(function () { now = m[0]; toast.className = 'toast ok'; toast.textContent = 'Saved.'; })
            .catch(function (e) {
              toast.className = 'toast err'; toast.textContent = (e && e.message) || 'Failed.';
              Array.prototype.forEach.call(pick.querySelectorAll('input'), function (i) { i.checked = i.value === now; });
            });
        });
        label.appendChild(input); label.appendChild(text); pick.appendChild(label);
      });
      root.textContent = '';
      [list, pick, toast].forEach(function (n) { root.appendChild(n); });
    }).catch(function () { root.textContent = 'Online play could not be loaded. Please refresh.'; });
  }

  window.PlayAdmin = { mount: mount };
  function auto() { mount(document.getElementById('play-admin')); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', auto);
  else auto();
})();
