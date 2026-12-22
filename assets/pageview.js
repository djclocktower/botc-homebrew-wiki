/* Client-side enhancements for SSR script/collection pages (/s/, /collection/).
   The Worker sets window.PAGE_TYPE ('script'|'collection') and window.PAGE_SLUG
   before loading this. The edit button is shown unconditionally (like character
   pages) — the server enforces ownership on every write. */
(function () {
  var ROOT = (typeof window !== 'undefined' && window.LINK_ROOT) || '';
  var TYPE = window.PAGE_TYPE || '';
  var SLUG = window.PAGE_SLUG || '';

  var editBtn = document.getElementById('edit-btn');
  if (editBtn && TYPE && SLUG) {
    editBtn.href = ROOT + (TYPE === 'collection'
      ? 'publish-collection?c=' + encodeURIComponent(SLUG)
      : 'publish-script?s=' + encodeURIComponent(SLUG));
    editBtn.style.display = '';
  }

  // The Favorite button, under the title block beside the (possibly empty)
  // owner-controls slot. Mounted here rather than rendered by the server
  // because the published HTML is shared by every reader (see "Caching" in
  // CLAUDE.md) and a saved/unsaved state is one reader's own. Saving a script
  // or a collection also puts every character on it behind the Favorites
  // filter on the browse pages — the server resolves the roster.
  // A draft gets no button: only a published page can be saved.
  if (window.Favorites && !window.PAGE_DRAFT && (TYPE === 'script' || TYPE === 'collection') && SLUG) {
    var slot = document.getElementById('page-owner-controls');
    if (slot) {
      var bar = document.createElement('p');
      bar.className = 'page-fav-bar';
      bar.appendChild(window.Favorites.mountButton({
        type: TYPE, slug: SLUG,
        className: 'cta-secondary page-fav-btn',
        onLabel: 'In Your Favorites', offLabel: 'Add to Favorites'
      }));
      slot.parentNode.insertBefore(bar, slot.nextSibling);
    }
  }

  /* ── a script page's strip and its script image ── */
  var jump = document.querySelector('.sv-jump');
  if (jump) {
    // The strip hangs off the top bar, whose height differs by screen.
    var bar2 = document.querySelector('.topbar');
    var setBar = function () { document.documentElement.style.setProperty('--bar-h', (bar2 ? bar2.offsetHeight : 0) + 'px'); };
    setBar();
    if (window.ResizeObserver && bar2) new ResizeObserver(setBar).observe(bar2);
    // The section being read is marked, and kept in sight on a phone.
    var links = Array.prototype.slice.call(jump.querySelectorAll('.sv-jump-i')), here = null, queued = false;
    var mark = function () {
      queued = false;
      var line = jump.getBoundingClientRect().bottom + 40, best = null, top = -Infinity;
      links.forEach(function (a) {
        var el = document.getElementById(a.getAttribute('href').slice(1));
        // The side column is beside the roster on a wide screen: what is read
        // there says nothing about where the page is.
        if (!el || (el.closest('.script-json-panel') && window.innerWidth > 900)) return;
        var y = el.getBoundingClientRect().top;
        if (y <= line && y > top) { best = a; top = y; }
      });
      if (best === here) return;
      if (here) here.classList.remove('here');
      here = best;
      if (!here) return;
      here.classList.add('here');
      if (jump.scrollWidth > jump.clientWidth) jump.scrollTo({ left: here.offsetLeft - 60, behavior: 'smooth' });
    };
    window.addEventListener('scroll', function () { if (!queued) { queued = true; requestAnimationFrame(mark); } }, { passive: true });
  }

  var sheet = document.getElementById('sv-sheet');
  if (sheet && window.HTMLDialogElement) {
    var pages = [];
    try { pages = JSON.parse(sheet.getAttribute('data-sheets')) || []; } catch (e) { pages = []; }
    var view = null, at = 0;
    var show = function (i) {
      at = (i + pages.length) % pages.length;
      var p = pages[at], src = ROOT + 'assets/' + p[0];
      view.classList.remove('big');
      var img = view.querySelector('.sv-view-pic img');
      img.src = src; img.width = p[2]; img.height = p[3]; img.alt = p[1] || 'Script image';
      view.querySelector('b').textContent = pages.length > 1 ? (p[1] || 'Page ' + (at + 1)) : document.querySelector('.sv-mast h1').textContent;
      var dl = view.querySelector('a[download]');
      dl.href = src; dl.setAttribute('download', SLUG + (at ? '-' + (at + 1) : '') + src.slice(src.lastIndexOf('.')));
      Array.prototype.forEach.call(view.querySelectorAll('.sv-view-strip button'), function (b, n) { b.setAttribute('aria-current', String(n === at)); });
    };
    var build = function () {
      view = document.createElement('dialog');
      view.className = 'sv-view';
      view.setAttribute('aria-label', 'Script image');
      view.innerHTML = '<div class="sv-view-bar"><b></b><a download>Download</a><button type="button" data-x aria-label="Close"><span class="ico ico-x" aria-hidden="true"></span></button></div>' +
        '<div class="sv-view-pic"><img alt=""></div>' +
        (pages.length > 1 ? '<div class="sv-view-strip">' + pages.map(function (p) {
          return '<button type="button"><img alt="" src="' + ROOT + 'assets/' + p[4] + '" width="' + p[2] + '" height="' + p[3] + '"></button>';
        }).join('') + '</div>' : '');
      Array.prototype.forEach.call(view.querySelectorAll('.sv-view-strip button'), function (b, n) {
        b.setAttribute('aria-label', pages[n][1] || 'Page ' + (n + 1));
        b.addEventListener('click', function () { show(n); });
      });
      view.addEventListener('click', function (e) {
        if (e.target.closest('[data-x]') || e.target.classList.contains('sv-view-pic')) view.close();
        else if (e.target.closest('.sv-view-pic img')) view.classList.toggle('big');
      });
      view.addEventListener('keydown', function (e) {
        if (pages.length > 1 && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); show(at + (e.key === 'ArrowRight' ? 1 : -1)); }
      });
      document.body.appendChild(view);
    };
    if (pages.length) sheet.addEventListener('click', function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;   // a new tab still opens the file
      e.preventDefault();
      if (!view) build();
      show(0);
      view.showModal();
    });
  }

  // The Download JSON button is a plain link to /api/page-json now — the
  // server builds that JSON to render this page anyway, so nothing here has to
  // attach it. It used to be an href="#" that this file turned into a blob:
  // URL on load, which meant any way this script failed to run in time (an
  // extension, a slow load, an error further up) left the bare "#" for the
  // click: the page jumped to the top and saved nothing, with no error to see.
  // A real href cannot fail that way, works with JavaScript off, and can be
  // long-pressed or "save link as"-ed like any other link.
})();
