/* ── "Character IDs in the JSON export" ─────────────────────────────────
   A script or collection's say over the ids its export writes
   (Render.exportId). Mounted by publish-script.html, publish-collection.html
   and the Script Builder. Stores what sanitizeExportIds() in worker.js
   stores, and nothing at all for the default. The sample line is a character
   off the page's own roster. */
(function () {
  var FALLBACK = {
    name: 'Warden', slug: 'warden', creator: 'Anna Example',
    page: 'c/example-set/warden'
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function modes() {
    return (typeof window !== 'undefined' && window.EXPORT_ID_MODES) || [
      { key: 'short', label: 'Short' }
    ];
  }

  /* host: the element to build into.
     opts.onChange(value)  called on every edit, with {mode, prefix, suffix}
                           — or null when the setting is the default, which is
                           what the row stores.
     opts.getSample()      one character off the page's roster, or null.
     opts.getSet()         the set name the export will qualify by (the
                           script's slug / the collection's id). */
  function mount(host, opts) {
    if (!host) return null;
    opts = opts || {};
    var list = modes();
    host.innerHTML =
      '<div class="sb-fld">' +
        '<label for="xid-mode">Character IDs in the JSON export</label>' +
        '<select id="xid-mode">' +
          list.map(function (m) {
            return '<option value="' + esc(m.key) + '">' + esc(m.label) + '</option>';
          }).join('') +
        '</select>' +
      '</div>' +
      '<div class="sb-fld">' +
        '<label for="xid-prefix">Add your own text</label>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
          '<input type="text" id="xid-prefix" maxlength="20" placeholder="Before (optional)" aria-label="Text before each ID" style="flex:1 1 140px;min-width:0">' +
          '<input type="text" id="xid-suffix" maxlength="20" placeholder="After (optional)" aria-label="Text after each ID" style="flex:1 1 140px;min-width:0">' +
        '</div>' +
      '</div>' +
      '<p class="sub" id="xid-sample" style="margin-top:2px"></p>';

    var sel = host.querySelector('#xid-mode');
    var pre = host.querySelector('#xid-prefix');
    var suf = host.querySelector('#xid-suffix');
    var sample = host.querySelector('#xid-sample');
    sample.innerHTML = '<strong> </strong> exports as <code> </code>';
    var who = sample.querySelector('strong').firstChild, out = sample.querySelector('code').firstChild;

    function value() {
      var v = {
        mode: sel.value || 'short',
        prefix: window.exportAffix(pre.value),
        suffix: window.exportAffix(suf.value)
      };
      // The default is stored as nothing — same reasoning as the theme kit's
      // sizes: a page nobody touched follows the site, not today's default.
      if (v.mode === 'short' && !v.prefix && !v.suffix) return null;
      return v;
    }

    function paint() {
      var c = (opts.getSample && opts.getSample()) || FALLBACK;
      var setName = opts.getSet ? opts.getSet() : '';
      if (typeof window.exportId !== 'function') return;
      var settings = { mode: sel.value || 'short', prefix: pre.value, suffix: suf.value, set: setName || undefined };
      if (opts.getRoster && window.rosterIds) settings.ids = window.rosterIds(opts.getRoster() || [], settings);
      // Text nodes only: replacing nodes ends the box's undo step.
      who.data = c.name || 'Warden';
      out.data = window.exportId(c, settings);
    }

    function changed() {
      paint();
      if (opts.onChange) opts.onChange(value());
    }
    sel.addEventListener('change', changed);
    pre.addEventListener('input', changed);
    suf.addEventListener('input', changed);

    paint();
    return {
      get: value,
      // Re-draw the sample without reporting a change: the roster moved, or
      // the script was finally given a name to qualify ids by.
      refresh: paint,
      set: function (v) {
        v = v || {};
        sel.value = v.mode || 'short';
        if (!sel.value) sel.value = 'short';
        pre.value = v.prefix || '';
        suf.value = v.suffix || '';
        paint();
      }
    };
  }

  if (typeof window !== 'undefined') window.ExportIdsEditor = { mount: mount };
})();
