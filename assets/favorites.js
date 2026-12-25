/* Favorites — a reader's saved pages: characters, scripts and collections.

   One module for the whole browser side of the feature, so the button on a
   character page, the one on a script or collection page, the Favorites chip
   in every filter box and the account page all read and write ONE list:

     Favorites.lists()            -> Promise<{characters, scripts, collections,
                                     collectionIds} | null>  (null: logged out)
     Favorites.expanded()         -> the same plus `items` (name, status, link
                                     key per page) and `characterSlugs`
     Favorites.characterSlugs()   -> Promise<Set | null>: the saved characters
                                     PLUS every character on a saved script or
                                     collection. The SERVER resolves the
                                     rosters (rosterCharacterSlugs in
                                     worker.js), so this file never needs the
                                     membership rule.
     Favorites.has(type, slug)    -> Promise<boolean>
     Favorites.toggle(type, slug) -> Promise<{on, slug, key, name}>; rejects
                                     on failure
     Favorites.mountButton(opts)  -> the toggle button, its state filled in
                                     once the list is known
     Favorites.heartSVG()         -> the icon markup, for chips and labels
     Favorites.onChange(fn)       -> called after every toggle, with the
                                     response — the chips re-count through it
     Favorites.drop()             -> forget the cache (the logout button)
     Favorites.me()               -> Promise<the /api/me object | null> — who
                                     is reading, off the same cached entry;
                                     the card quick actions (card-actions.js)
                                     ask it before a save

   Lists. Favorites is list 0, which everyone has; a reader can make more
   (a "Not for me" list, say) and a page is on one list at a time:
     Favorites.allLists()         -> Promise<[{id, name}]>, Favorites first
     Favorites.listOf(data, type, slug) -> the list id, or -1 when not saved
     Favorites.move(type, slug, id)-> put the page on list `id`
     Favorites.cycle(type, slug)  -> move it to the next list (the heart's
                                     double click); unsaved goes to the first
                                     list after Favorites
     Favorites.createList(name) / renameList(id, name) / deleteList(id)
     Favorites.onTap(el, single, double, many) -> a click that waits to see
                                     if a second one follows, when many()
                                     says the reader has more than one list
     Favorites.flash(el, text)    -> the list's name, briefly, by the heart
     Favorites.listChips(box, o)  -> one filter chip per list (only / struck
                                     out / off); double click renames
     Favorites.passes(state, id)  -> does a page on list `id` pass those chips

   The lists are one request per page for a logged-in reader and none at all
   for anyone else: login is read off the same sessionStorage entry site.js
   keeps for /api/me, so it usually costs nothing either. They are cached in
   sessionStorage for two minutes UNDER THE ACCOUNT'S NAME, so a second person
   logging in on the same tab never sees the first one's list, and a toggle
   rewrites the cache in place rather than dropping it, so the next page draws
   the right state without a round trip. Saving on another device shows up
   within those two minutes.

   Collections are keyed on their PK slug in the table but addressed by their
   kebab id on the page, and on a legacy row the two differ — so the server
   sends both lists and `has()` answers to either.

   Paths are absolute (/api/...) because this runs under /c/{set}/{character},
   two levels deep, as well as at the root. Links to pages go through
   BotcData.root(), the one answer to "what prefix does a link need here". */
(function () {
  'use strict';

  var CACHE_KEY = 'botc_favs';
  var CACHE_TTL = 120 * 1000;
  var LIST_OF = { character: 'characters', script: 'scripts', collection: 'collections' };
  var memo = {};        // 'plain' | 'expanded' -> Promise of the payload
  var listeners = [];
  var currentUser = '';

  function root() {
    if (window.BotcData && typeof window.BotcData.root === 'function') return window.BotcData.root();
    return window.LINK_ROOT || '';
  }

  /* Who is reading: BotcData.me() (data.js), the one answer per page that
     site.js and every other caller share — so a page never asks /api/me
     twice, and a reader with no login hint is not asked at all. The
     fallback below is for a page that somehow lacks data.js. Resolves to the
     /api/me object, or null when logged out or unreachable. */
  function me() {
    var B = window.BotcData;
    if (B && typeof B.me === 'function') {
      return B.me().then(function (m) { return (m && m.loggedIn) ? m : null; }).catch(function () { return null; });
    }
    if (window.botcMePromise) {
      return window.botcMePromise.then(function (m) { return (m && m.loggedIn) ? m : null; }).catch(function () { return null; });
    }
    try {
      var raw = JSON.parse(sessionStorage.getItem('botc_me'));
      if (raw && (Date.now() - raw.ts) < 60 * 1000) return Promise.resolve((raw.me && raw.me.loggedIn) ? raw.me : null);
    } catch (e) { /* no cache */ }
    return fetch('/api/me', { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (m) {
        try { sessionStorage.setItem('botc_me', JSON.stringify({ ts: Date.now(), me: m })); } catch (e) { /* private mode */ }
        return (m && m.loggedIn) ? m : null;
      })
      .catch(function () { return null; });
  }

  /* A page restored from the back/forward cache keeps the lists it was drawn
     with. Forget the in-page answer (the user-keyed sessionStorage copy stays
     valid) and let every mounted heart look again. A tick later, so site.js
     — which loads after this file — has re-asked who is reading first. */
  var restorers = [];
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    setTimeout(function () {
      memo = {};
      restorers.forEach(function (fn) { try { fn(); } catch (err) { /* one must not stop the rest */ } });
    }, 0);
  });

  function readCache(kind, user) {
    try {
      var raw = JSON.parse(sessionStorage.getItem(CACHE_KEY + ':' + kind));
      if (raw && raw.data && raw.user === user && (Date.now() - raw.ts) < CACHE_TTL) return raw.data;
    } catch (e) { /* nothing cached */ }
    return null;
  }
  function writeCache(kind, user, data) {
    try { sessionStorage.setItem(CACHE_KEY + ':' + kind, JSON.stringify({ ts: Date.now(), user: user, data: data })); }
    catch (e) { /* quota or private mode: the next page just asks again */ }
  }
  function dropCache() {
    memo = {};
    try { sessionStorage.removeItem(CACHE_KEY + ':plain'); sessionStorage.removeItem(CACHE_KEY + ':expanded'); }
    catch (e) { /* nothing to drop */ }
  }

  function load(kind) {
    if (memo[kind]) return memo[kind];
    memo[kind] = me().then(function (m) {
      if (!m) return null;
      currentUser = m.username || '';
      var cached = readCache(kind, currentUser);
      if (cached) return cached;
      return fetch('/api/favorites' + (kind === 'expanded' ? '?expand=1' : ''), { credentials: 'same-origin', cache: 'no-store' })
        .then(function (r) {
          if (r.status === 401) return null;
          if (!r.ok) throw new Error('favorites ' + r.status);
          return r.json();
        })
        .then(function (data) { if (data) writeCache(kind, currentUser, data); return data; });
    }).catch(function () {
      // A failed read is not "no favorites": forget it so the next caller
      // asks again instead of drawing every button as unsaved.
      delete memo[kind];
      return null;
    });
    return memo[kind];
  }

  function lists() { return load('plain'); }
  function expanded() { return load('expanded'); }
  function characterSlugs() {
    return expanded().then(function (data) {
      return data ? new Set(data.characterSlugs || []) : null;
    });
  }
  function inLists(data, type, slug) {
    if (!data) return false;
    if ((data[LIST_OF[type]] || []).indexOf(slug) !== -1) return true;
    return type === 'collection' && (data.collectionIds || []).indexOf(slug) !== -1;
  }
  function has(type, slug) {
    return lists().then(function (data) { return inLists(data, type, slug); });
  }

  var DEFAULT_LISTS = [{ id: 0, name: 'Favorites' }];
  function listsIn(data) { return (data && data.lists && data.lists.length) ? data.lists : DEFAULT_LISTS; }
  function allLists() { return lists().then(listsIn); }
  function listOf(data, type, slug) {
    if (!inLists(data, type, slug)) return -1;
    var w = data.where && data.where[type];
    return (w && w[slug]) || 0;
  }
  function listName(data, id) {
    var l = listsIn(data).filter(function (x) { return x.id === id; })[0];
    return l ? l.name : 'Favorites';
  }

  // Every list change rewrites the plain cache in place, like a toggle.
  function patchWhere(type, keys, list) {
    var plain = readCache('plain', currentUser);
    if (!plain) { delete memo.plain; return; }
    var w = plain.where || (plain.where = {});
    var t = w[type] || (w[type] = {});
    keys.forEach(function (k) { if (!k) return; if (list) t[k] = list; else delete t[k]; });
    writeCache('plain', currentUser, plain);
    memo.plain = Promise.resolve(plain);
  }
  function dropExpanded() {
    delete memo.expanded;
    try { sessionStorage.removeItem(CACHE_KEY + ':expanded'); } catch (e) { /* nothing cached */ }
  }
  function post(url, body) {
    return fetch(url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (out) {
        if (!r.ok) {
          var err = new Error((out && out.error) || ('Could not update favorites (' + r.status + ')'));
          err.status = r.status;
          throw err;
        }
        return out;
      });
    });
  }
  function notify(body) {
    // A list the Back button brings back looks at this (data.js).
    try { localStorage.setItem('botc_fav_at', String(Date.now())); } catch (e) {}
    listeners.forEach(function (fn) { try { fn(body); } catch (e) { /* one listener must not stop the rest */ } });
  }

  function move(type, slug, list) {
    var names;
    return lists().then(function (data) {
      names = data;
      return post('/api/favorite', { type: type, slug: slug, on: true, list: list });
    }).then(function (body) {
      body.listName = listName(names, body.list || 0);
      var plain = readCache('plain', currentUser);
      if (plain) {
        var key = body.slug || slug;
        var arr = plain[LIST_OF[type]] || (plain[LIST_OF[type]] = []);
        if (arr.indexOf(key) === -1) { arr.unshift(key); plain.total = (plain.total || 0) + 1; }
        if (type === 'collection') {
          var ids = plain.collectionIds || (plain.collectionIds = []);
          if (ids.indexOf(body.key || slug) === -1) ids.unshift(body.key || slug);
        }
        writeCache('plain', currentUser, plain);
      }
      patchWhere(type, [body.slug || slug, body.key, slug], body.list || 0);
      dropExpanded();
      notify(body);
      return body;
    });
  }
  function cycle(type, slug) {
    return lists().then(function (data) {
      var ls = listsIn(data);
      var at = listOf(data, type, slug);
      var i = -1;
      for (var k = 0; k < ls.length; k++) if (ls[k].id === at) i = k;
      var next = at === -1 ? ls[Math.min(1, ls.length - 1)] : ls[(i + 1) % ls.length];
      return move(type, slug, next.id);
    });
  }
  function listAction(body) {
    return post('/api/favorite-lists', body).then(function (out) {
      dropCache();
      notify({ type: 'lists', action: body.action, list: out.list, deleted: out.deleted });
      return out;
    });
  }
  function createList(name) { return listAction({ action: 'create', name: name }); }
  function renameList(id, name) { return listAction({ action: 'rename', id: id, name: name }); }
  function deleteList(id) { return listAction({ action: 'delete', id: id }); }

  /* One tap or two. With one list there is nothing for a second tap to do,
     so the tap acts at once; with more, it waits a moment for a second. */
  var DOUBLE_MS = 260;
  function onTap(el, single, double, many) {
    var timer = null;
    return function (e) {
      if (timer) { clearTimeout(timer); timer = null; double(e); return; }
      if (!many()) { single(e); return; }
      timer = setTimeout(function () { timer = null; single(e); }, DOUBLE_MS);
    };
  }

  // The list a heart just moved to, for a moment, beside it.
  function flash(el, text) {
    if (!el || !el.getBoundingClientRect) return;
    var r = el.getBoundingClientRect();
    var tip = document.createElement('div');
    tip.className = 'fav-tip';
    tip.setAttribute('role', 'status');
    tip.textContent = text;
    tip.style.left = Math.round(r.left + r.width / 2) + 'px';
    tip.style.top = Math.round(r.top - 6) + 'px';
    document.body.appendChild(tip);
    setTimeout(function () { tip.classList.add('out'); }, 1100);
    setTimeout(function () { if (tip.parentNode) tip.parentNode.removeChild(tip); }, 1500);
  }

  /* Save or unsave. The plain cache is patched in place (the button on the
     next page is right at once); the expanded one is dropped, because the
     character set it carries depends on rosters this file cannot resolve. */
  /* The list a heart saves to: Favorites unless the reader picked another
     in a filter box's drop-down. Kept per browser; a list that is gone
     reads as Favorites. */
  var TARGET_KEY = 'botc_fav_target';
  function targetId(data) {
    var id = 0;
    try { id = Number(localStorage.getItem(TARGET_KEY)) || 0; } catch (e) { /* no storage */ }
    if (!id) return 0;
    return listsIn(data).some(function (l) { return l.id === id; }) ? id : 0;
  }
  function setTarget(id) {
    try {
      if (id) localStorage.setItem(TARGET_KEY, String(id)); else localStorage.removeItem(TARGET_KEY);
    } catch (e) { /* no storage */ }
    notify({ type: 'lists', action: 'target', list: id });
  }
  function toggle(type, slug, force) {
    return lists().then(function (data) {
      var on = inLists(data, type, slug);
      var want = (force === undefined) ? !on : !!force;
      var to = (want && !on) ? targetId(data) : 0;
      if (to) return move(type, slug, to);
      return toggleOn(type, slug, want);
    });
  }
  function toggleOn(type, slug, want) {
    return Promise.resolve().then(function () {
      return fetch('/api/favorite', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: type, slug: slug, on: want })
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (!r.ok) {
            var err = new Error((body && body.error) || ('Could not update favorites (' + r.status + ')'));
            err.status = r.status;
            throw err;
          }
          return body;
        });
      }).then(function (body) {
        var plain = readCache('plain', currentUser);
        if (plain) {
          var key = body.slug || slug;
          var arr = plain[LIST_OF[type]] || (plain[LIST_OF[type]] = []);
          var i = arr.indexOf(key);
          if (body.on && i === -1) { arr.unshift(key); plain.total = (plain.total || 0) + 1; }
          if (!body.on && i !== -1) { arr.splice(i, 1); plain.total = Math.max(0, (plain.total || 1) - 1); }
          if (type === 'collection') {
            var ids = plain.collectionIds || (plain.collectionIds = []);
            var id = body.key || slug, j = ids.indexOf(id);
            if (body.on && j === -1) ids.unshift(id);
            if (!body.on && j !== -1) ids.splice(j, 1);
          }
          if (!body.on && plain.where && plain.where[type]) {
            delete plain.where[type][key]; if (body.key) delete plain.where[type][body.key];
          }
          writeCache('plain', currentUser, plain);
          memo.plain = Promise.resolve(plain);
        } else {
          delete memo.plain;
        }
        delete memo.expanded;
        try { sessionStorage.removeItem(CACHE_KEY + ':expanded'); } catch (e) { /* nothing cached */ }
        notify(body);
        return body;
      });
    });
  }

  function onChange(fn) { if (typeof fn === 'function') listeners.push(fn); }

  /* The heart: a plain outline in whatever colour the text around it is,
     filled once the page is saved (.on .tog-ico path in styles.css — the
     same rule, class names and swell the Add to Script and Add to Token
     Tool buttons use, so the three read as one set; see charpage.js). */
  function heartSVG() {
    return '<svg class="tog-ico" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false">' +
      '<path d="M12 20.6 4.2 12.9a4.6 4.6 0 0 1 6.5-6.5L12 7.7l1.3-1.3a4.6 4.6 0 0 1 6.5 6.5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
  }

  /* opts: {type, slug, className, onLabel, offLabel, title, compact}
     The button is drawn at once in its "unsaved" look and corrected when
     the list arrives, so the page never waits on the request. Logged-out
     readers are sent to the login page and come back here afterwards: a
     button that does nothing is worse than one that asks you to sign in.
     `compact` draws the icon alone (the label goes on aria-label + title). */
  function mountButton(opts) {
    opts = opts || {};
    var type = opts.type, slug = opts.slug;
    var onLabel = opts.onLabel || 'In Your Favorites';
    var offLabel = opts.offLabel || 'Add to Favorites';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fav-btn' + (opts.className ? ' ' + opts.className : '') + (opts.compact ? ' fav-btn-compact' : '');
    btn.setAttribute('data-fav-type', type);
    btn.setAttribute('data-fav-slug', slug);
    var state = false, busy = false;
    var listId = 0, listLabel = 'Favorites', listCount = 1;
    function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
    function paint() {
      btn.classList.toggle('on', state);
      btn.setAttribute('aria-pressed', state ? 'true' : 'false');
      // On a list of the reader's own, the label names it.
      var label = state ? (listId ? 'In ' + listLabel : onLabel) : offLabel;
      btn.innerHTML = heartSVG() + (opts.compact ? '' : '<span class="tog-label">' + esc(label) + '</span>');
      btn.title = opts.title || (state ? (listId ? 'On your list: ' + listLabel : 'Remove from your favorites') : 'Save to your favorites');
      btn.setAttribute('aria-label', label);
    }
    paint();
    function look() {
      lists().then(function (data) {
        if (busy) return;
        var at = listOf(data, type, slug);
        state = at !== -1; listId = at > 0 ? at : 0;
        listLabel = listName(data, listId); listCount = listsIn(data).length;
        paint();
      });
    }
    look();
    restorers.push(look);
    function moveOn() {
      if (busy) return;
      me().then(function (m) {
        if (!m) return;
        busy = true;
        return cycle(type, slug).then(function (body) {
          state = true; listId = body.list || 0; listLabel = body.listName; paint();
          flash(btn, body.listName);
        }).catch(function (err) {
          alert((err && err.message) || 'Could not update your favorites.');
        }).then(function () { busy = false; });
      });
    }
    btn.addEventListener('click', onTap(btn, function () {
      if (busy) return;
      me().then(function (m) {
        if (!m) {
          var next = location.pathname.replace(/^\/+/, '') + location.search;
          location.href = root() + 'login?next=' + encodeURIComponent(next);
          return;
        }
        busy = true;
        var was = state;
        state = !was; paint();                // optimistic: the tap answers at once
        btn.classList.add('tog-pop');
        setTimeout(function () { btn.classList.remove('tog-pop'); }, 450);
        return toggle(type, slug, !was).then(function (body) {
          state = !!body.on; listId = body.on ? (body.list || 0) : 0; paint();
        }).catch(function (err) {
          state = was; paint();
          alert((err && err.message) || 'Could not update your favorites.');
        }).then(function () { busy = false; });
      });
    }, moveOn, function () { return listCount > 1; }));
    // Another control for the same page toggled it (the account page's
    // Remove, a second mount): follow, so two hearts never disagree.
    onChange(function (body) {
      if (!body) return;
      if (body.type === 'lists') { look(); return; }
      if (body.type !== type) return;
      if (body.slug === slug || body.key === slug) {
        state = !!body.on; listId = body.on ? (body.list || 0) : 0;
        if (body.listName) listLabel = body.listName; else if (!listId) listLabel = 'Favorites';
        paint();
      }
    });
    return btn;
  }

  /* One filter chip per list, for a filter box. Each one cycles like the
     Status chips: only these, then leave these out, then off. A double
     click on a list of the reader's own renames it where it stands.
       o.state()  -> the {listId: 1 | -1} map the box keeps
       o.count(data, id) -> how many on this page are on list `id`
       o.load()   -> Promise of the favorites payload the counts read
       o.onPick() -> a chip changed
     refresh(quiet) redraws them and resolves {any, active, was}: whether a
     chip shows, whether one is set now, and whether one was before. A chip
     with nothing on this page is hidden unless it is set and `quiet` (the
     list it filters was just redrawn under it). */
  function listChips(box, o) {
    var known = [];
    function paintChip(b, v) {
      b.classList.toggle('active', v > 0);
      b.classList.toggle('active-exclude', v < 0);
    }
    function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
    function rename(b, l) {
      if (b.querySelector('input')) return;
      var input = document.createElement('input');
      input.type = 'text';
      input.className = 'fav-rename';
      input.value = l.name;
      input.maxLength = 40;
      input.setAttribute('aria-label', 'List name');
      input.size = Math.max(4, l.name.length);
      var label = b.querySelector('.fav-chip-name');
      label.textContent = '';
      label.appendChild(input);
      input.focus();
      input.select();
      var done = false;
      function finish(save) {
        if (done) return;
        done = true;
        var name = input.value.trim();
        label.textContent = l.name;
        if (!save || !name || name === l.name) return;
        label.textContent = name;
        renameList(l.id, name).catch(function (err) {
          label.textContent = l.name;
          alert((err && err.message) || 'Could not rename the list.');
        });
      }
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      });
      input.addEventListener('blur', function () { finish(true); });
      // Typing in the box must not cycle the chip it sits in.
      input.addEventListener('click', function (e) { e.stopPropagation(); });
    }
    /* The small button after the chips: which list a heart saves to.
       Every list is in it, the empty ones too (their chips are hidden),
       with a box to make a new one. It opens as a row of its own under the
       chips, so nothing can hang off a phone's screen. Redrawn with the
       chips, so `open` is kept here. Any signed-in reader gets it, saved
       pages or not. */
    var open = false;
    function paintAll() {
      var st = o.state();
      box.querySelectorAll('[data-fav-list]').forEach(function (b) { paintChip(b, st[b.getAttribute('data-fav-list')] || 0); });
    }
    function cycleList(id) {
      var s = o.state(), cur = s[id] || 0;
      s[id] = cur === 0 ? 1 : cur > 0 ? -1 : 0;
      if (!s[id]) delete s[id];
      paintAll();
      o.onPick();
    }
    function menu(data) {
      var target = targetId(data);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-chip fav-menu-btn';
      btn.setAttribute('aria-label', 'Your lists');
      btn.title = 'The list a heart saves to';
      btn.innerHTML = heartSVG() + (target ? '<span class="fav-menu-at">' + esc(listName(data, target)) + '</span>' : '') +
        '<svg class="fav-menu-arrow" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
      var panel = document.createElement('div');
      panel.className = 'fav-menu';
      function show() {
        panel.hidden = !open;
        btn.classList.toggle('open', open);
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      }
      btn.addEventListener('click', function () { open = !open; show(); });
      var head = document.createElement('div');
      head.className = 'fav-menu-head';
      head.textContent = 'Hearts save to';
      panel.appendChild(head);
      known.forEach(function (l) {
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'fav-menu-row' + (l.id === target ? ' active' : '');
        row.setAttribute('aria-pressed', l.id === target ? 'true' : 'false');
        row.innerHTML = '<span class="fav-menu-name">' + esc(l.name) + '</span><span class="fav-menu-n">' + o.count(data, l.id) + '</span>';
        row.addEventListener('click', function () { setTarget(l.id); });
        panel.appendChild(row);
      });
      var form = document.createElement('form');
      form.className = 'fav-menu-new';
      form.innerHTML = '<input type="text" class="fav-rename" maxlength="40" placeholder="New list" aria-label="New list name">' +
        '<button type="submit" class="filter-chip">Add</button>';
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var input = form.querySelector('input'), name = input.value.trim();
        if (!name || form.busy) return;
        form.busy = true;
        // The lists change, every box on the page redraws (onChange), and
        // this one comes back open on the new list, picked.
        createList(name).then(function (out) {
          if (out && out.list && out.list.id) setTarget(out.list.id);
        }).catch(function (err) {
          form.busy = false;
          alert((err && err.message) || 'Could not make the list.');
        });
      });
      panel.appendChild(form);
      box.appendChild(btn);
      box.appendChild(panel);
      show();
    }
    function refresh(quiet) {
      return o.load().then(function (data) {
        var st = o.state();
        var was = Object.keys(st).some(function (k) { return st[k]; });
        known = data ? listsIn(data) : [];
        var ids = {};
        known.forEach(function (l) { ids[l.id] = 1; });
        // A deleted list takes its setting with it.
        Object.keys(st).forEach(function (k) { if (!ids[k]) delete st[k]; });
        var any = false;
        box.innerHTML = '';
        known.forEach(function (l) {
          var n = data ? o.count(data, l.id) : 0;
          var v = st[l.id] || 0;
          if (!n && v && !quiet) { delete st[l.id]; v = 0; }
          if (!n && !v) return;
          any = true;
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'filter-chip filter-chip-fav';
          b.setAttribute('data-fav-list', l.id);
          b.innerHTML = heartSVG() + '<span class="fav-chip-name">' + esc(l.name) + '</span> (' + n + ')';
          b.title = l.id ? 'Double click to rename' : 'Characters you saved, plus those on scripts and collections you saved.';
          paintChip(b, v);
          b.addEventListener('click', onTap(b, function () {
            cycleList(l.id);
          }, function () { rename(b, l); }, function () { return l.id !== 0; }));
          box.appendChild(b);
        });
        if (data) { menu(data); any = true; }
        box.hidden = !any;
        var active = Object.keys(st).some(function (k) { return st[k]; });
        return { any: any, active: active, was: was };
      });
    }
    return {
      refresh: refresh,
      // Re-paint after the box's state was replaced (Back, a reload).
      paint: paintAll
    };
  }

  // Does a page on list `at` (-1: not saved) pass the chips in `state`?
  // For pages that sit on one list: scripts and collections.
  function passes(state, at) {
    var on = [], off = [];
    Object.keys(state || {}).forEach(function (k) {
      if (state[k] > 0) on.push(Number(k)); else if (state[k] < 0) off.push(Number(k));
    });
    if (on.length && on.indexOf(at) === -1) return false;
    return off.indexOf(at) === -1;
  }

  window.Favorites = {
    lists: lists, expanded: expanded, characterSlugs: characterSlugs,
    has: has, toggle: toggle, onChange: onChange,
    allLists: allLists, listOf: listOf, listName: listName, move: move, cycle: cycle,
    target: targetId, setTarget: setTarget, createList: createList, renameList: renameList, deleteList: deleteList,
    onTap: onTap, flash: flash, listChips: listChips, listsIn: listsIn, passes: passes,
    mountButton: mountButton, heartSVG: heartSVG, drop: dropCache, me: me
  };
})();
