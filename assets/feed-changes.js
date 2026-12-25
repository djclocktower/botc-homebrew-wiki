/* The character feed on a return visit: only what changed since the copy this
   browser kept, instead of the whole list (worker/feed-patch.js has the format).

   Loaded only by the pages that wait on that list: the Script Builder, the
   Token Tool, the Grimoire, publish-script and /search. Everywhere else, and
   here whenever load() or open() answers null, the page makes the plain
   request it always made. The rules that keep it safe:

   - The server says whether it is on (X-Botc-Feed-Changes, a switch on the
     dashboard). Off, nothing is kept and nothing is asked for.
   - Nothing kept or rebuilt is used until its SHA-256 matches the hash in the
     server's ETag. Every failure drops the copy.
   - Only the two public feeds, by exact address: never ?drafts=1.
   - A copy older than MAX_AGE is dropped.

   localStorage botc_feed:{fields} holds "{etag} {time}", so the request can
   leave before the copy has been read, and the pages that preload the grid
   know in their head whether there is one. */
(function () {
  'use strict';
  var STORE = 'botc-sb-feeds-1';   // the Script Builder's own: it already kept both feeds there
  var KEPT = /^\/characters\.json\?fields=(grid|card)$/;
  var MAX_AGE = 13 * 86400000;     // the server keeps its half for 14 days
  var READ_WAIT = 10000;         // a slow phone can take seconds over the 6 MB one
  if (typeof caches === 'undefined' || !window.crypto || !crypto.subtle || !window.TextDecoder) return;

  function mark(url) {
    url = new URL(url, document.baseURI);
    var m = url.origin === location.origin && KEPT.exec(url.pathname + url.search);
    return m ? { name: 'botc_feed:' + m[1], key: url.href } : null;
  }
  function drop(m) {
    try { localStorage.removeItem(m.name); } catch (e) {}
    caches.open(STORE).then(function (c) { return c.delete(m.key); }).catch(function () {});
    return null;
  }
  function tagOf(m) {
    try {
      var v = (localStorage.getItem(m.name) || '').split(' '), age = Date.now() - v[1];
      if (!v[0]) return '';
      if (age >= 0 && age < MAX_AGE) return v[0];
    } catch (e) { return ''; }
    drop(m);
    return '';
  }
  // A copy of `response` is in the store: it may be built on next time, if the
  // server has this on.
  function stored(m, response) {
    var tag = response.headers.get('ETag');
    try {
      if (tag && response.headers.get('X-Botc-Feed-Changes') === 'on') localStorage.setItem(m.name, tag + ' ' + Date.now());
      else localStorage.removeItem(m.name);
    } catch (e) {}
  }
  function put(m, response) {
    return caches.open(STORE).then(function (c) { return c.put(m.key, response); })
      .then(function () { stored(m, response); }, function () { drop(m); });
  }
  // After a plain request. `r` is still the caller's to read.
  function keep(url, r) {
    var m = mark(url);
    if (m && r.headers.get('X-Botc-Feed-Changes') === 'on' && r.headers.get('ETag')) put(m, r.clone());
  }
  function read(m) {
    return caches.open(STORE).then(function (c) { return c.match(m.key); }).then(function (r) {
      return r ? r.arrayBuffer().then(function (body) { return { etag: r.headers.get('ETag'), bytes: new Uint8Array(body) }; }) : null;
    }).catch(function () { return null; });
  }
  function parse(bytes) { return JSON.parse(new TextDecoder().decode(bytes)); }
  // The rows, if these bytes are the feed that ETag was given to; else null.
  function checked(bytes, etag) {
    return crypto.subtle.digest('SHA-256', bytes).then(function (sum) {
      var hex = Array.prototype.map.call(new Uint8Array(sum, 0, 8), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      return etag.indexOf('-h' + hex + '-') < 0 ? null : parse(bytes);
    });
  }
  // The old copy with the server's instructions applied (feedPatch()). Bytes
  // throughout: making strings of it costs a phone a tenth of a second.
  function rebuild(old, lines) {
    var starts = [2], parts = [], size = 0, comma = new Uint8Array([44, 10]), encoder = new TextEncoder();
    for (var nl = old.indexOf(10, 2); nl > 0; nl = old.indexOf(10, nl + 1)) starts.push(nl + 1);
    var last = starts.length - 2;
    function add(part) { parts.push(part); size += part.length; }
    add(encoder.encode('[\n'));
    for (var i = 1; i < lines.length; i++) {
      if (i > 1) add(comma);
      if (lines[i].charAt(0) === '{') { add(encoder.encode(lines[i])); continue; }
      var at = lines[i].split(','), from = +at[0], to = from + +at[1] - 1;
      if (!(from >= 0 && to >= from && to <= last)) throw new Error('not a change to this copy');
      add(old.subarray(starts[from], starts[to + 1] - (to === last ? 1 : 2)));
    }
    add(encoder.encode('\n]'));
    var out = new Uint8Array(size), pos = 0;
    parts.forEach(function (part) { out.set(part, pos); pos += part.length; });
    return out;
  }
  function changes(m, kept, tag) {
    return fetch(m.key + '&since=' + encodeURIComponent(tag), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text().then(function (text) {
        var on = r.headers.get('X-Botc-Feed-Changes') === 'on';
        function store(body, etag) {
          // Written once the page has had its data; a tab closed before that
          // keeps the older copy, and asks from there next time.
          setTimeout(function () { put(m, new Response(body, { headers: { ETag: etag, 'X-Botc-Feed-Changes': 'on' } })); }, 0);
        }
        if (text.charAt(0) !== '{') {           // the whole feed after all
          var rows = JSON.parse(text), etag = r.headers.get('ETag');
          if (on && etag) store(text, etag); else drop(m);
          return rows;
        }
        // A store that never answers must not hold the page.
        var wait = new Promise(function (resolve) { setTimeout(function () { resolve(null); }, READ_WAIT); });
        return Promise.race([kept, wait]).then(function (copy) {
          if (!copy || !copy.etag) return drop(m);
          // Another tab has just kept a newer one.
          if (copy.etag !== tag) return changes(m, kept, copy.etag);
          var lines = text.split('\n'), head = JSON.parse(lines[0]);
          var bytes = head.same ? copy.bytes : rebuild(copy.bytes, lines);
          return checked(bytes, head.same ? tag : head.etag).then(function (rows) {
            if (!rows) return drop(m);
            if (!head.same) store(bytes, head.etag);
            return rows;
          });
        });
      });
    });
  }
  function start(m) {
    var tag = tagOf(m);
    if (!tag) return null;
    var kept = read(m);
    return { kept: kept, rows: changes(m, kept, tag).then(null, function () { return drop(m); }) };
  }
  var early = null;
  function take(url) {
    var m = mark(url), had = early;
    if (m && had && had.key === m.key) { early = null; return had.load; }
    return m && start(m);
  }
  window.FeedChanges = {
    // The rows as they are now; the promise answers null when the caller has
    // to make its plain request after all. null when there is no copy.
    load: function (url) { var s = take(url); return s ? s.rows : null; },
    // The same with the copy itself, for a page that draws from it at once.
    open: function (url) {
      var s = take(url);
      return s && { fast: s.kept.then(function (c) { return c && c.etag ? checked(c.bytes, c.etag) : null; }).catch(function () { return null; }), rows: s.rows };
    },
    keep: keep,
    stored: function (url, r) { var m = mark(url); if (m) stored(m, r); }
  };
  // The pages with the feed's preload script need the grid at once. With a copy
  // kept that script leaves it to this: ask for the changes now, not when the
  // page's own scripts have run.
  if (document.querySelector('script[data-feed-preload]')) {
    var grid = mark('characters.json?fields=grid'), begun = grid && start(grid);
    if (begun) early = { key: grid.key, load: begun };
  }
})();
