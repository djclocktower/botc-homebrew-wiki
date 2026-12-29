/* Shared character renderer.
   Used in the browser by create.html / edit.html (live preview) and by the
   collection JSON box on all-characters.html — and bundled into the Worker
   (worker/worker.js imports this file) to server-side render /c/{slug} pages.
   Because both sides share this code, the editor preview and the published
   page are guaranteed to match. No DOM access outside the guarded blocks. */
(function () {
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function tok(s) {
    // Bounded like the engine's own [[…]], so a long run of '[[' that never
    // closes is one pass rather than a rescan of the line from every one.
    return esc(s).replace(/\[\[([^\]\n]{1,160})\]\]/g, '<span class="tok">$1</span>');
  }
  /* `\s+$` rescans a run of spaces from every space in it when anything
     follows the run — quadratic on a long one — so the trailing trim is done
     by hand. */
  function trimEnd(s) {
    s = String(s == null ? '' : s);
    var e = s.length;
    while (e > 0 && /\s/.test(s.charAt(e - 1))) e--;
    return s.slice(0, e);
  }
  // encodeURIComponent throws on half a surrogate pair, and one such name
  // must not take a whole page down.
  function encURI(s) {
    s = String(s);
    try { return encodeURIComponent(s); } catch (e) {
      return encodeURIComponent(s.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g,
        function (m) { return m.length > 1 ? m : '\ufffd'; }));
    }
  }
  function jinxList(c) {
    return c && Array.isArray(c.jinxes) ? c.jinxes.filter(function (j) { return j && typeof j === 'object'; }) : [];
  }
  /* A row is JSON somebody posted, so a text field can hold a number and a
     list field a bare string. The renderer below reads each field as the type
     it is meant to be: an odd row gets a copy put right here, and every
     ordinary one is returned as it came. */
  var ROW_TEXT = ['name', 'ability', 'lede', 'quote', 'flavor', 'tags', 'creator', 'appearsIn',
    'translatedBy', 'iconBy', 'team', 'slug'];
  var ROW_LISTS = ['summaryBullets', 'howToRun', 'examples', 'tips', 'bluffing', 'fighting'];
  function asText(v) {
    if (v == null || typeof v === 'string') return v;
    if (Array.isArray(v)) return v.filter(function (x) { return typeof x === 'string'; }).join(', ');
    return typeof v === 'object' ? '' : String(v);
  }
  function tidyRow(d) {
    var out = d;
    function set(k, v) { if (out === d) out = Object.assign({}, d); out[k] = v; }
    ROW_TEXT.forEach(function (k) { var v = asText(d[k]); if (v !== d[k]) set(k, v); });
    ROW_LISTS.forEach(function (k) {
      var v = d[k];
      if (!v || (Array.isArray(v) && v.every(function (x) { return x == null || typeof x === 'string'; }))) return;
      set(k, (Array.isArray(v) ? v : [v]).map(asText));
    });
    ['jinxes', 'customBoxes', 'related'].forEach(function (k) {
      if (d[k] && !Array.isArray(d[k])) set(k, []);
    });
    return out;
  }

  var TEAM_LABEL = {
    townsfolk: 'Townsfolk', outsider: 'Outsider', minion: 'Minion',
    demon: 'Demon', traveller: 'Traveller', fabled: 'Fabled', loric: 'Loric',
    other: 'Other'
  };
  /* "Other" is the wiki's own eighth type, for characters of a homebrew type
     the official game does not have. It is drawn in the wiki's purple, takes
     a page-only display name (`typeName`, "Lycan"), and leaves the wiki as
     Loric, because the official app's script JSON knows only its seven. */
  var OTHER_EXPORT_TEAM = 'loric';
  function typeNameOf(d) {
    return (d && d.team === 'other' && String(d.typeName || '').trim()) || '';
  }
  var OTHER_NOTE = 'Not an official character type. Exported as Loric in script JSON.';
  /* The owner may pick which official team an Other character leaves as
     (`exportTeam`, Advanced Options); Loric when they picked none. */
  var EXPORT_TEAMS = ['townsfolk', 'outsider', 'minion', 'demon', 'traveller', 'fabled', 'loric'];
  function exportTeamOf(d) {
    return d && EXPORT_TEAMS.indexOf(d.exportTeam) >= 0 ? d.exportTeam : OTHER_EXPORT_TEAM;
  }
  /* The same seven teams as one solid colour each, mirroring the :root vars
     in styles.css that the {{townsfolk|…}} family of marks paints with
     (--good, --outsider, --minion, --evil, --fabled, --loric). It exists for
     the surfaces that get ONE colour and no stylesheet — today the
     `theme-color` the Worker sends on a /c/ page, which is what tints the bar
     down the side of a Discord link preview.
     Traveller is the wiki's one gradient, so it takes the same solid blue
     .wiki-traveller falls back to where `background-clip: text` is missing —
     the answer this file already gives when the split cannot be drawn. */
  var TEAM_COLOR = {
    townsfolk: '#2C7BD0', outsider: '#1a6a80', minion: '#b5441a',
    demon: '#9A0D12', traveller: '#2C7BD0', fabled: '#8f6d1a', loric: '#2f6b3f',
    other: '#4a2548'
  };

  /* ── a character's icons ────────────────────────────────────────────
     The official script schema (ThePandemoniumInstitute/botc-release) gives
     `image` one to three entries and says what each position means:

       non-traveller   [regular, flipped]
       traveller       [unaligned, good, evil]

     so the wiki's three art slots ARE those positions. Slot one is the icon
     every surface already draws; slots two and three are a traveller's good
     and evil tokens, and the third is offered in the editors for travellers
     alone because nobody else has a third entry to fill.

       slot 1   art     / image      index 0
       slot 2   artAlt  / imageAlt   index 1
       slot 3   artAlt2 / imageAlt2  index 2

     Each slot has a relative path (an R2/repo file under /assets/) and an
     absolute URL, and either one can be the only one present: bulk imports
     write absolute URLs for art hosted elsewhere, and older rows carry the
     whole thing as an `image` array with no art* fields at all.

     artVersions() is the single answer to "what icons does this character
     have", asked by the emblem on the /c/ page, by buildSchema() and by the
     Token Tool. They used to each resolve it their own way, and disagreed in
     both directions: a row with artAlt and no imageAlt swapped on the page
     but exported one icon, and a row carrying image:[a,b] and no art* fields
     exported both while the page showed no second version at all. */
  var ART_ABS = 'https://botchomebrew.wiki/assets/';
  var ART_SLOTS = [
    { key: 'main', rel: 'art',     abs: 'image' },
    { key: 'alt',  rel: 'artAlt',  abs: 'imageAlt' },
    { key: 'alt2', rel: 'artAlt2', abs: 'imageAlt2' }
  ];
  var ART_LABELS_TRAVELLER = ['Unaligned', 'Good', 'Evil'];
  var ART_LABELS_OTHER = ['Main', 'Alternate', 'Alternate 2'];
  /* Both spellings. /api/character validates no team, the importers normalise
     'traveler' but nothing else does, and two other files already defend
     against it (jinx-graph.js, dashboard.html). */
  function isTraveller(team) { return /^travell?er$/i.test(String(team == null ? '' : team)); }

  /* The owner's wiki-only display size for the /c/ emblem, as a whole
     percentage. 100 is "the true size" and is never stored; anything
     outside the range, or not a number, is the default too. Shared with the
     Worker's sanitizer through Render.ART_SCALE_MIN/MAX so the editor's
     slider, the save and the page cannot disagree about the range. */
  var ART_SCALE_MIN = 50, ART_SCALE_MAX = 200;
  function artScaleValue(v) {
    var n = Math.round(Number(v));
    if (!isFinite(n) || n < ART_SCALE_MIN || n > ART_SCALE_MAX || n === 100) return 0;
    return n;
  }
  /* Help for /grimoire, written by the character's owner: when it acts, the
     Storyteller picks `n` players (1 to 3) who each get the reminder, up to
     three such steps. A list; one bare step is read as a list of one. Only
     an offer in the Grimoire; nothing else reads it. null for anything else. */
  function grimPickValue(v) {
    if (!v || typeof v !== 'object') return null;
    var out = (Array.isArray(v) ? v : [v]).slice(0, 6).map(function (p) {
      if (!p || typeof p !== 'object') return null;
      var n = Math.round(Number(p.n)), r = String(p.reminder || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!(n >= 1 && n <= 3) || !r) return null;
      var o = { n: n, reminder: r };
      if (p.until === 'dusk' || p.until === 'dawn') o.until = p.until;      // when the reminder's time is up
      var say = String(p.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (say) o.prompt = say;                                               // a line for the Storyteller
      return o;
    }).filter(Boolean).slice(0, 3);
    return out.length ? out : null;
  }
  function artScaleCSS(v) {
    var n = artScaleValue(v);
    return n ? ' style="--art-scale:' + (n / 100) + '"' : '';
  }

  /* The DISPLAY copy of a piece of art: media/full/{art path}.webp, the
     picture at its own size as WebP, made in the browser beside the original
     (assets/art-thumb.js) and served by the Worker with the original standing
     in until it exists (serveMedia). Only art under art/ has one — not a GIF,
     not the printable token. '' when there is none to ask for. The Worker
     (mediaParts) and render-page.js (displaySrc) hold the same rule. */
  function artDisplayPath(rel) {
    rel = String(rel || '');
    return /^art\/[^/?#]+\.(png|jpe?g|webp)$/i.test(rel) && !/-token\.[a-z]+$/i.test(rel)
      ? 'media/full/' + rel + '.webp' : '';
  }

  function artVersions(d, root) {
    d = d || {};
    var arr = Array.isArray(d.image) ? d.image : [];
    var labels = isTraveller(d.team) ? ART_LABELS_TRAVELLER : ART_LABELS_OTHER;
    var prefix = (root == null ? R() : root);
    // The row's version (`v`, stamped by the Worker from updated_at) makes
    // the <img> URL immutable-cacheable — see the /assets/ route. Only `src`
    // takes it: `url` is what leaves in the official-schema JSON and must
    // stay the plain address.
    var ver = d.v ? '?v=' + encURI(String(d.v)) : '';
    var out = [];
    for (var i = 0; i < ART_SLOTS.length; i++) {
      var slot = ART_SLOTS[i];
      var rel = typeof d[slot.rel] === 'string' ? d[slot.rel] : '';
      var abs = typeof d[slot.abs] === 'string' ? d[slot.abs] : '';
      // `image` is a plain string on slot one and the official array beyond it.
      if (!abs && typeof arr[i] === 'string') abs = arr[i];
      if (!rel && !abs) continue;
      out.push({
        key: slot.key,
        label: labels[i],
        rel: rel,
        // what an <img> on the page loads: the relative file where there is
        // one, so a page renders against its own root and R2 serves it.
        src: rel ? (prefix + 'assets/' + rel + ver) : abs,
        // what the /c/ emblem draws: the display copy where the art has one
        // (the same picture as WebP), else `src`. Never exported.
        display: artDisplayPath(rel) ? (prefix + 'assets/' + artDisplayPath(rel) + ver)
          : (rel ? (prefix + 'assets/' + rel + ver) : abs),
        // what leaves the wiki — the JSON the official app reads, and the
        // Token Tool fetching art across origins. Always absolute.
        url: abs || (rel ? ART_ABS + rel : '')
      });
    }
    /* The printable token — the Token Tool's finished token, saved to
       art/{identity}-token.png by the tool's "Save to page" (or uploaded in
       the editors' Printable token slot). An OPT-IN fourth version: only a
       page whose owner ticked `tokenArt` AND that actually has a saved image
       grows the pip, so nothing changes on the 1,600 pages that never asked.
       buildSchema() indexes versions by key (main/alt/alt2) and so never
       exports it — the official schema's `image` positions mean alignment,
       and a token is not an icon. */
    if (d.tokenArt) {
      var trel = typeof d.token === 'string' ? d.token : '';
      var tabs = typeof d.tokenImage === 'string' ? d.tokenImage : '';
      if (trel || tabs) {
        out.push({
          key: 'token',
          label: 'Printable token',
          rel: trel,
          src: trel ? (prefix + 'assets/' + trel + ver) : tabs,
          display: trel ? (prefix + 'assets/' + trel + ver) : tabs,
          url: tabs || (trel ? ART_ABS + trel : '')
        });
      }
    }
    return out;
  }
  function artVersion(d, key) {
    var v = artVersions(d, '');
    for (var i = 0; i < v.length; i++) if (v[i].key === key) return v[i];
    return null;
  }
  var Reader = typeof module !== 'undefined' && module.exports ? require('./reader.js') : window.Reader;
  var mountEmblemGallery = Reader.mountEmblemGallery;
  var hydrateEmblems = Reader.hydrateEmblems;
  var fitCharTitle = Reader.fitCharTitle;

  /* How far up the site root is from the page being rendered — '' at the top,
     '../' one level down, '../../' for a nested character address. Every link
     this file builds is relative, so an inline [[Character Name]] needs the
     same prefix the rest of the page uses.

     In the browser that is window.LINK_ROOT, but the Worker has no window:
     server-side the prefix arrives as renderCharacter's third argument, and
     without carrying it here every [[Name]] on a /c/ page rendered as a bare
     `c/{address}` — which the browser then resolved against the page's own
     directory, so a link from /c/set/archivist to the Penitent came out as
     /c/set/c/set/penitent. Set for the duration of one render and restored
     after, so nothing leaks between pages in a reused isolate. */
  var curRoot = null;
  /* The character whose page is being rendered, for the one job that needs to
     know: telling two homebrew pages of the same name apart in a jinx (see
     jinxLookupKeys). Set and restored by renderCharacter with curRoot. */
  var curHost = null;
  function R() {
    if (curRoot != null) return curRoot;
    return (typeof window !== 'undefined' && window.LINK_ROOT) || '';
  }
  /* Curata mark markup, from classify.js — injected by the Worker
     (setCurataMark) or read off the global in the browser, so render.js never
     has to import classify.js itself. Partial is deliberately NOT shown on
     the page: an unfinished page is its owner's business, and the Worker
     tells them in a banner instead (renderCharacterPage in worker.js). */
  var curataMarkFn = null;
  function setCurataMark(fn) { curataMarkFn = fn; }

  /* The wiki markup engine (assets/render-wiki.js). The Worker hands it over
     with init(); in the browser it is picked up off the global if the page
     loaded it. Resolved per call, so load order does not matter. Without it
     the text still renders — escaped and unformatted, never raw.

     Two doors into it, because a character page has two kinds of text:

     inlineText()  the whole inline mark set, for the short credit-ish lines
                   somebody writes ABOUT the character rather than as part of
                   it: the pronunciation line, a jinx rule, and the info
                   box's `translatedBy` / `iconBy` rows.

     inlineLinks() the small set — links, [[Character Name]], the colour
                   marks ({{red|…}} / {{blue|…}} and the per-team family,
                   {{townsfolk|…}} through {{loric|…}}), {{i|…}} italics and
                   **bold** — for the almanac prose itself: the lede, the
                   summary, How to Run, the examples, the tips and the
                   sidebar boxes (the ability takes nothing at all). A writer
                   who types a link there gets a link; what they do NOT get
                   is *asterisk italics*, because the official "Each night*"
                   convention puts a lone asterisk through half the text on
                   this wiki and two of them in one paragraph would italicise
                   everything in between — italics are typed {{i|…}} instead,
                   and **bold** is safe because it takes a doubled pair.
                   Without the engine it falls back to tok(), which is what
                   these fields rendered with before. */
  var wiki = null;
  function init(w) { wiki = w || null; }
  function engine() {
    return wiki || (typeof window !== 'undefined' ? window.WikiRender : null);
  }
  function inlineText(str) {
    var W = engine();
    return (W && W.inlineFormat) ? W.inlineFormat(str, { linkRoot: R() }) : esc(str);
  }
  function inlineLinks(str) {
    var W = engine();
    return (W && W.inlineFormat)
      ? W.inlineFormat(str, { linkRoot: R(), marks: 'links' })
      : tok(str);
  }
  /* One paragraph of almanac prose, or a table when it is nothing but table
     rows (WikiRender.tableHTML, cells in the same links-only mode). */
  function paraHTML(p, br) {
    var W = engine();
    var t = W && W.tableHTML ? W.tableHTML(p, { linkRoot: R(), marks: 'links' }) : '';
    if (t) return t;
    var h = inlineLinks(p);
    return '<p>' + (br ? h.replace(/\n/g, '<br>') : h) + '</p>';
  }
  /* The marks taken back out, for the two places this text leaves the page as
     plain prose: the official-schema JSON box (the app renders no markup) and
     the meta description the Worker puts in the page head. */
  function plainText(str) {
    var W = engine();
    return (W && W.plainText) ? W.plainText(str) : String(str == null ? '' : str);
  }
  function curataMark(d, opts) {
    if (!d || !(d.curata || d.classification === 'curata')) return '';
    var fn = curataMarkFn ||
      (typeof window !== 'undefined' ? window.classBadgeHTML : null);
    return fn ? fn('curata', { from: d.curataFrom, sep: !!(opts && opts.sep) }) : '';
  }
  /* "Appears in": the creator's own free-text line if there is one, else the
     collections that list this character by hand (worked out on read as
     `appearsInFrom`; see applyCollectionAppearsIn in worker.js). The typed
     line is resolved by the Worker (with a charpage.js fallback); the derived
     one already knows its collection's id, so it arrives as a link. */
  function appearsInRow(d, root, setHref) {
    var own = (d.appearsIn || '').trim();
    if (own) {
      return '<dt>Appears in:</dt><dd class="info-appears-in" data-appears-in="' +
        esc(own) + '">' +
        (typeof setHref === 'string' && /^(?:collection|s)\/[^/?#]+$/.test(setHref)
          ? '<a class="appears-in-link" href="' + esc(root + setHref) + '">' + esc(own) + '</a>'
          : esc(own)) + '</dd>';
    }
    var from = Array.isArray(d.appearsInFrom) ? d.appearsInFrom : [];
    var links = from.map(function (c) {
      if (!c || !c.name) return '';
      if (!c.id) return esc(c.name);
      return '<a class="appears-in-link" href="' + root + 'collection/' +
        encURI(c.id) + '">' + esc(c.name) + '</a>';
    }).filter(Boolean).join('<span class="tag-sep">, </span>');
    if (!links) return '';
    return '<dt>Appears in:</dt><dd class="info-appears-in">' + links + '</dd>';
  }
  /* ── the page's edit status ──
     Who may edit this page, said at the top of its EDITING page and nowhere
     else. It used to be a row in the reader's info box, which is the wrong
     audience twice over: a reader is not deciding anything, and the person who
     IS — the owner opening the page up, the guest wondering whether they are
     welcome — is already looking at the editor when the question comes up.
     One table, used by the three editors of an existing page (edit.html,
     publish-script.html, publish-collection.html) through editStatusHTML(),
     so a character, a script and a collection cannot word it differently.
     create.html is not one of them: a page being made is nobody else's yet.
     The wording addresses the OWNER, who is the only one shown this bar — a
     guest editing an opened page gets the editor's own banner instead.
     '' is a page nobody has opened, which the owner still wants to see stated:
     the bar is the page's status, not only a notice when it is unusual. */
  var EDIT_STATUS = {
    '':        ['yours alone', 'only you can edit this page.'],
    closed:    ['yours alone', 'only you can edit this page.'],
    /* A script or collection whose owner has chosen nothing. The page itself
       is closed like '' above, but the difference matters and is said: a
       CHOSEN mode on a set governs the owner's characters and wiki pages on
       it, and "not set" leaves each of them on its own setting. */
    unset:     ['not set', 'only you can edit this page; each character and wiki page on it keeps its own setting.'],
    /* A character whose owner chose nothing keeps its tags open until the
       owner tags it (the Worker's defaultTagsOpen). The editor asks for this
       key when that default is what the next save will leave in force, and
       for '' once the owner's own tags have switched it off. */
    'default': ['tags open for now', 'anyone with an account can add tags until you tag the page yourself.'],
    all:       ['open to all', 'anyone with an account can edit this page.'],
    'all-but-ability': ['open except the ability', 'anyone with an account can edit this page except the ability.'],
    tags:      ['tags open to all', 'anyone with an account can change the tags.'],
    suggest:   ['suggestions welcome', 'anyone with an account can propose an edit for you to approve.'],
    /* Approved editing names accounts rather than opening the page. It is not
       an invitation the way the other three are, and WHO the editors are is
       the creator's own list — the Worker keeps it out of the public feeds for
       that reason, so nothing but the owner's own form ever names them. */
    approved:  ['shared', 'only the accounts you have named can edit this page.']
  };
  /* mode: the stored `publicEdit` ('' or 'closed' for a closed page,
     'default' for a character still on the tags-open default, 'unset' for a
     script or collection whose owner has chosen nothing).
     opts.what: what the sentence is about — 'this page' unless the setting
     reaches further, as a set's does ('this collection and your characters
     and wiki pages on it').
     opts.note: HTML the caller has already escaped, appended after the
     sentence — the character editor uses it to say a set governs the page.
     opts.links: [{href, label}] appended after that — the history page, a
     suggestions queue, whatever the editor has to offer. */
  function editStatusHTML(mode, opts) {
    opts = opts || {};
    var key = Object.prototype.hasOwnProperty.call(EDIT_STATUS, mode) ? mode : '';
    var t = EDIT_STATUS[key];
    var sentence = t[1].replace('this page', opts.what || 'this page');
    var closed = !key || key === 'closed' || key === 'unset';
    var links = (opts.links || []).filter(Boolean).map(function (l) {
      return '<a class="hist-page-link" href="' + esc(l.href) + '">' + esc(l.label) + '</a>';
    }).join(' ');
    return '<p class="edit-status-bar' + (closed ? ' is-closed' : '') + '">' +
      '<span class="es-label">Who can edit:</span> ' +
      '<span class="oe-chip">' + esc(t[0]) + '</span> ' +
      esc(sentence) + (opts.note ? ' ' + opts.note : '') + (links ? ' ' + links : '') + '</p>';
  }

  /* ── why an admin took this page down ──
     `data._draftNote` — {at, by, reason} — written by
     POST /api/admin/draft-page and cleared the moment the page goes live
     again. Unpublishing somebody else's page is a moderation act with a
     reason behind it, and until this existed the reason lived only in the
     admin's head: a creator saw a published page become a draft and had to
     guess, or ask.

     The owner is told by DM at the time, but a DM scrolls away and the page
     may sit in drafts for a month — so the note is on the page too, and the
     editor is where it has to be read, because the editor is where it gets
     acted on. One function for all three editors (edit.html,
     publish-script.html, publish-collection.html), the same reasoning as
     editStatusHTML above: a character, a script and a collection must not
     word a moderation notice differently.

     Returns '' for a page with no note, which is almost every page — the
     caller can insert the result unconditionally. */
  function draftedNoticeHTML(note) {
    if (!note || !note.reason) return '';
    var when = '';
    try {
      var d = new Date(note.at);
      if (!isNaN(d)) {
        when = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
      }
    } catch (e) { /* an undated note still says what is wrong */ }
    return '<div class="drafted-bar">' +
      '<strong>An admin moved this page to drafts.</strong>' +
      (note.by ? ' <span class="db-who">' + esc(note.by) + (when ? ', ' + esc(when) : '') + '</span>' : '') +
      '<span class="db-reason">' + esc(note.reason) + '</span>' +
      '<span class="db-fix">Fix that and publish it again. Nothing was deleted.</span>' +
    '</div>';
  }

  // A plain URL: every caller escapes it into its attribute, and escaping it
  // here too turned "Tea & Crumpets" into a link to "Tea_&amp;amp;_…".
  function jinxURL(name) {
    return 'https://wiki.bloodontheclocktower.com/' +
      String(name).trim().replace(/\s+/g, '_');
  }
  // Map known slugified IDs back to proper display names for jinx links
  var JINX_ID_NAMES = {
    'alhadikhia':'Al-Hadikhia','eviltwin':'Evil Twin','lilmonsta':"Lil' Monsta",
    'organgrinder':'Organ Grinder','pithag':'Pit-Hag','plaguedoctor':'Plague Doctor',
    'poppygrower':'Poppy Grower','scarletwoman':'Scarlet Woman',
    'snakecharmer':'Snake Charmer','villageidiot':'Village Idiot',
    'banxian_festival_of_lanterns':'Ban Xian','pedant_festival_of_lanterns':'Pedant'
  };
  /* An id with no name behind it: `cadenza_the_academy` used to render as
     "Cadenza_the_academy" because the fallback only capitalised the first
     letter. Bulk imports build these as {character}_{collection}, so keep the
     leading segment and capitalise it. Official ids carry no separator
     (`plaguedoctor`), so they are unaffected. */
  function prettifyJinxId(id) {
    var parts = String(id || '').split(/[_-]+/).filter(Boolean);
    if (!parts.length) return '';
    // `mystic_the_academy`, `zuggtmoy_travelbythestarlight` \u2014 the leading
    // segment is the character, the rest is where it came from.
    var name = parts[0];
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  function jinxDisplayName(j) {
    if (j.name && String(j.name).trim()) return String(j.name).trim();
    var id = String(j.id || '');
    if (JINX_ID_NAMES[id]) return JINX_ID_NAMES[id];
    return prettifyJinxId(id) || id;
  }

  function slugId(name) {
    return String(name || '').toLowerCase().normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '').slice(0, 50);
  }

  // Official character icon URLs (from assets/roles.json \u2014 the same source the
  // Token Tool uses for official art), keyed by slugId(id/name). When set, an
  // official character named in a jinx uses its official icon instead of the
  // committed assets/icons/*.png copy. Set by the Worker (SSR) and by the
  // create/edit editors; if unset, jinx icons fall back to the local copies.
  var OFFICIAL_ICON_URLS = null;
  function setOfficialIconUrls(map) { OFFICIAL_ICON_URLS = map || null; }
  function officialIconUrl(id) {
    if (!OFFICIAL_ICON_URLS || !id) return '';
    var u = OFFICIAL_ICON_URLS[slugId(id)];
    return (typeof u === 'string' && /^https?:\/\//.test(u)) ? u : '';
  }
  /* What a page DRAWS for an official character: the 192px self-hosted copy
     (assets/icons-sm/{id}.webp, migration/make-small-icons.js) instead of the
     CDN's 400px file on another origin. Display only: exports and the Token
     Tool keep officialIconUrl(). The map is keyed by slugId of the id and of
     the name, which are the same string for every official character, so a
     key it knows names a file that exists; iconFallbackAttrs() falls back to
     the CDN copy if one ever does not. '' when the map does not know it. */
  function officialIconSmall(id, root) {
    var k = slugId(id);
    return officialIconUrl(k) ? (root || '') + 'assets/icons-sm/' + k + '.webp' : '';
  }
  /* The onerror for an <img> drawing officialIconSmall(): try the CDN copy
     (data-fb) once, then run `then` (what the onerror used to do). */
  function iconFallbackAttrs(fb, then) {
    return (fb ? ' data-fb="' + esc(fb) + '"' : '') +
      ' onerror="if(this.dataset.fb){this.src=this.dataset.fb;this.removeAttribute(\'data-fb\')}' +
      (then ? 'else{' + then + '}' : '') + '"';
  }

  /* Official display names, keyed the same way. Jinx names are typed by hand,
     so the wiki carries "leviathan", "pithag" and "plaguedoctor" where it
     means Leviathan, Pit-Hag and Plague Doctor. When the target is an
     official character, its real name wins over whatever was typed, the same
     courtesy the icon already gets. Unset, the typed text stands. */
  var OFFICIAL_NAMES = null;
  /* Forwarded into the text engine as well, so [[Imp]] in any prose this page
     renders resolves to the official wiki. One call feeds both: every caller
     that already had a roster to hand (the Worker's /c/ route, and both
     character editors) is covered without a second line, and the two can
     never end up disagreeing about who is official. A page that loaded no
     text engine just skips it. */
  function setOfficialNames(map) {
    OFFICIAL_NAMES = map || null;
    var W = engine();
    if (W && W.setOfficialNames) W.setOfficialNames(map);
  }
  function officialName(id) {
    if (!OFFICIAL_NAMES || !id) return '';
    var n = OFFICIAL_NAMES[slugId(id)];
    return (typeof n === 'string' && n) ? n : '';
  }
  /* Does this jinx name an OFFICIAL character? The one test behind "official
     beats this wiki" (gotcha 8) for everything that matches a jinx without
     drawing it: the Worker's jinx index (mirroring, /jinxes), a script's
     pairs and the importers' warning. Without it a homebrew page whose
     identity is an official id ("atheist") collected every jinx written with
     the real one. Answers the official id it matched, or ''. `names` is an
     official-name map; the registry by default. */
  function jinxOfficialId(j, names) {
    names = names || OFFICIAL_NAMES;
    if (!names || !j) return '';
    var id = slugId(String(j.id || '').replace(/_festival_of_lanterns$/, ''));
    var nm = slugId(jinxDisplayName(j));
    return (id && names[id]) ? id : (nm && names[nm]) ? nm : '';
  }

  /* This wiki's own characters, keyed by normJinxId() of slug and of name, so a
     jinx naming another homebrew page can find it. Same injection pattern as
     the official icon map: the Worker sets it for SSR, the editors set it from
     characters.json. Unset, jinx rendering is what it was before: official
     characters resolve, homebrew ones fall back to plain text. */
  var WIKI_CHARS = null;
  function setWikiChars(map) { WIKI_CHARS = map || null; }
  function wikiChar(key) {
    if (!WIKI_CHARS || !key) return null;
    var c = WIKI_CHARS[key];
    return (c && c.slug) ? c : null;
  }
  /* A wiki character's icon. Mirrors artSrc() in render-page.js: `art` is a
     path under /assets (R2-backed), `image` is an absolute URL from a bulk
     import, and a page may carry either or both. */
  function wikiCharIcon(c, root) {
    if (!c) return '';
    // These icons are drawn small (a jinx row, a related card), so they take
    // the 192px thumbnail like every card does — thumb/{file}.webp beside
    // art/{file}, the Worker serving the original where none exists yet —
    // versioned by the row's `v` so the URL is immutable-cacheable.
    var ver = c.v ? '?v=' + encURI(String(c.v)) : '';
    if (c.art && /^art\/[^/]+$/.test(c.art)) return root + 'assets/thumb/' + c.art.slice(4) + '.webp' + ver;
    if (c.art) return root + 'assets/' + c.art + ver;
    if (typeof c.image === 'string' && c.image) return c.image;
    if (Array.isArray(c.image) && c.image[0]) return c.image[0];
    return '';
  }

  /* ── Where does a jinx entry point? ──────────────────────────────────
     One answer for every consumer: the /c/ page box, the script and
     collection jinx lists, and the /jinxes index. Returns
     {name, href, iconSrc, external, slug, team}.

     Order matters, and official comes before this wiki deliberately: 291 of
     the 319 jinxes live on the site name an official character, and a
     homebrew page that happens to share a name (there is more than one
     "Sculptor") must not steal their link. An entry written by the jinx
     picker carries an explicit `slug`, which skips the guessing entirely. */
  // A wiki character's link. `slug` is the identity; `page` is the address
  // the Worker resolved (c/{set}/{character}). Falling back to the identity
  // still reaches the page — /c/{identity} 301s to the address — but the
  // address avoids the extra hop.
  function charHref(c, root) {
    var p = (c && c.page) ? String(c.page) : ('c/' + ((c && c.slug) || ''));
    return (root || '') + p.replace(/^\//, '').replace(/\.html$/, '');
  }

  function resolveJinxTarget(j, root, host) {
    root = root || '';
    // The page this jinx is being rendered for. Passed in by a caller that
    // has it; on a /c/ page it is the character being rendered, which
    // renderCharacter() sets for the duration of the render so the jinx box
    // needs no argument. Only ever used to break a name tie (jinxLookupKeys).
    if (host === undefined) host = curHost;
    var nm = jinxDisplayName(j);
    var rawId = String(j.id || slugId(j.name || ''));
    var iconId = rawId.replace(/_festival_of_lanterns$/, '').replace(/-/g, '');

    // 1. An explicit slug from the picker: unambiguous, no name matching.
    if (j.slug) {
      var pick = wikiChar(normJinxId(j.slug));
      if (pick) {
        return { name: pick.name || nm, href: charHref(pick, root),
                 iconSrc: wikiCharIcon(pick, root), external: false,
                 slug: pick.slug, team: pick.team || '' };
      }
    }

    // 2. An official character keeps the official icon and the official wiki,
    //    and takes its proper name back from roles.json.
    var offKey = officialIconUrl(iconId) ? iconId : (officialIconUrl(nm) ? nm : '');
    if (offKey) {
      var offNm = officialName(iconId) || officialName(nm) || nm;
      // Drawn small: the self-hosted copy, with the CDN one as its fallback.
      return { name: offNm, href: jinxURL(offNm), iconSrc: officialIconSmall(offKey, root),
               iconFallback: officialIconUrl(offKey),
               external: true, slug: '', team: '' };
    }

    // 3. One of ours: the id as written, then the name qualified by the host
    //    page's own sets, then the bare name (see jinxLookupKeys).
    var hit = null, keys = jinxLookupKeys(j, host);
    for (var ki = 0; ki < keys.length && !hit; ki++) hit = wikiChar(keys[ki]);
    if (hit) {
      return { name: hit.name || nm, href: charHref(hit, root),
               iconSrc: wikiCharIcon(hit, root), external: false,
               slug: hit.slug, team: hit.team || '' };
    }

    // 4. Unknown: an official character whose icon map has not loaded, or a
    //    draft, or a typo. The committed icon copy still resolves most of
    //    these, and onerror hides it when it does not.
    return { name: nm, href: jinxURL(nm),
             iconSrc: iconId ? (root + 'assets/icons/' + iconId + '.png') : '',
             external: true, slug: '', team: '' };
  }

  /* ── Related pages (the ribbon cards in the almanac) ─────────────────
     `data.related` is the owner's hand-picked list of pages this character
     is about: another character its ability names, the wiki page for a
     condition it inflicts, the Bloodstar original. One entry is
     {type, slug|id|url, name, note, team, image} — see sanitizeRelated()
     in worker.js for the caps. The block renders after the Summary bullets
     and before How to Run, and only when entries exist: an owner enables
     the feature by adding the first entry, so it can never appear empty.

     The ribbon on each card says what kind of thing it links to without a
     word of label text: team colour for a character (blue good, red evil,
     half-and-half traveller, gold Fabled, green Loric), beige for a page on
     this wiki (wiki page, script, collection), white for an external link.
     A character entry resolves through the same registries as the jinx box,
     so its icon, address and team stay live; the stored name and team are
     only the fallback for a target the registry cannot see (a draft, or a
     registry that never loaded). An official character's team IS stored,
     because the official roster registries carry no team and the roster
     never changes. */
  var REL_RIBBONS = { townsfolk: 'good', outsider: 'good', minion: 'evil',
                      demon: 'evil', traveller: 'traveller', traveler: 'traveller',
                      fabled: 'fabled', loric: 'loric', other: 'other' };
  function resolveRelatedTarget(r, root) {
    root = root || '';
    var nm = String(r.name || '').trim();
    var type = String(r.type || '');
    if (type === 'char') {
      var hit = wikiChar(normJinxId(r.slug || ''));
      if (hit) {
        return { name: hit.name || nm, href: charHref(hit, root),
                 iconSrc: wikiCharIcon(hit, root), external: false,
                 ribbon: REL_RIBBONS[hit.team] || 'page' };
      }
      // A draft, or a registry that never loaded: the identity still
      // reaches the page (/c/{identity} 301s to the address).
      return { name: nm || r.slug, href: root + 'c/' + (r.slug || ''),
               iconSrc: '', external: false,
               ribbon: REL_RIBBONS[r.team] || 'page' };
    }
    if (type === 'official') {
      var key = r.id || nm;
      var offNm = officialName(slugId(key)) || nm || String(r.id || '');
      return { name: offNm, href: jinxURL(offNm),
               iconSrc: officialIconSmall(key, root), iconFallback: officialIconUrl(slugId(key)),
               external: true, ribbon: REL_RIBBONS[r.team] || 'page' };
    }
    if (type === 'page')       return { name: nm, href: root + 'p/' + (r.slug || ''), iconSrc: '', external: false, ribbon: 'page' };
    if (type === 'script')     return { name: nm, href: root + 's/' + (r.slug || ''), iconSrc: '', external: false, ribbon: 'page' };
    if (type === 'collection') return { name: nm, href: root + 'collection/' + (r.slug || ''), iconSrc: '', external: false, ribbon: 'page' };
    if (type === 'url' && /^https?:\/\//i.test(String(r.url || ''))) {
      return { name: nm || r.url, href: String(r.url), iconSrc: '', external: true, ribbon: 'ext' };
    }
    return null;
  }

  function relatedHTML(d, root) {
    var items = Array.isArray(d.related) ? d.related : [];
    var cards = items.map(function (r) {
      if (!r) return '';
      var t = resolveRelatedTarget(r, root);
      if (!t || !t.name) return '';
      var icon = t.iconSrc ?
        '<img loading="lazy" decoding="async" class="rel-ico" src="' + esc(t.iconSrc) + '" alt=""' +
        iconFallbackAttrs(t.iconFallback, 'this.style.display=\'none\';this.closest(\'.rel-card\').classList.add(\'noicon\')') + '>' : '';
      // The embed: an optional preview image on a custom link, https-only
      // (enforced again by sanitizeRelated — this test is the render-side
      // seatbelt for rows written before the field existed).
      var thumb = (r.type === 'url' && /^https:\/\//i.test(String(r.image || ''))) ?
        '<img loading="lazy" decoding="async" class="rel-thumb" src="' + esc(r.image) + '" alt=""' +
        ' onerror="this.style.display=\'none\'">' : '';
      var noteTxt = String(r.note || '').trim();
      return '<div class="rel-card rel-' + t.ribbon + (icon ? '' : ' noicon') + '">' + icon +
        '<div class="rel-bd">' +
        '<a class="rel-name" href="' + esc(t.href) + '"' +
        (t.external ? ' target="_blank" rel="noopener noreferrer"' : '') +
        '>' + esc(t.name) + (t.external ? ' <span class="rel-ext-mark">↗</span>' : '') + '</a>' +
        (noteTxt ? '<span class="rel-note">' + inlineText(noteTxt) + '</span>' : '') +
        thumb + '</div></div>';
    }).join('');
    if (!cards) return '';
    return '<div class="related" id="sec-related">' +
      '<div class="gen-sech-wrap"><h2 class="gen-sech"><a class="sec-anchor" href="#sec-related">Related</a></h2></div>' +
      '<div class="rel-list">' + cards + '</div></div>';
  }

  // Creator-symbol registry ("credit icons"), shared with creators.js. The
  // Worker injects it for SSR (setCreators); in the browser we fall back to
  // the global that assets/creators.js publishes. Either way, a character page
  // shows the creator's symbol next to their name in the info box.
  var CREATORS = null;
  function setCreators(api) { CREATORS = api || null; }
  function creatorsApi() {
    if (CREATORS) return CREATORS;
    if (typeof window !== 'undefined' && window.CreatorSymbols) return window.CreatorSymbols;
    return null;
  }
  function creatorSymbol(name) {
    var c = creatorsApi();
    return (c && c.creatorSymbol) ? c.creatorSymbol(name) : '';
  }
  // A creator's mark as markup ('' when they have none or chose to hide it).
  function creatorMarkHTML(name, opts) {
    var c = creatorsApi();
    return (c && c.markHTMLFor) ? c.markHTMLFor(name, opts) : '';
  }
  function nameWithMarks(name, creator) {
    var c = creatorsApi();
    return (c && c.nameWithMarks) ? c.nameWithMarks(name, creator) : String(name == null ? '' : name);
  }
  function stripCreatorMark(name, creator) {
    var c = creatorsApi();
    return (c && c.stripCreatorMark) ? c.stripCreatorMark(name, creator)
      : String(name == null ? '' : name);
  }
  // Co-credited pages store their creators comma-separated; each one links to
  // its own author page. creators.js owns the rule — this falls back to the
  // same split so a page that hasn't loaded it still renders every name.
  function splitCreators(s) {
    var c = creatorsApi();
    if (c && c.splitCreators) return c.splitCreators(s);
    return String(s == null ? '' : s).split(',')
      .map(function (n) { return n.trim(); }).filter(Boolean);
  }

  /* ── official-schema `special` entries ──
     The script tool's per-character behaviour flags: how a character is shown
     in the app, what the Storyteller's grimoire does with it, whether it may
     be drawn from the bag at all. The Drunk carries
     {type:"ability", name:"bag-disabled"}; the Phantom, being the same kind of
     character, needs the same entry or the app treats it as an ordinary
     townsfolk. `setup` was the only one of these the wiki understood, so
     everything else was dropped on import and missing from the export.

     Kept deliberately permissive on `name`: the official vocabulary grows, and
     an entry the wiki has never heard of still belongs to the character.
     What is enforced is the shape — a known type, a plain string name, and
     numbers/strings in the optional slots — so nothing can smuggle an object
     into somebody's exported JSON. */
  var SPECIAL_TYPES = ['selection', 'ability', 'signal', 'vote', 'reveal', 'player', 'reminder'];
  var SPECIAL_TIMES = ['pregame', 'day', 'night', 'firstNight', 'firstDay', 'otherNight', 'otherDay'];
  function sanitizeSpecial(list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    list.forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      var type = String(s.type || '').trim();
      var name = String(s.name || '').trim().slice(0, 60);
      if (!name || SPECIAL_TYPES.indexOf(type) === -1) return;
      var o = { type: type, name: name };
      // A number, or (the schema allows either) a short text value.
      if (typeof s.value === 'number') { if (isFinite(s.value)) o.value = s.value; }
      else if (typeof s.value === 'string' && s.value.trim()) o.value = s.value.trim().slice(0, 50);
      if (s.time && SPECIAL_TIMES.indexOf(String(s.time)) !== -1) o.time = String(s.time);
      if (s.global) {
        var g = String(s.global).trim().slice(0, 20);
        if (g) o.global = g;
      }
      if (out.length < 12) out.push(o);
    });
    return out;
  }

  /* ── acting more than once a night ───────────────────────────
     `nightMore`: the actions after a character's own firstNight / otherNight,
     as {night: 'first'|'other', at: position, text: reminder}. The one owner
     of the shape: the save, the editors and the night lists all ask it. */
  var NIGHT_MORE_MAX = 6;
  function nightMore(d) {
    var list = d && d.nightMore;
    return (Array.isArray(list) ? list : []).map(function (m) {
      var at = Number(m && m.at);
      return m && at > 0 && isFinite(at)
        ? { night: m.night === 'first' ? 'first' : 'other', at: at, text: String(m.text || '').trim().slice(0, 500) } : null;
    }).filter(Boolean).slice(0, NIGHT_MORE_MAX);
  }

  /* A night position as the official script tool reads it. Its sheet is a
     numbered list: dusk is 1, and dawn comes right after 77 on the first
     night and 97 on the others. Here dusk is 0 and dawn 9999, so a page set
     "after dusk" (0.xxxx) or "before dawn" (9998.xxxx) landed on the wrong
     side of both. Squeezed into the room the official list has, in the same
     order. Those two numbers only grow as characters are added to the game,
     so an old value stays before dawn. */
  var NIGHT_LAST = { firstNight: 77, otherNight: 97 };
  function exportNight(n, key) {
    n = Number(n) || 0;
    var last = NIGHT_LAST[key];
    if (n <= 0 || (n >= 2 && n < last) || n >= 9999) return n;
    var to = n < 1 ? 1 + n / 2
      : n < 2 ? 1.5 + (n - 1) / 2
      : n < 9998 ? last + (n - last) / (9998 - last) / 2
      : last + 0.5 + (n - 9998) / 2;
    return Math.round(to * 1e8) / 1e8;
  }

  /* ── the id a character exports under ────────────────────────
     The official schema's `id` is how every tool tells two characters apart,
     and it allows small letters and digits only, 50 at most. The default is
     the page's identity with the hyphens taken out: `warden`, and
     `wardenodyssey` for the second Warden on the wiki. An identity is unique
     and never changes, so neither does the id, whatever the page is renamed
     to or whoever comes to own it.

     An OFFICIAL character keeps its official id, always. The credits Fabled
     is built whole by buildCreditsFabled() and never comes through here.

     `opts` is a script or collection's own say (sanitizeExportIds in
     worker.js): `mode` below, `prefix`, `suffix`, and `set`, the page the
     export is for. `opts.ids` (rosterIds) settles clashes within one file. */
  var EXPORT_ID_MAX = 50;
  var EXPORT_ID_MODES = [
    { key: 'short',   label: 'Short' },
    { key: 'creator', label: 'Name + creator' },
    { key: 'set',     label: 'Name + set' },
    { key: 'full',    label: 'Name + creator + set' },
    { key: 'name',    label: 'Name only, or the id it was imported with' }
  ];
  function idSegment(s) {
    return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');
  }
  // Text with no Latin letters still needs an id, and the same one every time.
  function textId(s) {
    s = String(s || '');
    if (!s) return '';
    for (var h = 5381, i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return 'u' + h.toString(36);
  }
  /* The set a character is filed under. */
  function characterSet(c) {
    if (!c) return '';
    var seg = String(c.page || '').replace(/^\//, '').split('/');
    if (seg.length >= 3 && seg[0] === 'c' && seg[1]) return seg[1];
    var ap = c.appearsIn;
    if (Array.isArray(ap)) ap = ap[0];
    if (ap) return String(ap);
    var af = c.appearsInFrom;
    if (Array.isArray(af) && af.length && af[0]) return String(af[0].name || af[0].id || '');
    return '';
  }
  // The first name on the credit, never the account: a page can change hands.
  function exportCreator(c) {
    var names = c ? splitCreators(c.creator) : [];
    return names.length ? stripCreatorMark(names[0], names[0]) : '';
  }
  /* An official character's id, whichever shape the entry carries it in:
     official-roles.js writes both `id` and `jsonId`, and a roster slug is
     `off-{id}`. */
  function officialExportId(c) {
    return idSegment(c.jsonId || c.id || String(c.slug || '').replace(/^off-/, '') || c.name);
  }
  function exportAffix(value) {
    return typeof value === 'string' ? idSegment(value).slice(0, 20) : '';
  }
  function shortId(c) {
    // A character made for one script has no page, and so no identity.
    if (c.own) return idSegment(c.name);
    // A page saved before it had a name carries `untitled-{random}` for good.
    return idSegment(String(c.slug || '').replace(/^untitled-/, idSegment(c.name) || 'untitled'));
  }
  function exportId(c, opts) {
    opts = opts || {};
    if (!c) return '';
    if (c.official) return officialExportId(c);
    // Some exporters build an amended copy of the character.
    if (opts.ids && opts.ids.has(c.slug || c)) return opts.ids.get(c.slug || c);
    var mode = opts.mode || 'short';
    var name = idSegment(c.name) || shortId(c), id = name;
    if (mode === 'name') id = idSegment(c.jsonId) || name;
    else if (mode === 'short') id = shortId(c) || name;
    else {
      var who = mode === 'set' ? '' : idSegment(exportCreator(c));
      var set = mode === 'creator' ? '' : idSegment(opts.set === undefined ? characterSet(c) : opts.set);
      id = name + who + (set === who ? '' : set);
    }
    id = id || textId(c.name || c.slug) || 'character';
    var pre = exportAffix(opts.prefix), suf = exportAffix(opts.suffix);
    return pre + id.slice(0, EXPORT_ID_MAX - pre.length - suf.length) + suf;
  }
  /* One file's ids, all different. Official ones and ids only one character
     asked for are settled first; the rest go by identity, so moving a
     character on the script changes nobody's id. */
  function rosterIds(entries, opts) {
    var ids = new Map(), used = new Set([CREDITS_FABLED_ID]);
    var groups = new Map(), clashing = [];
    (entries || []).forEach(function (c) {
      var base = exportId(c, opts);
      if (c.official) { ids.set(c.slug || c, base); used.add(base); return; }
      if (!groups.has(base)) groups.set(base, []);
      groups.get(base).push({ c: c, base: base });
    });
    groups.forEach(function (rows, base) {
      if (rows.length === 1 && !used.has(base)) { ids.set(rows[0].c.slug || rows[0].c, base); used.add(base); }
      else clashing = clashing.concat(rows);
    });
    clashing.sort(function (a, b) {
      var x = String(a.c.slug || a.c.jsonId || ''), y = String(b.c.slug || b.c.jsonId || '');
      return x < y ? -1 : x > y ? 1 : 0;
    }).forEach(function (row) {
      var id = exportId(row.c, { prefix: opts && opts.prefix, suffix: opts && opts.suffix });
      for (var n = 2; used.has(id); n++) id = row.base.slice(0, EXPORT_ID_MAX - String(n).length) + n;
      used.add(id);
      ids.set(row.c.slug || row.c, id);
    });
    return ids;
  }

  /* The id a JINX writes for its target: the one that target exports under,
     or the pair no longer meets in the file. `host` is the character whose
     jinx this is (jinxLookupKeys uses its sets to settle a shared name). A
     target the wiki cannot see keeps the id it was written with, in letters
     the schema takes. */
  function schemaJinxId(j, host, opts) {
    if (!j) return '';
    var hit = null;
    if (j.slug) hit = wikiChar(normJinxId(j.slug));
    else {
      var off = jinxOfficialId(j);
      if (off) return idSegment(off);
      var keys = jinxLookupKeys(j, host);
      for (var i = 0; i < keys.length && !hit; i++) hit = wikiChar(keys[i]);
    }
    if (hit) return exportId(hit, opts);
    return (idSegment(j.slug) || idSegment(j.id) || idSegment(j.name) || textId(j.name || j.id)).slice(0, EXPORT_ID_MAX);
  }

  /* ── Build official-schema JSON object from character data ── */
  /* The official schema is read by the app and by every script tool, neither
     of which renders markup — so the two fields that leave here and DO take
     the wiki's marks (the flavour quote, and a jinx's rule text) have them
     taken back out. `ability` is escaped on the page as well, so it goes out
     exactly as it was typed. A page nobody has typed a mark into is
     byte-for-byte what it always was. */
  function buildSchema(d, opts) {
    opts = opts || {};
    var o = {
      id: exportId(d, opts),
      name: d.name || '',
      team: d.team === 'other' ? exportTeamOf(d) : (d.team || 'townsfolk'),
      ability: d.ability || ''
    };
    /* image as an array (required by the official script tool), in the
       positions the schema defines — see artVersions above. For a traveller
       that is [unaligned, good, evil]; for everyone else [regular, flipped].

       The one rearrangement: a traveller carrying evil art but no good art
       would otherwise export [unaligned, evil], and the app reads position
       one as GOOD — so its evil token would render as its good one and it
       would have no evil token at all. Repeat the unaligned icon into the
       good slot instead, which is what every official traveller does anyway
       (all 18 ship a single _g image used for every state).

       A traveller's array is POSITIONAL, so it is never de-duplicated: art
       and good art that happen to be one file still export [A, A, E], where
       dropping the repeat would hand the app [A, E] and the evil token in
       the good slot. Everybody else exports at most [regular, flipped] — a
       third slot left over from when the page was a traveller is hidden in
       the editors, never cleared, and has no position to go to. */
    var vers = artVersions(d, '');
    var byKey = {};
    for (var vi = 0; vi < vers.length; vi++) byKey[vers[vi].key] = vers[vi];
    function url(v) { return (v && v.url) || ''; }
    var imgs = [];
    if (isTraveller(d.team)) {
      var un = url(byKey.main) || url(byKey.alt) || url(byKey.alt2);
      if (un) imgs.push(un);
      if (url(byKey.alt2)) imgs.push(url(byKey.alt) || un, url(byKey.alt2));
      else if (url(byKey.alt)) imgs.push(url(byKey.alt));
    } else {
      [url(byKey.main), url(byKey.alt)].forEach(function (u) {
        if (u && imgs.indexOf(u) === -1) imgs.push(u);
      });
    }
    if (imgs.length) o.image = imgs;
    if (d.edition) o.edition = d.edition;
    // The quote first, as the page reads it: an import stores both, the
    // editor keeps the old `flavor` beside the one being edited, and the
    // export carried that stale line while the page showed the new one.
    var fl = d.quote || d.flavor;
    if (fl) o.flavor = plainText(String(fl).replace(/^["']|["']$/g, ''));
    // The schema has one position and one reminder a night, so a character
    // acting again carries every reminder in the one (500 characters at
    // most) and is listed again in the script's order (nightSequences). Our
    // own tools ask for the actions themselves with opts.nightMore.
    var more = nightMore(d);
    [['firstNight', 'first'], ['otherNight', 'other']].forEach(function (p) {
      var key = p[0], n = Number(d[key]) || 0, text = d[key + 'Reminder'];
      if (!opts || !opts.nightMore) {
        more.filter(function (m) { return m.night === p[1]; }).forEach(function (m) {
          if (!(n > 0)) { n = m.at; text = m.text; return; }
          var both = [text, m.text].filter(Boolean).join(' ');
          if (both.length <= 500) text = both;
        });
      }
      o[key] = d.official ? n : exportNight(n, key);
      if (text) o[key + 'Reminder'] = text;
    });
    if (opts && opts.nightMore && more.length) {
      o.nightMore = more.map(function (m) {
        return { night: m.night, at: exportNight(m.at, m.night + 'Night'), text: m.text };
      });
    }
    if (d.reminders && d.reminders.length) o.reminders = d.reminders;
    if (d.remindersGlobal && d.remindersGlobal.length) o.remindersGlobal = d.remindersGlobal;
    if (d.setup) o.setup = true;
    if (jinxList(d).length) {
      // `opts.jinxId` is passed by a whole-set export, which knows the roster
      // the jinx has to meet its target inside; on its own, a character page
      // resolves the target through the wiki registries instead.
      var jinxIdOf = typeof opts.jinxId === 'function'
        ? opts.jinxId
        : function (j) { return schemaJinxId(j, d, opts); };
      var jx = jinxList(d).map(function (j) {
        return { id: jinxIdOf(j), reason: plainText(j.text || j.reason || '') };
      }).filter(function (j) { return j.id; });
      if (jx.length) o.jinxes = jx;
    }
    var sp = sanitizeSpecial(d.special);
    if (sp.length) o.special = sp;
    return o;
  }
  function schemaJSON(d, opts) {
    var meta = { id: '_meta', name: '' };
    return JSON.stringify([meta, buildSchema(d, opts)], null, 2);
  }

  /* ── the botchomebrew.wiki credits Fabled ──
     Every script exported from the Script Builder (script.html) carries one
     extra Fabled entry: the wiki's pirate skull, crediting the site and the
     people whose characters are on the script. Deliberately BUILDER-ONLY —
     a published script's own JSON box (buildPageExport in render-page.js) is
     the author's script and must stay exactly what they published.

     Two forms, chosen by the reader's "Detailed credits" tick:
       plain     ... contains characters by: Hystrex, Ma'ayan, Tir.
       detailed  ... contains characters by: Hystrex (Cheerleader, Nomad);
                     Ma'ayan (Sculptor).
     Characters with no creator credited are left out of the list (official
     roles export as bare ids and never reach here); a script where nobody is
     credited still gets the Fabled, just without the "by:" half. */
  var CREDITS_FABLED_ID = 'botchomebrewwiki';
  var CREDITS_FABLED_NAME = 'botchomebrew.wiki';
  /* The logo's `icon` size (see "The wiki logo" in CLAUDE.md), not the top
     bar's: that one is cropped to the ink and the script tool draws whatever
     it is handed into the same box as its own icons, so the skull printed
     half again the size of the Bootlegger beside it. This one is the logo
     on a transparent 320px square, the figure at the standard ART_FILL of
     art-normalize.js. The address is fixed and the Worker answers it with
     the logo in use, so a file exported last month follows a new logo. */
  var CREDITS_FABLED_IMAGE = 'https://botchomebrew.wiki/assets/logo/icon.png';
  var CREDITS_FABLED_LEAD = 'This script was made on botchomebrew.wiki';

  /* [{ creator, characters[] }] in order of first appearance on the script.
     A page can credit several people ("Taiyi (太一), Saki") — each of them is
     credited separately, and a co-written character is listed under each. */
  function creditsByCreator(chars) {
    var order = [], byName = Object.create(null);
    (chars || []).forEach(function (c) {
      if (!c || c.official) return;
      splitCreators(c.creator).forEach(function (name) {
        var key = name.toLowerCase();
        if (!byName[key]) { byName[key] = { creator: name, characters: [] }; order.push(byName[key]); }
        var nm = stripCreatorMark(c.name, name) || c.name || '';
        if (nm && byName[key].characters.indexOf(nm) === -1) byName[key].characters.push(nm);
      });
    });
    return order;
  }

  function creditsAbility(chars, detailed) {
    var groups = creditsByCreator(chars);
    if (!groups.length) return CREDITS_FABLED_LEAD + '.';
    var list = detailed
      ? groups.map(function (g) {
          return g.creator + (g.characters.length ? ' (' + g.characters.join(', ') + ')' : '');
        }).join('; ')
      : groups.map(function (g) { return g.creator; }).join(', ');
    return CREDITS_FABLED_LEAD + ' and contains characters by: ' + list + '.';
  }

  /* The official-schema object to append to an exported script.
     opts: {detailed} — one line per creator with their characters named. */
  function buildCreditsFabled(chars, opts) {
    return {
      id: CREDITS_FABLED_ID,
      name: CREDITS_FABLED_NAME,
      team: 'fabled',
      image: CREDITS_FABLED_IMAGE,
      ability: creditsAbility(chars, !!(opts && opts.detailed)),
      firstNight: 0,
      otherNight: 0
    };
  }

  /* ── Find jinxes that are active between characters on the same script ──
     Takes an array of character objects; returns [{a, b, text}] where `a`
     carries the jinx and `b` is the matching character also in the list. */
  // Accents fold away exactly as slugId() folds them, so a name and an id
  // written for it ('Médium', 'medium') are one key, not two.
  /* The side a jinx is shown as. One its writer did not choose (an import)
     follows the character carrying it: a Minion or Demon's jinx is evil. */
  function jinxAlign(j, team) {
    var a = j && j.align;
    if (a === 'evil' || a === 'good') return a;
    return team === 'minion' || team === 'demon' ? 'evil' : 'good';
  }

  function normJinxId(id) {
    return String(id || '').replace(/_festival_of_lanterns$/, '')
      .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '');
  }

  /* The SET-QUALIFIED keys a character also answers to, on top of its
     identity and its name.

     A bulk import writes its jinx targets as `{name}_{set}` —
     `changeling_the_bootleggers_anthology`, `cadenza_the_academy`,
     `mystic_the_academy` — and that qualifier is the only thing telling two
     homebrew characters of the same name apart. This wiki has a Changeling in
     The Potato Patch and another in The Bootlegger's Anthology; matching the
     bare name landed whichever was registered first, so the Huli Jing's jinx
     with its OWN set's Changeling pointed at a stranger's page, art and all.

     So a character registers `name + set` for every set it is filed under —
     the set segment of its address (`c/{set}/{character}`), the `appearsIn`
     it was given, and any collection that claims it (`appearsInFrom`) — plus
     the `jsonId` an import stamped on it. All of them fold through
     normJinxId(), so punctuation and apostrophes in a set name do not have to
     match ("The Bootlegger's Anthology" and `the-bootleggers-anthology` are
     one key).

     These are strictly EXTRA keys: the bare name still resolves as it did,
     which is what every jinx typed by hand relies on. */
  function jinxQualKeys(c) {
    if (!c) return [];
    var out = [], seen = Object.create(null);
    function push(k) { if (k && !seen[k]) { seen[k] = 1; out.push(k); } }

    var nm = normJinxId(c.name);
    // `changeling_the_potato_patch_part_2` and friends: the id an import gave
    // the page, which is what its own project's jinxes name it by. Only when
    // it says more than the name and the identity already do — a bulk import
    // that stamped a bare `corsair` adds nothing here, and a bare id is
    // exactly the kind that belongs to an official character.
    var jid = normJinxId(c.jsonId);
    if (jid && jid !== nm && jid !== normJinxId(c.slug)) push(jid);

    if (!nm) return out;
    var sets = charSetKeys(c);
    sets.forEach(function (k) { push(nm + k); });
    // The ids this character EXPORTS under (see exportId), so a script written
    // by this wiki and imported back into it — through mass-upload.html, the
    // Script Builder or /bloodstar — still finds the pages its jinxes name.
    // Same rule as every key here: strictly extra, and only where free.
    var who = normJinxId(exportCreator(c));
    if (who) {
      push(nm + who);
      sets.forEach(function (k) { push(nm + who + k); });
    }
    return out;
  }

  /* Every set a character is filed under, normalized: the set segment of its
     address (`c/{set}/{character}`), the `appearsIn` it was given, and any
     collection claiming it (`appearsInFrom`). Punctuation and apostrophes
     fold away, so "The Bootlegger's Anthology" and `the-bootleggers-anthology`
     are one key. */
  function charSetKeys(c) {
    if (!c) return [];
    var sets = [];
    // The address is `c/{set}/{character}`; a flat one has no set to read.
    var seg = String(c.page || '').replace(/^\//, '').split('/');
    if (seg.length >= 3 && seg[0] === 'c') sets.push(seg[1]);
    var ap = c.appearsIn;
    if (Array.isArray(ap)) sets = sets.concat(ap);
    else if (ap) sets.push(ap);
    if (Array.isArray(c.appearsInFrom)) {
      c.appearsInFrom.forEach(function (a) {
        if (!a) return;
        if (a.name) sets.push(a.name);
        if (a.id) sets.push(a.id);
      });
    }
    var out = [], seen = Object.create(null);
    sets.forEach(function (sname) {
      var k = normJinxId(sname);
      if (k && !seen[k]) { seen[k] = 1; out.push(k); }
    });
    return out;
  }

  /* The keys a jinx entry names its target by, MOST SPECIFIC FIRST, to be
     tried against a map of this wiki's characters (WIKI_CHARS, the Worker's
     jinx index, a script's own roster — they are all keyed the same way).

       1. the id as written, which for an import carries the set
          (`changeling_the_bootleggers_anthology`)
       2. the name qualified by each set the HOST page — the character whose
          jinx this is — is filed under
       3. the bare name

     Step 2 is what settles the rest of the name clashes. An import's
     qualifier is the project's own name and does not always survive as the
     set name here (`mycologist_hblreleased` for a page filed under Homebrews
     by Luis), and plenty of older rows carry nothing but a name. A jinx names
     a character on the same script or in the same collection far more often
     than not, so the host's own sets are the best guess there is — and it is
     only ever a tie-break: a name only one page on the wiki answers to
     resolves at step 3 exactly as it always did. */
  function jinxLookupKeys(j, host) {
    if (!j) return [];
    var out = [], seen = Object.create(null);
    function push(k) { if (k && !seen[k]) { seen[k] = 1; out.push(k); } }
    var nm = jinxDisplayName(j);
    var nameKey = normJinxId(nm);
    // The id goes first only when it says MORE than the name does. A bare
    // `warden` is the name written twice, and putting it first would answer
    // the question before the host's own set was ever asked — which is the
    // whole tie-break, and exactly the case with four Wardens to choose from.
    // With no id there is nothing more to say than the name: slugId(name)
    // differs from the name's own key only by its 50-character cut, which
    // would put it first for no reason.
    var idKey = j.id ? normJinxId(j.id) : nameKey;
    if (idKey !== nameKey) push(idKey);
    if (nameKey) {
      charSetKeys(host).forEach(function (k) { push(nameKey + k); });
      push(nameKey);
    } else {
      push(idKey);
    }
    return out;
  }
  /* This wiki's characters, keyed the way every jinx lookup expects them:
     identities and names first, then the set-qualified keys, each claimed only
     if it is still free. That two-pass order is the rule (see jinxQualKeys),
     and it lived in three hand-rolled copies — the Worker's jinx index, and
     both character editors — before this. `row(c)` lets a caller store
     something smaller than the character it was handed; it is called once per
     character. `byName` keeps EVERY page of a given name, which is what tells
     a tool that a name is ambiguous rather than just resolving it. */
  function jinxCharIndex(chars, row) {
    // Keyed by names people type, and a character can be called Constructor:
    // a plain {} would find Object.prototype's member there and never let it
    // register.
    var byKey = Object.create(null), byName = Object.create(null), items = [];
    (chars || []).forEach(function (c) {
      if (!c || !c.slug) return;
      var v = row ? row(c) : c;
      if (!v) return;
      items.push({ c: c, v: v });
      var sk = normJinxId(c.slug);
      if (sk && !byKey[sk]) byKey[sk] = v;
      var nk = normJinxId(c.name);
      if (nk) (byName[nk] = byName[nk] || []).push(v);
    });
    // Names only after EVERY identity: the picker stores a jinx by identity,
    // and a name key registered first stole it — "Mystic ∇" (townsfolk,
    // mystic-the-academy) took `mystic`, the Outsider's identity, so a jinx
    // picked as the Outsider drew the Townsfolk.
    items.forEach(function (it) {
      var nk = normJinxId(it.c.name);
      if (nk && !byKey[nk]) byKey[nk] = it.v;
    });
    items.forEach(function (it) {
      jinxQualKeys(it.c).forEach(function (k) { if (!byKey[k]) byKey[k] = it.v; });
    });
    return { byKey: byKey, byName: byName };
  }

  /* Where a jinx entry will land — for the tools that WRITE one rather than
     draw it, which is both importers. Drawing a jinx can afford to just pick
     the best candidate; an import is the moment somebody can still fix it, and
     a jinx stored by a name three pages share is a coin toss nobody is told
     about. So this answers with its working:

       picked      the page it will resolve to, or null for none here
       candidates  EVERY page of that name, so a caller can say who else it
                   could have been
       guessed     true when the pick was made on the bare name while more
                   than one page answers to it — i.e. it came down to
                   whichever was registered first

     `guessed` is deliberately false when the id or the host's own set settled
     it (see jinxLookupKeys): those are evidence, not a coin toss. */
  function jinxTargetCheck(j, host, index) {
    var out = { name: '', picked: null, candidates: [], guessed: false, official: false };
    if (!j || !index) return out;
    out.name = jinxDisplayName(j);
    // The picker writes the target outright; there is nothing to guess.
    if (j.slug) { out.picked = index.byKey[normJinxId(j.slug)] || null; return out; }
    // An official character beats every page here (resolveJinxTarget step 2),
    // so a jinx with one is settled however many pages share the name. This
    // needs setOfficialNames() to have been called — without it every jinx
    // with an official character looks homebrew, which is a warning on almost
    // every import.
    out.official = !!jinxOfficialId(j);
    if (out.official) return out;
    var keys = jinxLookupKeys(j, host), hit = '';
    for (var i = 0; i < keys.length && !out.picked; i++) {
      if (index.byKey[keys[i]]) { out.picked = index.byKey[keys[i]]; hit = keys[i]; }
    }
    var nameKey = normJinxId(out.name);
    out.candidates = (nameKey && index.byName[nameKey]) || [];
    out.guessed = out.candidates.length > 1 && hit === nameKey;
    return out;
  }

  /* Who a jinx on a script's roster is with: the roster entry it lands on,
     or null when it is with nobody on the script. One rule for the page's
     jinx list (findScriptJinxes) and the export (buildPageExport in
     render-page.js), which has to write the id that entry exports under —
     an import's `esper_the_bootleggers_anthology` names the Esper exporting
     as `esper`, and the app matches the two by id. */
  function scriptJinxResolver(chars) {
    var byId = Object.create(null), bySlug = Object.create(null);
    chars.forEach(function (c) {
      [slugId(c.name), normJinxId(c.jsonId)]
        .forEach(function (id) { if (id) byId[id] = c; });
      var sk = normJinxId(c.slug);
      if (sk) bySlug[sk] = c;
    });
    // An identity always beats somebody else's name or import id.
    for (var sk in bySlug) byId[sk] = bySlug[sk];
    // Set-qualified keys second, and only where nothing claims them, so a
    // `{name}_{set}` jinx id finds the character from THAT set (see
    // jinxQualKeys) without ever displacing a plain name or identity.
    chars.forEach(function (c) {
      jinxQualKeys(c).forEach(function (id) { if (!byId[id]) byId[id] = c; });
    });
    return function (j, c) {
      if (!j) return null;
      // An entry written by the jinx picker names its target outright: that
      // character or nobody, never a namesake that happens to be here. The
      // older ones have to be matched by id or by name.
      if (j.slug) return bySlug[normJinxId(j.slug)] || null;
      var target = null;
      // One naming an official character pairs only with that official
      // character's roster entry ('off-{id}'), never a homebrew namesake.
      // Not on the roster as an entry: officialJinxesOnScript in
      // render-page.js draws it from the bare name instead.
      var offId = jinxOfficialId(j);
      if (offId) return byId['off' + offId] || null;
      var ks = jinxLookupKeys(j, c);
      for (var ki = 0; ki < ks.length && !target; ki++) target = byId[ks[ki]];
      return target || null;
    };
  }

  function findScriptJinxes(chars) {
    var resolve = scriptJinxResolver(chars);
    var out = [], seen = Object.create(null);
    chars.forEach(function (c) {
      jinxList(c).forEach(function (j) {
        var target = resolve(j, c);
        if (!target || target === c) return;
        var text = j.text || j.reason || '';
        var key = [c.slug || c.name, target.slug || target.name].sort().join('|') + '|' + text;
        if (seen[key]) return;
        seen[key] = 1;
        out.push({ a: c, b: target, text: text });
      });
    });
    return out;
  }

  /* ── Collapsible JSON box ── */
  function renderJsonBox(d) {
    // A user-supplied custom JSON replaces the auto-generated schema.
    var json;
    if (d.customJson && String(d.customJson).trim()) {
      var raw = String(d.customJson).trim();
      try { json = JSON.stringify(JSON.parse(raw), null, 2); }
      catch (e) { json = raw; }
    } else {
      json = schemaJSON(d);
    }
    return '<div class="json-box">' +
      '<div class="json-bar">' +
      '<span class="json-bar-toggle" role="button" tabindex="0" aria-expanded="false">JSON <span class="json-arrow">&#9662;</span></span>' +
      '<button type="button" class="json-copy">Copy JSON</button>' +
      '</div>' +
      '<pre class="json-body" hidden><code>' + esc(json) + '</code></pre>' +
      '</div>';
  }

  /* The quiet "how do you say it" block under the flavour quote. Three
     optional lines, any of which may stand alone:
       pronunciation  free text, the only character field that takes the
                      wiki's inline marks (**bold** / *italic*), so an author
                      can stress a syllable in their own words
       ipa            the IPA spelling, e.g. /bʊˈgɛːn/
       respelling     a plain-English respelling, e.g. buh-GAIN
     IPA and the respelling are notation rather than prose, so they are
     escaped and printed verbatim — an asterisk in a respelling is an
     asterisk, not italics. */
  function pronounceBlock(d) {
    var free   = String((d && d.pronunciation) || '').trim();
    var ipa    = String((d && d.ipa) || '').trim();
    var respel = String((d && d.respelling) || '').trim();
    if (!free && !ipa && !respel) return '';
    return '<div class="pronounce-block">' +
      '<span class="pronounce-label">Pronunciation</span>' +
      (free ? '<p class="pronounce">' + inlineText(free) + '</p>' : '') +
      (ipa ? '<p class="pronounce pronounce-ipa">' + esc(ipa) + '</p>' : '') +
      (respel ? '<p class="pronounce pronounce-respell">' + esc(respel) + '</p>' : '') +
      '</div>';
  }

  /* ── Full character page body ── */
  function renderCharacter(d, artSrc, linkRoot, opts) {
    var root = (linkRoot != null) ? linkRoot
      : ((typeof window !== 'undefined' && window.LINK_ROOT) || '');
    d = tidyRow(d || {});
    // The inline text helpers build links too (see R() above), and in the
    // Worker this argument is the only place the prefix exists.
    var prevRoot = curRoot, prevHost = curHost;
    curRoot = root;
    // The page being rendered, so its jinx box can break a name tie in favour
    // of its own script or collection (see jinxLookupKeys). Scoped and
    // restored exactly like curRoot, so nothing leaks between renders.
    curHost = d;
    setReminderTokens(d);
    setLinkHost(d);
    try { return characterBody(d, artSrc, root, opts); }
    finally { curRoot = prevRoot; curHost = prevHost; setReminderTokens(null); setLinkHost(null); }
  }

  /* This character's own reminder tokens, handed to the text engine for the
     duration of the render. "Place the [[Drunk]] reminder token on them" was
     rendering a link to the official Drunk, because [[Name]] resolves an
     official character before anything else and Drunk is one — while the
     writer plainly meant the token, which this character's own `reminders`
     list names. So a name the character carries a token for wins, and only on
     that character's page. Cleared after the render, so the next page starts
     from nothing. */
  function setReminderTokens(d) {
    var W = engine();
    if (!W || !W.setReminderTokens) return;
    if (!d) return W.setReminderTokens(null);
    var list = [].concat(
      Array.isArray(d.reminders) ? d.reminders : [],
      Array.isArray(d.remindersGlobal) ? d.remindersGlobal : []
    );
    W.setReminderTokens(list);
  }

  /* And the page itself, so a [[Name]] two characters share means the one from
     this page's own set (render-wiki.js linkMap). */
  function setLinkHost(d) {
    var W = engine();
    if (W && W.setLinkHost) W.setLinkHost(d);
  }

  /* The Alternate Almanac (`almanacAlt`), the way the official wiki
     gives God of Ug a "Big Word Mode" and an "Ug Mode": the same character,
     its almanac written twice, and a switch at the top of the page. Only the
     prose and the shown ability differ; the name, team, icon, jinxes and the
     JSON export stay the main version's. A box left empty in the second
     version reads the main version's text, so a variant only has to write
     what is different. Also the save's sanitizer (worker.js), so the shape
     has one owner. */
  /* An icon credit that names a gallery in plain words ("The Fridge
     Gallery", typed by hand) links to that gallery. A credit that already
     links it, as the galleries' own picker writes, is left alone. */
  var GALLERY_CREDITS = [[/((?:the\s+)?fridge gallery)/i, '/fridge'], [/((?:the\s+)?starlit gallery)/i, '/starlit']];
  function galleryLinked(text) {
    GALLERY_CREDITS.forEach(function (g) {
      var linked = new RegExp('\\[[^\\]]*' + g[0].source + '[^\\]]*\\]\\(', 'i');
      if (!linked.test(text)) text = text.replace(g[0], '[$1](' + g[1] + ')');
    });
    return text;
  }

  var ALMANAC_ALT_TEXT = ['label', 'altLabel', 'ability', 'quote', 'lede', 'creator', 'iconBy', 'translatedBy'];
  var ALMANAC_ALT_LISTS = ['summaryBullets', 'howToRun', 'callout', 'examples', 'tips', 'bluffing', 'fighting'];
  // `hasIcon`: the editors' preview of an icon picked but not uploaded yet,
  // which counts as content on its own.
  function sanitizeAlmanacAlt(o, hasIcon) {
    if (!o || typeof o !== 'object') return null;
    var out = {}, any = !!hasIcon;
    ALMANAC_ALT_TEXT.forEach(function (k) {
      var v = String(o[k] == null ? '' : o[k]).trim().slice(0, /abel$/i.test(k) ? 40 : 4000);
      if (v) out[k] = v;
    });
    /* Its own icon: the -alm slot beside the character's art (the editors
       upload it there), or a picture hosted elsewhere. Anything else is
       dropped, since both end up in an <img src>. */
    var art = String(o.art || '');
    if (/^art\/[a-z0-9-]{1,120}\.(png|webp|jpe?g|gif)$/i.test(art)) out.art = art;
    var img = String(o.image || '').trim();
    if (/^https:\/\/[^\s"'<>]{1,500}$/i.test(img)) out.image = img;
    ALMANAC_ALT_LISTS.forEach(function (k) {
      var list = (Array.isArray(o[k]) ? o[k] : [o[k]])
        .filter(function (x) { return typeof x === 'string' && x.trim(); })
        .map(function (x) { return x.trim().slice(0, 4000); });
      if (list.length) { out[k] = list; any = true; }
    });
    for (var k in out) if (k !== 'label' && k !== 'altLabel') any = true;
    return any ? out : null;
  }

  /* The almanac sections of one version. `sfx` keeps the section anchors
     unique when two versions are on the page. */
  function almanacParts(d, root, sfx) {
    var bullets  = (d.summaryBullets || []).filter(function (x) { return x && x.trim(); });
    var paras    = (d.howToRun || []).filter(function (x) { return x && x.trim(); });
    var examples = (d.examples || []).filter(function (x) { return x && x.trim(); });
    var tips     = (d.tips || []).filter(function (x) { return x && x.trim(); });
    var bluffing = (d.bluffing || []).filter(function (x) { return x && x.trim(); });
    var fighting = (d.fighting || []).filter(function (x) { return x && x.trim(); });
    function sech(id, title) {
      return '<div class="gen-sech-wrap" id="' + id + sfx + '"><h2 class="gen-sech"><a class="sec-anchor" href="#' + id + sfx + '">' + title + '</a></h2></div>';
    }

    var summaryCol = sech('sec-summary', 'Summary') +
      /* The ability is the one prose field left deliberately escaped. It is
         not writing ABOUT the character, it is the character's rule: it is
         exported verbatim into official-schema JSON that the app and every
         script tool read, printed on physical tokens, linted by Grimforge and
         shown flat on eight card surfaces. A mark typed here would render on
         this page and nowhere else, which is worse than not offering it. */
      (d.ability ? '<p class="ability">' + esc(d.ability) + '</p>' : '') +
      (d.lede ? '<p class="lede">' + inlineLinks(d.lede) + '</p>' : '') +
      (bullets.length ? '<ul>' + bullets.map(function (b) { return '<li>' + inlineLinks(b) + '</li>'; }).join('') + '</ul>' : '') +
      // The Related ribbons close the summary column: after the bullets,
      // before How to Run — which is exactly that order on a phone, where
      // the two columns stack.
      relatedHTML(d, root);

    /* A page may carry more than one How-to-Run note, so `callout` is a list
       like every other repeated field here. It was a single string for years
       and thousands of rows still hold one, so a bare string reads as a list
       of one rather than being migrated: nothing has to be rewritten, and an
       old row and a new one render through the same line. */
    var callouts = (Array.isArray(d.callout) ? d.callout : [d.callout])
      .filter(function (x) { return typeof x === 'string' && x.trim(); });

    var howColBody = paras.map(function (p) { return paraHTML(p); }).join('') +
      callouts.map(function (c) { return '<div class="callout">' + inlineLinks(c) + '</div>'; }).join('');
    var howCol = howColBody ? sech('sec-howtorun', 'How to Run') + howColBody : '';

    var examplesBlock = examples.length ?
      ('<div class="examples">' + sech('sec-examples', 'Examples') +
        examples.map(function (e) { return '<div class="ex">' + inlineLinks(e) + '</div>'; }).join('') +
        '</div>') : '';

    var tipsBlock = tips.length ?
      ('<div class="tips">' + sech('sec-tips', 'Tips &amp; Tricks') +
        '<ul>' + tips.map(function (t) { return '<li>' + inlineLinks(t) + '</li>'; }).join('') + '</ul></div>') : '';

    var charName = esc(d.name || 'Character');
    var bluffingBlock = bluffing.length ?
      ('<div class="tips"><div class="gen-sech-wrap"><h2 class="gen-sech">Bluffing as the ' + charName + '</h2></div>' +
        '<ul>' + bluffing.map(function (t) { return '<li>' + inlineLinks(t) + '</li>'; }).join('') + '</ul></div>') : '';
    var fightingBlock = fighting.length ?
      ('<div class="tips"><div class="gen-sech-wrap"><h2 class="gen-sech">Fighting the ' + charName + '</h2></div>' +
        '<ul>' + fighting.map(function (t) { return '<li>' + inlineLinks(t) + '</li>'; }).join('') + '</ul></div>') : '';

    var quoteClean = (d.quote || d.flavor || '').replace(/^["']|["']$/g, '');
    return {
      body: (summaryCol || howCol ? '<div class="cols">' + (summaryCol ? '<div>' + summaryCol + '</div>' : '') + (howCol ? '<div>' + howCol + '</div>' : '') + '</div>' : '') +
        examplesBlock + tipsBlock + bluffingBlock + fightingBlock,
      quote: quoteClean.trim() ? '<p class="quote">"' + inlineLinks(quoteClean) + '"</p>' : ''
    };
  }

  function characterBody(d, artSrc, root, opts) {
    var team = d.team || 'townsfolk';
    var label = typeNameOf(d) || TEAM_LABEL[team] || team;
    var jinxes   = (d.jinxes || []).filter(function (j) { return j && (j.name || j.id); });
    var main = almanacParts(d, root, '');
    /* With an Alternate Almanac, both are on the page and two radio buttons
       choose which shows — CSS only (:has, in styles.css under .alm-switch),
       so the page, the editors' preview and a reader with scripts off all
       switch the same way. The radios carry the page's slug in their name so
       two characters in one document cannot share a group. */
    var altSrc = (opts && opts.altArtSrc) || '';
    var alt = sanitizeAlmanacAlt(d.almanacAlt, altSrc);
    var almSwitch = '', parchBody = main.body, quoteHTML = main.quote;
    /* The Alternate Almanac as a whole character: its own text, credits and
       icon over the main one's. An icon of its own replaces every version
       of the main one (alternates and printable token included). */
    var altD = alt ? Object.assign({}, d, alt) : null;
    var altIcon = alt && (alt.art || alt.image || altSrc);
    if (altIcon) {
      altD.art = alt.art || ''; altD.image = alt.image || '';
      ['artAlt', 'imageAlt', 'artAlt2', 'imageAlt2', 'tokenArt'].forEach(function (k) { delete altD[k]; });
    }
    // Both versions of one piece of the page, or the piece once when the
    // Alternate Almanac does not change it.
    function pair(a, b) {
      return (!alt || a === b) ? a : '<div class="alm-ver alm-v0">' + a + '</div><div class="alm-ver alm-v1">' + b + '</div>';
    }
    if (alt) {
      var two = almanacParts(altD, root, '-alt');
      var grp = 'alm-' + String(d.slug || 'page').replace(/[^a-z0-9-]/gi, '');
      almSwitch = '<div class="alm-switch" role="radiogroup" aria-label="Almanac version" data-user-content>' +
        '<input type="radio" class="alm-r0" name="' + grp + '" id="' + grp + '-0" checked><label for="' + grp + '-0">' + esc(alt.label || 'Standard') + '</label>' +
        '<input type="radio" class="alm-r1" name="' + grp + '" id="' + grp + '-1"><label for="' + grp + '-1">' + esc(alt.altLabel || 'Alternate Almanac') + '</label></div>';
      parchBody = pair(main.body, two.body);
      quoteHTML = pair(main.quote, two.quote);
    }

    // Tags row. The Curata wreath hangs off the end of it behind a hairline
    // rule: it is a mark, not a tag, so it is never a link and never joins the
    // comma-separated list — nobody should be able to click it expecting a
    // "Curata" tag page. When a page is Curata but has no tags (it can
    // inherit the wreath from its collection), an em dash holds the tags side so
    // the hairline still separates two things. The rule is drawn ON the mark
    // (`sep`), so a Tags row that wraps carries the two down together.
    var tagLinks = (d.tags && d.tags.trim()) ? d.tags.split(',').map(function (t) {
      t = t.trim(); if (!t) return '';
      var display = t.toLowerCase().replace(/(^|[\s\-\/])[a-z]/g, function (m) { return m.toUpperCase(); });
      return '<a class="tag-link" data-tag="' + esc(display) + '" href="' + root + 'tag?t=' + encURI(display) + '">' + esc(display) + '</a>';
    }).filter(Boolean).join('<span class="tag-sep">, </span>') : '';
    var mark = curataMark(d, { sep: true });
    var megaFn = curataMarkFn || (typeof window !== 'undefined' ? window.classBadgeHTML : null);
    if (d.megaFrom && megaFn) mark += megaFn('mega', { sep: true });
    var tagsRow = (tagLinks || mark)
      ? '<dt>Tags:</dt><dd>' + (tagLinks || '<span class="tag-none">&mdash;</span>') +
        mark + '</dd>'
      : '';

    function infoFor(d) { return '<dl class="info"><dt>Type:</dt><dd>' +
      // A renamed Other type is its own thing, not the Other team page.
      (typeNameOf(d) ? esc(label) : '<a class="type-link" href="' + root + 'team?t=' + esc(team) + '">' + esc(label) + '</a>') +
      (team === 'other' ? '<span class="type-note">' + OTHER_NOTE.replace('Loric', TEAM_LABEL[exportTeamOf(d)]) + '</span>' : '') + '</dd>' +
      (splitCreators(d.creator).length
        ? '<dt>Creator' + (splitCreators(d.creator).length > 1 ? 's' : '') + ':</dt><dd>' +
          splitCreators(d.creator).map(function (n) {
            var mk = creatorMarkHTML(n);
            return '<a class="author-link" href="' + root + 'author?a=' + encURI(n) + '">' + esc(n) + '</a>' +
              (mk ? ' ' + mk : '');
          }).join('<span class="tag-sep">, </span>') +
          '</dd>' : '') +
      appearsInRow(d, root, opts && opts.appearsInHref) +
      tagsRow +
      /* The two credit rows take formatting — in practice a link, because
         what people write in them is somebody's name and where to find them.
         Escaped, a typed [DarkArtist](https://…/u/darkartist) printed its own
         brackets and parentheses in the middle of the info box. inlineText()
         is the wiki engine (render-wiki.js), which escapes first and
         whitelists the href, so nothing typed here can become raw HTML; with
         the engine absent it falls back to the plain escaped text. */
      (d.translatedBy && d.translatedBy.trim() ? '<dt>Translated by:</dt><dd class="info-credit">' + inlineText(d.translatedBy.trim()) + '</dd>' : '') +
      (d.iconBy && d.iconBy.trim() ? '<dt>' + (d.iconByLabel === 'from' ? 'Icon from:' : 'Icon by:') + '</dt><dd class="info-credit">' + inlineText(galleryLinked(d.iconBy.trim())) + '</dd>' : '') +
      '</dl>'; }
    var info = pair(infoFor(d), alt ? infoFor(altD) : '');

    // Copy-link button lives in the top-right corner *inside* the info card so
    // it never crowds the title (see .card-actions in styles.css). Beside it,
    // a square Snapshot button (charpage.js answers it); while that is there
    // the link button is its icon alone. The owner can turn either off in the
    // editor's Advanced Options, and with Snapshot off the link button is the
    // labelled tab it always was.
    var snapBtn = d.hideSnapshot ? '' :
      '<button type="button" class="snap-page-btn" title="Snapshot: this whole page as one picture" aria-label="Snapshot"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg></button>';
    var copyBtn = d.hideCopyLink ? '' :
      '<button type="button" class="copy-link-btn' + (snapBtn ? ' copy-link-short' : '') +
      '" title="Copy link to this character" aria-label="Copy link"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>' +
      (snapBtn ? '' : ' Copy link') + '</button>';

    /* The icon, and the other versions of it. A traveller has a good and an
       evil token, so the picture is no longer a mystery click: a faint row of
       pips underneath says how many there are and which one is showing.
       Clicking the emblem walks through them, because that is what the page
       has always done, and a pip jumps straight to one.

       The version NAMES are deliberately not printed. This is a reading page
       and the pips sit right above the flavour quote, where three labelled
       buttons read as app chrome; the name rides on each pip's title and
       accessible name instead, and the icon itself is the real answer to
       "which one is this". */
    function emblemFor(d, artSrc) {
    var artVers = artVersions(d, root);
    // The caller resolved slot one itself (the Worker builds it from the row
    // and its own address depth), so let it win where it has an answer.
    // An explicit picture (the editors' preview of a file just picked) is
    // what the emblem shows, display copy or not. The /c/ route passes the
    // art's own address, which changes nothing: that keeps its display copy.
    if (artVers.length && artSrc && artSrc !== artVers[0].src) artVers[0].src = artVers[0].display = artSrc;
    else if (!artVers.length && artSrc) artVers = [{ key: 'main', label: 'Main', rel: '', src: artSrc, display: artSrc, url: '' }];
    /* The owner's "display size": how big the icon is DRAWN on this page,
       and nowhere else. It is a CSS variable on the emblem, which the
       stylesheet multiplies into the transform every emblem already has, so
       the picture file, the JSON export (buildSchema never reads it), the
       cards, the search rows and the jinx boxes all stay at the true size.
       Absent, or 100, is the default: the variable is only written when it
       says something. artScaleCSS() is the one place the number becomes a
       style, and it re-validates, since a row can carry anything. */
    var scaleAttr = artScaleCSS(d.artScale);
    /* The printable token is marked, because it is not drawn like the icons.
       The emblem box is 7/6 of what it was and then scaled 8/7 (see .emblem
       in styles.css), and both steps assume a picture that is mostly
       transparent margin: an icon on the 60% standard grows into room it
       already had. A token is a full-bleed disc with no margin at all, so
       the same growth put it a seventh past the card on a phone. The class
       lets styles.css draw it at the size the box was before, unscaled, and
       keep the owner's --art-scale off it — that setting is how big the
       ICON is displayed, and a token is not an icon. */
    function emblemClass(v) { return 'emblem' + (v.key === 'token' ? ' emblem-token' : ''); }
    /* The emblem draws each version's DISPLAY copy (see artDisplayPath):
       the same picture as the PNG at a fifth of the bytes. width/height give
       the box its shape before the file arrives (the art standard is a
       591-square frame; .emblem fixes the aspect ratio in CSS anyway, so a
       legacy non-square icon still lays out exactly as before). The picture
       on screen is the page's main image, so it asks for priority; the
       others keep waiting on data-src. */
    var EMB_DIM = ' width="591" height="591"';
    var emblem = '';
    if (artVers.length === 1) {
      emblem = '<img class="' + emblemClass(artVers[0]) + '"' + scaleAttr + EMB_DIM + ' src="' + esc(artVers[0].display) + '" alt="' + esc(d.name) + '" decoding="async" fetchpriority="high">';
    } else if (artVers.length) {
      /* Every version is its own <img>, stacked — see the icon gallery
         above for why swapping one src is not good enough. Only the one on
         screen carries a `src`; the rest wait on `data-src` until the page
         is quiet, so the picture a reader came for is never held up by
         three they may never ask for. Marked `is-on` in the HTML so the
         right one is showing before a line of script has run. */
      emblem = '<div class="emblem-stack" data-at="0"' + scaleAttr +
        ' title="Swipe or click to see the other versions of this icon">' +
        artVers.map(function (v, i) {
          return '<img class="' + emblemClass(v) + (i === 0 ? ' is-on' : '') + '"' + EMB_DIM + ' ' +
            (i === 0 ? 'src' : 'data-src') + '="' + esc(v.display) +
            '" alt="' + (i === 0 ? esc(d.name) : '') + '"' +
            (i === 0 ? ' fetchpriority="high"' : ' aria-hidden="true"') +
            ' draggable="false" decoding="async">';
        }).join('') + '</div>' +
        '<div class="emblem-versions" role="group" aria-label="Versions of this icon">' +
        artVers.map(function (v, i) {
          // Empty on purpose — the pip is drawn by CSS. The label is the
          // button's accessible name, so a screen reader and a hover both
          // still get "Evil".
          return '<button type="button" class="emblem-ver' + (i === 0 ? ' is-on' : '') +
            '" title="' + esc(v.label) +
            '" aria-label="' + esc(v.label) +
            '" aria-pressed="' + (i === 0 ? 'true' : 'false') + '"></button>';
        }).join('') + '</div>';
    }
    return emblem;
    }
    var emblem = emblemFor(d, artSrc);
    // The hidden version's icon waits until the reader switches to it.
    emblem = pair(emblem, altIcon ? emblemFor(altD, altSrc).replace(' fetchpriority="high"', ' loading="lazy"') : emblem);
    var infoCard = '<div class="card char-infocard">' +
      (snapBtn || copyBtn ? '<div class="card-actions">' + snapBtn + copyBtn + '</div>' : '') +
      emblem +
      quoteHTML +
      pronounceBlock(d) +
      '<h2 class="info-h">Information</h2>' + info + '</div>';

    // Shared jinx item markup, used by both the sidebar box and the dropdown.
    var jinxItems = jinxes.map(function (j) {
      var al = jinxAlign(j, team);
      var t = resolveJinxTarget(j, root);
      // A mirrored jinx is stored on the OTHER character's page. It reads the
      // same, but the line underneath says where to go to edit it.
      var from = (j.mirrored && j.mirroredFrom) ?
        '<span class="jfrom">declared on <a href="' + esc(charHref(j.mirroredFrom, root)) +
        '">' + esc(j.mirroredFrom.name) + '</a></span>' : '';
      return '<div class="jinx' + (t.iconSrc ? '' : ' noicon') + '">' +
        (t.iconSrc ? '<img loading="lazy" decoding="async" class="jico" src="' + esc(t.iconSrc) + '" alt=""' +
        iconFallbackAttrs(t.iconFallback, 'this.style.display=\'none\';this.closest(\'.jinx\').classList.add(\'noicon\')') + '>'
        : '') +
        '<div class="jbody">' +
        '<a class="jname ' + al + '" href="' + esc(t.href) + '"' +
        (t.external ? ' target="_blank" rel="noopener noreferrer"' : '') +
        '>' + esc(t.name) + '</a>' +
        '<span class="jtext">' + inlineText(j.text || j.reason || '') + '</span>' +
        from + '</div></div>';
    }).join('');

    // Two ways to show jinxes: a floating box in the sidebar (default) or a
    // collapsible dropdown at the foot of the main column. Chosen per-character.
    var jinxMode = (d.jinxDisplay === 'dropdown') ? 'dropdown' : 'sidebar';
    // Where this character sits in the whole picture. The map is the only
    // place a reader can see a jinx from both ends at once.
    var mapLink = jinxes.length && d.slug ?
      '<a class="jinx-map-link" href="' + root + 'jinxes?c=' + encURI(d.slug) +
      '">See this on the jinx map &rarr;</a>' : '';
    var jinxCard = jinxes.length ?
      '<div class="card" id="sec-jinxes">' +
        '<h2 class="gen-sech" style="text-align:center;margin-bottom:14px"><a class="sec-anchor" href="#sec-jinxes">Jinxes</a></h2>' +
        jinxItems + mapLink +
      '</div>' : '';
    var jinxDrop = jinxes.length ?
      '<div class="jinx-drop" id="sec-jinxes">' +
        '<div class="jinx-drop-bar" role="button" tabindex="0" aria-expanded="false">' +
          '<span class="jinx-drop-title">Jinxes</span>' +
          '<span class="jinx-drop-arrow">&#9662;</span>' +
        '</div>' +
        '<div class="jinx-drop-body" hidden>' + jinxItems + mapLink + '</div>' +
      '</div>' : '';

    // Custom user-defined sidebar boxes: any number of {title, content}.
    var customBoxesHtml = (d.customBoxes || []).map(function (b) {
      var title = String((b && b.title) || '').trim();
      var content = String((b && b.content) || '');
      if (!title && !content.trim()) return '';
      var body = content.split(/\n{2,}/).map(function (p) {
        p = trimEnd(p);
        return p.trim() ? paraHTML(p, true) : '';
      }).join('');
      return '<div class="card custom-box">' +
        (title ? '<h2 class="info-h custom-box-h">' + esc(title) + '</h2>' : '') +
        '<div class="custom-box-body">' + body + '</div>' +
      '</div>';
    }).join('');

    // JSON box always lives inside the infocard, below the info dl.
    // The sidebar carries the jinx box (unless dropdown mode) + custom boxes.
    var sideItems = (jinxMode === 'sidebar' ? jinxCard : '') + customBoxesHtml;
    var sideBar = sideItems ? '<aside class="char-side">' + sideItems + '</aside>' : '';
    var infoCardFinal = infoCard.slice(0, -6) +
      '<div style="margin-top:14px">' + renderJsonBox(d) + '</div></div>';

    // Title auto-fits to its width: --nch (letter count, spaces collapsed) drives
    // a fluid font-size in .gen-title so short names grow large and long names
    // shrink to fill the same width without overlapping. See styles.css.
    // The creator's symbol now renders as a credit icon in the info box, so
    // strip any copy baked into the name (e.g. "Cheerleader ∇") from the title.
    // Only the first credited creator can have baked their symbol into the name.
    var titleName = stripCreatorMark(d.name, splitCreators(d.creator)[0] || '') || d.name || 'Unnamed';
    var nch = Math.max(String(titleName).replace(/\s+/g, ' ').trim().length, 4);

    return '<div class="title-row"><h1 class="gen-title' + (nch > 30 ? ' gen-title-wrap' : '') + '" style="--nch:' + nch + '">' + esc(titleName) + '</h1></div>' +
      '<div class="char-layout">' +
      '<section class="char-parchment card">' + almSwitch + parchBody +
      (jinxMode === 'dropdown' ? jinxDrop : '') +
      '</section>' +
      '<div class="char-col2">' + infoCardFinal + sideBar + '</div>' +
      '</div>';
  }

  if (typeof window !== 'undefined') {
    window.renderCharacter = renderCharacter;
    window.paraHTML = paraHTML;
    window.initCharacterRender = init;
    window.fitCharTitle = fitCharTitle;
    window.renderJsonBox = renderJsonBox;
    window.buildSchema = buildSchema;
    window.schemaJSON = schemaJSON;
    window.buildCreditsFabled = buildCreditsFabled;
    window.creditsByCreator = creditsByCreator;
    window.CREDITS_FABLED_ID = CREDITS_FABLED_ID;
    window.sanitizeSpecial = sanitizeSpecial;
    window.nightMore = nightMore;
    window.SPECIAL_TYPES = SPECIAL_TYPES;
    window.SPECIAL_TIMES = SPECIAL_TIMES;
    window.slugId = slugId;
    window.exportId = exportId;
    window.exportAffix = exportAffix;
    window.rosterIds = rosterIds;
    window.idSegment = idSegment;
    window.characterSet = characterSet;
    window.EXPORT_ID_MODES = EXPORT_ID_MODES;
    window.TEAM_LABEL = TEAM_LABEL;
    window.TEAM_COLOR = TEAM_COLOR;
    window.OTHER_NOTE = OTHER_NOTE;
    window.artVersions = artVersions;
    window.artVersion = artVersion;
    window.mountEmblemGallery = mountEmblemGallery;
    window.hydrateEmblems = hydrateEmblems;
    window.isTraveller = isTraveller;
    window.ART_ABS = ART_ABS;
    window.findScriptJinxes = findScriptJinxes;
    window.scriptJinxResolver = scriptJinxResolver;
    window.resolveJinxTarget = resolveJinxTarget;
    window.resolveRelatedTarget = resolveRelatedTarget;
    window.normJinxId = normJinxId;
    window.jinxAlign = jinxAlign;
    window.jinxQualKeys = jinxQualKeys;
    window.jinxLookupKeys = jinxLookupKeys;
    window.jinxCharIndex = jinxCharIndex;
    window.jinxTargetCheck = jinxTargetCheck;
    window.setOfficialIconUrls = setOfficialIconUrls;
    window.setOfficialNames = setOfficialNames;
    window.setWikiChars = setWikiChars;
    window.setCreators = setCreators;
    window.setCurataMark = setCurataMark;
    window.creatorSymbol = creatorSymbol;
    window.creatorMarkHTML = creatorMarkHTML;
    window.nameWithMarks = nameWithMarks;
    window.stripCreatorMark = stripCreatorMark;
    window.splitCreators = splitCreators;
    window.editStatusHTML = editStatusHTML;
    window.draftedNoticeHTML = draftedNoticeHTML;
    window.artScaleValue = artScaleValue;
    window.grimPickValue = grimPickValue;
    window.sanitizeAlmanacAlt = sanitizeAlmanacAlt;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      init: init,
      renderCharacter: renderCharacter, renderJsonBox: renderJsonBox,
      paraHTML: paraHTML,
      buildSchema: buildSchema, schemaJSON: schemaJSON,
      buildCreditsFabled: buildCreditsFabled, creditsByCreator: creditsByCreator,
      CREDITS_FABLED_ID: CREDITS_FABLED_ID,
      nightMore: nightMore, exportNight: exportNight,
      sanitizeSpecial: sanitizeSpecial, sanitizeAlmanacAlt: sanitizeAlmanacAlt,
      SPECIAL_TYPES: SPECIAL_TYPES, SPECIAL_TIMES: SPECIAL_TIMES,
      slugId: slugId, TEAM_LABEL: TEAM_LABEL, TEAM_COLOR: TEAM_COLOR,
      exportId: exportId, rosterIds: rosterIds, exportAffix: exportAffix, idSegment: idSegment, characterSet: characterSet,
      schemaJinxId: schemaJinxId, EXPORT_ID_MODES: EXPORT_ID_MODES,
      OTHER_NOTE: OTHER_NOTE, typeNameOf: typeNameOf, exportTeamOf: exportTeamOf,
      artVersions: artVersions, artVersion: artVersion, artDisplayPath: artDisplayPath,
      officialIconSmall: officialIconSmall,
      grimPickValue: grimPickValue, artScaleValue: artScaleValue, ART_SCALE_MIN: ART_SCALE_MIN, ART_SCALE_MAX: ART_SCALE_MAX,
      isTraveller: isTraveller, ART_ABS: ART_ABS,
      findScriptJinxes: findScriptJinxes, scriptJinxResolver: scriptJinxResolver,
      resolveJinxTarget: resolveJinxTarget, normJinxId: normJinxId, jinxAlign: jinxAlign,
      jinxQualKeys: jinxQualKeys, jinxLookupKeys: jinxLookupKeys, jinxOfficialId: jinxOfficialId,
      jinxCharIndex: jinxCharIndex, jinxTargetCheck: jinxTargetCheck,
      charSetKeys: charSetKeys,
      setOfficialIconUrls: setOfficialIconUrls, setWikiChars: setWikiChars,
      setOfficialNames: setOfficialNames,
      setCreators: setCreators, setCurataMark: setCurataMark,
      creatorSymbol: creatorSymbol, stripCreatorMark: stripCreatorMark,
      creatorMarkHTML: creatorMarkHTML, nameWithMarks: nameWithMarks,
      splitCreators: splitCreators,
      editStatusHTML: editStatusHTML, EDIT_STATUS: EDIT_STATUS,
      draftedNoticeHTML: draftedNoticeHTML
    };
  }
})();
