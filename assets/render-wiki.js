/* Wiki text renderer — the shared engine behind the text-first pages
   (/p/{slug}), the news articles and the site-wide announcement banner.

   Everything a writer types is PLAIN TEXT. It is escaped first and then a
   deliberately small, whitelisted set of marks (and of HTML tags, rebuilt
   rather than copied) is turned back into markup, so
   nothing anyone writes can ever become raw HTML on a page other people read.

   Block marks (one per line, blank line separates blocks):

     # / ## / ### / #### Heading   headings (anchored, feed the contents box)
     - item  /  * item             bullet list
     1. item                       numbered list
     > quoted line                 pull quote
     ---                           horizontal rule
     [toc]                         insert the table of contents here
     | a | b |                     table (an all-dashes row marks the header)
     ![caption](image.png|right)   image — |left |right |center |wide place it,
                                   and a size makes it smaller or bigger:
                                   |300 (pixels, or |300px), |50% (of the
                                   text column), or |small |medium |large.
                                   Both together: |right|250. A size never
                                   lets an image overflow a phone screen.
     ::: note Title                callout box (note/tip/warning/example/lore)
     …text…
     :::
     == Heading ==                 MediaWiki headings (== is #, === is ##)

   Inline marks:

     **bold**   *italic*   `code`   ~~strike~~
     [label](https://…)            link (href whitelisted, see safeHref; a
                                   bare 'example.com' becomes https, and
                                   '/c/imp' stays inside the wiki)
     [[Character Name]]            one of the game's OWN characters links to
                                   the official wiki; otherwise this wiki's
                                   page for it; otherwise a reminder token
                                   pill — the [[TOKEN]] convention character
                                   pages already used. An ALL-CAPS name
                                   ([[UNDEAD]]) is the pill: that is how the
                                   official almanacs write reminder text, and
                                   a wiki page that happens to share the name
                                   must not steal it. Type [[Undead]] to mean
                                   the character. The one exception is a
                                   character whose own name is in capitals
                                   ([[MEIKO]]), which links.
     [[Character Name|as written]] same, with your own label.
     {{blue|Undertaker}}           the name in the good team's blue
     {{red|Imp}}                   the name in the evil team's red
                                   ({{good|…}} and {{evil|…}} are the same two)
     {{townsfolk|…}} {{outsider|…}} {{minion|…}} {{demon|…}}
     {{traveller|…}} {{fabled|…}} {{loric|…}} {{other|…}}
                                   the name in that team's own colour — one
                                   mark per team. Traveller is the half-blue,
                                   half-red split the Related ribbon uses
                                   ({{traveler|…}} is accepted too).
     '''bold'''  ''italic''  [https://… label]   MediaWiki marks
     <b> <i> <u> <s> <sub> <sup> <span style="…"> <br> …
                                   a short list of HTML tags, rebuilt from
                                   what was parsed (see stashTags)
     {{i|text}}                    italics. A brace mark rather than
                                   *asterisks* because character prose is
                                   full of the official "Each night*"
                                   convention — see the links-mode note.

   The marks combine, and the colour mark is applied late precisely so that
   they can: {{red|[[Imp]]}} is a red link to the Imp, {{blue|[a rule](url)}}
   is a blue one to anywhere. A link inside a colour takes the colour (see
   `.wiki-red a` in styles.css) rather than the link colour. {{i|…}} runs on
   both sides of the colour pass, so {{i|{{red|Imp}}}} and {{red|{{i|Imp}}}}
   are both a red italic name.

   opts.marks === 'links' asks for a deliberately small part of that set —
   links, [[character links]], the colour marks, {{i|…}} and **bold**, and
   nothing a writer could type by accident. It is what a CHARACTER page's
   prose is rendered with (see assets/render.js): the official "Each night*"
   convention puts a lone asterisk through a great deal of that text, and
   two of them on one line would otherwise italicise everything in between.
   **bold** is safe there — it takes a DOUBLED pair, which "Each night*"
   text cannot produce — and italics are offered as {{i|…}} instead of
   *asterisks* for the same reason.

   Browser + Worker, like render.js and render-page.js: no DOM access at
   module top level. The Worker imports it for SSR; the editors load it in the
   browser so the live preview is byte-identical to the published page. */
(function () {
  'use strict';

  /* Character-name -> slug map, so [[Snake Charmer]] can become a real link.
     The Worker fills it per render from D1; the editors fill it from
     characters.json. Unknown names fall back to a reminder-token pill. */
  var charLinks = {};
  /* `host` is the page being rendered (see setLinkHost). Always set with the
     map, so one page's host can never answer for the next. */
  function setCharLinks(map, host) { charLinks = map || {}; setLinkHost(host); }
  /* The one key every [[Name]] registry is built and searched with — the
     producers (the Worker's char-link map, the editors) key their maps with
     WikiRender.linkKey so both sides cannot drift. Accents fold away and any
     letter or digit survives, in any script: the ASCII-only key it replaced
     turned "Médium" into "mdium" and a Han name, or [[É]], into '' — and an
     entry under '' would have answered for every one of them. */
  function normName(s) {
    return String(s || '').toLowerCase().normalize('NFKD')
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }
  /* A name written wholly in capitals: at least one A-Z and no a-z, so a
     caseless script (a wholly Han or kana name) is not one. */
  function isCaps(s) { return /[A-Z]/.test(s) && !/[a-z]/.test(s); }
  /* Every key one character goes into the setCharLinks() map under. A page
     whose name is itself in capitals (MEIKO, DNF) gets one more, "=meiko",
     which is how an ALL-CAPS [[MEIKO]] is told from a reminder token. '=' is
     never in a linkKey, so the extra key cannot answer for anything else. */
  function linkKeys(slug, name) {
    var n = normName(name);
    return [normName(slug), n, n && isCaps(String(name)) ? '=' + n : ''].filter(Boolean);
  }
  /* The whole setCharLinks() map, from {slug, name, creator, page} rows, where
     `page` is the address with or without its c/. The Worker and the editors
     both build theirs here, or a preview links somewhere its page does not.

     A name can belong to several pages (there are two Hierophants), so a
     shared one is also filed as "name@set" and "name@creator", which a page
     looks up first (setLinkHost). The bare name goes to the page whose
     identity it is, then to the shortest identity, whatever order the rows
     come in. An identity that is somebody else's NAME gives way to it. */
  function linkMap(rows) {
    var map = Object.create(null), groups = Object.create(null), list = [];
    (rows || []).forEach(function (r) {
      if (!r || !r.slug) return;
      var addr = r.page
        ? String(r.page).replace(/^\//, '').replace(/^c\//, '').replace(/\.html$/, '')
        : String(r.slug);
      var p = { slug: String(r.slug), keys: linkKeys(r.slug, r.name), name: normName(r.name),
                addr: addr, creator: r.creator };
      list.push(p);
      if (p.name) (groups[p.name] = groups[p.name] || []).push(p);
    });
    function put(k, addr) { if (!own(map, k)) map[k] = addr; }
    Object.keys(groups).forEach(function (n) {
      var g = groups[n];
      if (g.length > 1) {
        g.sort(function (a, b) {
          return (normName(b.slug) === n) - (normName(a.slug) === n) ||
            a.slug.length - b.slug.length || (a.slug < b.slug ? -1 : 1);
        });
        g.forEach(function (p) {
          var seg = p.addr.split('/');
          if (seg.length > 1) put(n + '@' + normName(seg[0]), p.addr);
        });
        g.forEach(function (p) {
          creditKeys(p.creator).forEach(function (c) { put(n + '@' + c, p.addr); });
        });
      }
      map[n] = g[0].addr;
    });
    list.sort(function (a, b) { return a.slug < b.slug ? -1 : 1; });
    list.forEach(function (p) { p.keys.forEach(function (k) { put(k, p.addr); }); });
    return map;
  }
  function creditKeys(credit) {
    return String(credit || '').split(',').map(normName).filter(Boolean);
  }
  /* The page whose text is being rendered: a character, or any object with the
     same page / appearsIn / creator fields. [[Hierophant]] on one of Luis's
     pages means the Hierophant of that set, then the one by that creator. */
  var linkHosts = [];
  function setLinkHost(d) {
    linkHosts = [];
    if (!d) return;
    var seg = String(d.page || '').replace(/^\//, '').split('/');
    var sets = seg.length > 2 ? [seg[1]] : [];
    sets = sets.concat(d.appearsIn || []);
    (Array.isArray(d.appearsInFrom) ? d.appearsInFrom : []).forEach(function (a) {
      if (a) sets.push(a.id, a.name);
    });
    linkHosts = sets.map(normName).filter(Boolean).concat(creditKeys(d.creator));
  }
  function linkAddr(key) {
    for (var i = 0; i < linkHosts.length; i++) {
      var k = key + '@' + linkHosts[i];
      if (own(charLinks, k)) return charLinks[k];
    }
    return own(charLinks, key) ? charLinks[key] : '';
  }
  /* The registries are plain maps keyed by what writers type, and a page can
     genuinely be called Constructor: a bare `map[key]` would answer with
     Object.prototype's own members and link [[Constructor]] to
     "function Object()…". Own keys only, and never the empty key. */
  function own(map, key) {
    return !!(map && key && Object.prototype.hasOwnProperty.call(map, key));
  }

  /* The reminder tokens of the character whose page is being rendered, so
     [[Drunk]] in its How to Run is the DRUNK TOKEN it plainly means and not a
     link to the official Drunk. This is the one thing that can outrank a
     character link, and only because the character itself says so: the names
     come from its own `reminders` / `remindersGlobal` lists, which is exactly
     where a storyteller reads them off. Nothing else is affected — a name the
     character does not carry a token for still resolves as a link.

     Set for the duration of one character render by render.js and cleared
     after, the same frame `curRoot` uses, so a token on one page can never
     leak into the next render in a reused isolate. */
  var reminderTokens = null;
  function setReminderTokens(list) {
    reminderTokens = null;
    if (!list || !list.length) return;
    reminderTokens = Object.create(null);
    for (var i = 0; i < list.length; i++) {
      var k = normName(list[i]);
      if (k) reminderTokens[k] = 1;
    }
  }
  function isReminderToken(key) {
    return own(reminderTokens, key);
  }

  /* The official roster, keyed the same way, so [[Imp]] goes to the official
     wiki rather than to a homebrew page that happens to share the name.

     Official deliberately beats this wiki, which is the same order and the
     same reasoning as resolveJinxTarget() in render.js (see gotcha 8 in
     CLAUDE.md): there is more than one homebrew "Sculptor", and a writer who
     types a familiar name almost always means the character the whole game
     knows. A page here whose name matches an official one is by definition
     NOT that character — an exact match is refused on save and retired
     retroactively — so linking it as though it were would be wrong twice.
     Somebody who does mean a particular homebrew page can always name it
     outright with [label](/c/slug).

     Fed by Render.setOfficialNames() in the browser and by the Worker's
     officialNameMap() for SSR — one map, whichever way round. Unset, nothing
     resolves as official and [[Name]] behaves as it did. */
  var officialNames = Object.create(null);
  function setOfficialNames(map) {
    officialNames = Object.create(null);
    if (!map) return;
    for (var k in map) {
      if (!Object.prototype.hasOwnProperty.call(map, k)) continue;
      var n = map[k];
      if (typeof n !== 'string' || !n) continue;
      // Both the key (an id like `plaguedoctor`) and the display name, so a
      // writer reaches it typing either.
      if (normName(k)) officialNames[normName(k)] = n;
      if (normName(n)) officialNames[normName(n)] = n;
    }
  }
  function officialWikiHref(name) {
    return 'https://wiki.bloodontheclocktower.com/' +
      String(name).trim().replace(/\s+/g, '_');
  }

  // NUL is dropped first: the engine uses it for its own placeholders (code
  // spans, the contents box), and text typed through the API could carry one.
  function esc(s) {
    return String(s == null ? '' : s).replace(/\u0000/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // esc() undone, for the few places that must read what was typed.
  function unesc(s) {
    return String(s).replace(/&quot;/g, '"').replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function kebab(s) {
    return String(s || '').toLowerCase().normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  }

  /* Placeholders use NUL, which a <textarea> cannot produce, so they can
     never collide with something the writer actually typed. */
  var TOC_MARK = '\u0000toc\u0000';

  /* A bare domain typed without a scheme: 'example.com',
     'wiki.bloodontheclocktower.com/Imp', 'www.example.co.uk?x=1'. These used
     to become a site-relative link to a page that does not exist, so
     [text](example.com) looked broken. Deliberately narrow: the host must be
     dotted labels ending in a letters-only suffix that is not a file
     extension, so 'scripts', 'c/slug' and 'page.html' stay site-relative. */
  var FILE_EXT = /^(html?|json|php|aspx?|jpe?g|png|gif|webp|svg|js|css|txt|md|pdf|zip|xml|csv)$/i;
  function bareDomain(href) {
    var host = href.split(/[/?#]/)[0];
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) return '';
    var tld = host.slice(host.lastIndexOf('.') + 1);
    if (!/^[a-z]{2,24}$/i.test(tld) || FILE_EXT.test(tld)) return '';
    return 'https://' + href;
  }

  /* Only these can ever come out the other side of a [label](href). */
  function safeHref(raw) {
    var href = String(raw || '').trim();
    if (!href) return '';
    // A browser reads a backslash in a link as a slash and silently drops
    // tabs, newlines and control characters, so "/\\evil.example" goes
    // off-site while looking like a page here. Nothing honest needs either.
    if (/[\\\u0000-\u001f\u007f]/.test(href)) return '';
    if (/^https?:\/\//i.test(href)) return href;
    if (/^mailto:[^\s<>]+@[^\s<>]+$/i.test(href)) return href;
    // '//evil.example' is protocol-relative, i.e. off-site in disguise.
    if (href.indexOf('//') === 0) return '';
    // Site-relative: '/scripts', 'c/slug', '#sec-x'. Reject anything with a
    // scheme (a colon before the first slash) — that's how javascript: hides.
    if (/^[#/]/.test(href)) return href;
    if (/^[a-z0-9+.-]*:/i.test(href)) return '';
    // No scheme and not rooted: an unschemed domain becomes https, anything
    // else stays a link relative to the site.
    return bareDomain(href) || href;
  }

  /* Image sources are tighter than links: a remote https image, or one of the
     wiki's own asset folders. Anything else is dropped.
     Keep this list in step with R2_SERVE_PREFIXES in worker/worker.js — a
     folder the site uploads into but doesn't list here goes to R2 fine and
     then renders as nothing, which is how news images were invisible. */
  var IMG_PATH_RE = /^(pages|news|art|scripts|collections|icons|tokens)\/[a-z0-9._ /-]+\.(png|jpe?g|webp|gif|svg)$/i;
  /* The |options after an image's source: where it sits and how big it is.
     The size becomes an inline width, but only ever one this function wrote
     from a number it parsed, so nothing a writer types reaches the style
     attribute. max-width: 100% in styles.css still caps it, so |900 on a
     phone fills the column instead of running off the side. */
  var IMG_OPT_RE = '((?:\\|[A-Za-z0-9.%]{1,8}){0,3})';
  // The address itself: no brackets, no bar, no space, no placeholder.
  var IMG_SRC_RE = '([^)\\s|\\[\\]\\u0000]{1,400})';
  var IMG_SIZES = { small: '200px', medium: '350px', large: '550px' };
  function imgOptions(raw) {
    var o = { align: '', width: '' };
    String(raw || '').toLowerCase().split('|').forEach(function (t) {
      t = t.trim();
      if (!t) return;
      if (t === 'left' || t === 'right' || t === 'wide' || t === 'center') { o.align = t; return; }
      if (IMG_SIZES[t]) { o.width = IMG_SIZES[t]; return; }
      var m = t.match(/^(\d{1,4})(px|%)?$/);
      if (!m) return;
      var n = parseInt(m[1], 10);
      if (m[2] === '%') { if (n >= 5 && n <= 100) o.width = n + '%'; }
      else if (n >= 16 && n <= 2000) o.width = n + 'px';
    });
    return o;
  }
  function imgStyle(o) { return o.width ? ' style="width:' + o.width + '"' : ''; }

  function safeImg(raw, root) {
    var src = String(raw || '').trim();
    if (!src) return '';
    if (/^https:\/\//i.test(src)) return src;
    src = src.replace(/^\/?assets\//, '');
    if (IMG_PATH_RE.test(src)) return (root || '') + 'assets/' + src;
    return '';
  }

  /* ── the colour marks ──
     {{blue|Undertaker}} / {{red|Imp}}, and the same two under the names the
     game gives them ({{good|…}} / {{evil|…}}). Writers colour the character
     names inside an example the way the official almanac does, and the
     alternative — asking them for a <span> — is the one thing this engine
     exists to make impossible.

     The body may not contain a brace, so the mark cannot swallow the rest of
     a paragraph when somebody forgets to close it. It is applied AFTER the
     link marks, so a coloured link and a linked colour both work.

     Every team has its own mark on top of the original red/blue pair —
     townsfolk and demon are those same two colours under the team's name,
     and traveller is the half-blue, half-red split the Related ribbon uses
     (a gradient clipped to the glyphs; see .wiki-traveller in styles.css).
     Both spellings of traveller are taken, because both are typed. */
  var COLOR_CLASS = {
    red: 'wiki-red', evil: 'wiki-red', blue: 'wiki-blue', good: 'wiki-blue',
    townsfolk: 'wiki-townsfolk', outsider: 'wiki-outsider',
    minion: 'wiki-minion', demon: 'wiki-demon',
    traveller: 'wiki-traveller', traveler: 'wiki-traveller',
    fabled: 'wiki-fabled', loric: 'wiki-loric', other: 'wiki-other'
  };
  var COLOR_RE = /\{\{(red|blue|good|evil|townsfolk|outsider|minion|demon|traveller|traveler|fabled|loric|other)\|([^{}\n]{1,300})\}\}/gi;

  /* ── {{i|text}} — italics ──
     A brace mark rather than *asterisks*, because links mode exists exactly
     to keep the "Each night*" convention's lone asterisks from becoming
     marks. Applied on BOTH sides of the colour pass — before it, so
     {{red|{{i|Imp}}}} leaves a brace-free body for the colour to take, and
     after it, so {{i|{{red|Imp}}}} finds the colour's braces consumed —
     which is what makes both nestings work while the body itself still
     admits no brace (same unclosed-mark reasoning as the colour body). The
     cap is roomier than the colour mark's because the body may hold rendered
     markup by the second pass. */
  var EM_RE = /\{\{i\|([^{}\n]{1,600})\}\}/gi;

  /* ── {{drop|T}} — the almanac drop cap ──
     A large decorative initial to open a paragraph, the way the official
     almanac does. Typed rather than automatic: which paragraphs deserve one
     is a writing decision, and a rule that capitalised the first letter of
     every lede on the wiki would be a redesign of 600 pages nobody asked for.

     The body is ONE character, and that is load-bearing rather than fussy.
     The colour pass below CONSUMES its own braces, so by the time a later
     pass ran, `{{drop|A {{red|red}} phrase}}` would have become brace-free
     and a permissive body would wrap the whole thing — rendered HTML and all
     — inside the drop cap. One character cannot do that. It also happens to
     be exactly what a drop cap is.

     Applied BEFORE the colour marks, which is the order that lets the two
     combine: {{red|{{drop|T}}}} is a red initial. The other nesting can
     never work, since neither mark's body admits a brace — say so in the
     help text rather than leaving people to find out. */
  var DROP_RE = /\{\{drop\|([^{}\n<>])\}\}/gi;

  /* ── HTML tags a writer may type ──
     A short list of inline tags is let through, each one REBUILT from what
     was parsed rather than copied: only the attributes below survive, a style
     keeps only whitelisted properties with plain values (no url(), no
     functions but colours, no negative or huge sizes, so nothing can cover
     the page or fetch anything), and every tag left open is closed at the end
     of the same line, so a forgotten </b> cannot run on through the page.
     Anything else that looks like a tag is printed as the text it is. */
  var HTML_TAGS = {
    b: 1, strong: 1, i: 1, em: 1, u: 1, ins: 1, s: 1, strike: 1, del: 1,
    sub: 1, sup: 1, small: 1, big: 1, mark: 1, span: 1, code: 1, kbd: 1,
    abbr: 1, q: 1, br: 1
  };
  var TAG_SPLIT = /(<\/?[a-z]+(?:\s[^<>\n]{0,400})?\s*\/?>)/i;
  var STYLE_PROP = /^(color|background|background-color|font-weight|font-style|font-variant|font-size|font-family|text-decoration|text-decoration-color|text-transform|letter-spacing|text-shadow|padding|border|border-color|border-style|border-width|border-radius|opacity|white-space)$/;
  var STYLE_CAP = { px: 64, em: 4, rem: 4, '%': 100, '': 1000 };
  function safeStyle(raw) {
    var out = [];
    String(raw || '').split(';').forEach(function (d) {
      var c = d.indexOf(':');
      if (c < 1) return;
      var prop = d.slice(0, c).trim().toLowerCase();
      var val = d.slice(c + 1).trim().replace(/\s*!important$/i, '');
      if (!STYLE_PROP.test(prop) || !val || val.length > 120) return;
      if (!/^[#a-z0-9 .,%()'"-]+$/i.test(val)) return;
      // The only functions are colours, so url(), expression() and the rest
      // never reach the page.
      if (val.replace(/\b(?:rgba?|hsla?)\([^()]*\)/gi, '').indexOf('(') !== -1) return;
      if (/(^|[\s(,])-[\d.]/.test(val)) return;
      var nums = val.replace(/#[0-9a-f]{3,8}\b/gi, '').match(/\d*\.?\d+[a-z%]*/gi) || [];
      for (var k = 0; k < nums.length; k++) {
        var m = nums[k].match(/^(\d*\.?\d+)([a-z%]*)$/i);
        var cap = STYLE_CAP[m[2].toLowerCase()];
        if (cap == null || parseFloat(m[1]) > cap) return;
      }
      out.push(prop + ':' + val);
    });
    return out.join(';');
  }
  // Splits raw text into escaped text and whitelisted tags, which are stashed
  // behind placeholders (so no later mark can reach inside one) in `tags`.
  // `tags.close` is whatever the line leaves open, closed in order.
  var TAG_MARK = '\u0000h';
  // With `code` set, a `code span` is left as text: a tag typed inside one
  // is meant to be shown, not obeyed.
  function stashTags(text, tags, code) {
    var src = String(text == null ? '' : text).replace(/\u0000/g, '');
    var parts = [];
    (code ? src.split(/(`[^`\n]{1,300}`)/) : [src]).forEach(function (chunk, c) {
      if (c % 2) parts[parts.length - 1] += chunk;
      else {
        var bits = chunk.split(TAG_SPLIT);
        if (parts.length) parts[parts.length - 1] += bits.shift();
        parts.push.apply(parts, bits);
      }
    });
    var open = [];
    var out = '';
    for (var p = 0; p < parts.length; p++) {
      var piece = parts[p];
      if (p % 2 === 0 || tags.length > 200) { out += esc(piece); continue; }
      var m = piece.match(/^<(\/?)([a-z]+)([\s\S]*?)\/?>$/i);
      var name = m[2].toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(HTML_TAGS, name)) { out += esc(piece); continue; }
      var html = '';
      if (m[1]) {
        var at = open.lastIndexOf(name);
        if (at === -1) continue;              // a closer with no opener is dropped
        while (open.length > at) html += '</' + open.pop() + '>';
      } else if (name === 'br') {
        html = '<br>';
      } else {
        var attrs = '';
        m[3].replace(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/gi, function (x, k, a, b, c) {
          var v = a != null ? a : (b != null ? b : c);
          k = k.toLowerCase();
          if (k === 'style') { v = safeStyle(v); if (v) attrs += ' style="' + esc(v) + '"'; }
          else if (k === 'title') attrs += ' title="' + esc(v.slice(0, 200)) + '"';
          return '';
        });
        open.push(name);
        html = '<' + name + attrs + '>';
      }
      tags.push(html);
      out += TAG_MARK + (tags.length - 1) + '\u0000';
    }
    tags.close = open.reverse().map(function (n) { return '</' + n + '>'; }).join('');
    return out;
  }
  /* Every tag the engine writes goes behind the same placeholder and comes
     back only here, at the very end: no mark is ever looked for inside a
     finished tag, so nothing a writer types can land in its attributes. An
     attribute's own value never carries a placeholder (addresses refuse NUL,
     an alt text has them taken out), so one pass puts everything back. */
  var HELD_RE = /\u0000h(\d+)\u0000/g;
  function hold(html, tags) {
    tags.push(html);
    return TAG_MARK + (tags.length - 1) + '\u0000';
  }
  function restoreTags(s, tags) {
    return s.replace(HELD_RE, function (m, i) { return tags[+i]; });
  }

  /* MediaWiki's apostrophe marks: '''''bold italic''''', '''bold''', ''italic''. */
  var MW_BI_RE = /'''''([^\n]{1,300}?)'''''/g;
  var MW_B_RE = /'''([^\n]{1,300}?)'''/g;
  var MW_I_RE = /''([^'\n](?:[^\n]{0,298}?[^'\n])?)''/g;
  /* MediaWiki's external link: [https://example.com label] or [https://example.com]. */
  var MW_LINK_RE = /\[(https?:\/\/[^\s\[\]{}\u0000]{1,500})(?:\s+([^\[\]\n]{1,160}))?\]/g;

  /* ── inline marks ──────────────────────────────────────────────
     Order matters: code spans are pulled out first so their contents are
     never re-formatted, then links (whose labels are plain text), then the
     colour marks, then the symmetrical marks.

     opts.marks === 'links' stops after the colour marks — see the header. */
  function inlineFormat(text, opts) {
    opts = opts || {};
    var root = opts.linkRoot || '';
    var linksOnly = opts.marks === 'links';
    var tags = [];
    var out = stashTags(text, tags, !linksOnly);
    // `body` inside a held pair of tags; the body stays open to later marks.
    function wrap(open, body, close) { return hold(open, tags) + body + hold(close, tags); }
    function done(s) { return restoreTags(s, tags) + tags.close; }

    // `code` — held whole, so **bold** inside it stays literal
    var codeText = {};
    if (!linksOnly) {
      out = out.replace(/`([^`\n]{1,300})`/g, function (m, code) {
        codeText[tags.length] = code.replace(HELD_RE, '');
        return hold('<code class="wiki-code">' + restoreTags(code, tags) + '</code>', tags);
      });

      // ![caption](src) inline — only reached when an image is not on its own
      // line; block images are handled in renderBody.
      out = out.replace(new RegExp('!\\[([^\\]\\n]{0,160})\\]\\(' + IMG_SRC_RE + IMG_OPT_RE + '\\)', 'g'),
        function (m, alt, src, extra) {
          var url = safeImg(src.replace(/&amp;/g, '&'), root);
          if (!url) return alt;
          // An alt is plain text: a typed tag goes, a code span keeps its words.
          alt = alt.replace(HELD_RE, function (x, n) { return codeText[n] || ''; });
          return hold('<img class="wiki-inline-img" src="' + esc(url) + '" alt="' + alt + '"' +
            imgStyle(imgOptions(extra)) + ' loading="lazy" decoding="async">', tags);
        });
    }

    // [label](href)
    out = out.replace(/\[([^\]\n]{1,160})\]\(([^)\s{}\[\]\u0000]{1,500})\)/g, function (m, label, href) {
      // esc() already ran, so &amp; inside a URL has to be put back.
      var url = safeHref(href.replace(/&amp;/g, '&'));
      if (!url) return label;
      var external = /^https?:\/\//i.test(url);
      // A site-relative link somebody typed without a leading slash ('c/slug',
      // 'scripts') means a place on the wiki, not a place under whatever
      // directory this page happens to sit in — so it takes the same root
      // prefix every other link here does. Without it a typed link worked on a
      // top-level page and pointed into nowhere from /c/{set}/{character},
      // /s/, /p/ and /news/.
      if (!external && !/^[#/]/.test(url) && !/^mailto:/i.test(url)) url = root + url;
      return wrap('<a href="' + esc(url) + '"' +
        (external ? ' target="_blank" rel="noopener noreferrer"' : '') + '>', label, '</a>');
    });

    // [https://example.com label] — MediaWiki's external link
    out = out.replace(MW_LINK_RE, function (m, href, label) {
      var url = safeHref(href.replace(/&amp;/g, '&'));
      if (!url) return m;
      return wrap('<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">', label || href, '</a>');
    });

    // [[Character Name]] / [[Character Name|label]] — one of THIS character's
    // own reminder tokens first (see setReminderTokens above), then the
    // official wiki if it is one of the game's own characters (see
    // setOfficialNames), then this wiki's page if it has one, and otherwise
    // the reminder-token pill that [[TOKEN]] has always rendered as.
    out = out.replace(/\[\[([^\]|\n]{1,80})(?:\|([^\]\n]{1,80}))?\]\]/g, function (m, target, label) {
      var shown = (label != null && label !== '') ? label : target;
      // esc() has already run, so the name is matched on what the writer
      // TYPED: keyed on the escaped text, [[Tea & Crumpets]] looked for
      // "teaampcrumpets" and never linked.
      target = unesc(target.replace(HELD_RE, ''));
      var key = normName(target);
      // An ALL-CAPS target is a reminder token wherever it appears — that is
      // how the official almanacs write reminder text, and the per-character
      // registry below can only vouch for the page being rendered, so
      // [[UNDEAD]] on any other page used to fall through and link to
      // whatever homebrew character answered to "undead". [[Undead]] still
      // means the character, and so does [[MEIKO]] when a page here is
      // called MEIKO, in capitals (see linkKeys).
      var allCaps = isCaps(target) && !own(charLinks, '=' + key);
      // No letters at all ([[1]], [[2]]) is a number token, never a name: the
      // Deliverer's identity is "-2", which keys as "2", so every [[2]] on the
      // wiki linked to it.
      if (isReminderToken(key) || allCaps || !/\p{L}/u.test(target)) return wrap('<span class="tok">', shown, '</span>');
      var official = own(officialNames, key) ? officialNames[key] : '';
      if (official) {
        return wrap('<a class="wiki-charlink wiki-charlink-off" href="' +
          esc(officialWikiHref(official)) + '" target="_blank" rel="noopener noreferrer">', shown, '</a>');
      }
      var slug = linkAddr(key);
      if (!slug || typeof slug !== 'string') return wrap('<span class="tok">', shown, '</span>');
      return wrap('<a class="wiki-charlink" href="' + esc(root + 'c/' + slug) + '">', shown, '</a>');
    });

    // {{drop|T}} — before the colour marks, so {{red|{{drop|T}}}} works.
    out = out.replace(DROP_RE, function (m, ch) { return wrap('<span class="dropcap">', ch, '</span>'); });

    // {{i|text}}, first pass — so {{red|{{i|Imp}}}} hands the colour a
    // brace-free body.
    function em(m, body) { return wrap('<em>', body, '</em>'); }
    function strong(m, body) { return wrap('<strong>', body, '</strong>'); }
    out = out.replace(EM_RE, em);

    // {{red|Imp}} / {{blue|Undertaker}} / the per-team marks
    out = out.replace(COLOR_RE, function (m, kind, body) {
      return wrap('<span class="' + COLOR_CLASS[kind.toLowerCase()] + '">', body, '</span>');
    });

    // {{i|text}}, second pass — so {{i|{{red|Imp}}}} works too (the colour
    // mark has consumed its braces by now).
    out = out.replace(EM_RE, em);

    // **bold** is in links mode too: it takes a DOUBLED pair, which the
    // "Each night*" convention's lone asterisks can never form, so unlike
    // *italic* it cannot fire on prose nobody marked up.
    out = out.replace(/\*\*([^*\n]{1,300})\*\*/g, strong);

    // '''bold''' / ''italic'' — MediaWiki's apostrophes. In links mode too:
    // a doubled apostrophe is never ordinary prose.
    out = out.replace(MW_BI_RE, function (m, body) { return wrap('<strong><em>', body, '</em></strong>'); })
      .replace(MW_B_RE, strong)
      .replace(MW_I_RE, em);

    // Nothing below this line is offered in links mode: every one of these
    // marks can be typed by accident in ordinary character prose.
    if (linksOnly) return done(out);

    out = out.replace(/~~([^~\n]{1,200})~~/g, function (m, body) { return wrap('<s>', body, '</s>'); });
    out = out.replace(/(^|[^*])\*([^*\n]{1,300})\*(?!\*)/g, function (m, pre, body) { return pre + em(m, body); });

    return done(out);
  }

  /* ── the marks, taken back out ──
     For the places a writer's text has to leave the wiki as plain prose: the
     official-schema JSON a character page exports (the app renders no
     markup), and the meta description a search engine or Discord shows. The
     label survives, the syntax does not.

     Single *asterisks* are deliberately left alone — this is character text,
     where a lone one is the official "Each night*" convention rather than a
     mark, and links mode never rendered it as one either. */
  function plainText(text) {
    return String(text == null ? '' : text)
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/?(?:b|strong|i|em|u|ins|s|strike|del|sub|sup|small|big|mark|span|code|kbd|abbr|q)(?:\s[^<>\n]{0,400})?\s*>/gi, '')
      .replace(MW_BI_RE, '$1').replace(MW_B_RE, '$1').replace(MW_I_RE, '$1')
      .replace(MW_LINK_RE, function (m, href, label) { return label || href; })
      // Drop first, then colour — the same order inlineFormat uses, so a
      // nested {{red|{{drop|T}}}} comes back as the bare letter rather than
      // leaving a stray {{red|…}} behind.
      .replace(DROP_RE, '$1')
      // Both sides of the colour strip, the same order inlineFormat applies
      // them in, so either nesting of {{i|…}} and a colour unwraps fully.
      .replace(EM_RE, '$1')
      .replace(COLOR_RE, '$2')
      .replace(EM_RE, '$1')
      .replace(/\[\[([^\]|\n]{1,80})(?:\|([^\]\n]{1,80}))?\]\]/g,
        function (m, target, label) { return (label != null && label !== '') ? label : target; })
      .replace(/!?\[([^\]\n]{1,160})\]\(([^)\s{}\[\]\u0000]{1,500})\)/g, '$1')
      .replace(/\*\*([^*\n]{1,300})\*\*/g, '$1')
      .replace(/~~([^~\n]{1,200})~~/g, '$1')
      .replace(/`([^`\n]{1,300})`/g, '$1');
  }

  /* ── table of contents ──
     Nested lists, one <ol> per level, so each level counts from 1 on its own:
     1. / a. / i. under every parent. It was one flat <ol> styled per level,
     which shared a single counter across the whole box — the first sub-entry
     under item 1 came out as "b.", and one two deep as "iii.". A heading that
     skips a level (an h1 straight to an h3) nests one step, not two, so a
     list never opens with no item for it to hang under. */
  function tocHTML(headings, opts) {
    opts = opts || {};
    var items = headings.filter(function (h) { return h.level <= 3; });
    if (items.length < (opts.min || 2)) return '';
    var top = Math.min.apply(null, items.map(function (h) { return h.level; }));
    var html = '';
    var depth = -1;
    items.forEach(function (h) {
      var want = Math.min(h.level - top, depth + 1);
      if (want > depth) {
        html += '<ol class="' + (want === 0 ? 'wiki-toc-list' : 'wiki-toc-sub wiki-toc-l' + want) + '">';
      } else {
        html += '</li>';
        for (; depth > want; depth--) html += '</ol></li>';
      }
      depth = want;
      html += '<li><a href="#' + esc(h.id) + '">' + esc(h.text) + '</a>';
    });
    html += '</li>';
    for (; depth > 0; depth--) html += '</ol></li>';
    html += '</ol>';
    return '<nav class="wiki-toc" aria-label="Contents">' +
      '<div class="wiki-toc-head">Contents</div>' + html + '</nav>';
  }

  /* ── blocks ── */
  var CALLOUT_KINDS = { note: 'Note', tip: 'Tip', warning: 'Warning', example: 'Example', lore: 'Lore' };

  function listBlock(lines, ordered, opts) {
    var tag = ordered ? 'ol' : 'ul';
    var cls = ordered ? 'wiki-ol' : 'wiki-ul';
    return '<' + tag + ' class="' + cls + '">' + lines.map(function (l) {
      return '<li>' + inlineFormat(l.replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*]\s+/, ''), opts) + '</li>';
    }).join('') + '</' + tag + '>';
  }

  /* A row's cells. A pipe is also part of the marks themselves —
     {{red|Imp}}, [[Imp|label]], ![](a.png|right) — so only a pipe outside
     every {{…}}, […] and the (…) of a link or image separates cells. A row
     whose brackets never close is split on every pipe, as it always was,
     rather than swallowing the rest of the row into one cell. */
  function splitCells(row) {
    var cells = [], cur = '', brace = 0, square = 0, paren = 0;
    for (var i = 0; i < row.length; i++) {
      var ch = row.charAt(i), nx = row.charAt(i + 1);
      if (ch === '{' && nx === '{') { brace++; cur += '{{'; i++; continue; }
      if (ch === '}' && nx === '}' && brace) { brace--; cur += '}}'; i++; continue; }
      if (ch === '[') square++;
      else if (ch === ']' && square) square--;
      else if (ch === '(' && row.charAt(i - 1) === ']') paren++;
      else if (ch === ')' && paren) paren--;
      else if (ch === '|' && !brace && !square && !paren) { cells.push(cur); cur = ''; continue; }
      cur += ch;
    }
    if (brace || square || paren) return row.split('|');
    cells.push(cur);
    return cells;
  }

  function tableBlock(lines, opts) {
    var rows = lines.map(function (l) {
      return splitCells(l.replace(/^\s*\|/, '').replace(/\|\s*$/, '')).map(function (c) { return c.trim(); });
    });
    // A row of dashes right under the first row marks it as the header.
    var hasHead = rows.length > 1 && rows[1].every(function (c) { return /^:?-{2,}:?$/.test(c); });
    var head = hasHead ? rows[0] : null;
    var body = hasHead ? rows.slice(2) : rows;
    var html = '<div class="wiki-table-wrap"><table class="wiki-table">';
    if (head) {
      html += '<thead><tr>' + head.map(function (c) {
        return '<th>' + inlineFormat(c, opts) + '</th>';
      }).join('') + '</tr></thead>';
    }
    html += '<tbody>' + body.map(function (r) {
      return '<tr>' + r.map(function (c) { return '<td>' + inlineFormat(c, opts) + '</td>'; }).join('') + '</tr>';
    }).join('') + '</tbody></table></div>';
    return html;
  }

  /* A paragraph that is nothing but table rows (2+ lines, each starting and
     ending with '|'), as a table; '' otherwise. For the prose fields that are
     not rendered as a whole body (character pages, a script's synopsis), so a
     character count table can go there too. opts as inlineFormat's: a
     character page passes marks: 'links', so a cell follows its rules. */
  function tableHTML(text, opts) {
    var lines = String(text || '').split('\n').map(function (l) { return l.trim(); })
      .filter(function (l) { return l; });
    if (lines.length < 2 || !lines.every(function (l) { return /^\|.*\|$/.test(l); })) return '';
    return tableBlock(lines, opts || {});
  }

  function imageBlock(line, opts) {
    var m = line.match(new RegExp('^!\\[([^\\]\\n]{0,160})\\]\\(' + IMG_SRC_RE + IMG_OPT_RE + '\\)\\s*$'));
    if (!m) return null;
    var url = safeImg(m[2], (opts && opts.linkRoot) || '');
    if (!url) return '';
    var o = imgOptions(m[3]);
    var align = o.align;
    var caption = m[1] || '';
    // The width goes on the FIGURE, so a caption wraps under the picture
    // rather than running the full column, and a % is of the text column.
    return '<figure class="wiki-figure' + (align ? ' wiki-figure-' + align : '') + (o.width ? ' wiki-figure-sized' : '') + '"' + imgStyle(o) + '>' +
      '<img src="' + esc(url) + '" alt="' + esc(caption) + '" loading="lazy" decoding="async">' +
      (caption ? '<figcaption>' + inlineFormat(caption, opts) + '</figcaption>' : '') +
      '</figure>';
  }

  /* A heading's text without the optional closing #s (`## Title ##`), the
     same answer the old regex gave, in one pass. */
  function trimClosingHashes(t) {
    var end = t.length;
    while (end > 0 && t.charAt(end - 1) === '#') end--;
    var out = t.slice(0, end).trim();
    return out || t.trim();
  }

  /* How deep quotes and callouts may nest. Each level is a nested call, and
     '>'.repeat(3000) — or a custom box of them, which renders a whole script
     page — used to run the stack out and take the page down with it. Past
     the cap the rest is plain text, which nobody nesting that deep will miss. */
  var MAX_NEST = 8;

  /* Turn a whole body of text into HTML.
     opts: {linkRoot, headings[] (filled in), toc:'auto'|false} */

  function renderBody(text, opts) {
    opts = opts || {};
    var headings = opts.headings || [];
    // Shared with the nested calls, so a heading inside a callout or a quote
    // cannot be handed an id the page already used.
    var seen = opts.seen || Object.create(null);
    var depth = opts.depth || 0;
    function nestedOpts() {
      return { linkRoot: opts.linkRoot, headings: headings, nested: true, seen: seen, depth: depth + 1 };
    }
    var src = String(text || '').replace(/\r\n/g, '\n').replace(/\t/g, '    ');
    var lines = src.split('\n');
    var html = '';
    var i = 0;

    function headingId(txt) {
      var base = 'sec-' + (kebab(txt) || 'section');
      var id = base, n = 2;
      while (seen[id]) { id = base + '-' + (n++); }
      seen[id] = 1;
      return id;
    }

    function flushPara(buf) {
      if (!buf.length) return '';
      return '<p>' + buf.map(function (l) { return inlineFormat(l, opts); }).join('<br>') + '</p>';
    }

    var para = [];
    function closePara() { html += flushPara(para); para = []; }

    while (i < lines.length) {
      var line = lines[i];
      var trimmed = line.trim();

      // blank line -> paragraph break
      if (!trimmed) { closePara(); i++; continue; }

      // ::: callout … :::
      var call = trimmed.match(/^:::\s*([a-z]+)?\s*(.*)$/i);
      if (call && trimmed.indexOf(':::') === 0 && !/^:::\s*$/.test(trimmed) && depth < MAX_NEST) {
        closePara();
        var kind = String(call[1] || 'note').toLowerCase();
        // `::: Important rule` names no kind, so all of it is the title — the
        // first word used to be read as an unknown kind and thrown away.
        var label = call[2].trim();
        if (!Object.prototype.hasOwnProperty.call(CALLOUT_KINDS, kind)) {
          kind = 'note';
          label = trimmed.slice(3).trim();
        }
        label = label || CALLOUT_KINDS[kind];
        var inner = [];
        i++;
        while (i < lines.length && !/^\s*:::\s*$/.test(lines[i])) { inner.push(lines[i]); i++; }
        i++; // skip the closing :::
        html += '<div class="wiki-callout wiki-callout-' + kind + '">' +
          '<div class="wiki-callout-head">' + esc(label) + '</div>' +
          '<div class="wiki-callout-body">' + renderBody(inner.join('\n'), nestedOpts()) + '</div></div>';
        continue;
      }

      // heading
      // The closing #s are trimmed by hand: the lazy `(.+?)\s*#*$` this was
      // re-scanned every run of spaces once per character, which took
      // seconds over a long one.
      var h = trimmed.match(/^(#{1,4})\s+(.+)$/);
      // == Heading == (MediaWiki): == is #, === is ##, and so on.
      var eq = !h && trimmed.match(/^={2,5}(?=[^=])/);
      if (eq) {
        var n = eq[0].length;
        var inner = trimmed.slice(n, -n).trim();
        if (trimmed.length > 2 * n && trimmed.slice(-n) === eq[0] &&
            trimmed.charAt(trimmed.length - n - 1) !== '=' && inner) h = [, '#'.repeat(n - 1), inner];
      }
      if (h) {
        closePara();
        var level = h[1].length;
        var htext = trimClosingHashes(h[2]);
        var id = headingId(htext);
        // The contents box prints plain text, so the marks come out of it.
        headings.push({ level: level, id: id, text: plainText(htext).replace(/[*`~]/g, '') });
        var tag = 'h' + Math.min(level + 1, 5);   // # -> h2, the page title is the h1
        html += '<' + tag + ' class="wiki-h wiki-h' + level + '" id="' + id + '">' +
          '<a class="sec-anchor" href="#' + id + '">' + inlineFormat(htext, opts) + '</a></' + tag + '>';
        i++; continue;
      }

      // [toc]
      if (/^\[toc\]$/i.test(trimmed)) {
        closePara();
        html += TOC_MARK;
        i++; continue;
      }

      // horizontal rule
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        closePara();
        html += '<hr class="wiki-rule">';
        i++; continue;
      }

      // block image on its own line
      if (/^!\[/.test(trimmed)) {
        var fig = imageBlock(trimmed, opts);
        if (fig !== null) { closePara(); html += fig; i++; continue; }
      }

      // table
      if (/^\|.*\|\s*$/.test(trimmed)) {
        closePara();
        var trows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { trows.push(lines[i].trim()); i++; }
        html += tableBlock(trows, opts);
        continue;
      }

      // blockquote
      if (/^>\s?/.test(trimmed) && depth < MAX_NEST) {
        closePara();
        var quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quote.push(lines[i].trim().replace(/^>\s?/, '')); i++;
        }
        html += '<blockquote class="wiki-quote">' +
          renderBody(quote.join('\n'), nestedOpts()) +
          '</blockquote>';
        continue;
      }

      // bullet / numbered list
      var bullet = /^[-*]\s+/.test(trimmed);
      var numbered = /^\d+[.)]\s+/.test(trimmed);
      if (bullet || numbered) {
        closePara();
        var items = [];
        var re = bullet ? /^\s*[-*]\s+/ : /^\s*\d+[.)]\s+/;
        while (i < lines.length && re.test(lines[i])) { items.push(lines[i].trim()); i++; }
        html += listBlock(items, numbered, opts);
        continue;
      }

      para.push(trimmed);
      i++;
    }
    closePara();

    // The contents box is built last, once every heading is known — including
    // headings inside callouts and quotes, which render through a nested call.
    // A nested call leaves the [toc] marker alone so the outer one fills it.
    if (opts.nested) return html;
    if (html.indexOf(TOC_MARK) !== -1) {
      html = html.split(TOC_MARK).join(tocHTML(headings, { min: 2 }));
    } else if (opts.toc === 'auto') {
      var auto = tocHTML(headings, { min: 3 });
      if (auto) html = auto + html;
    }
    return html;
  }

  /* First ~200 characters of the body, marks stripped — used for card
     summaries and the meta description when the author didn't write one.

     It runs for every published wiki page whenever the search index is
     built, so it must stay linear in what one page holds. It used to be one
     chain of multiline regexes over the whole body: `^\s*` restarted at
     every line and ran on across the newlines after it, so 60,000 empty
     lines took ~25 s, and one page like that took site search down. Now it
     reads line by line and stops once it has enough text — a summary is a
     couple of hundred characters, so the rest of a long page is never
     looked at — and every mark comes out through plainText(), the same
     answer the rest of the wiki gives ({{red|Imp}} reads as "Imp"). */
  function autoSummary(text, max) {
    var n = max || 200;
    var budget = n * 4 + 200;            // raw text wanted before stopping
    var src = String(text || '');
    var parts = [], got = 0, pos = 0;
    while (pos < src.length && got < budget) {
      var nl = src.indexOf('\n', pos);
      if (nl === -1) nl = src.length;
      // One line at a time, and never more of a line than the budget: a
      // single 60,000-character line is still only read up to there.
      var line = src.slice(pos, Math.min(nl, pos + budget)).trim();
      pos = nl + 1;
      if (!line) continue;
      if (line.indexOf(':::') === 0 || line.charAt(0) === '|') continue;
      if (/^\[toc\]$/i.test(line)) continue;
      line = line.replace(/^#{1,4}\s+/, '')
        .replace(/^(={2,5})\s*(.+?)\s*\1$/, '$2')
        .replace(/^[-*]\s+/, '')
        .replace(/^\d+[.)]\s+/, '')
        .replace(/^(?:>\s?)+/, '');
      parts.push(line);
      got += line.length + 1;
    }
    var flat = plainText(parts.join(' ')
      // An image says nothing in a summary, caption included.
      .replace(new RegExp('!\\[[^\\]\\n]{0,160}\\]\\([^)\\s|]{1,400}' + IMG_OPT_RE + '\\)', 'g'), ''))
      .replace(/[*`~]/g, '')
      .replace(/\[toc\]/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    return flat.length > n ? flat.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : flat;
  }

  function formatDate(ts) {
    if (!ts) return '';
    var d = new Date(String(ts).replace(' ', 'T') + (/[Z+]/.test(String(ts)) ? '' : 'Z'));
    if (isNaN(d)) return String(ts).slice(0, 10);
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  /* ── side boxes ──
     The same {title, content} shape as the custom boxes on character pages,
     so one editor widget serves character, script, collection, wiki and news
     pages. Content goes through the full renderer, so a box can hold a list
     or a small table. */
  function renderBoxes(boxes, opts) {
    return (boxes || []).map(function (b) {
      var title = String((b && b.title) || '').trim();
      var content = String((b && b.content) || '');
      if (!title && !content.trim()) return '';
      return '<div class="card custom-box">' +
        (title ? '<h2 class="info-h custom-box-h">' + esc(title) + '</h2>' : '') +
        '<div class="custom-box-body">' + renderBody(content, { linkRoot: (opts || {}).linkRoot }) + '</div>' +
        '</div>';
    }).join('');
  }

  /* Fact box: a title, an optional image and any number of Label / value
     rows. Reuses the character info-card styling. */
  function renderInfobox(info, opts) {
    if (!info) return '';
    var rows = (info.rows || []).filter(function (r) { return r && (r.label || r.value); });
    var img = safeImg(info.image, (opts || {}).linkRoot);
    if (!rows.length && !img && !info.title) return '';
    return '<div class="card char-infocard wiki-infobox">' +
      (img ? '<img class="wiki-info-img" src="' + esc(img) + '" alt="" onerror="this.style.display=\'none\'">' : '') +
      '<h2 class="info-h">' + esc(info.title || 'Information') + '</h2>' +
      (rows.length ? '<dl class="info">' + rows.map(function (r) {
        return '<dt>' + esc(r.label || '') + '</dt><dd>' + inlineFormat(r.value || '', opts) + '</dd>';
      }).join('') + '</dl>' : '') +
      '</div>';
  }

  /* ── the /p/{slug} page body ──
     p: {slug, title, subtitle, body, author, header, infobox, boxes[], toc,
         parentType, parentSlug, parentName, updatedAt}
     opts: {linkRoot, isDraft} */
  function renderWikiPage(p, opts) {
    opts = opts || {};
    var root = opts.linkRoot || '';
    var io = { linkRoot: root };

    // A standalone article has no set; its way back is the /articles list.
    var parentHref = p.parentType === 'article' ? root + 'articles'
      : p.parentType === 'collection'
      ? root + 'collection/' + encodeURIComponent(p.parentKey || p.parentSlug || '')
      : root + 's/' + encodeURIComponent(p.parentKey || p.parentSlug || '');
    var crumb = p.parentName
      ? '<p class="wiki-crumb"><a href="' + esc(parentHref) + '">&larr; ' +
        esc(p.parentType === 'article' ? 'All articles' : p.parentName) + '</a></p>'
      : '';

    var banner = p.header
      ? (function () {
          var url = safeImg(p.header, root);
          return url ? '<div class="wiki-banner-wrap"><img class="wiki-banner" src="' + esc(url) + '" alt=""></div>' : '';
        })()
      : '';

    var metaParts = [];
    if (p.author) {
      metaParts.push('by <a class="author-link" href="' + esc(root) + 'author?a=' +
        encodeURIComponent(p.author) + '">' + esc(p.author) + '</a>');
    }
    // A set's page names its set beside the credit, as a link back to it.
    if (p.parentName && p.parentType !== 'article') {
      metaParts.push('in <a class="author-link" href="' + esc(parentHref) + '">' + esc(p.parentName) + '</a>');
    }
    if (p.updatedAt) metaParts.push('updated ' + esc(formatDate(p.updatedAt)));
    if (opts.isDraft) metaParts.push('DRAFT');

    var headings = [];
    var bodyHTML = renderBody(p.body, {
      linkRoot: root, headings: headings, toc: p.toc === false ? false : 'auto'
    });

    var side = renderInfobox(p.infobox, io) + renderBoxes(p.boxes, io);

    return '<article class="wiki-page">' +
      crumb + banner +
      '<header class="wiki-page-head">' +
        '<h1 class="wiki-title">' + esc(p.title || 'Untitled') + '</h1>' +
        (p.subtitle ? '<p class="wiki-subtitle">' + esc(p.subtitle) + '</p>' : '') +
        (metaParts.length ? '<p class="wiki-meta">' + metaParts.join(' &middot; ') + '</p>' : '') +
      '</header>' +
      '<div class="wiki-layout' + (side ? '' : ' wiki-layout-full') + '">' +
        '<div class="wiki-body">' + bodyHTML + '</div>' +
        (side ? '<aside class="wiki-side">' + side + '</aside>' : '') +
      '</div>' +
    '</article>';
  }

  /* ── the "Pages" list shown on the parent script/collection page ──
     Each entry is a link with the author's own blurb underneath. Drafts are
     only ever passed in for someone who may see them. */
  function renderPageLinks(pages, opts) {
    opts = opts || {};
    var root = opts.linkRoot || '';
    if (!pages || !pages.length) return '';
    return '<div class="wiki-pagelinks">' + pages.map(function (p) {
      return '<a class="wiki-pagelink" href="' + esc(root + 'p/' + encodeURIComponent(p.slug)) + '">' +
        '<span class="wiki-pagelink-title">' + esc(p.title || 'Untitled') +
          (p.status === 'draft' ? '<span class="draft-mark" title="Unpublished — only its owner and the admins can see this page.">Draft</span>' : '') +
        '</span>' +
        (p.blurb ? '<span class="wiki-pagelink-blurb">' + esc(p.blurb) + '</span>' : '') +
      '</a>';
    }).join('') + '</div>';
  }

  var API = {
    setCharLinks: setCharLinks, setOfficialNames: setOfficialNames,
    setReminderTokens: setReminderTokens, setLinkHost: setLinkHost,
    linkKey: normName, linkMap: linkMap,
    esc: esc, kebab: kebab, safeHref: safeHref, safeImg: safeImg,
    inlineFormat: inlineFormat, plainText: plainText,
    renderBody: renderBody, tocHTML: tocHTML, tableHTML: tableHTML,
    autoSummary: autoSummary, formatDate: formatDate,
    renderBoxes: renderBoxes, renderInfobox: renderInfobox,
    renderWikiPage: renderWikiPage, renderPageLinks: renderPageLinks,
    CALLOUT_KINDS: CALLOUT_KINDS
  };

  if (typeof window !== 'undefined') window.WikiRender = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
