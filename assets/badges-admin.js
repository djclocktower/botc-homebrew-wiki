/* The "Badges" card on the admin dashboard (Users tab): give a member a badge
   at bronze, silver or gold, see who has what, and keep the list of badges.
   A badge has a finished picture per level it has; they are shrunk to SIDE
   here because the Worker has no image encoder. All through
   /api/admin/badges. The award form's markup is dashboard.html's, so its
   username box gets the page's type-ahead. Browser only; styles are .bdg-*. */
(function () {
  'use strict';
  var LEVELS = ['bronze', 'silver', 'gold'];
  var LABEL = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };
  var SIDE = 480;   // px; drawn up to 300 wide on a profile

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function picture(src, size) {
    var i = el('img'); i.alt = ''; i.src = src; i.width = i.height = size; i.loading = 'lazy'; i.decoding = 'async';
    return i;
  }
  function button(text, alt, fn) {
    var b = el('button', 'small-btn' + (alt ? ' alt' : ''), text);
    b.type = 'button';
    b.addEventListener('click', function () { fn(b); });
    return b;
  }
  function api(body, user) {
    return fetch('/api/admin/badges' + (user ? '?user=' + encodeURIComponent(user) : ''), body ? {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    } : { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, body: d || {} }; }); })
      .catch(function () { return { ok: false, body: { error: 'The wiki could not be reached.' } }; });
  }

  // The picked file on a SIDE square, never enlarged.
  function shrink(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var side = Math.min(SIDE, Math.max(img.naturalWidth, img.naturalHeight));
        var k = side / Math.max(img.naturalWidth, img.naturalHeight);
        var w = img.naturalWidth * k, h = img.naturalHeight * k;
        var c = document.createElement('canvas'); c.width = c.height = side;
        var x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
        x.drawImage(img, (side - w) / 2, (side - h) / 2, w, h);
        var out = c.toDataURL('image/webp', 0.88);
        resolve(out.indexOf('data:image/webp') === 0 ? out : c.toDataURL('image/png'));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('That picture could not be read.')); };
      img.src = url;
    });
  }

  function mount() {
    if (!$('bdg-award')) return;
    // `of`: whose badges the list shows, or '' for the newest everybody got.
    var state = { badges: [], awards: [], of: '' };
    var editing = '', files = {};

    function say(id, ok, text) { var t = $(id); t.className = 'toast ' + (ok ? 'ok' : 'err'); t.textContent = text; }
    function badge(id) { return state.badges.filter(function (b) { return b.id === id; })[0]; }
    // Send, then redraw from the lists every answer carries.
    function send(body, toast, btn, then) {
      btn.disabled = true;
      body.of = state.of;
      api(body).then(function (res) {
        btn.disabled = false;
        if (!res.ok) { say(toast, false, res.body.error || 'Failed.'); return; }
        state = res.body; draw(); then(res.body);
      });
    }

    /* ---- who has what ---- */
    function preview() {
      var b = badge($('bdg-badge').value), box = $('bdg-preview'), sel = $('bdg-level');
      box.textContent = '';
      if (!b) return;
      // Only the levels this badge has.
      Array.prototype.forEach.call(sel.options, function (o) { o.hidden = o.disabled = !b.images[o.value]; });
      if (!b.images[sel.value]) sel.value = LEVELS.filter(function (l) { return b.images[l]; })[0];
      box.appendChild(picture(b.images[$('bdg-level').value], 96));
    }
    function awardRow(a) {
      var b = badge(a.badge), li = el('li', 'bdg-row');
      if (!b) return li;
      li.appendChild(picture(b.images[a.level], 48));
      var text = el('span', 'bdg-text');
      var who = el('a', '', '@' + a.username); who.href = '/u/' + encodeURIComponent(a.username);
      text.appendChild(who);
      text.appendChild(document.createTextNode(' ' + b.name + ', ' + a.level + (a.hidden ? ' (hidden by them)' : '')));
      if (a.reason) text.appendChild(el('span', 'bdg-reason', a.reason));
      li.appendChild(text);
      var acts = el('span', 'bdg-acts');
      acts.appendChild(button('Edit', false, function () {
        $('bdg-user').value = a.username; $('bdg-badge').value = a.badge;
        preview(); $('bdg-level').value = a.level; $('bdg-reason').value = a.reason;
        preview(); $('bdg-user').scrollIntoView({ block: 'center' });
      }));
      acts.appendChild(button('Remove', true, function (btn) {
        if (!confirm('Take ' + b.name + ' off @' + a.username + '?')) return;
        send({ action: 'remove', username: a.username, badge: a.badge }, 'bdg-toast', btn, function () {
          say('bdg-toast', true, 'Taken off @' + a.username + '.');
        });
      }));
      li.appendChild(acts);
      return li;
    }

    /* ---- the badges themselves ---- */
    function tile(b) {
      var t = el('div', 'bdg-tile'), pics = el('div', 'bdg-pics'), acts = el('div', 'bdg-acts');
      LEVELS.filter(function (l) { return b.images[l]; }).forEach(function (l) { pics.appendChild(picture(b.images[l], 56)); });
      t.appendChild(pics);
      t.appendChild(el('div', 'bdg-name', b.name));
      t.appendChild(el('div', 'bdg-reason', (b.auto ? 'Automatic, ' : 'Given by admins, ') + b.held + ' given'));
      if (b.about) t.appendChild(el('div', 'bdg-reason', b.about));
      acts.appendChild(button('Edit', false, function () { edit(b); }));
      acts.appendChild(button('Delete', true, function (btn) {
        var n = b.held;
        if (!confirm('Delete ' + b.name + '?' + (n ? ' ' + n + (n === 1 ? ' person has' : ' people have') + ' it and will lose it.' : ''))) return;
        send({ action: 'delete', id: b.id }, 'bdg-edit-toast', btn, function () {
          if (editing === b.id) edit(null);
          say('bdg-edit-toast', true, 'Deleted.');
        });
      }));
      t.appendChild(acts);
      return t;
    }
    function draw() {
      var sel = $('bdg-badge'), was = sel.value;
      sel.textContent = '';
      state.badges.forEach(function (b) { var o = el('option', '', b.name); o.value = b.id; sel.appendChild(o); });
      if (badge(was)) sel.value = was;
      $('bdg-award').disabled = !state.badges.length;
      $('bdg-count').textContent = state.total;
      $('bdg-whose').textContent = state.of ? '@' + state.of : 'Newest';
      $('bdg-everyone').hidden = !state.of;
      $('bdg-sweep-row').hidden = state.launched;
      var ul = el('ul', 'feed bdg-list');
      state.awards.forEach(function (a) { ul.appendChild(awardRow(a)); });
      $('bdg-awards').textContent = '';
      $('bdg-awards').appendChild(state.awards.length ? ul : el('p', 'note', state.of ? 'No badges.' : 'Nobody has a badge yet.'));
      $('bdg-tiles').textContent = '';
      state.badges.forEach(function (b) { $('bdg-tiles').appendChild(tile(b)); });
      preview();
    }

    /* ---- add or edit one ---- */
    function edit(b) {
      editing = b ? b.id : ''; files = {};
      $('bdg-form-head').textContent = b ? 'Edit ' + b.name : 'Add a badge';
      $('bdg-name').value = b ? b.name : '';
      $('bdg-about').value = b ? b.about : '';
      $('bdg-save').textContent = b ? 'Save' : 'Add';
      $('bdg-cancel').hidden = !b;
      LEVELS.forEach(function (l) { $('bdg-pic-' + l).value = ''; });
      if (b) $('bdg-form-head').scrollIntoView({ block: 'center' });
    }
    LEVELS.forEach(function (l) {
      $('bdg-pic-' + l).addEventListener('change', function () {
        var input = this, file = input.files && input.files[0];
        delete files[l];
        if (!file) return;
        files[l] = shrink(file);
        files[l].catch(function (e) { delete files[l]; input.value = ''; say('bdg-edit-toast', false, e.message); });
      });
    });
    $('bdg-cancel').addEventListener('click', function () { edit(null); });
    $('bdg-save').addEventListener('click', function () {
      var btn = this, picked = LEVELS.filter(function (l) { return files[l]; });
      Promise.all(picked.map(function (l) { return files[l]; })).then(function (urls) {
        var images = {};
        picked.forEach(function (l, i) { images[l] = urls[i]; });
        send({ action: 'save', id: editing, name: $('bdg-name').value, about: $('bdg-about').value, images: images },
          'bdg-edit-toast', btn, function () { edit(null); say('bdg-edit-toast', true, 'Saved.'); });
      }, function () { /* the picker already said why */ });
    });

    // Picking somebody shows what they have.
    function show(user) {
      api(null, user).then(function (res) { if (res.ok && (!user || res.body.of)) { state = res.body; draw(); } });
    }
    $('bdg-user').addEventListener('change', function () {
      var user = this.value.trim().replace(/^@/, '');
      if (user && user !== state.of) show(user);
    });
    $('bdg-everyone').addEventListener('click', function () { show(''); });
    $('bdg-badge').addEventListener('change', preview);
    $('bdg-level').addEventListener('change', preview);
    $('bdg-award').addEventListener('click', function () {
      var b = badge($('bdg-badge').value), level = $('bdg-level').value;
      var user = $('bdg-user').value.trim().replace(/^@/, '');
      if (!user) { say('bdg-toast', false, 'Enter a username.'); return; }
      send({ action: 'award', username: user, badge: b.id, level: level, reason: $('bdg-reason').value }, 'bdg-toast', this, function (d) {
        say('bdg-toast', true, '@' + d.username + ' has ' + b.name + ', ' + level + '.' + (d.notified ? ' They were sent a message.' : ''));
        $('bdg-user').value = ''; $('bdg-reason').value = '';
      });
    });

    // The first hand-out: who has already earned one. It also runs by itself
    // overnight, so this row is only there until it has.
    $('bdg-sweep').addEventListener('click', function () {
      var btn = this;
      btn.disabled = true;
      api({ action: 'sweep', dryRun: true }).then(function (res) {
        btn.disabled = false;
        if (!res.ok) { say('bdg-toast', false, res.body.error || 'Failed.'); return; }
        var t = res.body.tally.map(function (b) {
          return b.name + ': ' + LEVELS.filter(function (l) { return b[l]; }).map(function (l) { return b[l] + ' ' + l; }).join(', ');
        });
        if (!confirm('Give ' + res.body.given + ' badges to ' + res.body.people + ' people?\n\n' + t.join('\n') + '\n\nEach person gets one message.')) return;
        send({ action: 'sweep', dryRun: false }, 'bdg-toast', btn, function (d) {
          say('bdg-toast', true, 'Gave ' + d.given + ' badges to ' + d.people + ' people.');
        });
      });
    });

    api().then(function (res) {
      if (!res.ok) { say('bdg-toast', false, res.body.error || 'Failed.'); return; }
      state = res.body; draw();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
