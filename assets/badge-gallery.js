/* One person's badges, large, one at a time: swipe, the arrow buttons or the
   arrow keys. BadgeGallery.open(list, i, username) takes what /api/user and
   /api/account/badges send; the pages behind a badge come from /api/badge as
   its card is shown. Loaded on the first tap (profile.html and
   account.html). The swipe is the browser's own scroll-snap. */
(function () {
  'use strict';
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function when(v) {
    var t = new Date(String(v || '').replace(' ', 'T') + 'Z');
    return isNaN(t) ? '' : t.toLocaleDateString(undefined, { year: 'numeric', month: 'long' });
  }
  function slide(b) {
    return '<div class="bg-slide"><img data-src="' + esc(b.image) + '" alt="" width="480" height="480">' +
      '<h2>' + esc(b.name) + ', ' + esc(b.level) + '</h2>' +
      (b.about ? '<p>' + esc(b.about) + '</p>' : '') +
      (b.reason ? '<p>&ldquo;' + esc(b.reason) + '&rdquo;</p>' : '') +
      (when(b.at) ? '<p class="bg-when">' + esc(when(b.at)) + '</p>' : '') + '<div class="bg-more"></div></div>';
  }
  // The pages behind a badge, and how far off the next level is.
  function details(d) {
    var n = Number(d.n || 0).toLocaleString('en-US'), items = d.items || [];
    var line = d.next ? n + ' of ' + d.next.n.toLocaleString('en-US') + ' for ' + d.next.level : d.n > 1 ? n + ' so far' : '';
    var notes = items.some(function (i) { return i.note; });
    return (line ? '<p class="bg-when">' + esc(line) + '</p>' : '') +
      (items.length ? '<ul class="bg-list' + (notes || items.length < 2 ? '' : ' bg-names') + '">' + items.map(function (i) {
        return '<li>' + (i.href ? '<a href="' + esc(i.href) + '">' + esc(i.name) + '</a>' : '<b>' + esc(i.name) + '</b>') +
          (i.note ? '<span>' + esc(i.note) + '</span>' : '') + '</li>';
      }).join('') + '</ul>' : '') +
      (d.more ? '<p class="bg-when">and ' + d.more.toLocaleString('en-US') + ' more</p>' : '');
  }
  function arrow(step, label, d) {
    return '<button type="button" class="bg-arrow" data-step="' + step + '" aria-label="' + label + '">' +
      '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="' + d + '"/></svg></button>';
  }

  function open(list, start, username) {
    var box = document.createElement('dialog');
    box.className = 'bg-box';
    box.setAttribute('data-user-content', '');
    box.setAttribute('aria-label', 'Badges');
    box.innerHTML = '<div class="bg-in"><div class="bg-strip" tabindex="-1">' + list.map(slide).join('') + '</div>' +
      '<div class="bg-bar">' +
        (list.length > 1 ? arrow(-1, 'Previous badge', 'M15 4l-8 8 8 8') + '<span class="bg-count" aria-live="polite"></span>' + arrow(1, 'Next badge', 'M9 4l8 8-8 8') : '') +
        '<button type="button" class="bg-close">Close</button></div></div>';
    document.body.appendChild(box);
    var strip = box.querySelector('.bg-strip'), count = box.querySelector('.bg-count');
    var arrows = box.querySelectorAll('.bg-arrow'), slides = strip.children;
    var at = -1, going = false;   // `going`: an arrow is scrolling there, so the badges passed on the way do not count

    function load(i) {
      var box = slides[i].querySelector('.bg-more');
      if (!username || box.getAttribute('data-asked')) return;
      box.setAttribute('data-asked', '1');
      fetch('/api/badge?u=' + encodeURIComponent(username) + '&badge=' + encodeURIComponent(list[i].id), { credentials: 'same-origin' })
        .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function (d) { box.innerHTML = details(d); })
        .catch(function () { box.removeAttribute('data-asked'); /* coming back to it asks again */ });
    }
    function show(i) {
      if (i === at) return;
      at = i;
      // This one and its neighbours, so the next is there before the swipe.
      [i, i + 1, i - 1].forEach(function (n) {
        var img = slides[n] && slides[n].querySelector('img[data-src]');
        if (img) { img.src = img.getAttribute('data-src'); img.removeAttribute('data-src'); }
      });
      for (var n = 0; n < slides.length; n++) slides[n].inert = n !== i;   // its links too
      load(i);
      if (count) count.innerHTML = '<span class="bg-sr">' + esc(list[i].name) + ', ' + esc(list[i].level) + ', </span>' + (i + 1) + ' / ' + list.length;
      if (arrows.length) { arrows[0].disabled = i === 0; arrows[1].disabled = i === list.length - 1; }
    }
    function go(i, jump) {
      if (i < 0 || i >= list.length) return;
      var still = jump || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
      going = !still;
      show(i);
      strip.scrollTo({ left: i * strip.clientWidth, behavior: still ? 'instant' : 'smooth' });
    }
    strip.addEventListener('scroll', function () {
      var pos = strip.scrollLeft / (strip.clientWidth || 1);
      if (going) { if (Math.abs(pos - at) < .02) going = false; return; }
      show(Math.max(0, Math.min(list.length - 1, Math.round(pos))));
    }, { passive: true });
    // A hand on the strip takes over from an arrow.
    ['pointerdown', 'touchstart', 'wheel'].forEach(function (e) {
      strip.addEventListener(e, function () { going = false; }, { passive: true });
    });
    box.addEventListener('keydown', function (e) {
      var step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (step) { e.preventDefault(); go(at + step); }
    });
    // The button, or a press on the dimmed page around the box.
    box.addEventListener('click', function (e) {
      var btn = e.target.closest('.bg-arrow');
      if (btn) go(at + Number(btn.getAttribute('data-step')));
      else if (e.target === box || e.target.closest('.bg-close')) box.close();
    });
    function resized() { go(at, true); }   // a turned phone: stay on this badge
    window.addEventListener('resize', resized);
    box.addEventListener('close', function () { window.removeEventListener('resize', resized); box.remove(); });
    box.showModal();
    go(Math.max(0, Math.min(list.length - 1, Number(start) || 0)), true);
  }

  window.BadgeGallery = { open: open };
})();
