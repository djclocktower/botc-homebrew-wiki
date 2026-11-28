/* The reader's font on a themed page.

   A script, collection, wiki page, news article, creator page or the Starlit
   Gallery can pick a display font that is hard to read for a long stretch.
   This puts a small row at the top of the page: the page's own font, the
   owner's "easier to read" font (theme.readFont / gReadFont, else a plain
   readable face), and OpenDyslexic. Each button is drawn in the font it
   picks.

   The choice is the READER's, kept per browser (localStorage botc_read_font)
   and applied on every themed page with a font of its own. It is drawn in
   the browser, never by the server: published HTML is one shared cache entry
   for every reader. The class goes on <body> as rf-easy / rf-dys; the rules
   in styles.css ("Reader font") sit in a cascade layer so they win over a
   page's custom CSS, !important included. The SSR shell sets the class
   before first paint (pageShell's READ_FONT_EARLY) so a chosen font does not
   flash the page's own first.

   Only shown where the theme actually sets a font, or its custom CSS does:
   on an unthemed page there is nothing to switch away from. */
(function () {
  if (window.BotcReadFont) { window.BotcReadFont.refresh(); return; }
  var KEY = 'botc_read_font';
  var CHOICES = [
    ['', 'Page', 'var(--pg-bfont, var(--pg-font, inherit))'],
    ['easy', 'Easier', "var(--pg-rfont, 'Libre Franklin', system-ui, sans-serif)"],
    ['dys', 'OpenDyslexic', "'OpenDyslexic', sans-serif"]
  ];

  function get() {
    try { var v = localStorage.getItem(KEY) || ''; return v === 'easy' || v === 'dys' ? v : ''; }
    catch (e) { return ''; }
  }
  function save(v) {
    try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) {}
  }
  function apply(v) {
    var b = document.body;
    b.classList.toggle('rf-easy', v === 'easy');
    b.classList.toggle('rf-dys', v === 'dys');
  }

  // Does this page set a font a reader might want to swap out?
  function themedFont() {
    var b = document.body;
    if (!b.classList.contains('page-themed')) return false;
    var st = b.getAttribute('style') || '';
    if (/--pg-(font|bfont|card-font|team-font)\s*:/.test(st)) return true;
    var css = document.getElementById('page-custom-css');
    return !!(css && /font(-family)?\s*:/i.test(css.textContent || ''));
  }

  function host() {
    return document.getElementById('content') || document.querySelector('main') || document.body;
  }

  function paint(row) {
    var v = get();
    Array.prototype.forEach.call(row.querySelectorAll('button'), function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-rf') === v ? 'true' : 'false');
    });
  }

  function build() {
    var row = document.createElement('div');
    row.className = 'read-font rf-keep';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Font');
    row.setAttribute('translate', 'no');
    var label = document.createElement('span');
    label.className = 'read-font-label rf-keep';
    label.textContent = 'Font';
    row.appendChild(label);
    CHOICES.forEach(function (c) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rf-keep';
      btn.setAttribute('data-rf', c[0]);
      btn.style.fontFamily = c[2];
      btn.textContent = c[1];
      btn.addEventListener('click', function () {
        save(c[0]); apply(c[0]); paint(row);
      });
      row.appendChild(btn);
    });
    return row;
  }

  function refresh() {
    var row = document.querySelector('.read-font');
    if (!themedFont()) {
      if (row) row.remove();
      apply('');
      return;
    }
    apply(get());
    if (!row) {
      row = build();
      var h = host();
      // After a sticker layer, which is drawn first inside <main>.
      var first = h.firstElementChild;
      while (first && first.classList.contains('pg-stickers')) first = first.nextElementSibling;
      h.insertBefore(row, first);
    }
    paint(row);
  }

  window.BotcReadFont = { refresh: refresh };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
  else refresh();
  // Another tab changed it.
  window.addEventListener('storage', function (e) { if (e.key === KEY) refresh(); });
})();
