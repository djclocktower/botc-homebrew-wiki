/* A script's stored images (data.sheets), from the browser's side:

     ScriptImage.draw(slug, {auto})  draws the script with Fancy Scripts and
                                     stores the pages as its images
     ScriptImage.upload(slug, file)  stores a picture of the owner's own
     ScriptImage.mount(host, opts)   the "Script Image" panel in
                                     publish-script.html

   Drawing runs the real tool in a hidden frame (/fancyscripts?s=…&snap=1,
   which opens the design saved with the script, or the default one), so a
   stored image is exactly what the tool exports and there is no second
   renderer to keep in step. Everything is stored by POST /api/script-image;
   what may be stored, and by whom, is decided there. */
(function () {
  'use strict';
  function root() { return window.BotcData && window.BotcData.root ? window.BotcData.root() : ''; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function timed(p, ms, what) {
    return Promise.race([p, wait(ms).then(function () { throw new Error(what); })]);
  }

  function post(body) {
    return fetch('/api/script-image', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || 'Could not save the image.'); e.status = r.status; throw e; }
        return j;
      });
    });
  }

  /* One drawing at a time: each one is a whole page of its own. */
  var chain = Promise.resolve();
  function draw(slug, opts) {
    var run = chain.then(function () { return drawNow(slug, opts || {}); });
    chain = run.catch(function () {});
    return run;
  }
  function drawNow(slug, opts) {
    var frame = document.createElement('iframe');
    // Inside the window but not visible: a frame off the screen, or not
    // displayed, is given no animation frames and its layout never settles.
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:0;top:0;width:1300px;height:900px;border:0;opacity:0;pointer-events:none;z-index:-1';
    frame.src = root() + 'fancyscripts?s=' + encodeURIComponent(slug) + '&snap=1';
    var done = function () { frame.remove(); };
    var p = new Promise(function (res, rej) {
      frame.addEventListener('load', res, { once: true });
      frame.addEventListener('error', function () { rej(new Error('Fancy Scripts did not open.')); }, { once: true });
    }).then(function () {
      var fs = frame.contentWindow && frame.contentWindow.FancyScripts;
      if (!fs || !fs.ready) throw new Error('Fancy Scripts did not open.');
      return fs.ready.then(function () {
        var w = fs.wiki();
        if (w.failed || w.slug !== slug) throw new Error('The script could not be read.');
        return fs.snapshot().then(function (out) {
          if (!out.images.length) throw new Error('Nothing was drawn.');
          return post({ slug: slug, action: 'set', images: out.images, sig: w.sig, auto: !!opts.auto }).then(function (j) {
            j.skippedPictures = out.skipped;
            return j;
          });
        });
      });
    });
    document.body.appendChild(frame);
    return timed(p, 120000, 'Drawing the script took too long.').then(function (j) { done(); return j; }, function (e) { done(); throw e; });
  }

  /* A picture of the owner's own: kept to 2000px a side, with its small copy. */
  function canvasOf(img, w, h) {
    var c = img, cw = img.naturalWidth || img.width, ch = img.naturalHeight || img.height;
    do {
      var nw = Math.max(w, Math.round(cw / 2)), nh = Math.max(h, Math.round(ch / 2));
      if (nw >= cw) { nw = w; nh = h; }
      var n = document.createElement('canvas');
      n.width = nw; n.height = nh;
      var x = n.getContext('2d');
      x.imageSmoothingQuality = 'high';
      x.drawImage(c, 0, 0, nw, nh);
      c = n; cw = nw; ch = nh;
    } while (cw > w);
    return c;
  }
  function encode(c, q) {
    var u = c.toDataURL('image/webp', q);
    if (u.indexOf('data:image/webp') === 0) return u;
    // No WebP here (Safari): JPEG has no see-through, so it goes on white.
    var n = document.createElement('canvas');
    n.width = c.width; n.height = c.height;
    var x = n.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, n.width, n.height); x.drawImage(c, 0, 0);
    return n.toDataURL('image/jpeg', q);
  }
  function upload(slug, file) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return Promise.reject(new Error('Images must be PNG, JPEG or WebP.'));
    var url = URL.createObjectURL(file);
    return new Promise(function (res, rej) {
      var im = new Image();
      im.onload = function () { res(im); };
      im.onerror = function () { rej(new Error('That image could not be read.')); };
      im.src = url;
    }).then(function (im) {
      var w = im.naturalWidth, h = im.naturalHeight;
      var fit = function (max) { return Math.min(1, max / Math.max(w, h)); };
      var k = fit(2000), t = Math.min(1, 480 / w, 1000 / h);
      var full = canvasOf(im, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
      var thumb = canvasOf(im, Math.max(1, Math.round(w * t)), Math.max(1, Math.round(h * t)));
      return post({ slug: slug, action: 'add', image: { data: encode(full, .88), thumb: encode(thumb, .82), label: file.name.replace(/\.[^.]+$/, '') } });
    }).finally(function () { URL.revokeObjectURL(url); });
  }

  /* ── the panel ──
     opts.slug()  the saved script's slug, '' before the first save
     opts.sheets  what it holds now */
  function mount(host, opts) {
    var sheets = opts.sheets || [], busy = '';
    host.classList.add('si');
    host.innerHTML = '<div class="si-list"></div><div class="si-acts">' +
      '<button type="button" class="sb-btn sb-btn-export" data-si="draw"></button>' +
      '<label class="sb-btn sb-btn-export si-up">Upload image<input type="file" accept="image/png,image/jpeg,image/webp"></label>' +
      '<a class="sb-btn sb-btn-export" data-si="open" target="_blank" rel="noopener">Design in Fancy Scripts</a></div>' +
      '<p class="sub si-note" role="status"></p>';
    var listEl = host.querySelector('.si-list'), note = host.querySelector('.si-note');
    var drawBtn = host.querySelector('[data-si="draw"]'), file = host.querySelector('input[type=file]'), open = host.querySelector('[data-si="open"]');

    function paint() {
      var slug = opts.slug();
      host.classList.toggle('si-new', !slug);
      host.querySelector('.si-acts').hidden = !slug;
      drawBtn.textContent = sheets.some(function (s) { return s.kind !== 'upload'; }) ? 'Redraw' : 'Draw it';
      drawBtn.disabled = file.disabled = !!busy;
      open.href = root() + 'fancyscripts?s=' + encodeURIComponent(slug || '');
      listEl.innerHTML = sheets.map(function (s, i) {
        return '<figure class="si-item' + (i ? '' : ' si-first') + '" data-src="' + esc(s.src) + '">' +
          '<a href="' + esc(root()) + 'assets/' + esc(s.src) + '" target="_blank" rel="noopener"><img src="' + esc(root()) + 'assets/' + esc(s.thumb) + '" alt="' + esc(s.label || 'Script image') + '" loading="lazy" decoding="async"></a>' +
          '<figcaption>' + (i ? '<button type="button" data-si="default">Make default</button>' : '<b>Default</b>') +
          '<button type="button" data-si="remove">Remove</button></figcaption></figure>';
      }).join('');
      if (!busy && !note.dataset.err) note.textContent = !slug ? 'Drawn when you save.' : '';
    }
    function say(text, err) { note.textContent = text; if (err) note.dataset.err = '1'; else delete note.dataset.err; }
    function work(text, p) {
      busy = text; say(text); paint();
      return p.then(function (j) {
        busy = '';
        if (j && j.sheets && !j.skipped) { sheets = j.sheets; if (opts.onChange) opts.onChange(); }
        say(j && j.skippedPictures && j.skippedPictures.length ? 'Drawn without: ' + j.skippedPictures.slice(0, 5).join(', ') + '. The picture did not load.' : '');
        paint();
      }, function (e) { busy = ''; say(e.message, true); paint(); });
    }
    host.addEventListener('click', function (e) {
      var b = e.target.closest('[data-si]');
      if (!b || busy) return;
      var act = b.getAttribute('data-si'), item = b.closest('.si-item'), slug = opts.slug();
      if (act === 'draw') work('Drawing…', draw(slug));
      else if (act === 'default') work('Saving…', post({ slug: slug, action: 'default', src: item.dataset.src }));
      else if (act === 'remove') work('Removing…', post({ slug: slug, action: 'remove', src: item.dataset.src }));
    });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      file.value = '';
      if (f && !busy) work('Uploading…', upload(opts.slug(), f));
    });
    paint();
    return {
      get: function () { return sheets; },
      set: function (list) { sheets = list || []; paint(); },
      paint: paint,
      auto: function () { return work('Drawing the script image…', draw(opts.slug(), { auto: true })); }
    };
  }

  window.ScriptImage = { draw: draw, upload: upload, mount: mount };
})();
