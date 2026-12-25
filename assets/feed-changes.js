/* The character feed on a return visit: only what changed since the copy this
   browser kept, instead of the whole list (worker/feed-patch.js has the format).

   Loaded only by the pages that wait on that list: the Script Builder, the
   Token Tool, the Grimoire, publish-script and /search. Everywhere else, and
   here whenever load() or open() answers null, the page makes the plain
   request it always made. The rules that keep it safe:

   - Chromium browsers only (SUPPORTED, below).
   - The server says whether it is on (X-Botc-Feed-Changes, a switch on the
     dashboard). Off, nothing is kept and nothing is asked for.
   - Nothing kept or rebuilt is used until its SHA-256 matches the hash in the
     server's ETag. Every failure drops the copy.
   - Only the two public feeds, by exact address: never ?drafts=1.
   - A copy older than MAX_AGE is dropped.

   localStorage botc_feed:{fields} holds "{etag} {time}", so the request can
   leave before the copy has been read, and search.html, which preloads the
   grid, knows in its head whether there is one. */
(function () {
  'use strict';
  var STORE = 'botc-sb-feeds-1';   // the Script Builder's own: it already kept both feeds there
  var KEPT = /^\/characters\.json\?fields=(grid|card)$/;
  // The browsers it runs in: those built on Chromium. Safari (every browser on
  // an iPhone) and Firefox have no userAgentData and stop at the next line,
  // before anything is read, asked for or kept. TO WIDEN IT, change this line
  // and feedChangesFor() in worker/worker.js together.
  var SUPPORTED = ((navigator.userAgentData || {}).brands || []).some(function (b) { return b.brand === 'Chromium'; });
  var MAX_AGE = 13 * 86400000;     // the server keeps its half for 14 days
  var READ_WAIT = 10000;         // a slow phone can take seconds over the 6 MB one
  if (!SUPPORTED || typeof caches === 'undefined' || !window.crypto || !crypto.subtle || !window.TextDecoder) return;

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
    var encoder = new TextEncoder(), size = 1, pos = 0;
    var parts = lines.slice(1).map(function (line) {
      var at = line.split(','), part;
      if (line.charAt(0) === '{') part = encoder.encode(line);
      else {
        if (!(+at[0] > 0 && +at[1] > 0 && +at[0] + +at[1] < old.length)) throw new Error('not a change to this copy');
        part = old.subarray(+at[0], +at[0] + +at[1]);
      }
      size += part.length + 1;
      return part;
    });
    var out = new Uint8Array(size);
    parts.forEach(function (part, i) { out[pos++] = i ? 44 : 91; out.set(part, pos); pos += part.length; });   // , and [
    out[pos] = 93;   // ]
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
  // The page with the feed's preload script needs the grid at once. With a copy
  // kept that script leaves it to this: ask for the changes now, not when the
  // page's own scripts have run.
  if (document.querySelector('script[data-feed-preload]')) {
    var grid = mark('characters.json?fields=grid'), begun = grid && start(grid);
    if (begun) early = { key: grid.key, load: begun };
  }
})();
