# BOTC Homebrew Wiki — Claude guide

Fan-made wiki for **Blood on the Clocktower** homebrew characters, live at
**https://botchomebrew.wiki**. Owner: djclocktower (Discord `dj_dj_dj`).
He can't code and mostly reviews on mobile via the live site — keep changes
mobile-friendly, explain things plainly, and consult him before big
architecture changes or removing features.

**Never push to `main` without the owner's approval.** A push to main
deploys straight to the live site. Every change goes on its own branch and
up as a **pull request**; the owner reviews it and merges it himself. This
holds for small changes too, and for follow-up fixes to an open PR (push
those to the PR's branch, not to main).

**Never use emojis, ever.** Not in the site's UI, page text, buttons, alerts,
code, comments, commit messages or PR descriptions. A button that needs a
symbol gets a drawn inline SVG in `currentColor` (see the Snapshot camera in
render.js, or the gear and close buttons in char-snapshot.js); a phone paints
an emoji, or a dingbat like ⚙, as a coloured picture that clashes with the
wiki's look.

**No rounded corners and no gradients in new UI.** Square edges, flat
colours. They make a page look generic and machine-made. Leave existing
styles alone unless asked.

**Minimal text.** Use as few words as the job needs. Not every control needs
a description; most need none. Don't spell out everything a feature does, and
avoid LLM tropes in anything a reader sees.

## Architecture in one paragraph

A **Cloudflare Worker** (`worker/worker.js`, config in `wrangler.toml`) serves
everything. Content lives in a **D1 database** (`botc-wiki` — SQLite); login
sessions live in **KV** (`SESSIONS`); uploaded images
and nightly backups live in **R2** (`ART` binding, bucket `botc-wiki-art`).
The repo's HTML/CSS/JS are uploaded as static assets on deploy. The Worker
intercepts the routes in `run_worker_first` (wrangler.toml); everything else
falls through to the static files. Deploys happen **automatically when main is
pushed** (Cloudflare Git integration, ~30–60 s). A dependency-free Node build versions static assets; there is no
framework — plain HTML/CSS/JS everywhere. Run `node migration/build-assets.mjs`
after source edits and commit the generated manifest and archive. Wrangler
checks them and uploads only `.build/public`; see "Caching".

Key dynamic behavior:

- `GET /characters.json`, `/collections.json`, `/scripts.json` are **built
  live from D1** (published rows only). Characters come in **three tiers**:
  `?fields=grid` (what a card needs and nothing else — the browse pages, the
  top-bar search; homepage summaries now use `/api/home`), `?fields=card` (the
  tools: Script Builder, editors, Token Tool, importers — everything
  `buildSchema()` needs to export a script) and the bare URL (the whole
  almanac, for `/api/seed` and a few admin tools). See "Caching" for which
  page uses which and why. A page that only COUNTS characters gets a small
  answer instead of a feed: `/api/tag-counts` (/tags), `/api/collection-tiles`
  (/all-collections) and `/api/did-you-mean` (the 404 page) — see "Caching".
  Every row carries **`v`**, the row's version
  (base-36 `updated_at`), which the card renderers append to image URLs as
  `?v=` — see "Caching". Adding **`?drafts=1`** includes draft
  rows and stamps each row's `status` — but **only for a logged-in admin**;
  anyone else asking for it silently gets the normal published-only feed, so
  the site never reveals that unpublished pages exist. The repo copies of these files are
  stale seed backups kept only for `/api/seed` disaster recovery — never edit
  them expecting the site to change.
- `GET /c/{set}/{character}` (characters — nested, see "Character identity vs
  address"; `/c/{identity}` 301s to it), `GET /s/{slug}` (scripts) and
  `GET /collection/{id}` (collections) are all **server-side rendered** by the
  Worker from D1. Characters use `assets/render.js`; scripts/collections use
  `assets/render-page.js`. Both are bundled into the Worker via `import` and
  share the `pageShell()` HTML frame. There are **no static per-entity pages**.
  The `.html` form 301-redirects to the clean URL. Legacy `/script-view?s=`
  301-redirects to `/s/{slug}`. **Collection URLs use the kebab `id`**, not the
  PK `slug` (legacy rows have display-string slugs like `"The Academy"`);
  `findCollectionRow()` resolves either. Script and collection pages carry an
  **Edit button in the page itself** (`ownerBar()` in render-page.js) as well
  as the pencil in the top bar, but only for a reader who may actually edit
  it: published HTML contains an empty control slot, filled by the private
  `/api/page-viewer` response after permission checks. Drafts retain authenticated
  rendering; neither private controls nor draft HTML enter the public cache.
  The pencil stays unconditional (the API is the enforcer); this one sits in
  the page, where a reader would take it as an invitation.
- `GET /news/{slug}` is **server-side rendered** too (`assets/render-news.js`,
  same `pageShell()`); `/news` itself is the static `news.html` index. News
  articles are admin-written and live in their own `news` table.
- `GET /p/{slug}` is a **custom wiki page** — a text-first page (rules, lore,
  a glossary, a storyteller guide) belonging to exactly one script or
  collection. SSR from the `pages` table via `assets/render-wiki.js`, same
  `pageShell()`. These are **deliberately unlisted**: `noindex`, no sitemap
  entry, no browse list, no homepage strip. The links in are the "Pages"
  section on the parent script/collection page and the author's
  `/author?a=` + `/u/{username}` pages — plus **Featured Articles**, but only
  for a page an admin picked (see that section) — and the **site search**,
  which the owner asked to include them (see "Site search"). Only the parent page's owner
  (or an admin) — or an **approved editor of the parent** — can create one;
  the owner's page is owned by whoever wrote it, an editor's is filed under the
  parent's owner as a draft. Who may EDIT one is the parent's "Who can edit"
  choice, exactly as for its characters. See the wiki-page waterfall under
  approved editing.
- `GET /assets/art|collections|scripts|tokens|pages|news|avatars/*` is served
  **from R2
  first**, falling back to committed files (`avatars/` is R2-only: profile
  pictures, uploaded via `/api/account/avatar`, never via `/api/upload`; so is
  `starlit/` and `fridge/`, the galleries' files, written only by
  `/api/starlit`, and `library/`, a saved script's logo and background,
  written only by `/api/my-scripts/image`).
- `/api/*` — auth (signup/login/Discord OAuth/password reset), account
  management, content writes (`/api/character|collection|script|publish|
  delete|upload`), direct messages (`/api/messages*` — user↔user DMs backing
  the `/messages` page), **modmail** (`/api/contact`, `/api/contact/thread`,
  `/api/contact/reply` — the member's side; `/api/admin/messages`,
  `/api/admin/message-thread`, `/api/admin/message` — the admins' side), **comments** (`/api/comments*` — the comment section on
  every character/script/collection/news/wiki page),
  **message images** (`/api/attachment` — one image for a comment or a modmail
  message; the KEY IS MINTED SERVER-SIDE, unlike `/api/upload`),
  **the Galleries** (`/api/starlit` and `/api/admin/starlit-uploaders`, both
  taking a gallery id; see "The Galleries"),
  **`GET /api/boot`** (the one call `site.js` makes on every page: the
  system-text overrides AND the announcement together — they were two
  requests per page view; `/api/site-text` and `/api/announcement` stay for
  the editors. One D1 round trip, no schema writes, and an ETag; it is still
  `max-age=0, must-revalidate`, because a text edit or a new banner must show
  on the next load, so a match is a bodiless 304 rather than a skipped
  request), **`GET /api/search-index`** (the site search's creators,
  users, wiki pages and news — see "Site search"),
  **`GET /api/admin/thumb-missing`** (the dashboard's "Card
  thumbnails" scan, see "Caching"),
  **wiki pages** (`/api/wiki-page`, `/api/wiki-pages`), **news** (`/api/news*`,
  `/api/admin/news`), **jinxes** (`GET /api/jinxes` for the whole edge list,
  `POST /api/jinx` to add/edit/remove one), **Bloodstar import**
  (`GET /api/bloodstar` reads a project on Bloodstar, `POST /api/bloodstar`
  reads a pasted script JSON into the same shape, `POST
  /api/bloodstar-art` copies one of its images into R2), admin tools
  (dashboard, full activity log, report, revisions/rollback, comment
  moderation, Curata, wiki lock, backup, seed), plus the public page
  history (`/api/page-history`, `/api/page-revision`), owner rollback
  (`/api/page-rollback`) and suggested edits (`/api/suggest`,
  `/api/suggestions`, `/api/suggestion`); see "Public editing" below.
  Writes are ownership-checked (`owner_id`, admins bypass). All routes are
  listed in the header comment of `worker/worker.js`.
  **`POST /api/report-broken-link` is the one write that does not need a
  login**: it is the 404 page's report box, and the person following a dead
  link off Discord is the least likely of anyone to have an account. It writes
  a `messages` row like `/api/contact` (same dashboard inbox) with
  `user_id NULL`, which the inbox already renders as unrepliable; the form asks
  for a handle or an email in the body instead. Rate-limited per IP.
  A character's **identity** and its R2 art slot are both derived from its
  name, so both editors **and the mass uploader** ask `GET /api/slug-check`
  before uploading anything and take the first free one automatically, in the
  wiki's existing duplicate style (`illusionist-megalomania`, `witcher-odyssey`,
  then `-2`, `-3`). That identity is **not** the URL — see "Character identity
  vs address" below; the reader-facing address is `/c/{set}/{character}` and
  the Worker derives it on save. An identity only *parked* by a redirect to a
  live page (or a live page's flat old address) counts as taken, and a new
  identity never starts with `off-` (the official-roster prefix in script
  rosters): "Off-Kilter" is offered `offkilter`. `identityParked()` /
  `officialPrefixed()` are the one test, asked by the check and refused by
  `/api/character` on a create. The Worker is still the enforcer — the check
  only decides which slug the editor asks for.
  `mass-upload.html` passes the identities **its own run** has claimed and
  not saved yet as `&avoid=a,b,…`, which the check counts as taken, so two
  characters with the same name in one file get two pages instead of the
  second overwriting the first.
  **A new character never lands on an existing page, your own included**, and a
  check that fails (a 503, no connection) stops the save with a message: a
  guessed address could be a page you already have. Same rule in every editor
  and in Grimoire Forge.
  **Scripts and collections work the same way** (`publish-script.html`,
  `publish-collection.html`), with one difference: a page being *created*
  never lands on an existing URL, **not even one of your own**. There is no
  rename for these two — the URL is fixed once created and an edit carries
  `EDIT_SLUG`/`EDIT_KEY` — so a name that matches a page you already have
  means a second page, never a silent overwrite of the first (grimforge's
  "+ Add to Drafts" is strict for the same reason). The save says so when it
  happens. For **collections the key is the kebab `id`, not the PK slug**, so
  `/api/slug-check` resolves them through `findCollectionRow()` and counts
  both ids and PK slugs as taken — matching how `/api/collection` resolves a
  write. Checking only the PK would call a legacy id free and the save would
  then refuse it.
- **Creator pages are one page on two keys.** `/u/{username}` (an account) and
  `/author?a={name}` (the free-text `creator` field) both serve `profile.html`,
  which asks `GET /api/user?u=` or `?a=`. A name that belongs to an account
  302-redirects from `/author?a=` to `/u/{username}`; a name with no account
  renders in place, because half the wiki was bulk-imported under names that
  never had a login. See "Creator identity" below.
- `/random`, `/sitemap.xml`, and `/script-view?s=` (OG-meta injection) are also
  Worker routes.
- **`/all-characters`, `/team?t=` and `/tag?t=` arrive with their first screen
  of cards in the HTML** (`worker/list-pages.js`): the static page, with the
  first 48 cards, the section headings, the counts and (All Characters) the
  filter box already drawn, through the SAME functions the browser draws
  with (`char-filters.js`: `card()`, `barHTML()`, `sections()`,
  `batchedHTML()`), so the browser adopts the cards instead of redrawing
  them. The full grid feed is fetched once the page is idle or the reader
  does anything (`mountCardBatches.whenNeeded`); until then the filter box is
  greyed out (`cf-loading`) and a chip tapped or a Sort/Group picked is
  queued and applied when the list lands. What the server cannot reproduce
  exactly — `?collection=`, `?favorites=1` (the reader's own), an unknown
  team, a tag with no characters — returns null and the static page is
  served, which still draws everything in the browser. Team and tag cards
  are char-filters.js's card, so they carry the Curata wreath / Partial
  label All Characters always had.
  **The 181 official characters are listed beside the homebrew ones** on
  All Characters, /team, /tag (and /tags' counts), /search, the top-bar
  search and /favorites: `OfficialRoles.cards()` over
  `buildOfficialRoles(roles.json)`, always first in the list, loaded in the
  browser by `BotcData.officials()`, with the tags in
  `assets/official-tags.js` (settled by hand from the suggester's wording
  cues, the Chinese wiki and Lady Mist's spreadsheet; edit freely). Icon
  from `icons-sm/`, "View Character" opening the official wiki in a new tab,
  an "Official" box on the name (`classifyCharacter()` answers 'official',
  never Partial), the heart and Add to Script like any card, credited to The
  Pandemonium Institute, and a Source chip "Official". `/api/favorite`
  saves an `off-{id}` slug against the roster (no row), and a saved
  script's official characters count in `characterSlugs`. The server's
  first screens draw them too (`h.officialRoles`); if roles.json will not
  load it serves the static page rather than a first screen the browser
  would not match. A `?collection=` view leaves them out. They are NOT in
  the grid feed itself, on purpose: the homepage counts, Recently Added,
  Featured, /random and the tag suggester all read it.
- **Site search**: the top-bar box on every page previews the best matches of
  every kind; Enter opens **`/search?q=`** (the static `search.html`), the full
  results with a tab per kind and the All Characters filter. Both run the same
  engine, `assets/search-core.js`, in the browser, over the three browse feeds
  plus **`GET /api/search-index`** (creators, users, wiki pages, news). See
  "Site search" below.

## Repo map

```
worker/worker.js       The Worker: data endpoints, auth, SSR, uploads, backup cron
worker/argon2.js       Argon2id, the password hash: the one door to the vendored
                       WebAssembly in worker/vendor/argon2/ (see its README,
                       and "Account security").
worker/list-pages.js   The first screen of /all-characters, /team and /tag,
                       drawn into the static page from the grid feed with
                       char-filters.js (see the architecture notes). Returns
                       null for anything it cannot draw exactly; the route
                       then serves the static page.
worker/autotag.js      Tag suggestions through Workers AI (env.AI), and the
                       admins' answer key (tag_checks). See "Tag suggestions"
                       below.
worker/official-tags.js  The official characters with tags, for the tag
                       suggester's examples. Generated, never hand-edited:
                       `NODE_USE_ENV_PROXY=1 node migration/make-official-tags.mjs`
                       (reads the Chinese official wiki's ability categories
                       and assets/roles.json; its header says how they map).
worker/bloodstar.js    Reading a Bloodstar project (script.json + almanac.html)
                       into this wiki's shapes. Worker-only — Workers have no
                       DOMParser, so the almanac is scanned rather than parsed.
                       Also reads a pasted script JSON into the same bundle.
                       See "Mass Import" below.
worker/home-page.js    The server-rendered homepage: tile/card markup and the
                       region filler over index.html (see "The homepage (SSR)").
                       worker/home-data.js builds the snapshot it draws from.
wrangler.toml          Worker config: D1/KV/R2 bindings, run_worker_first, cron
_headers               Cache rules for static assets. Matching rules COMBINE
                       (same header -> values joined with a comma), so an
                       immutable rule must `! Cache-Control` first — see
                       Gotcha 14. Also the Link preload header for the pages.
.assetsignore          Files excluded from asset upload — CRITICAL, see Gotchas
assets/
  styles.css           Shared reading styles. editor.css is loaded by tool/editor
                       pages; comments.css is loaded with deferred comments.
                       Holds the generated colour table (light and dark) and,
                       at its end, the hand-written dark rules. See "Dark mode".
  data.js              Shared parsed public feeds and versioned asset loaders,
                       plus root() — the page's link prefix, and the single
                       source of truth for it (see "Character identity vs
                       address"). Never trust the first stylesheet in the
                       document to be ours. Also boot() (the one /api/boot
                       request), me() (the one "who is reading" answer, gated
                       on the botc_li login hint) and the early announcement
                       bar — see "Caching" (4).
                       keep(key, get, {store}) is the one way a page keeps
                       state for Back and a reload: merged into
                       history.state on pagehide (key botcKeep), and with
                       `store` also in localStorage for the next visit.
                       Every filter box uses it (card-filters.js on its own,
                       scripts.html, all-collections.html, all-characters).
                       Kept between visits: All Characters (botc_filters_ac,
                       not under ?collection= / ?favorites=) and the Script
                       Builder sidebar (botc_filters_sb) only, filters, Sort
                       and Group, never favorite lists or scroll; a default
                       state removes the key. jumpTo(y) scrolls with the
                       smooth scroll-behavior switched off: every restore
                       after Back goes through it, or the page glides down
                       from the top.
  reader.js            Gallery, title fitting, JSON toggle/copy. SSR readers load
                       this without the full rendering/export library.
  viewport.js          Bounded character-card batches on viewport approach.
                       Under each grid a spacer holds the height of the cards
                       not drawn yet (measured from the drawn rows), with the
                       "Show more" button under it, so a batch fills space
                       that was already there and nothing below moves; and
                       each section gets a matching contain-intrinsic-size.
                       Drawn ≤24 cards per animation frame within 1500px,
                       plus idle look-ahead; never inside an observer
                       callback (Group changes used to draw several sections
                       in one long task). `adopt` keeps server-drawn cards;
                       `.reserve()` sizes server spacers before data;
                       `.whenNeeded()` decides when a server-drawn page
                       fetches its list. Shared with /search.
  reading-lazy.js      Comments on approach, click or comment-anchor navigation.
  page-viewer.js       Private editing controls for cached published pages.
  site.js              Shared topbar behavior: search preview, mobile nav,
                       script-count badge, Tools + Create + Account link injection.
                       Every page with a topbar loads this — never inline-copy it.
                       It also keeps the reader's place on Back or a reload:
                       the scroll goes into the history entry (botcY) on
                       pagehide and is put back once a page that draws its
                       list late is tall enough. A page that keeps its own
                       place (all-characters, /search: filters too) sets
                       history.scrollRestoration = 'manual' and is skipped.
                       The homepage is the opposite: Back to it always opens
                       at the top (owner's call), bfcache restores included.
                       The nav entry is "Tools" (→ /tools), NOT "Token Tool":
                       change it here and every page's top bar and hamburger
                       follow, because no page hardcodes it.
                       The hamburger menu is position:fixed and hangs off the
                       bar's BOTTOM edge (getBoundingClientRect().bottom, re-run
                       on scroll while open), never its height: a DRAFT bar,
                       the Partial notice or the announcement sits above the
                       bar in the flow, and measured by height the open menu
                       covered the whole bar, hamburger included. It also
                       stamps `translate="no"` on .topbar and .nav-dropdown:
                       Chrome's translator re-wraps a run of inline siblings
                       as one sentence and moves the tags, which turned the
                       injected Random Character / Edit / My Account rows
                       into one wrapped line with the dice on its own and an
                       empty Edit box. Set here rather than in the markup so
                       every page gets it from one line (the topbar markup
                       is hand-copied per page).
  render.js            Shared character renderer + official-schema JSON builder.
                       Used by create/edit previews AND imported by the Worker
                       for SSR, so it must stay browser+module compatible with
                       no DOM at top level. Takes the wiki text engine through
                       init(WikiRender), and has TWO doors into it — see
                       "Formatting on a character page" below. inlineText() is
                       the whole inline mark set, for `pronunciation`, jinx
                       rule text and the info box's `translatedBy` / `iconBy`.
                       inlineLinks() is the links-only subset, for the almanac
                       prose itself. plainText() takes the marks back out for
                       the official-schema JSON. Without the engine every one
                       of them still renders, escaped and unformatted (the
                       prose falls back to tok()), never raw.
                       Also owns buildCreditsFabled() — the botchomebrew.wiki
                       credits Fabled the Script Builder appends to its exports
                       (see script.html below) — and artVersions(), the single
                       answer to "what icons does this character have" (see
                       "A character's three icons" below).
  art-thumb.js         Card thumbnails and display copies, browser side:
                       ArtThumb.upload(artKey, src) makes the 192px WebP
                       twin of a character's art (thumb/{file}.webp) and its
                       full-size WebP DISPLAY copy (media/full/art/{file}.webp,
                       bound to the original's ETag, read with one HEAD), and
                       a banner's 320/640/1280 sizes — never enlarged. Mounted
                       by every page that uploads art (create, edit,
                       mass-upload, normalize-icons, iconforge,
                       publish-script/-collection) and by the dashboard's
                       backfill card. Fire and forget; WebP or nothing. See
                       "Caching", part 3.
  thumb/               The committed thumbnails of the committed art
                       (assets/art/x.png -> assets/thumb/x.png.webp) plus
                       manifest.json. Generated, never hand-edited:
                       `node migration/optimize-images.js thumbs`.
  fonts/README.md      Which fonts are self-hosted and why there is no Google
                       Fonts @import any more; how to refresh the woff2 files.
  range-type.js        A typed number for every slider: loaded (defer) by
                       the tool and editor pages, it finds each range input
                       (a MutationObserver catches ones built later) and
                       hides its readout behind a text box showing the same
                       words, or adds a box where there is none. Enter sets
                       the slider and fires input + change, so the tools'
                       own listeners run. A tool whose readout is not the
                       raw value (96% for 0.96) sets `rtFmt` on the slider
                       to its formatter and the typed number is mapped back
                       through it (Fancy Scripts, Icon Forge, Token Tool).
                       Colour hue strips are skipped (`data-no-type` too).
  art-labels.js        Names the three art slots for the team being written:
                       a traveller's are its unaligned, good and evil tokens,
                       and slot three is drawn for a traveller alone. Mounted
                       by create.html AND edit.html so the two cannot drift,
                       and NOT part of redesign-create.js, whose contract is
                       layout — a field labelled wrongly is worse than a field
                       laid out plainly. Exports window.refreshArtLabels(),
                       which edit.html's populateForm has to call: it sets
                       #team by assigning .value, which fires no event, so a
                       listener alone leaves an existing traveller's slots
                       reading "Alternate art".
  official-jinxes.json Jinxes between two OFFICIAL characters, for the opt-in
                       base-game layer on /jinxes. Generated, partial, with a
                       `source` field inside; same treatment as night-order.json.
  suggest.js           mountSuggest(input, {source}): type-ahead on a plain text
                       field. The admin dashboard mounts it on EVERY box that
                       wants a slug, a username, a creator or a tag, so
                       moderation stops being a matter of typing a slug from
                       memory. Deliberately not a <datalist>: these fields post
                       a slug while the thing a person recalls is the name, and
                       the filter here reads both. Nothing is forced — text
                       that matches nothing stands, because the page may be a
                       minute old. Shares its drop-down skin with jinx-picker
                       (.sg-*/.jx-* in styles.css); its list hangs off <body>
                       at a fixed position so mounting it cannot move the flex
                       row the field sits in.
  jinx-picker.js       The "Jinxed character" search box: one combobox over the
                       official roster AND this wiki's, mounted on a field with
                       mountJinxPicker(). Records WHICH character was picked
                       (`slug` for one of ours, `id` for an official one) so the
                       jinx no longer depends on the typed name matching later.
                       Shaped like night-order-picker.js on purpose. Used by
                       create.html, edit.html and /jinxes.
  jinx-graph.js        The relationship map on /jinxes: hand-rolled SVG plus a
                       small spring layout, no library and no CDN. Positions are
                       seeded from a hash of the node id so the map looks the
                       same every visit, and the simulation runs a fixed number
                       of ticks and STOPS rather than animating forever. Read the
                       header before touching the physics: REPEL_CAP, the
                       DRAG_SLOP threshold and MIN_ICON_PX all exist because of
                       specific bugs. NODE_GAP/LINK_REST set how far apart the
                       icons sit; MIN_ICON_PX stops the opening view zooming out
                       past legibility (fitting 172 nodes to a phone gives 8px
                       icons), so the map may overflow and pan; "Fit all" is
                       the deliberate way to see the whole shape. Every node
                       keeps its computed homeX/homeY so resetLayout() can undo
                       dragging without re-running the simulation. Link mode
                       (setLinkMode + onPair) reuses the ordinary click to pick
                       two characters. A long press or two-finger gesture would
                       be both harder to find and easier to hit by accident.
  charpage.js          /c/ page enhancements (edit button, add-to-script/token,
                       and the Favorite button — see favorites.js). The three
                       stacked buttons share one skin — .tog-ico (an outline
                       glyph, filled when on) + .tog-pop (the swell) in
                       styles.css — so they look and move as one set. The
                       script and token glyphs come from card-actions.js
                       (CardActions.glyph), which loads before it.
  card-actions.js      The two small quick-action buttons (heart = Favorites,
                       page = Add to Script) under the icon of EVERY character
                       card and row: All Characters, team, tag, collection and
                       creator rosters (+ pinned characters), /favorites, a
                       script page's roster, the homepage's Featured Character
                       and Recently Added, and the top-bar search results.
                       Bare icons stacked under the card's icon; boxed and
                       side by side in the search results; on the Featured
                       card, beside the creator's name; on Recently Added,
                       side by side under the team name (see "Favorites").
                       Browser + Worker: slotHTML(c) prints an EMPTY
                       <span class="cq" data-cq-slug> (nothing for a draft or
                       a row with no slug; an official 'off-' one gets one),
                       which the
                       renderers wrap with the icon in a .card-side column;
                       render-page.js gets it through PageRender.
                       setCardActions() in worker.js. The browser half fills
                       every slot (a MutationObserver — cards arrive in batches,
                       filters move them, search rebuilds per keystroke),
                       paints saved/on state and answers clicks with ONE
                       capture-phase listener that stops the card's link from
                       following. Same stores as the /c/ info card: botc_script
                       (localStorage) and the account's favorites through
                       favorites.js, which it needs for the heart glyph and
                       fetches itself where a page lacks it. Printed empty
                       because published /s/ and /collection/ HTML is shared
                       cache and the heart glyph lives in favorites.js; the
                       CSS gives the empty slot its height so nothing moves.
                       site.js fetches favorites.js + card-actions.js with the
                       search feeds on pages that have neither. Fires
                       'botc-script-change', which script.html redraws on.
  creators.js          Creator marks: the legacy name->glyph table, the live
                       registry (setMarks/load), markKey/markProblem (the
                       glyph rules, shared with the Worker), markHTML (the ONE
                       way a mark is drawn, tooltip included), splitCreators.
                       Browser + Worker. See "Creator marks".
  mark-editor.js       "Your Creator Mark" on the account page (account#mark).
  favorites.js         Favorites, the browser half: ONE module for the button
                       on a character page (charpage.js), the one on a script
                       or collection page (pageview.js), the Favorites chip
                       in every filter box and the account page, so they all
                       read and write one list. Talks to /api/favorites and
                       /api/favorite; caches the lists in sessionStorage
                       (botc_favs:*) for two minutes and patches the cache on
                       a toggle. Logged-out readers cost no request at all.
                       Loaded BEFORE charpage.js / pageview.js / card-filters.js
                       / card-actions.js wherever those mount something of it.
                       See "Favorites".
  tags.js              Canonical tag list + descriptions + hover tooltips +
                       tag-picker builder. Adding a tag = edit ONLY this file.
                       A description of '' is a tag with no hover box,
                       which is not the same as a tag nothing knows about.
                       Browser + Worker (module.exports): the /tag page's
                       server-drawn hero reads describeTag() from it.
                       A tag NOT in this list is still kept on a page that has
                       one: both editors hold it aside and write it back after
                       the picked tags, because the hidden field is rebuilt
                       from the buttons and a stored tag with no button used to
                       be dropped the moment the page was opened — which is
                       every affected page for the minutes between a tag being
                       renamed in D1 and the new tags.js reaching the site.
                       Tag names may contain '/' (Win/Loss Condition): the
                       links encodeURIComponent it, and the title-caser is
                       spelled /(^|[\s\-\/])[a-z]/ in FIVE places (render.js,
                       card-filters.js, all-characters/tag/tags.html) so
                       'win/loss condition' comes back as 'Win/Loss Condition'
                       and still finds its description.
                       The chips' CSS (.tag-pick-btn) is in styles.css, not in
                       the pages: it was hand-copied into create.html and
                       edit.html, so the old Bloodstar importer — the third page to use the
                       widget — rendered bare browser buttons with no selected
                       state, and no way to see which tag was about to be
                       assigned.
  render-page.js       Shared script+collection page renderer (synopsis, gameplay,
                       roster, jinxes, night order, credits, infobox, JSON export,
                       theming). Browser+Worker like render.js; init(Render) injects
                       render.js's exports. resolveCollectionMembers() (hybrid
                       match[]/include[]/exclude[]), sortCollectionMembers()
                       (the roster order — team first, then the author's
                       `order[]`, then name; the single source of truth, used by
                       the page AND by publish-collection.html so the editor's
                       list IS the page's list), sanitizeTheme(), FONT_PRESETS.
                       Also renderRosterCards() + filterBoxHTML(), reused by the
                       creator page so its cards match a collection page's.
  search-core.js       THE SEARCH ENGINE — folding (ö ō ø all read as o),
                       the word index, typo tolerance, ranking, highlighting
                       (mark()) and load(), which fetches the feeds and builds
                       once per page — in ~8 ms slices (createIndexAsync), so
                       the build never holds a phone's main thread for a
                       quarter of a second. Browser + Node, no DOM at top level.
                       Used by site.js (the top-bar preview, loaded on first
                       touch) and search-page.js. See "Site search".
  search-page.js       The /search page: tabs, sections, tiles, URL state.
  did-you-mean.js      The 404 page's "Did you mean…" matcher (edit distance,
                       prefix rule, 0.62 threshold), shared by 404.html and
                       the Worker's /api/did-you-mean so the two cannot score
                       an address differently. Browser + Worker.
  char-filters.js      The All Characters filter box (team/tag/source/status
                       chips, a creator search whose matches drop down under
                       it with each creator's mark, picked creators as
                       chips, Sort, Group) as a module over an ARRAY
                       of characters, plus the character card itself.
                       all-characters.html and /search both mount it;
                       team.html and tag.html draw its card. Browser AND
                       Worker (no DOM at top level; the Worker passes
                       Classify/CardActions/splitCreators through init()):
                       worker/list-pages.js draws the first screen with the
                       same card(), barHTML(), applyState(), sections() and
                       batchedHTML(), and the browser adopts it when
                       layoutSig() matches. Change the card or the bar here
                       and both halves follow.
                       card-filters.js is the other filter box: it filters
                       cards already in the DOM (collection and creator pages).
                       Tags combine by the "Tag [all of / any of / only
                       one of]" select in the Tag label (`tagMode`, both
                       filter boxes). **Official is a Status chip**, not a
                       Source one. The Status chips (Partial, Curata,
                       Official) are 3-state like Team: once = only these
                       (two on keep either), twice = struck out, three
                       times = off (`partial`/`curata`/`official` 1/-1/0).
                       Sort also offers **SAO** wherever sao.js is loaded
                       (all-characters, /search; the Worker hands
                       saoCompare to init()).
                       **Common Terms** is a search box like Creator's:
                       COMMON_TERMS (the SAO sheet's openings) in the
                       drop-down, anything typed can be picked too.
                       hasTerm(): a listed term is a whole phrase ("Each
                       night" is not "Each night*", "(*)" takes either), a
                       typed one matches from a word's start. Picked terms
                       must all be in the ability. 3-state chips.
                       **There is one filter box.** card-filters.js is only
                       an adapter over this one (see its entry).
                       Sort is TWO boxes in both filter boxes: what (Name,
                       Date added, Ability length — plus Best match, Page
                       order, SAO where they apply) and an Order box,
                       Ascending / Descending. Picking a sort resets the
                       direction to how that sort is usually read (A–Z,
                       newest first, shortest first); Best match greys it
                       out. Group adds "By author": one section per
                       FIRST-named credit, A–Z, uncredited last, so a
                       co-credited card appears once and counts add up.
                       And "By script or collection": CharFilters.makeSetOf()
                       files a character the way characterQualifier() files
                       its ADDRESS — a collection named in "Appears in", a
                       script named there, the typed set even with no page,
                       a collection listing it by hand, then a script roster
                       — so the section a card lands in is the set its URL is
                       under. card-filters.js reads `data-set` instead
                       (render-page.js writes it from the "Appears in" line,
                       which is why /api/user now runs
                       applyCollectionAppearsIn()); it has no script rosters,
                       so there a roster-only character is "Not in a script
                       or collection". Each option is offered only when the
                       cards fall into more than one group.
                       CharFilters.sections(list, group, setOf) is the one
                       layout both all-characters.html and /search draw
                       through.
  card-filters.js      NOT a second filter box any more: it reads cards
                       already in the DOM into rows (data-* attributes, the
                       ability's text) and mounts char-filters.js's box over
                       them, then hides, re-orders and regroups the cards.
                       Pages load char-filters.js before it. Script pages
                       mount it too, over the roster rows (#sv-roster, Page
                       order first; filterAttrs() in render-page.js writes
                       the rows' and the cards' data-*). What follows
                       describes what the box does on those pages.
                       The Script Builder does NOT use it: its panel mounts
                       char-filters.js directly over the character list
                       (see "The Script Builder").
                       The collapsed filter box (3-state team/tag chips, Hide
                       Partial, Curata only, creator, sort). Sort offers Page
                       order / A–Z / Z–A / Recently added / Steven Approved
                       Order; SAO needs sao.js loaded first or the option is not
                       built, and it reads the ability off the card rather than
                       a repeated data-* attribute. On a grid of 400+
                       cards the search box waits for a 160 ms pause in the
                       typing before it filters (each pass re-lays out every
                       row, and on the Script Builder's 3,700 keystrokes
                       queued behind each other); the returned flush() runs
                       a waiting pass at once, and apply() always reads the
                       box. mountCardFilters()
                       wires one box to one grid; auto-mounts on SSR collection
                       pages with defaultSort:'page' so the author's arranged
                       order is what a reader sees first, and profile.html
                       mounts its own (no page order there — the creator feed is
                       newest-first, so it stays on A–Z). Reads the card
                       data-* attributes renderRosterCards() writes — one filter
                       implementation, not one per page.
                       A **Group** select (By team / All together) sits beside
                       Sort on the renderRosterCards grids when there is more
                       than one team: All together moves every card into one
                       `.cf-flat` grid built above the team sections, so the
                       sort runs across the whole roster; By team puts each
                       card back in its own section. Not offered where the
                       caller passes its own sectionSel (the Script Builder)
                       or groupChoice: false. Kept for Back like the rest
                       of the box (BotcData.keep); between visits only where
                       the caller passes `store` (the Script Builder).
  jinx-editor.js       One script's jinxes: switch off one the characters
                       carry, or write one only this script has. Stores
                       `jinxEdits{off[],add[]}` and resolves through
                       PageRender.scriptJinxes, which the page and the export
                       also go through. Mounted by script.html and
                       publish-script.html.
  night-order-editor.js  The two night lists, arranged by hand: drag a row
                       (pointer events, so mouse and touch are one path) or use
                       ▲▼. Mounted by script.html AND publish-script.html over
                       PageRender.nightItems, so both write the same
                       `nightOrder` and neither can disagree with the page. The
                       dragged row leaves the flow (position:fixed) and a
                       placeholder holds its slot; lifting it but leaving it
                       IN the flow re-shifts the rows under the pointer on
                       every insert and walks the wrong character to the
                       bottom. On a phone the drag starts from the grip so the
                       list can still be scrolled with a finger.
  ui-icons.js          The interface icons, as inline SVG drawn in
                       currentColor — so a mark is the colour of the text it
                       sits in and a new paper tone needs no icon work. Two
                       doors on one set of path data: UIIcons.svg(name) for
                       markup built in JS, and UIIcons.paint(root), which
                       fills the <i class="sbi-i" data-icon="name"> the
                       static pages write. Used by the Script Builder and
                       its widgets; the rest of the site uses the CSS
                       .ico-{name} set in styles.css (see "Frontend
                       conventions"). NO EMOJI anywhere in the interface.
  script-builder.js    The Script Builder's controller (script.html is the
                       markup). Selection, the roster, undo/redo, the shape,
                       the Analyse tab, the saved-script library,
                       export/import/share/print, the peek card, the details
                       form and the panel all live here. Its header explains
                       the performance rules it is built around — read them
                       before adding anything to a click path.
  script-builder-view.js  The builder's VIEW settings: the schema of every
                       "how it is drawn" setting (layout, columns, sizes, what
                       a row shows, panel side...), the normaliser, apply()
                       (settings -> custom properties / attributes / classes
                       on #sbx, so most cost no re-render) and the popover
                       the schema builds. A new setting is one schema row
                       plus the CSS that reads it. See "The Script Builder".
  script-art.js        The Script Builder's logo and background makers
                       (Export -> Make one). See "The Script Builder".
  script-builder-tools.js  The builder's PURE half: the script's shape and
                       the random fill that reaches it, the Analyse tab's
                       reading, the player-count seating table, the text
                       formats. No DOM, no fetch — node --check-able and
                       tested by migration/script-builder-test.mjs.
  classify.js          Partial / Standard / Curata rules — SINGLE SOURCE OF
                       TRUTH. hasIcon/hasAlmanac/isPartial/classifyPage, the
                       badge builder, and the Curata weighting used by
                       Featured, /random and the homepage strips. Browser+Worker.
  attach.js            Images on a message — BOTH halves, so a comment and a
                       modmail reply cannot show one differently:
                       mountAttach() is the picker (uploads on pick, not on
                       send, because the API stores PATHS and a phone should
                       do the slow part while you are still typing) and
                       attachmentsHTML() is the gallery. Loaded beside
                       comments.js by every SSR page that mounts it, and by
                       account.html + dashboard.html for modmail. Shrinks to
                       1600px before uploading; GIFs are passed through
                       untouched, or a canvas would keep frame one and throw
                       the animation away. The server keeps 5 MB per image,
                       so a file that cannot be shrunk (a GIF, or a browser
                       with no createImageBitmap) is held to 5 MB before the
                       upload starts, a photo may be picked up to 20 MB, and
                       the shrunk result is measured again before sending (a
                       PNG still over 5 MB at 1600px goes as JPEG). See "Images on a message" below.
  comments.js          Comment section widget for /c/, /s/, /collection/, /news/
                       and /p/ (reads window.PAGE_TYPE + PAGE_SLUG), incl. the
                       one-time "be respectful" agreement modal and the
                       "new since you last looked" dot (per page, per browser,
                       localStorage botc_cmt_seen; nothing is new on a first
                       visit, your own comments never are, and the mark
                       advances once the section has been on screen).
  render-wiki.js       THE TEXT ENGINE — single source of truth for the wiki
                       markup subset (headings, lists, tables, quotes, rules,
                       images — |left/|right/|center/|wide and a size,
                       |300, |50% or |small/|medium/|large, which becomes
                       an inline width only from a number it parsed —
                       ::: callouts, [toc], **bold**, *italic*,
                       {{i|italic}}, `code`,
                       ~~strike~~, [label](url), [[Character Name]] — which
                       resolves official-first, all-caps as a token pill, see
                       "Formatting on a character page" — {{red|Imp}} /
                       {{blue|Undertaker}} and the per-team colour marks
                       {{townsfolk|…}}…{{loric|…}}) plus the
                       /p/ page layout, the contents box, custom boxes and the
                       fact box. Escapes first, whitelists hrefs and image
                       paths — nothing a writer types can become raw HTML
                       (typed HTML tags are rebuilt from a whitelist, see
                       Gotcha 10).
                       inlineFormat(text, {marks:'links'}) is the restricted
                       subset character pages use — see "Formatting on a
                       character page"; plainText() is the same marks taken
                       back out, for text that has to leave as plain prose.
                       safeHref() takes http(s), mailto, site-relative AND a
                       bare domain ('example.com' -> https), because writers
                       type those constantly and used to get a link to a wiki
                       page that does not exist. The domain test is narrow on
                       purpose: dotted labels ending in a letters-only suffix
                       that is not a file extension, so 'scripts', 'c/slug'
                       and a stray 'page.html' all stay site-relative.
                       Browser + Worker. Used by /p/, news, custom boxes and
                       (through render-news) the announcement banner.
  render-news.js       News article shape (head, hero, cards) around
                       render-wiki.js; re-exports inlineFormat() because
                       site.js lazy-loads it for links in announcements.
                       In the Worker it gets the engine through init().
  export-ids-editor.js The "Character IDs in the JSON export" control (mode +
                       your own prefix/suffix), mounted by publish-script.html
                       AND publish-collection.html so the two page types cannot
                       store the setting differently. Its live sample is a
                       character off the page's OWN roster qualified by that
                       page, because a mode name means nothing beside the id it
                       produces. See "The id a character exports under" below.
  unsaved.js           "Leave without saving?" on the editors: Unsaved.watch(read).
                       Warns only after a real tap or key AND a difference
                       from the last save; mark() at the start of a save keeps
                       what was typed while it was in flight.
  approved-editors.js  The "who else may edit this page" list, mounted by all
                       four editors (create/edit/publish-script/-collection) so
                       the three page types cannot drift. Stores what the Worker
                       stores: {id, username} per account, the id being the
                       authority. Confirms a typed handle through
                       /api/account-lookup; the Worker resolves the list again
                       on save regardless, so the lookup is a courtesy, never
                       the check. See "Approved editing".
  importer.js          The rules behind /mass-upload, the one importer: who
                       becomes what (plan), the character fields (character),
                       what a re-import keeps (merge, artPlan), the jinxes
                       from either source shape, the roster, the night order
                       and the script/collection page (setPage, mergeSetPage).
                       No DOM, no fetch; migration/tests/importer.test.mjs
                       runs it in a vm against the real buildBundle(). See
                       "Mass Import" below.
  editor-notices.js    Post-save modals for create/edit: "this page is Partial"
                       and "saved as a draft because there's no icon".
  char-preview.js      The live preview iframe on create.html + edit.html.
                       Written ONCE and then patched in place (only <main>'s
                       contents are replaced): assigning `srcdoc` per keystroke
                       reloads the frame, which flashed the frame's dark
                       background black on every edit and threw away the
                       preview's scroll position. The in-frame script keeps the
                       JSON box, the jinx dropdown and the title fit working;
                       __cpFit() is re-run after each repaint. Browser only.
  char-snapshot.js     The "Snapshot" button on both character editors AND on
                       every /c/ page (a square camera button in the info
                       card's corner, beside Copy link, which then shrinks to
                       its icon; charpage.js answers it by loading
                       render-wiki/render/creators/qr/this file and roles.json
                       on the first press and reading the page through
                       /api/page, which serves a published page to anyone).
                       The page's owner can switch either corner button off
                       in Advanced Options → Page buttons (`hideSnapshot`,
                       `hideCopyLink` on the row's data, stored only when
                       ticked, in CARD_DROP_FIELDS); with Snapshot off, Copy
                       link is the labelled tab it always was. The poster:
                       whole almanac entry drawn onto a CANVAS as one poster —
                       title, the parchment panel (Summary / How to Run / the
                       callout / Examples / Tips / Bluffing / Fighting), then
                       the sidebar (art, information box, a QR square, the
                       jinxes and every custom sidebar box), with the Related
                       ribbons closing the Summary column as on the page and
                       "botchomebrew.wiki" in the bottom corner. Shown as an
                       <img> so it can be right-clicked or long-pressed and
                       copied, with Share (the phone's share sheet, where the
                       browser can share files), Copy image and a Download
                       PNG button naming it {Charactername}_Almanac.png.
                       A settings wheel in the window's head opens: a tick
                       per section the character actually has (SECTIONS —
                       Creator credit and Collection (Appears in) included —
                       plus one per custom box, keyed by its title), Shape (Fit
                       the page, 1:1, 4:5, 9:16, 16:9 — a shape ADDS
                       background round the centred poster, never shrinks
                       or squashes it) and Size (Small 1600px longest side,
                       Standard 2x within 9 MP, Large 3x within 16 MP, the
                       phone canvas limit). A hidden section is emptied out
                       of a COPY of the character before layout
                       (applyHidden), so nothing else knows about the wheel.
                       Choices are kept per browser (localStorage
                       botc_snap_opts) and every change rebuilds the picture.
                       Loaded on the first press (BotcData.script, with
                       qr.js), never with the editor. The QR goes on a
                       PUBLISHED page only — a draft's address 404s for
                       whoever scans it — and its address is printed under
                       it. Fonts, colours and marks follow styles.css by
                       hand (FAM / C / MARK_COLOR / RIBBON): a new colour
                       mark or a font change on the page needs a line here
                       too, or the poster draws it plain.
                       Three things about it are load-bearing. The marks go
                       through render-wiki.js — the same inlineFormat() call
                       the page makes, in the same links-only mode — and the
                       HTML it returns is walked into styled runs, so there is
                       no second mark parser to drift and *asterisks* stay
                       safe. A picture on another host is fetched with
                       crossOrigin and DROPPED when that fails, because one
                       unreadable image taints the canvas and the whole poster
                       stops being exportable (official icons therefore come
                       from our own icons-sm/ — the modern art — before the
                       CDN, and the OLD-style assets/icons/ copy only last).
                       And the poster is not the page: the jinx dropdown mode,
                       the JSON box and the Curata wreath are interface, so a
                       still image gets the jinx card, the QR and the almanac.
                       Layout is in units of a 1360-wide poster, scaled once at
                       the end to fit MAX_PIXELS (a phone's canvas is capped).
                       The parchment is a list of SECTIONS (the Summary / How
                       to Run columns, Examples, each list); compose() tries
                       every cut between them and keeps the shortest poster:
                       what is above the cut sits beside the sidebar as on the
                       page, what is below runs the full width under it with
                       its items in two balanced columns (twoCols). A cut must
                       save 40 units to be taken, so a short page keeps the
                       page's own layout.
                       Browser only (canvas + DOM); styles are .snap-* in
                       styles.css.
  qr.js                A QR code as a grid of true/false, for that square.
                       Byte mode, error correction M, versions 1-10 — no
                       bundler and no CDN here, so the encoder is the whole
                       dependency. Browser + node;
                       `node migration/qr-selftest.js` decodes its output back
                       out (see "Verifying changes").
  art-normalize.js     The icon standard: trims the transparent margin to
                       find the figure and scales it to ART_FILL (60%) of the
                       591×591 frame — see "Icon size in the official script
                       tool" for why 60 and not more. Runs on every art pick
                       in create/edit and in mass-upload; the "Resize icon"
                       button re-runs it. {ifNeeded:true} answers null for
                       art already on the standard, which is what lets the
                       bulk tool (/normalize-icons) be re-run cheaply;
                       {keepPlaced:true} answers false for art a person
                       placed on the frame themselves (isPlacedFrame), so
                       the bulk run never undoes an Adjust by hand.
                       artTrimBox() (the trim on its own) is exported for
                       art-adjust.js, which reads ART_FILL rather than
                       keeping a copy. Browser only (canvas).
  art-adjust.js        "Adjust by hand": the same frame with the art in your
                       hands. Drag to move (pointer events, so mouse and touch
                       are one path), a slider or a pinch for how much of the
                       token the figure fills, a rotate slider, Start over.
                       Opens on the automatic answer, so every change is a
                       nudge from what Resize would have given you. Both
                       editors pass it the file AS PICKED, not the 600px
                       working copy, so zooming in stays sharp and a second
                       visit re-places the original instead of resizing an
                       already-resized icon. ArtAdjust.open(src) resolves with
                       a 591×591 PNG or null (cancelled), and rejects only
                       when the canvas can't be read back: art hosted on
                       another site taints it, and the editors say so.
                       Styles are .aa-* in styles.css; this file is DOM only.
  redesign-create.css/.js  The shared layout of the two character editors
                       (create.html + edit.html). The JS groups the flat field
                       run into Basics / The Page / Tags sections, folds credits,
                       jinxes, sidebar boxes and custom JSON into an
                       "Advanced Options" panel, and puts the save buttons in a
                       sticky bar; the CSS is scoped to html.create-redesign,
                       which the JS adds only after it has actually restructured
                       the form, so a failed load leaves the plain form behind.
                       Both editors are the same form — change one, change both.
  night-order-picker.js  The "I want the X to act directly after…" search on the
                       wake-priority fields. Offers night-order.json's
                       `meta` steps too: Dusk (0.xxxx, first), Minion Info,
                       Demon Info, and "Just before Dawn" (9998.xxxx). Picking an official character fills
                       the field with that character's night position plus a
                       random four-digit fraction (Poisoner is 33 → 33.5691), so
                       homebrew pages that chose the same anchor still sort
                       apart. Reads assets/night-order.json; pages that fill the
                       fields after load call window.refreshNightOrderPickers().
  night-order.json     Official night-order positions, only characters that wake.
                       Generated from GrayPockets/Released-as-Homebrew (the
                       `source` field inside the file says where); roles.json has
                       no night order, which is why this is separate. Read by
                       night-order-picker.js AND official-roles.js.
  official-roles.js    roles.json + night-order.json -> wiki character objects
                       for the official roster ('off-{id}' slugs). The one
                       conversion, shared by the Worker (SSR /s/ pages),
                       script.html and publish-script.html. It used to be
                       copied per caller, and every copy left firstNight and
                       otherNight at 0 because roles.json has no positions, so
                       official characters were silently absent from a script
                       page's Night Order box. Also cleans `:reminder:` (a
                       token-placement marker with nothing to place in a list)
                       out of the official night reminders. Browser + Worker;
                       the two JSON files are handed in, never fetched here.
                       Also owns officialMatch() — the ONE answer to "is this
                       character an official one", asked by /api/character's
                       guard, the Bloodstar importer and the admin sweep. See
                       "No official characters" below.
  almanac-alt.js       "Alternate Almanac" in Advanced Options on
                       create.html + edit.html. See "The Alternate
                       Almanac" below.
  special-editor.js    The `special[]` repeater on create.html + edit.html — the
                       official schema's per-character behaviour flags ("cannot
                       go in the bag", "show the Storyteller the grimoire"), of
                       which `setup` was long the only one the wiki understood.
                       Anything else was dropped on import and therefore missing
                       from the wiki's own JSON export. Now carried through by
                       mass-upload.html, create.html's JSON autofill and both
                       editors, and validated + exported by render.js
                       (`sanitizeSpecial`, the owner of the shape — the widget
                       only collects). The name box is a datalist, never a
                       closed list: the official vocabulary grows, and a name
                       this repo has never seen still belongs to the character.
                       It is a plain <fieldset>, which is all redesign-create.js
                       needs to file it under Advanced Options.
  sao.js               SAO sort (single source of truth): SAO_PREFIXES, saoCompare,
                       sortRosterSAO(). Used by script.html, publish-script.html,
                       steven-approved-order.html, and safe in the Worker.
  pageview.js          Client enhancements for /s/ and /collection/ SSR pages
                       (edit button, JSON download).
  theme-editor.js      Shared theme-kit form controls (font + color pickers) for
                       publish-script/-collection/-page/-news.html and the
                       account page's Profile Appearance. wire() also builds
                       the deeper layers into <div id="th-more"
                       data-kind="…">: quick styles, every other knob, a live
                       sample and the Custom CSS box. See "Page customization".
  custom-css.js        CustomCSS.clean(): a page's custom stylesheet, cleaned
                       and scoped under .ucss. Browser + Worker. SECURITY-
                       CRITICAL — read its header before touching it.
  custom-url.js        The "Custom URL" field on publish-script/-collection/
                       -page (asks /api/custom-url-check as you type).
  page-preview.js      The live page beside every page editor (script,
                       collection, wiki page, news, and the account page's
                       Profile Appearance): PagePreview.attach() adds the box,
                       mounts it beside the form with splitPreview, and redraws
                       on any input. An iframe with the site's stylesheet at a
                       real 1280px desktop width scaled to the column, or a
                       390px phone (phones open on it); content comes from the
                       same renderScriptPage/renderCollectionPage/
                       renderWikiPage/renderArticle the Worker uses. The
                       creator page preview is the REAL /u/{name}?preview=1 in
                       the frame, re-themed through profile.html's
                       window.__botcApplyTheme, which calls
                       parent.__botcProfileFrame once drawn. "Move things"
                       makes every movable part draggable (pointer events,
                       arrow keys nudge, "Put it back") and stores theme.moves
                       through ThemeEditor.store — see "Page customization".
  wiki-editor.js       Shared editor widgets: the formatting toolbar, the
                       {title, content} custom-box repeater, the fact-box row
                       repeater, grow-with-content textareas, the image picker
                       and loadCharLinks() (feeds [[Name]] links to previews,
                       the official roster first, as the published page does).
                       splitPreview(editor, preview) puts the form and its live
                       preview side by side on a wide screen (the preview
                       sticky, scrolling on its own) and gives a phone a
                       floating Preview button that opens it over the form;
                       publish-page.html and publish-news.html both mount it.
  wikipage.js          Client enhancements for /p/ pages (edit button, offset
                       anchor scrolling from the contents box).
  grimforge.js         Grimoire Forge ruleset + linter (the ability syntax
                       checker behind /grimforge). lint() returns span-anchored
                       `issues` and whole-text `notices`; normalise() tidies the
                       suggested output. Rules carry sev fix|warn|off — only
                       `fix` rules are ever applied in bulk. A word rule may
                       carry unsure(found, before, after): true makes that hit
                       a warning, 'skip' drops it. A fix is applied to whole
                       collections, so it has to be right every time; a test
                       checks that none changes an official ability. Pure
                       strings, no DOM: `node --check`-able and Worker-safe.
  system-text.js       The prose the WORKER prints into pages (the Partial
                       banner, the draft bars). It lives in assets/ because the
                       text editor builds its list by fetching the site's own
                       files in the browser, and worker.js is not one of them
                       (.assetsignore). New server-rendered wording goes here,
                       not inline in worker.js, or it cannot be edited.
                       {placeholder} marks a slot the site fills in.
  text-live.js         Live text editing: browse the wiki and double-click any
                       of its own wording to rewrite it in place. Lazy-loaded
                       by site.js ONLY when localStorage botc_text_edit=1 and
                       /api/me says admin. Its guard is the catalogue —
                       text nothing in the site's files produced is never
                       offered — plus a rule that a short string is only
                       editable when it IS the text you clicked ("Each night"
                       is a sort rule in sao.js *and* the opening of half the
                       abilities on the wiki). Styles live in styles.css under
                       html.textedit-on.
  text-scan.js         The scanner behind /text-editor: fetches every static
                       page and assets/*.js, pulls the human-readable strings
                       out (a small JS lexer, not a regex — comments,
                       apostrophes and regex literals would fool one), and
                       merges identical text into one entry. Browser only
                       (DOMParser). SEED_PAGES/SEED_ASSETS are the known
                       files; anything newer is found by crawling <a href>
                       and <script src>.
  fancyscripts/        Fancy Scripts (/fancyscripts) — the whole tool, as ES
                       modules. script.js is the engine (parsing, sorting, the
                       night order, the calibrated SHEET + NIGHT geometry, the
                       OPTION MODEL every page shares, presets, fonts, the
                       element registry — pure, no DOM, node-testable);
                       sheet.js renders the script sheet(s), night.js the
                       night-order and jinx pages, back.js the back cover —
                       all three captured by the export; appview.js the
                       second style of the sheet and the night sheets (the
                       official app's own view); columns.js the third
                       style of the script sheet (the night order down
                       both edges, from the owner's own PSD sheets);
                       elements.js is what
                       they share (page frame + backgrounds, text/image
                       stickers, the asset resolver); util.js the DOM/colour/
                       measure helpers; drag.js the one pointer layer that
                       moves anything marked data-fs-drag; pixel.js the
                       per-pixel passes, run in pixel-worker.js through
                       jobs.js; app.js the page controller. art/, fonts/ and
                       icons/ (the REAL official painted icons — see the
                       section below) are the sealed payload, vendor/ the
                       export libraries. See "Fancy Scripts" below before
                       touching ANY number in script.js. decor/ is official
                       decoration art (edition skulls with the logo lettering
                       cut out, botc.app's token leaves and garlands, the
                       shop site's cutouts), offered as art choices and as
                       "+ Decoration" stickers (see "Art from the decoration
                       pack" below). Its README.md says where each file came
                       from.
  iconforge/           Icon Forge (/iconforge) — the whole tool, as ES modules.
                       engine.js is the handoff's iconEngine.ts with the types
                       stripped; app.js is the wiki's own UI controller (the
                       React app's Home/ControlPanel/PreviewStage rebuilt in
                       vanilla JS); editor.js frames the vendored miniPaint;
                       textures.js, source.js, bgremoval.js are the small libs.
                       Subfolders textures/ minipaint/ vendor/ are the
                       sealed payload — see the section below, and
                       migration/icon-forge-guide.md for the engine reference.
  starlit.js           Every gallery's page (/starlit, /fridge): browsing,
                       the icon window and the team's forms. compose() draws
                       an icon; GALLERIES holds what differs between them.
                       See "The Galleries".
  char-icon-save.js    CharIconSave: put a finished icon on one of your own
                       characters (drafts included) — art/{identity}.png,
                       then the row saved back with its status unchanged.
                       Shared by Icon Forge and the galleries.
  starlit-picker.js    "Browse the Galleries" in create.html + edit.html:
                       /galleries?pick=1 in an iframe, a gallery picked there
                       opens in the same frame; the picked PNG goes into the
                       art file input with a change event.
  fridge-logo.webp     The Fridge Gallery's title art (its team's own).
  topbar/              The top bar's damask, drawn by header-redesign.css
                       section 1 as the bar's ::before (no markup):
                       ribbon-damask-v2.webp is a MASK (the Fancy Scripts sidebar
                       ribbon, turned sideways and mirrored to tile; the colour
                       and strength are in the CSS). leaves-right(-m)-v5.webp
                       are official leaves from the Fancy Scripts decor set
                       (branch ccr-4b7b5eb2-95qzpo), the bar's ::after, on the
                       RIGHT end only (the owner dropped the left side,
                       2026-11), one picture for desktop and one for phones.
                       They are cached for a year (/assets/*.webp), so a
                       recomposed picture takes a new filename.
                       While the bar is pinned (.stuck, set by site.js) its
                       colour and damask also reach 200px ABOVE it: Chrome on
                       Android briefly draws a pinned bar low as its address
                       bar hides, and the strip it left was blank. Only while
                       pinned, or that layer would cover an announcement,
                       draft bar or Partial notice above the bar.
  logo/                The wiki's logo, in its six sizes: mark.webp (top
                       bar), hero.webp (homepage title), wordmark.png (the
                       lettering), favicon.png (browser tab, and the stand-in
                       for a missing picture), icon.png (credits Fabled in an
                       exported script), og.png (link previews). These files
                       are the Classic logo; the Worker answers their
                       addresses with whichever version is in use. See "The
                       wiki logo".
  logo-admin.js        The dashboard's "Wiki logo" card: lists the versions,
                       switches, and makes the six sizes of a new one from a
                       single upload (canvas). Browser only.
  icons/               Official BotC role icons (never change; long-cached).
                       The OLDER art style — what pages draw is the CDN art in
                       roles.json, so nothing displays these directly any more.
  icons-sm/            The official icons pages DRAW: {id}.webp, 192px, ~7 KB,
                       made from roles.json's CDN art by
                       `node migration/make-small-icons.js` (re-run when
                       roles.json gains a character). Display only — exports
                       and the Token Tool keep the CDN URLs. Used through
                       PageRender.thumbSrc() (rosters, night order, script
                       jinxes) and Render.resolveJinxTarget() (jinx boxes,
                       related cards), with the CDN file as the onerror
                       fallback (data-fb), and by /api/jinxes.
  art/, collections/, scripts/  Committed images (new uploads go to R2)
  fonts/, pyodide/, tokens/     Fonts (Dumbledor2, Trade Gothic, OptimusPrinceps,
                       LHF Unlovable); Token Tool engine (Pyodide) + assets
index.html             Homepage (collections grid, scripts, browse cards, sidebar).
                       SERVER-RENDERED at `/`: it is the TEMPLATE the Worker
                       fills (worker/home-page.js), region by region, between
                       `<!--home:NAME-->` / `<!--/home:NAME-->` comment pairs,
                       and the static fallback — see "The homepage (SSR)".
                       Featured Character rotates by CREATOR, daily and with no
                       Curata requirement — see "Featured Character" below.
                       Browse cards include Grimoire Forge and Icon Forge; the old Creator Icons
                       pill wall was removed (it lives on /creators, linked from
                       the "By Creator" card and /tools).
all-characters.html    Browse/filter (3-state team+tag chips; ?collection= view).
                       Its Group select (By team / All together) draws one
                       grid instead of a section per team. The filter box and
                       the card are assets/char-filters.js, shared with
                       /search; the page keeps the ?collection= view and the
                       drawing.
search.html            /search?q=&type= — the full site search results. See
                       "Site search". noindex; not in the sitemap.
team/tag/tags.html     Browse pages. team.html and tag.html draw one grid
                       a screen at a time (mountCardBatches over
                       CharFilters.singleGrid(); a team is up to 1,000+
                       cards and used to be drawn as 16,000 nodes at once).
creators.html          The creator-mark list: one card per mark, beside the person
                       it belongs to (an account's credit names folded into its
                       card), the mark in an outline circle, counts. A creator
                       with no mark is NOT listed (the owner's call) until
                       they claim one.
                       From /api/creators + /api/creator-marks. Admins get a
                       "Remove mark" button. authors.html is a redirect stub.
                       See "Creator marks".
create.html, edit.html Character editor (POSTs to /api/character; R2 uploads).
                       Both carry a Snapshot button in the sticky action bar
                       (char-snapshot.js) — the two are the same form, so a
                       change to one is a change to both.
script.html            Script Builder — the markup only; the behaviour is
                       assets/script-builder.js (+ -view.js, -tools.js). A
                       fixed-height app shell (.sbx-* in styles.css): the
                       document does not scroll, the character panel and the
                       main column do. Tabs: Script, Night Order, Jinxes,
                       Analyse, Export, and a last one, Fancy
                       Scripts (data-open, not data-tab), which opens the
                       script in Fancy Scripts through doFancy(). See "The Script Builder".
                       Import matches each entry with matchEntry(): a bare id
                       is an official character, and so is an object entry
                       carrying the official ability; any other is matched by
                       ABILITY among the pages answering to its id or name,
                       then the set the file is named after. Its questions
                       (replace or add, keep the file as the JSON) are one
                       dialog (importChoices), never confirm().
publish-script.html    (A script opened with ?s= that this account cannot save
                       is held in memory, never written over the one in the
                       browser.) Script publishing page: name/author/tagline/version/
                       Storyteller and player complexity (0-5 in halves,
                       `stComplexity` / `playerComplexity`, shown as pips in
                       the info box; they replaced Difficulty, which a save
                       now drops)/description (only name and author are
                       required — the description is optional, and on
                       publish-collection.html only the name is) + wiki
                       sections (synopsis, gameplay,
                       strategy) + theme kit (logo/background/font/colors), header,
                       SAO sort (localStorage botc_script_meta). The roster
                       summary lists every character with ▲▼ to arrange it by
                       hand; that order IS characters[], which the script page
                       already renders in. Moves are within a team only (the
                       page draws one section per team) and roster slugs this
                       wiki has no character for are carried along untouched,
                       never dropped. A Night Order panel arranges the two
                       night lists the same way (see "Night order" below).
                       A Character IDs panel sets how the JSON export names
                       each character (shared widget; see "The id a character
                       exports under"). Publish + Save as
                       Draft (/api/script status=draft|published), ?s={slug} edit.
publish-collection.html Collection maker/editor (replaces register-/edit-collection,
                       now redirect stubs). Same fields as publish-script + hybrid
                       membership manager (match terms + manual include/exclude)
                       plus roster arranging: ▲▼ per character, a Sort (SAO)
                       button and Reset order, saved as `order[]`.
                       The same Character IDs panel as publish-script.
                       Publish/Draft via /api/collection; ?c={id} edit mode.
publish-page.html      Custom wiki page editor (/p/): title/subtitle/blurb/author,
                       markdown-ish body with toolbar + live preview, banner and
                       body images (R2 pages/), fact box, custom boxes, theme kit,
                       contents + comments toggles. ?p={slug} edits,
                       ?parentType=&parentSlug= starts a new one.
jinxes.html            /jinxes: every jinx on the wiki, as a grouped list and an
                       interactive map, both built from GET /api/jinxes so they
                       cannot disagree. Creators can add a jinx to a character
                       they own (POST /api/jinx). Linked from tools.html and the
                       homepage browse cards; in the sitemap's staticPages.
articles.html          /articles — every published STANDALONE ARTICLE (a wiki
                       page with no script or collection; see "Standalone
                       articles"), newest first, with a filter box, a sort,
                       the reader's own drafts and "+ Write an Article"
                       (publish-page?article=1). The top bar's "Articles"
                       link is injected by site.js after Collections, like
                       Tools, so no page's hand-copied markup changed.
news.html              /news index (client-rendered from /api/news), with the
                       Featured Articles grid under it (and, for admins, the
                       paste-a-link box and Remove buttons)
publish-news.html      Admin-only news editor: the same kit as publish-page
                       (toolbar, images, boxes, fact box, theme) plus
                       summary/hero/pin, and preview/publish/delete
scripts.html           /scripts — the script index. Filter chips for Curata and
                       **Teensyville** (a small script; judged on the whole
                       roster, which is the count the tile prints, because most
                       rosters here are mostly official `off-` slugs this page
                       has no team for — TEENSY_MAX is 15). A chip whose count
                       is zero hides its group, and the bar hides with the last
                       of them. It carries the mobile Filters toggle
                       all-characters.html has: under 640px the CSS hides a
                       .filter-bar that is not .open, so the bar was
                       unreachable on a phone without it.
script-view.html (legacy; /s/ is SSR now), create-script.html (→script), edit-script.html (→publish-script)
tools.html             /tools — the toolbox hub: Script Builder, Token Tool,
                       Fancy Scripts, Grimoire Forge, Icon Forge, The
                       Galleries, Mass Import, Jinxes, Creator Icons. This is
                       what the "Tools" nav entry points at.
                       Each card carries its tool's icon: assets/grimforge.png
                       and assets/tool-icons/{script,tokens,iconforge,starlit,
                       bloodstar,jinxes,creators}.webp (the Starlit team's
                       art, trimmed to the drawing, 300px; bloodstar.webp is
                       Mass Import's, which took the Bloodstar importer in;
                       fancyscripts.webp is a small picture of a finished
                       sheet, taken from the tool itself, not Starlit art).
                       The same picture
                       sits beside each tool page's title (.tool-hero-row /
                       .tool-hero-icon in styles.css; Grimoire Forge keeps its
                       own .gf-hero-* copy), except the galleries, whose
                       titles are their teams' lettering, and the Script
                       Builder and Token Tool, which have no hero: theirs is
                       a small one at the start of the bar (.sbx-tool-ico).
                       The Galleries card (still starlit.webp) goes to
                       /galleries.
starlit.html           Every gallery's page: served as itself at /starlit
                       and the Worker's template for /fridge. See "The
                       Galleries"; keep its gallery:head/hero markers.
galleries.html         /galleries: one card per gallery (its title art and
                       credit). ?pick=1 is the editors' picker, whose links
                       open a gallery in pick mode.
grimforge.html         Grimoire Forge (/grimforge) — ability syntax checker.
                       Tool by Ma'ayan, rebuilt in vanilla JS on the wiki's
                       parchment styling (the original was React + Tailwind via
                       CDN — do not reintroduce a framework here). Engine lives
                       in assets/grimforge.js; the page owns only the UI.
                       ?a={text} pre-fills the box — create.html/edit.html use
                       it for their "Check with Grimforge" link. The editor is
                       one box: a transparent textarea over a backdrop that
                       paints the issue marks, behind a "Highlight issues"
                       toggle that is OFF by default (a plain editor until
                       asked). Both layers must keep identical font/padding/
                       wrapping metrics or the marks drift off the text. A name
                       field with a Check Name button looks the name up in
                       characters.json against the picked type (same-type
                       clash first, other types listed after) and against the
                       official roster (red warning — reusing an official name
                       is a mistake), and
                       "+ Add to Drafts" POSTs name + ability to /api/character
                       as status=draft, using the picked type. A counter
                       panel (characters/words/sentences/lines + Count Spaces)
                       sits above the input; the length badge always judges the
                       real with-spaces length, whatever the box displays. Rule
                       toggles, the draft text and the Count Spaces choice
                       persist in localStorage (botc_grimforge_*).
                       **Scan a Script or Collection** runs the same rules over
                       a whole set: pick one, and every ability comes back as a
                       checkable list (Check all / Clear) with an Apply that
                       writes the ticked fixes to the character pages, one save
                       each. Only `fix` findings get a checkbox — warnings are
                       exactly the calls that should not be made in bulk.
                       Applying RE-LINTS the stored ability first and matches
                       findings by `key`, never by the offsets the scan saw, so
                       a page that moved on since the scan is reported as
                       already fixed instead of being overwritten. A collection's
                       roster comes from render-page.js's
                       resolveCollectionMembers(), not a second copy of the
                       membership rule.
fancyscripts.html      Fancy Scripts (/fancyscripts) — turns a script into an
                       official-style print sheet (parchment, engraved
                       dividers, gold-leaf title), with matching night order
                       sheets, a jinx page and a back cover, exported as PNG
                       or a print-ready PDF. Same treatment as the two Forges:
                       the handoff was a React + Tailwind app ("The Grimoire
                       Press"), rebuilt in vanilla ES modules on the wiki's
                       styling — do not reintroduce a framework. The page owns
                       only the chrome (cards with data-fs-for saying which
                       preview tab they belong to); the tool lives in
                       assets/fancyscripts/. Takes a script published here
                       (the picker, or ?s={slug} — the "Fancy Sheet" action
                       on /s/ pages), an uploaded/pasted script-tool JSON, a
                       design file. A first visit shows Trouble Brewing until one is picked. See "Fancy Scripts" below.
iconforge.html         Icon Forge (/iconforge) — turns line art, a scan or a
                       photo into an official-style character icon. Same
                       treatment as Grimoire Forge: the handoff shipped a React
                       + Tailwind + shadcn app, and it was rebuilt in vanilla JS
                       on the wiki's parchment/purple styling — do not
                       reintroduce a framework. The page owns the UI and its
                       page-local CSS; everything else is in assets/iconforge/.
                       See "Icon Forge" below.
tokens.html            Token Tool (Pyodide in a Web Worker; token-tool.js,
                       token-worker.js, assets/tokens/manifest.json versioning).
                       Sits in the Script Builder's app frame (.sbx-*): the
                       characters are the side panel (the builder's .sbx-add-*
                       rows, but only a few hundred on the page: a team shows
                       its first 50 matches and a Show more button, and the
                       search runs over the characters in memory. All 3,700
                       rows kept in the page made the browser re-check every
                       row and icon on each change, and in Brave on a PC the
                       sliders and the main panel stopped answering), Import / Clear
                       / Generate sheets the bar, and Tokens / Print / Adjust
                       / Custom Art the tabs (botc_token_tab), with the
                       preview pinned beside them (above them on a narrow
                       screen, and only on Adjust and Custom Art there).
                       Generating opens the Print tab, where the sheets land.
                       Paper is A4, Letter (8.5 x 11 in) or Custom; the
                       choice is remembered (botc_token_paper).
                       The panel lists the 181 official characters beside
                       the wiki's (marked Official): a light row until it is
                       added, when addSlug() makes its record with
                       officialExt() and fetches its art. A roster's
                       `off-{id}` slugs (?script=, ?chars=) are made the same
                       way in ingestUrl(); they used to be dropped, so Print
                       Tokens on a mostly official script printed one or two
                       tokens. loadData() merges night-order.json into the
                       roster, or an official token has no night leaves.
                       `?chars=a,b&replace=1` replaces the set (the Script
                       Builder's More > Print tokens).
                       On a phone the preview is pinned under the tab strip
                       on Adjust and Custom Art, and the token editor's
                       preview (`.tte-stick`) stays at the top of its window
                       while its sliders scroll under it.
                       Adjustments layer defaults -> Custom Style -> All
                       Tokens -> one token; custom art is a slot's own upload,
                       else the style's. "Save as Custom Style" (on the page
                       or in a token's editor) folds the current look and art
                       into localStorage botc_token_style_v1 and clears the
                       layers it absorbed, so nothing counts twice; every
                       reset steps back to the style, Reset Style to stock.
                       Its two character lists draw the 192px thumbnails
                       (thumbSrc() in token-tool.js); the tokens themselves
                       render from the originals (artAbs).
                       ?script= / ?collection= replace the set only when
                       something resolved: `off-` slugs come from roles.json
                       and night-order.json, a collection through
                       resolveCollectionMembers() (render-page.js, loaded on
                       demand), and anything missing is named.
mass-upload.html       /mass-upload — Mass Import, the one importer: a Bloodstar
                       link or a script JSON (file or paste) in, character
                       pages and optionally a script or collection page out.
                       The page is the form and the runner; the rules are
                       assets/importer.js. See "Mass Import" below.
bloodstar.html         Redirect stub to mass-upload (old links).
login.html, account.html, dashboard.html, reset-password.html
                       Every text box on the dashboard is a type-ahead
                       (assets/suggest.js): page slugs follow the type dropdown
                       beside them, usernames come from
                       GET /api/admin/user-names (the users panel's own feed
                       counts each account's pages and stops at the 200
                       newest, so it cannot serve this), creators from
                       /api/creators, tags from tags.js. Each source is fetched
                       once, on the first keystroke in a field that needs it.
                       account.html shows the newest 10 of Your Recent Edits
                       behind a "Show all N edits" toggle; a busy month used
                       to put fifty lines between the top of the page and the
                       settings below it.
                       Its Contact panel is the member's half of MODMAIL: each
                       message opens as a conversation in place, with the
                       admins' answers and a box to write straight back —
                       /account?msg={id}#contact opens one, which is where the
                       "the admins replied" notification points. The
                       dashboard's Inbox is the other half: the same threads,
                       readable and answerable by EVERY admin. See "Modmail"
                       below, and "Send a page to drafts" (a dashboard card on
                       the Content tab) for taking a page down with a reason.
text-editor.html       /text-editor — admin-only. Every string the SITE writes
                       about itself, in one searchable list: filter to the em
                       dashes / curly quotes / any character you type, sort by
                       page or by length, rewrite any of it. See "System text"
                       below. Linked from a dashboard card; not in any nav.
suggestions.html       /suggestions?type=&slug=: one page's suggested edits,
                       with the owner's Approve/Decline; /suggestions with no
                       page is the owner's inbox of everything waiting.
history.html           /history?type=&slug=: one page's edit log, who changed
                       what and when, with the owner's rollback. Public for a
                       published page (drafts have no history at all).
drafts.html            /drafts — your own unpublished pages as cards (the same
                       renderRosterCards markup the browse and collection pages
                       use, with the shared filter box). Characters come from
                       /api/account, enriched from characters.json?drafts=1 when
                       the reader is an admin; scripts/collections/wiki pages
                       have no card art so they get a plain tile. Linked from
                       the Your Drafts panel on the account page, which keeps
                       its own table — the two are deliberately both there.
favorites.html         /favorites — the pages this account saved, as cards:
                       the saved characters (renderRosterCards + the shared
                       filter box), tiles for saved scripts and collections,
                       and a second card grid of the characters those bring
                       with them. Same shape as /drafts, and linked from the
                       Your Favorites panel on the account page, which keeps
                       its own table with a Remove button. See "Favorites".
recent.html            /recent — Recently Added: the 12 newest members, 48 newest
                       characters, the newest script and collection, all drawn
                       by the Worker (GET /api/recent, the homepage's tiles;
                       the 'recent' entry in SUMMARIES plus a live members
                       query). Linked from the homepage's Recently Added strip.
404.html               The custom Not Found page. Nothing links to it: the
                       Worker serves it AT the address that failed (no
                       redirect) with a 404 status, via assetsOrNotFound(),
                       which every "page does not exist" branch now returns.
                       so all its paths must be root-absolute or they resolve
                       against /c/whatever. Shows the broken address, a
                       "Did you mean…" list (assets/did-you-mean.js; for /c/,
                       /s/ and /collection/ the Worker matches its own cached
                       feed and returns four rows, GET /api/did-you-mean?path=,
                       so the page no longer downloads the character list;
                       any other address is matched against the site's pages
                       in the browser, so a missing favicon costs no fetch) and a report
                       box posting to /api/report-broken-link. Only HTML
                       Only HTML requests get it; images and JSON keep the bare 404.
                       The design is a character token on the page background
                       ("NOT IN THE BAG" curved along its bottom rim, which is
                       an SVG textPath; sweep-flag 0 is what keeps the words
                       upright).
profile.html           The creator page, served at BOTH /u/{username} and
                       /author?a={name} (there is no author.html any more).
                       Hero + pinned strip + characters (shared filter bar) +
                       scripts + collections + a drafts section for the owner
                       and admins, plus an admin box for linking a creator name
                       to an account. Every section heading is a collapse
                       toggle carrying its own count — a creator with 300+
                       characters put Scripts a very long scroll away. All
                       start open; what you collapse is remembered per browser
                       in localStorage botc_prof_sections.
messages.html         Direct messages (/messages): conversation list + thread UI
                      over /api/messages*; ?to={username} opens/starts a thread.
                      Message buttons live on /u/ profiles + dashboard user rows;
                      site.js adds an unread-mail icon to the "My Account" nav
                      link (no standalone Messages tab — owner's preference).
character.html         Legacy ?c=slug redirect → /c/{slug} (keep; old links)
characters/*.html      3 legacy redirect stubs → /c/{slug} (keep; old links)
migration/theme-vars.mjs  The colour table: rewrites bare colours to variables
                       and regenerates the light and dark tables in styles.css.
                       Run after adding CSS with a colour. See "Dark mode".
migration/make-night-parchment.py  Recolours the parchment sheet for the dark
                       theme (assets/parchment-night-v1.webp).
migration/             D1 schema reference (schema.sql, accounts_migration.sql,
                       schema_explanation.md, ACCOUNTS_SETUP.md), plus the
                       two image/font maintenance scripts: optimize-images.js
                       (the WebP page furniture and the committed thumbnails)
                       and fetch-google-fonts.js (refreshes assets/fonts/*.woff2
                       and prints the @font-face block for styles.css), and
                       ui-strings.py, which lists the user-visible strings of
                       a page or script that break the wording rule below
                       (a dash, or over 110 characters).
```

## Database (D1, SQLite)

Tables: `users`, `characters`, `collections`, `scripts`, `settings`,
`activity_log`, plus Worker-auto-created (no manual migrations, ever):
`news` (admin-written articles: slug PK, title, JSON `data`, status,
`published_at` stamped once so editing an old article doesn't jump it to the
top), `comments` + `comment_reports` (keyed by `entity_type`+`slug`; threads are
**one level deep** — `parent_id` is NULL or a top-level id, never another
reply, and the API flattens a reply-to-a-reply onto its thread. `pinned` is
set only on top-level rows, by the page owner or an admin, and sorts first.
Comment `status` is `visible` | `removed` (taken down on its own) |
`hidden` (a reply that went down with its parent); restoring a parent
un-hides exactly the `hidden` ones and leaves individually-removed replies
alone. Purge deletes a comment and its replies for good. A lazily-ALTERed
`comments.images` column holds the JSON array of attachment paths — see
"Images on a message" below) and a lazily ALTERed `users.comment_terms` column
holding the comment-guidelines version that account agreed to,
`creator_marks` (one per account: glyph, its UNIQUE comparison key, an
optional picture, show flag, the credit names it is drawn beside — see
"Creator marks"),
`revisions` (every content save snapshots the replaced version, 20 kept per
page, for admin rollback), `messages` + `modmail_replies` (modmail — the
contact-the-admins inbox, NOT user DMs. See "Modmail" below: a `messages` row
is the HEAD of a conversation and `modmail_replies` holds everything said
after it, from either side, with `is_staff` marking the admins' turns. The
lazily-ALTERed `last_reply`/`replied_at`/`replied_by` columns stay because
they are what the dashboard list shows without opening every thread — and
because conversations answered before `modmail_replies` existed carry their
whole answer there and nowhere else. `last_at` is the thread's last activity,
which is what both inboxes sort on; `images` is the opening message's
attachments), `dms` + `dm_blocks` + `dm_reports` (user↔user direct
messages with per-side conversation hiding and per-user block lists; blocks
don't apply to admin senders; unread count rides on `/api/me`; a `dm_reports`
row is what unlocks that one conversation for admin reading via
`/api/admin/dm-thread` — un-reported DMs are never admin-readable, and a report
unlocks only the messages up to the newest report's `ts`, not what the pair
says afterwards (reporting again while one is open moves that line forward).
A message both sides have deleted is removed for good (`purgeDeletedDms()`),
but never while a report on that conversation is open.
**Comment
notifications ride this table**: commenting on a page inserts a `dms` row from
the commenter to the page's owner — and to the author of the comment being
replied to — so the notification is the one the site already has, the unread
count on `/api/me` and the mail flag site.js puts on "My Account". The row is
written with `sender_deleted=1`, which keeps it out of the *commenter's* own
conversation list: they wrote a comment, not a message. See `notifyComment()`
in worker.js; a block stops the notification too. **Modmail replies and admin
take-downs ride it the same way** — see `notifyDrafted()` and the modmail
section below), `page_views` (per-page daily
view counts, bots filtered, 180-day retention), `pages` (the custom wiki
pages: `slug` PK, title, `parent_type`+`parent_slug` pointing at the script or
collection they belong to, author, owner_id, JSON `data`, status — see the
section below), `redirects` (`entity_type`+`from_slug` PK → `to_slug`: the URLs
a renamed page used to live at — for characters `to_slug` is the page's
**identity**, never another address, see "Character identity vs address" below),
`tag_checks` (the tag suggester's answer key, one row per character an
admin checked by hand) and `tag_feedback` (what writers kept, removed and
added after pressing Suggest tags) — see "Tag suggestions",
`script_library` (the Script Builder's My Scripts on an account — see
"My Scripts on the account"),
`rate_limits` (the rate-limiter's counters — `key` PK, `n`, `expires` as a
unix timestamp; see "Rate limiting" below),
`site_text` (the rewrites made on /text-editor — only strings that were
actually CHANGED, keyed `(scope, original)`; see "System text" below), and a
lazily ALTERed `users.banned` column. `settings` also holds
`announcement` (site-wide banner JSON) and `protected:{type}:{slug}` keys
(admin page protection — only admins may edit/publish/delete those pages).
Bans and admin promote/demote take effect immediately: POST requests and
admin GETs re-read `is_admin`/`banned` from D1 instead of trusting the
30-day session cookie. Content tables use the **hybrid JSON blob** design: a few
indexed columns (slug PK, name, team, creator, owner_id, tags, appears_in,
status — plus a lazily-ALTERed `characters.url_slug`, the page's address)
plus the **full object as JSON in `data`**. New character fields never
need a migration — just put them in the JSON; render.js decides what shows.
`status` is `published` or `draft`; public JSON and SSR only expose published
rows (drafts visible to owner/admin). Character data schema: see the sample
object in `migration/schema_explanation.md` or any `/characters.json` entry.

**How "created lazily" stays cheap.** Every `ensure*()` first asks
`schemaHas()`, which reads `sqlite_master` ONCE per isolate (one read shared
by all of them) and only runs a `CREATE … IF NOT EXISTS` / `ALTER` for an
object that is really missing. They used to re-run those statements in every
new isolate, and each is a WRITE — a round trip to the D1 primary, in front of
the first query, and an `ALTER` on a column that exists fails every time. A
snapshot that cannot be read falls back to the old idempotent statements.
**Hot read paths do not call `ensure*()` at all** (the SSR pages, `/api/boot`,
`listWikiPages`, the character feed build): a missing table there reads as
"nothing written yet" (a 404, an empty list), and the url_slug column is added
and the read retried only when a query says it is missing (`isMissingSchema()`).
Tables are still created on the first write that needs them. When adding an
ensure: list its tables, columns and indexes in its `schemaHas()` line, or it
will keep issuing its CREATEs.

Scripts and collections carry rich page fields in their `data` JSON (all
optional, no migration): `tagline, version, stComplexity, playerComplexity (scripts), synopsis, gameplay,
strategyGood, strategyEvil, logo, theme{}`. `customJson` is an imported file kept
as the page's JSON (the editors' "Custom JSON" box, or the Script Builder's
Import): `PageRender.customExport()` serves it in place of `buildPageExport()`
on the page's JSON box and `/api/page-json`, and it is dropped from the public
feeds (it can be 100 KB). Collections also have hybrid
membership — `match[]` (auto, normalized `appearsIn`) plus manual `include[]` /
`exclude[]` slug lists (see `resolveCollectionMembers` in render-page.js), and
an optional `order[]` of slugs — the author's hand-arranged roster order, kept
as a SEPARATE list from membership on purpose: a slug in `order[]` that is no
longer a member just never matches, and a member missing from it falls to the
end of its team alphabetically, so neither list has to be kept in step with the
other. Team grouping always wins over it (the page draws one section per team).

A character listed in a collection's `include[]` gets that collection as its
**"Appears in"** without anyone typing it. `applyCollectionAppearsIn()` in
worker.js fills `appearsInFrom` (up to 3, `{name, id}`) on read, for characters
whose own `appearsIn` is blank, in `buildPublicJSON` and on the SSR `/c/` page.
It is a SEPARATE field on purpose: writing it into `appearsIn` would feed the
`match[]` rule that resolves membership, so a collection whose match term
happened to equal another collection's name would start swallowing that
collection's characters. Nothing is stored (the save handler deletes any
`appearsInFrom` a client sends back), so removing a character from a collection
takes the line off its page. `render.js`'s `appearsInRow()` prints the typed
line or the derived links; charpage.js's `linkAppearsIn()` turns a TYPED line
into a link and leaves a row that is already linked alone. It resolves
collections first (`match[]` normalized, then id / slug / displayName) and then
**scripts** (name or slug) — the same precedence `characterQualifier()` uses to
decide which set a character is filed under, so a name that is both lands in
the same place either way. Scripts were missing from that lookup at first,
which left every character of an imported Bloodstar project — the project
usually becomes a script — printing its set name as dead text.

Every
Both also take `customBoxes[]` — the same `{title, content}` widget as the
character pages, rendered through render-wiki.js so a box can hold a list, a
link or a `[[Character Name]]`. Every one of these is length-capped and
theme-validated server-side in `sanitizePageFields()` (worker.js). **Text over
its cap is refused, never cut**: `overLimit()` / `pageOverLimit()` answer 400
`{error, field, max}` on script, collection, wiki page and news saves (and on
the galleries' page text). A new capped field goes in their list too. `theme` is
`{font, accent, panel, text, link, background, logoSize, logoPanel}` plus the
deeper fields in "Page customization" — colors
must be `#rrggbb`, font a `FONT_PRESETS` key,
background only the entity's own `{scripts|collections}/{key}-bg.{ext}` slot;
`sanitizeTheme()` drops anything else and it's applied as CSS custom properties
on `<body>` (never raw CSS). **The background's `--pg-bg` is root-absolute
(`/assets/…`), never `linkRoot`-relative**: Chromium resolves a relative
`url()` inside a custom property against the stylesheet where `var()` is used,
and the build now serves styles.css from `/assets/immutable/`, so
`../assets/x-bg.png` came out as `/assets/assets/x-bg.png` and every custom
background on the site 404'd. Keep it absolute.
The last three are the **top graphic** — the header banner, or the logo when
there is no banner. `headerSize` and `logoSize` are **two settings because
they are two images**: a page with a banner still has a logo, which the
information box goes on showing, so one number could not say "this banner is
too tall" and "this logo is too small" at once. Each is a percentage of the
size the wiki would have drawn that image at (`LOGO_SIZE_MIN`..`LOGO_SIZE_MAX`,
25–250); 100 is never stored, so a page nobody touched keeps following the
stylesheet instead of freezing today's default into the row. They become
`--pg-header-scale` / `--pg-logo-scale` on a `.theme-header-size` /
`.theme-logo-size` body and **multiply** the existing max-width/max-height caps
rather than replacing them — the percentage half of `min()` has to scale with
the pixel half or a shrunk logo would still fill 70% of a phone screen.
`logoPanel` adds `.theme-logo-panel`, a parchment card for art drawn on a
light background that vanishes against the wiki's purple; it is painted on the
**image**, not on its wrapper, because the wrapper is a full-width centring
block and would draw a band across the page. All of it is one set of rules in
styles.css covering script header, collection header and bare logo alike, so no
page markup changed. The controls are `#th-headersize` / `#th-logosize` /
`#th-logopanel`, wired by the shared `assets/theme-editor.js` — whose `SIZERS`
table is where a third sizeable image would be added.
**The editors' own image previews follow all three** (`paintPreviews()`): a
percentage means nothing as a number, so the preview scales by the same
multiplier the page will use, takes the parchment card when it is ticked, and
sits on the page's purple, which is the background the card exists to solve
for. The two editors do not agree on element ids (`sb-*` vs `pc-*`), so the
previews are found by **`data-th-preview="header|logo"`** rather than a list of
ids the widget would have to keep in step. Seeded collections have `owner_id NULL` — admins
assign an owner via the dashboard (`/api/admin/assign-owner`) so a user can edit,
and **that assignment carries the set's characters with it** (see "Assigning an
owner" below).

## The Script Builder (`/script`)

`script.html` is markup; `assets/script-builder.js` is the controller,
`assets/script-builder-view.js` the view settings and
`assets/script-builder-tools.js` the pure rules (shape, fills, analysis,
text). Read the controller's header before touching a click path — the rules
there are the reason adding a character costs well under a millisecond
instead of the two to three seconds it used to.

What shapes it:

- **On a wide screen the document does not scroll.** The shell (`.sbx-*` in
  styles.css) is a flex column on `<body>` with `overflow: hidden`; the
  character panel and the main column scroll independently. Height comes from
  the flex column, not `calc(100vh - 56px)`, so it follows the top bar's real
  height. This is what removed the band of empty page under the character
  list, and it is why the night arranger's own `max-height` is unset inside a
  tab (`.sbx-pane .no-list`) — one scrollbar per pane, never one inside
  another. The filter box scrolls with the list for the same reason.
- **Below 900px it is an ordinary scrolling page.** Two panes inside a fixed
  frame is a desktop idea; on a phone that frame ate the screen — top bar,
  builder bar, tab strip and footer all pinned, leaving the roster a window a
  few rows tall to scroll inside. So the media query unwinds the shell
  (`body` back to `display: block`, `.sbx-scroll` back to
  `overflow: visible`) and the roster runs the document's full length. The
  **tab strip** is the one thing that stays, stuck under the top bar at
  `top: var(--sbx-top)` — a height `syncTopbarHeight()` measures, because it
  depends on the brand images and the reader's text size. Two consequences to
  keep in mind: the drawer is fixed over a page that now moves, so opening it
  puts `.sbx-locked` on `<html>`; and `showTab()` has to scroll the WINDOW
  (`scrollPaneTop()`), or tapping a tab from half way down a long roster
  opens a short pane already scrolled past its end. **Every popover is a
  bottom sheet there** (`.sbx-pop` ignores its inline position below 900px
  and sits over `#sbx-popscrim`).
- **Two feeds, whichever lands first draws the page.** `start()` fetches
  `characters.json?fields=grid` (what a row needs, a third of the bytes) and
  `?fields=card` (the schema fields the export, the night order and the
  jinxes need) together. The grid usually paints first on a phone; the card
  rows are then merged INTO the same objects (`Object.assign`), so the
  panel's rows and the roster keep their references. Anything that needs
  card data — export, copy, print, Fancy Sheet, copy as text — goes through
  `withCards()`, which toasts and waits rather than writing half a script.
  **The panel keeps only a few hundred rows on the page** (`renderPanel`):
  the filter box (char-filters.js mounted straight over `panelChars`, the
  homebrew and official characters), the name search and the Show select
  run on the list, and each group draws its first `PANEL_STEP` (50)
  matches with a Show more button (+200), within `PANEL_BUDGET` (400) rows
  for the whole panel: grouped by creator there are 200-odd groups, so a
  group past the budget shows its heading and a Show button only. All 3,800 rows on the page made
  the browser re-check every row and icon on each change: a click cost a
  tenth of a second and loading could hang the tab in Brave on a PC.
  `panelMatches()` is every match, drawn or not, and is what Random, Fill,
  Swap, the group dice and + All / − All shown read; `visibleRows()` is the
  rows on the page, for the arrow keys and Enter.
  `performance.mark('sb:…')` marks the milestones; `window.ScriptBuilder`
  is a small console handle (order, meta, view, undo/redo, history, ready,
  source).
- **A return visit paints from the last one.** The feeds are `private,
  max-age=0`, so the browser revalidates them on every load and even an
  unchanged feed cost the round trip to the Worker before anything could be
  drawn. `cachedJSON()` keeps every feed (and `roles.json` /
  `night-order.json`) in the Cache API as well — `caches.open('botc-sb-feeds-1')`,
  a plain store the HTTP cache's rules do not reach — and hands back
  `{fast, fresh}`: the copy from the last visit draws the page at once
  (`feedSource === 'cache'`, the card copy for choice), the network's is
  fetched alongside and stored for next time, and `reconcile()` merges what
  moved into the objects already on screen. Rows are matched by slug and
  compared by `v` (the seed carries none, so it falls back to the rows
  themselves); a changed row is replaced IN its object, keys the fresh row
  no longer carries deleted, so a jinx taken off a page does not live on
  here. The panel is rebuilt only when something actually changed — a
  rebuild takes the filter box down with it, and the usual answer on a
  return visit is that nothing did — and never while the first build is
  still pending (`panelState`), since that build will read the merged
  objects anyway. **Nothing is trusted without the fresh feed**: `cardReady`
  is set by the fresh card feed, or by the cached one only once the network
  has actually failed (a toast says so, and the page then works offline);
  the failure verdict waits for the cache read to settle, because a refused
  connection fails before the cache has even been opened. Without `caches`
  (an http:// origin that is not localhost) it is plain fetches, as before.
  On the local server with a 400 ms feed delay the roster lands at ~460 ms
  from cache against ~950 ms from the network; a headless check that wants
  a cold run has to `caches.delete('botc-sb-feeds-1')` first.
- **A click touches one row.** Every sidebar row on the page is kept in
  `rowBySlug` when the list is drawn, so nothing queries the DOM to repaint a tick. The roster
  is small and is rebuilt whole. The night arranger, the jinx editor and the
  Analyse tab are mounted lazily and only re-rendered for a tab that is on
  screen; off screen they are marked dirty. The jinx count, the credits line
  and the library save all happen in one debounced pass 200 ms after the
  clicking stops. Anything new that a click has to do belongs in that pass
  unless it must be immediate. Every picture on the page is a **192px
  thumbnail** (`PageRender.thumbSrc`), never a 150 KB original: both lists,
  the picks strip, the Analyse candidates and the peek card too,
  whose 72px box is inside what 192px covers on a 2x phone and which now
  paints from the thumbnail the hovered row already fetched. An official row
  draws the bundled painted WebP rather than the app's CDN copy (see
  "Caching", Images).
- **Undo/redo is one stack over the roster and the details** (`hist`, 80
  steps, Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z outside a text box, and the two
  buttons in the bar). Every mutation calls `mark()` BEFORE it changes
  anything: `toggle`, `removeSlug`, `replaceOrder`, `patchMeta`, and the
  whole-script changes (import, library switch, new, a shared link). Typing
  coalesces through `patchMeta(fn, 'typed')`; bookkeeping such as `libId`
  passes `'silent'`. **`mark` is the undo stack's name — do not declare
  another function called that in the file** (a duplicate declaration
  silently won once and the stack recorded nothing; the perf marks are
  `perfMark`). `mark()` skips a step only when it equals the TOP OF THE
  STACK, never `hist.last`: after an undo `hist.last` is the state on
  screen, and the step before the next change was never recorded.
- **A script holds 200 characters** (`SCRIPT_MAX`, the Worker's
  `SCRIPT_CHARACTERS_MAX`): `toggle`, "+ All", import and a share link stop
  there and say so, and `replaceOrder()` holds it for everything else
  (Random, Fill the gaps, the team dice).
- **Maps keyed by a slug or a name have no prototype** (`sel`, `bySlug`,
  `rowBySlug`, and Analyse's `byName` / `tagCount` / `credit`): on a plain
  object a character called Constructor was already "on the script", so it
  could never be added, and Analyse threw.
- **Deleting the open script closes it** (`deleteEntry`): only dropping its
  `libId` let the next autosave put it straight back. Undo reopens it.
- **A confirm never promises a copy it will not keep**: `keptNote()` says
  the open script is NOT kept when My Scripts is full and it is not in it.
- **A share link's script-only characters are cleaned first** (`applyShare`:
  `ownEntry()` over each, slugs checked) and counted as known, or the link
  loaded without them; its logo, background and almanac must be https, and
  its Bootlegger rules a list (a string there threw in `primeForm()` on
  every later load, until site data was cleared). A slug the page has no
  character for is KEPT, as an import keeps it: the list may be the cached
  feed, older than the link.
- **Import reads the file's `_meta.firstNight` / `otherNight`** back into
  `nightOrder` (ids to the matched slugs, the four steps to `@dusk` etc.),
  so an exported script keeps its arranged night order on the way back in.
- More > **Print tokens** opens the roster in the Token Tool
  (`tokens?replace=1&chars=`), without characters made for this script.
- **The name and the author are on the page.** They were not, and
  `botc_script_meta` is shared with publish-script.html — so a script edited
  from its published page left its name, its author and its `editSlug` behind,
  and the next script built here exported under the previous one's name. The
  bar now shows both, and a meta still carrying `editSlug` says which page it
  will publish over and offers to detach.
- **Up to 50 scripts, in `botc_script_library`**, and on the account when
  logged in (see "My Scripts on the account" below). Each entry is
  `{id, chars, meta}`; the open one is pointed at by `meta.libId` and is
  written back as it changes (the bar flashes *Saved*), so switching scripts
  loses nothing. Nothing outside this page reads that key — `botc_script` and
  `botc_script_meta` are still the one current script, exactly as
  publish-script.html and the "+ Add to Script" button on a `/c/` page
  expect. An import or a shared link saves what was open first and then
  clears `libId`, so replacing a script never overwrites its saved copy. The
  panel's My Scripts side sorts (newest / name / size), backs the lot up to
  one file and restores from one — a **merge** by id, never an overwrite.

### My Scripts on the account (`/api/my-scripts`)

Logged in, My Scripts is kept on the account as well as in the browser, so
it is the same list on every device; logged out it is the browser's list,
as it always was. The browser's copy is still what the page works from.

- **The table is `script_library`** (`user_id`, `id`, `data` = `{chars,
  meta}`, `updated` = the browser's edit time, `saved` = the server's stamp
  for the version it holds), created lazily. 50 per account
  (`MY_SCRIPTS_MAX`), 300 KB an entry. Nothing public reads it; account
  deletion backs it up and deletes it.
- **A save names the version it was made on** (`base`, the `saved` stamp the
  browser last had). If the account has moved on since, another device
  saved in between: the newer EDIT (`updated`) takes the id and the other is
  stored as "(older copy)", and the browser reads the list again. Copies may
  pass the limit by `MY_SCRIPT_COPIES` (20) and no further: past that the
  save is counted in `full` and the text stays in the browser. When the
  account's version is the newer one the reply names the id in `lost` (never
  in `saved`), so the browser takes the account's version instead of marking
  its own losing text as synced.
- **Every write is conditional.** The UPDATE carries `AND saved=?` (the row
  that was read) and is looked at again when it changed nothing; the INSERT
  carries the limit in its own WHERE (`insertUnder`). Two saves arriving
  together used to both pass a count read beforehand, and the later one won
  in silence. `updated` is clamped to five minutes ahead, so a clock that
  runs fast cannot win every conflict. The body is capped at 8 MB.
- **The browser's side** (`cloudStart` / `cloudPull` / `cloudPush` in
  script-builder.js): each entry carries `saved` and `syncedUpdated`, and one
  whose `updated` has moved is sent 2.5 s after the change (and on
  `pagehide`). `setLib()` is the one writer and keeps the stamps across a
  rebuilt entry; `syncLibrary()` gives an entry a new edit time only when its
  roster or meta really changed, or opening a script would outrank an edit
  made on another device. On load the account's list is folded in: new
  entries added, an unchanged local entry replaced by a newer one (and the
  open script redrawn), one deleted elsewhere removed, and anything only
  here sent up, so the first login adds the browser's scripts to the
  account. Deletes wait in `botc_script_library_gone` until sent.
  The pull skips an id waiting there, or a script deleted offline came
  back. `botc_script_library_owner` names the account the list last synced
  with, by ID (`id:{n}`, the `owner` field of the GET; a list stamped
  before that carries the username, which still matches), so a change of
  username keeps the list. A different account signing in on that browser
  gets its own list, never the previous one's scripts: what the previous
  account holds is dropped (it is safe there), an edit it had not sent yet
  is set aside in `botc_script_library_stash` and comes back when that
  account signs in again, the script left OPEN is cleared when it was one
  of that account's saved ones (it used to be shown to, and saved into,
  the next account), and a script that was only ever in the browser (made
  logged out) stays and joins the account signed in. **Nothing is pushed
  until a pull has succeeded** (`cloud.ok`): the browser's list may be
  another account's, and a push before the pull sent it up. A push is
  about 2 MB at most (the rest follows in the next) and uses `keepalive`
  only under 60 KB, counted in bytes: the browser refuses a larger
  keepalive body outright, which used to make every big save fail without
  a word. A failed push retries up to four times and then says so once.
- **Images**: `POST /api/my-scripts/image` mints `library/{userId}/{token}`
  like `/api/attachment` (type whitelist, byte sniffing, 5 MB). `library/` is
  in `R2_SERVE_PREFIXES`, `run_worker_first` and the orphan sweep, whose
  references now include `script_library.data`. 200 images an account
  (`MY_SCRIPT_IMAGES_MAX`), and account deletion deletes them.

- **The roster is drawn as the character SHEET** by default, not as cards:
  one parchment per team, two columns of rows, the name opening the line and
  the ability running on from it. Two columns comes from a **container
  query** on `#sb-script`, not a media query — the panel's width is the
  reader's to set, so only the main column's own width can answer "is there
  room for two". The container is `#sb-script` and never `.sbx-scroll`: size
  containment re-anchors `position: fixed` descendants, and the night-order
  drag lifts its row with exactly that.

### The view (`⚙ View`)

Everything about HOW the roster is drawn, and nothing about what is on it:
the same script exports, publishes and shares identically under every view,
so it lives in `botc_builder_prefs.view`, never in the meta.
`SBView.SCHEMA` is the whole list, and it is short on purpose: **10
settings** in the popover, cut down from 37 plus 6 presets at the owner's
request (2026-10), then Creator mark added and Look, Team colours and Team
headings taken out (the roster is always parchment, its headings always
on, in plain ink, with no band behind them), all at the owner's request. Layout (sheet, cards,
list, icon wall, and **Official**: the sheet set as the official script
tool sets it, bold Trade Gothic names over the ability, team headings with
a hairline, no "official" badges, on the same parchment panels; it is
`data-layout="sheet"` with `data-tone`/`data-font` `official`, and a view
stored with the old Official look opens on it), **Size** (Small /
Normal / Large — icons, text, spacing and the panel's rows together; the
icon a layout starts from is its own, `ICON` in the file), **Columns** (Auto
/ 1 / 2, where 2 is the whole script poured down two columns), seven "Show on
each character" ticks (ability, creator — on the roster and in the panel —
creator mark, tags, night marks, jinx marks, notes). Two more
keys ride the view without being in the popover (`ui: false`): `arrange`,
the **Arrange** button beside Sort, and `panelScope`, the panel's own Show
select. There is no display-only order any more (it read like Sort and was
not), no presets (four were the layouts again), no bar switches, no
Animations switch (the CSS follows `prefers-reduced-motion`), no panel side,
and the official badge is simply always on. Team headings are not sticky:
the dark band that pinned them read as a stray bar.
**Before adding a setting back, ask the owner.** `normalize()` runs
`migrate()` first, so a view stored by the 37-setting builder keeps its
look, columns and colours.
Each row names its `repaint` — `'roster'` when the row markup carries it,
`''` when CSS alone honours it — and `SBView.apply()` writes the view onto
`#sbx` as `--sbx-icon` / `--sbx-text` / `--sbx-panel-icon`,
`data-layout|cols|density|font|tone|panelscope` and a few classes; the
`.sbx` block in styles.css reads them. **A new setting is one schema row
plus the CSS that reads it.**

### Shape, Random and Fill

`meta.shape` is how many of each team the script is aiming for (`SBTools`:
Standard 13/4/4/4, with Travellers, Teensyville, Big, none, or any numbers);
the default is stored as nothing, exactly as `exportIds` is. The counts strip
in the bar IS the Shape button and shows `have/want` per team (green at the
target, dashed under, orange over); the roster headings show the same.
Random draws to the shape from **whatever the panel is
showing** (`visibleSidebarChars()`, every homebrew match in `panelMatches()`);
**Fill the gaps** adds only what is missing; the die on each team row in the
Shape popover draws that one team again; **Swap** on the peek card replaces
one character with another of its team in the same seat. `SBTools.fillPlan`
/ `randomPlan` are the pure versions, seedable for the test. Homebrew only,
deliberately — official rows never carry `data-source="homebrew"`.

There was a **lock** here — a padlock per row that Random and Clear kept —
and it is gone. Nobody used it: the reader who wants to keep four characters
filters the panel to them and draws the rest, or takes the one Random gave
them back off. It cost a button on every row, a column in three layouts, a
clause in every confirm and an argument to `randomPlan`. Do not put it back
without asking; `meta.locks` on an old saved script is simply ignored.

### The icons

Every mark in the builder is an inline SVG from `assets/ui-icons.js`, drawn
in **currentColor**. The page used to use emoji, and on a phone that is
exactly the row of little coloured pictures the wiki's own furniture is not:
an emoji is painted by the reader's font, so on the dark and paper tones it
was the one thing that did not take the tone's ink. The static markup writes
`<i class="sbi-i" data-icon="dice"></i>` and the module fills it; the
generated markup calls `ico('dice')`, a one-line wrapper that returns nothing
at all when the module is missing, so a failed load costs a button its
picture and never its label. `.sbi` (the svg) and `.sbi-i` (the placeholder,
`display: contents`, so the svg lands as a direct child of the button exactly
as it does in the JS-built markup) are the whole of the CSS.
**`flash()` therefore saves and restores `innerHTML`** — the old
`textContent` version would have put a button's words back without its icon.

### Analyse

`SBTools.analyse(chars, ctx)` reads the roster and the controller draws it:
who acts on which night, information / misinformation / kills / protection
by tag, setup-changers and Outsider modifiers, tags and creators, warnings (no Demon, no Minion,
duplicate names, unfinished pages, no icon, nothing learns anything…) and
**the characters jinxed with someone on the script but not on it**, each with
an Add button. The jinx suggestions need the registries `start()` sets:
`setWikiChars(jinxCharIndex(allChars).byKey)` and the official name/icon maps
from roles.json — without them a jinx typed as a name resolves to nothing.
The tab is lazy like the night and jinx tabs (`analyseDirty`).

### The panel: picks, keyboard, all shown, team tools

- **The picks strip** above the list (`#sbx-picks`, `paintPicks()`): the
  characters pinned from the peek card (`prefs.pins`, ★) and then the last
  sixteen added (`prefs.recent`), one thumbnail each, a tick on the ones on
  the script. A click adds or removes; a hover peeks. Both lists are the
  reader's, not the script's.
- **Keyboard**: `/` or Ctrl+K focus the search box; ↑↓ walk the rows the
  filter box is showing (`moveHighlight`, `.hi`, `aria-activedescendant`);
  Enter adds the highlighted row, or the first match; Esc clears the box,
  then closes things.
- **+ All shown / − All shown** add or remove everything the filter box is
  currently showing — filter to a creator or a collection and take the set
  in one click (a confirm above thirty).
- **Team tools** on each roster heading (hover, always-on for touch): SAO
  arranges that one team (writing `order`, and switching the view's
  display order back to "as arranged" so the result can be seen), the die
  draws the team again, ✕ takes the team off — locks survive both.
- **The empty roster** offers the three ways in: open the panel, a random
  script, or a script published on the wiki.
- **Group** is the filter box's own select, as on All Characters (it was
  View → Grouped by, moved at the owner's request): by team, by author (the
  first name on the credit), by script or collection (`appearsIn`, else the
  derived `appearsInFrom`, else the address's set segment) or all together.
  `panelGroups()` reads `filterCtl.state.group`; the choice is kept in
  `prefs.panelGroup` (an old `view.panelGroup` is carried over). Folding is
  remembered per group key; a folded group draws no rows. **Show** narrows the panel to everyone, those not on the
  script, or those on it (the select beside Abilities; applied to the list,
  and by CSS off `data-panelscope` so a click hides a row at once), and the
  panel's **Abilities** tick both shows every ability and makes the search
  box match them.
- **⚯ on a panel row** marks a character jinxed with someone on the script
  but not on it — the Analyse tab's suggestions, painted onto the rows in the
  settle pass (`paintJinxHints`, touching only the rows whose mark changed).
- **Each roster row** has, under its ✕, a dots button that opens the peek
  card (the same card a hover or a long press opens, but it stays until
  closed). On a homebrew character the card's gear button, "Edit ability",
  turns the ability into a text box. **That ability is the script's, not the wiki's**:
  `meta.abilities[slug]`, read by the roster, the peek card, Copy as text
  and the export (`withAbilities()`), carried in share links, and never
  written to the character. An official character has no gear, because it
  exports as a bare id.
- **New character** (the panel's button, `openOwnChar()`): a character
  for this script only, never a wiki page. Name, team, ability and an icon,
  uploaded or picked from the Starlit Gallery through the editors' own
  picker (`starlit-picker.js`, loaded on first open; the modal dialog steps
  aside while the gallery is up, since a modal is drawn above everything).
  The icon is fitted with `art-normalize.js` and goes to
  `/api/my-scripts/image`, so it needs a login. Stored as
  `meta.ownChars[slug]` (`x-` + a random id, `ownEntry()` cleans it, and
  keeps how the character plays: `firstNight`, `otherNight`, the two night
  reminders, `reminders`, `remindersGlobal`, `setup`, `special`, so one that
  came in from a file is on the Night Order tab and exports whole);
  `setMeta()` puts them into `bySlug` (`syncOwnChars()`), so the roster, the
  peek card (Edit, no Swap), Copy as text and the export treat them like
  any character, and My Scripts, the account sync, undo and share links
  carry them with the meta. One taken off the roster is dropped in the
  settle pass (`pruneOwnChars()`); undo brings it back. Import turns a
  file's entry that matches nothing here but carries a name and an ability
  into one of these, so an exported script comes back whole. Publishing a
  script with one keeps its slug in the roster, where the published page
  has no character for it, so every way to `publish-script` from the
  builder goes through `goPublish()`, which names them and asks first.
  The peek card labels one "this script only", and Analyse leaves it out
  of the "unfinished on this wiki" warning.
- **View → Creator mark** (`view.showMarks`) draws each homebrew
  character's creator marks beside its name in the roster and the panel,
  on screen only. The Export tab's tick (`meta.creatorMarks`) is the
  other one: it puts them in the export and on the published page too, and
  the roster shows them for either. The panel's names are repainted in
  place (`paintPanelMarks()`), never rebuilt.
- **Notes on a character** (`meta.charNotes[slug]`): typed on the peek card
  of a character on the script, shown under its row (View → Your notes),
  carried into Copy as text and along share links.
  Never in the export.
- **The bar** has the script's name and author as two boxes typed in
  place (`#sb-name`, `#sb-author`, sized to their text by `fitBarBox()`; the
  Details boxes are the same two fields), the counts, Undo/redo, View,
  Random, Sort, Arrange, More and Publish. More holds "Export, share or
  print…" (which opens the Export tab, where Download, Copy, Share and
  Fancy Sheet live), Import and the library actions. The Analyse tab's Shape
  and "Players it can seat" boxes and Tonight's bag were taken out at the
  owner's request; the counts strip is the shape now.
- **Export** carries what was the "In the Official App" panel (hide the
  title, creator marks, almanac link, Bootlegger rules) plus a **Logo** and
  a **Background**: an https image link each (`meta.exportLogo` /
  `meta.exportBg`), shown under the box, written to `_meta.logo` /
  `_meta.background` ahead of a published page's own, carried in share
  links, and read back off an imported file's `_meta`. **Upload** (logged
  in only) shrinks the picture to 1600px and posts it to
  `/api/my-scripts/image`, and the box takes its address on the live site
  (`https://botchomebrew.wiki/assets/library/…`), which is what the file
  needs; the preview reads it from this site's own copy (`localImg()`).
  **Make one** beside each box opens a maker in `assets/script-art.js`
  (one dialog and one colour picker for both). The **logo maker**
  (`LogoMaker.open()`) sets the script's name (editable in the dialog) in
  LHF Unlovable, the Fancy Scripts title face, loaded with `FontFace`,
  filled top to bottom with two colours plus the texture and a faint
  damask (Pattern: the background maker's swirl tile, scaled to the
  letters), inside a thin
  white outline (Outline; the owner had the raised edge taken off), on a transparent
  1200x1200 square: the ink is measured (`actualBoundingBox*`, the swashes
  reach past the advance widths) and set to fill 94% of the width, never
  taller than 36% of the square, and on two lines when one line would be
  small and the split makes it clearly bigger. Its preview sits on the
  script's background when there is one. Using one also ticks "Hide the
  title" (`meta.hideTitle`), since the logo already says the name. The letters are clipped to ONE
  mask of every line (clipping line by line kept only their overlap, which
  is nothing). The **background maker** (`BgMaker.open()`): the Fancy
  Scripts back cover's swirl pattern (`assets/script-bg/swirl.webp`,
  `fancyscripts/art/back-pattern2.png` at half size, which repeats without
  a seam; light is the motif; the owner chose it over the ribbon's damask)
  laid over a two-colour gradient,
  then a mottled texture and shading round the edges, drawn on a canvas at
  1920x1080 and uploaded through the same route as Upload (WebP, or JPEG
  where the browser cannot write WebP). Presets, two colours on a picker of
  its own (a square, a hue strip and a hex box, like Fancy Scripts', since
  Android's colour input has presets only), Blend, Pattern size, Pattern
  strength, Texture and Shading; the settings are kept per browser
  (`botc_bgmaker`). Logged out it can only download. Both makers open on
  Trouble Brewing's reds (the owner's call; the logo's two colours were
  sampled off the official TB logo) and list them first as a preset.
- **The peek card closes when the tab changes** (`showTab()` calls
  `hidePeek()`).
- **Each panel group heading has a die** (add one at random from what that
  group is showing) and, grouped by team, says how many more the shape wants
  (`paintPanelNeeds`). Roster teams **fold** with a click on the heading
  (`prefs.rosterFolded`). The keys **1–5** switch tabs when nothing is being
  typed.
- **The undo stack labels its steps** (`mark('add Zhen')`, `replaceOrder(list,
  quiet, label)`, `patchMeta(fn, how, label)`): the buttons' titles and the
  Undone/Redone toasts say what moved.
- **Fancy Scripts hands its roster back** (its "Script Builder" button →
  `botc_builder_incoming` + `/script?from=fancy`, read once), the mirror of
  the Fancy Sheet hand-off; the Import panel also reads the clipboard in one
  tap (`navigator.clipboard.readText`, with the box as the fallback).
- **Analyse → "Nobody on this script…"**: the families a script can lack
  (learns something, makes information false, kills, protects, changes the
  setup — `SBTools.FAMILIES`) with a few random candidates from the panel
  for each (`gapSuggestions`, tag-based, deliberately random rather than
  ranked). The Jinx tab also lists **official-vs-official jinxes** on the
  script from `assets/official-jinxes.json`, fetched on first need — for
  information only, since the app applies those itself and the export never
  carries them.

### Peek, notes, copy as text, loading from the wiki

- **Peek** (`#sbx-peek`): hover a row for half a second with a mouse, or hold
  a finger on it, and the character is shown whole — full icon, ability,
  tags, when it acts, reminders, who it is jinxed with, Add/Remove, Swap,
  the page link. A click still adds or removes; the card never intercepts it.
- **Notes** (`meta.notes`): kept with the script in the library and in share
  links (`shape` rides along too), never in the export.
- **Copy as text** (`SBTools.textExport`): plain, Discord, Markdown or names
  only; abilities, jinxes, night order, house rules and notes as options;
  `.txt` download. The jinx tab has its own copy button; the night tab always
  shows icons.
- **From this wiki**: the Import panel's picker lists `scripts.json` and
  `collections.json` (fetched on first focus) and loads `/api/page-json` —
  the same export the page's Download JSON button saves — through the
  ordinary importer; a pasted `/s/{slug}` or `/collection/{id}` link does the
  same.

### Arrange, columns, export options

- **Two settings say "columns" and they are different things.**
  **Columns** (auto / 1 / 2 / 3) splits ONE team's own parchment into that
  many columns of rows, and `auto` is a container query on `#sb-script`.
  **Columns → 2** is the printed sheet's flow
  instead: a `column-count: 2` multicol on the whole roster, so Townsfolk
  fills the left column and the other teams run on down the right, each
  team's own grid pinned to one column inside it. A team is kept whole and
  only a long one may break (`:has(.sbx-sheet > .sbx-ch:nth-child(9))`) —
  letting every team break stranded a four-character team's heading at the
  foot of a column with an empty parchment under it, because `break-after:
  avoid` on a heading is honoured patchily in a multicol. It unwinds to one
  column below 700px, and it is **dropped while Arrange is on**: a row
  lifted out of a multicol flow lands back in the wrong column.
- **Arrange** (the button beside Sort): every row gets a grip and two
  arrows; moves
  stay inside a team and write straight into `order` (`setTeamOrder`), which
  is what the export and the published page read. Drag with a mouse anywhere
  on the row, on a phone from the grip, the same lifted-row-plus-placeholder
  technique as the night arranger. Undoable like everything else.
- **Night Order / Jinxes tabs** take `getView` + `artOf` into the shared
  widgets (reminders, icons; icons on the jinx pairs). The two night lists
  sit side by side while there is room for both and stack when there is not.
  The
  publish page passes neither and gets the plain lists it always had.
- **There is no print sheet here any more.** The builder used to write its
  own print window — icons, team colours, one or two columns, the night
  order and the jinxes — and Fancy Scripts presses the same script into the
  official parchment sheet with a night sheet, a jinx page and a back cover,
  and exports it as PNG or PDF. Two answers to "print this" and the worse
  one was on the button, so **Fancy Scripts is the only visual export**: the
  Fancy Sheet button hands the roster over (`doFancy`). Do not add a second
  one. What the print sheet could do that nothing on screen could is now
  **View → Columns → 2**.
- **The Export tab** also carries a JSON preview and
  the **Character ids** widget (`export-ids-editor.js`, the same one
  publish-script mounts) writing `meta.exportIds`, which `buildPageExport`
  already reads. **The credits Fabled is not optional** — see below.

### The credits Fabled

Every export and copy from the BUILDER carries one extra entry, and nowhere
else does: the **botchomebrew.wiki credits Fabled** (the site's pirate skull,
id `botchomebrewwiki`), whose ability reads "This script was made on
botchomebrew.wiki and contains characters by: …". The "Name each creator's
characters" tick (localStorage `botc_script_credits_detail`) swaps the plain
name list for one naming each creator's characters, and the exact line is
shown under a disclosure in the Export tab. `buildCreditsFabled()` in
render.js builds the object and `buildPageExport` takes it as `opts.credits`,
which ONLY this page passes — a published `/s/` or `/collection/` JSON box is
the author's own script and must never carry the wiki's signature. The
builder's Import, mass-upload.html and the Token Tool all skip the id, so a
round-trip neither reports it missing, nor turns it into a character page, nor
prints a token for it.

## Page customization (theme kit, custom CSS, custom URLs)

Scripts, collections, wiki pages/articles, news and creator pages (/u/) share
ONE theme kit: `data.theme`, validated by `PageRender.sanitizeTheme()` (server
on save AND at render, client in the editors) and applied by `themeAttrs()` as
`theme-*` classes + `--pg-*` custom properties on `<body>`. Three layers, shown
in this order by `assets/theme-editor.js`:

1. **Quick styles** — `THEME_PRESETS`, each nothing but a bundle of theme
   fields. Applying one replaces the `THEME_STYLE_KEYS` and keeps the page's
   images, image sizes and custom CSS.
2. **Knobs** — heading/body font (`FONT_PRESETS`/`FONT_STACKS`, all
   self-hosted or system) or any Google Font (`gFont`/`gBodyFont`, letters,
   digits and spaces only — `GOOGLE_FONT_RE`; the page then loads
   fonts.googleapis.com, the owner's choice), nine colours
   (`THEME_COLORS`), background colour/gradient/fit/position/darken/blur,
   box opacity/corners/border/shadow, page width, "size of everything"
   (`zoom`), heading case and glow, paragraph alignment. Ranges are in
   `THEME_NUMBERS` with the value that means "not set", which is never
   stored. The page background is ONE composed value (`--pg-bgl`) on the
   fixed `body::before` layer; its url() stays root-absolute (see below).
   CSS rules are in styles.css under "Theme kit: the deeper knobs", keyed on
   the body classes, so an untouched page draws exactly as before.
   **Character boxes, team headings and dividers** have knobs of their own
   (`card*`, `team*`, `rule*` fields; `tc-*` / `tt-*` / `tr-*` classes in
   styles.css under "Theme kit: character boxes, team headings, dividers"):
   the boxes are a collection/creator page's `.char-card` AND a script
   page's `.script-char-row`; the headings `.type-header` and
   `.script-team-head`; the dividers `.type-rule`, the script heading's
   border, `.gen-sech-wrap`'s side lines and `.wiki-rule`. Fonts are
   `THEME_FONTS` pairs (preset key + Google family). Every preset derives
   these from its own panel colours unless it names them.
3. **Custom CSS** — `theme.css`, stored as typed (capped at
   `THEME_CSS_MAX`), cleaned by `CustomCSS.clean()` at render time and
   printed as `<style id="page-custom-css">` after the site's stylesheets.
   `pageShell({customCss})` wraps the body in `.ucss-frame > .ucss`; every
   author rule is rewritten under `.ucss` (`body`/`html`/`:root` mean the
   page area), printed as `:is(.ucss,#ucss)` so the scope weighs like an id:
   a bare `.ucss h1` lost to the site's own theme rules
   (`.theme-heading :is(…)`) and to `.sv-section p`, so most custom CSS did
   nothing, nesting and `&` are refused, only `url()` may fetch (https,
   /assets/, data:image, #fragment; never `/api/`), image-set()/src()/…
   and backslash escapes outside strings are refused, so are `&` and an
   unclosed bracket in a value outside quotes, global at-rules are
   dropped, @keyframes/@font-face names are prefixed `u-`, and `<` never
   survives. `.ucss-frame` has `contain: paint`, so nothing an author writes
   can draw over the top bar or outside the page. Comments mount after the
   frame and are out of reach. `migration/tests/customization.test.mjs` holds
   the escape attempts — add to it before loosening anything.

**OpenDyslexic** is a font preset (`dyslexic`) a page owner can pick like any
other; it is self-hosted (see assets/fonts/README.md).

**Text on the background** (`bgText`, `textEdge` shadow/outline/both,
`edgeColor`): colour and an edge for the title, tagline, counts and the
creator page hero, which sit on the background image rather than in a box.
One selector list in styles.css ("Theme kit: text on the background").
The filter box, its toggle and the JSON/jinx bars follow `panel`, `text`,
`border` and `accent` like the big boxes ("Theme kit: the rest of the paper").

**Layout** (sizes and positions, the editor's "Layout" section): character
box width (`cardW`, the grid's minimum column), boxes per row (`cardCols`),
the space between and inside them (`cardGap`, `cardPad`), the icon above or
right of the text (`cardLayout`), text alignment (`cardAlign`), ability text
full / 3 lines / hidden (`cardAbility`), an exact page width (`pageW`), the
padding of the big boxes (`panelPad`), title size and title/banner alignment
(`titleSize`, `topAlign`), the information box's side and width (`infoPos`,
`infoW`: script side column and a wiki page's fact box) and the space between
sections plus their ORDER (`secGap`, `order[]`). `order` is a list of keys
from `PageRender.THEME_SECTIONS` (per kind: script, collection, profile),
written as `--pg-o-{key}` and read by `order:` on the sections, which become a
flex column (`tl-flow`) only when `order` or `secGap` is set; an unlisted
section falls after the listed ones (CSS fallback 50+). The hooks are
`.sv-main` + `.sv-s-*` on a script, `.coll-flow` / `.coll-top` on a
collection, `.prof-panel` + `data-sec` on the creator page. Classes are
`tl-*` ("Theme kit: layout" in styles.css). Column rules only apply above the
phone breakpoints, and "left" keeps the info box below the page on a phone.
`THEME_LAYOUT_KEYS` are excluded from `THEME_STYLE_KEYS`, so a quick style or
"Reset every style setting" never undoes an arrangement; the Layout section
has its own reset.

**Moves** (`theme.moves = {key: [x, y]}`): any part of a page dragged to
where its owner wants it, in the live preview's "Move things" mode. A key is a
named part (`PageRender.MOVABLE`: title, banner, info box, each section…), a
character box (`c:{identity}`, matched on `data-slug` — script roster rows
carry it too), a team block (`t:{team}`, `data-team`) or a creator-page
section (`s:{sec}`). `sanitizeMoves()` validates keys and clamps integers;
`movesCSS()` turns them into `translate` rules (+ `position:relative;z-index`
so a moved part draws on top), printed as `<style id="page-moves">` by
`pageShell()` and by profile.html, inside `@media (min-width: 901px)` only:
offsets made on a desktop would wreck a phone's one-column page. The flow is
untouched (a moved part leaves its space), so taking a move off restores the
page exactly; `body.tl-moved` clips sideways overflow. `moves` is a layout
key, so quick styles keep it.

**Stickers** (`theme.stickers`, up to `STICKERS_MAX` 24): free-standing
GIF/PNG/JPEG/WebP images placed by their centre at `x`/`y` % of the page area
(or of the screen when `pin: 'screen'`), `w` px wide (capped at 90vw), with
turn, see-through, mirror, `layer` front/back, an animation and "hide on
phones". `PageRender.sanitizeStickers()` whitelists `src`: an https link
(never `/api/`) or the page's own slot `{base}-st{n}.{ext}` — the same base its
background uses (`scripts/{slug}`, `collections/{id}`, `pages/{slug}`,
`news/{slug}`, `avatars/u{id}`). `uploadSlotDenied()` strips `-st{n}` like
`-logo`/`-bg`, so a sticker slot is the page's; a creator page uploads through
`/api/account/avatar` with `kind:'st', n` (the only avatar slot taking a GIF).
`stickersHTML()` is drawn first inside `<main>` (on body in profile.html),
OUTSIDE the custom-CSS frame, so author CSS cannot reach them and the frame
cannot trap a pinned one. They never take a click (`pointer-events: none`),
the layer clips overhang (no sideways page scroll on a phone), and front ones
stay under the top bar (z 30). The editor (theme-editor.js) uploads on pick —
so only once the page exists — and lets them be dragged in the live sample.
The live preview (page-preview.js) lets them be dragged too, in either view
and with or without "Move things": a drop writes the sticker's own `x`/`y`,
and `ThemeEditor.store()` redraws the sticker cards so the sliders follow.

**Creator pages** keep their theme in `users.profile_json.theme`, saved by
`POST /api/account/theme` (never by `/api/account/profile`, which keeps it —
`packProfileExtra()` is the one writer). Its background is uploaded through
`/api/account/avatar` with `kind:'bg'` to `avatars/u{id}-bg.{ext}`
(`profileThemeBase()`). `/api/user` returns it; profile.html applies it in the
browser (`applyProfileTheme`), moving the hero and sections into the frame
when there is custom CSS. The anonymous `/api/user` edge copy can lag a theme
change by up to its 30-minute ttl; the owner, logged in, sees it at once.

**Custom URLs** (scripts, collections, wiki pages and articles): the owner may
give a page its own address (`data.customUrl`, owner-only like `publicEdit`;
a save that does not send the field keeps it). The PK slug stays the identity
— comments, views, pins and images do not move. A lazily ALTERed, UNIQUE
`custom_url` column on scripts/collections/pages is what requests resolve by
(`rowByCustomUrl`): slug first, then custom address, then `redirects` (old
addresses). Arriving by anything but the custom address is a 301 to it, made
AFTER the draft/deleted (and, for /p/, parent) gates. `settleCustomUrl()`
validates before the write (`addressTaken()`: another page's slug, id, custom
address or live redirect), `commitCustomUrl()` writes the column after it and
leaves the old address as a redirect. **An address only parked by the same
account's page is theirs to hand on**: the slug of a page that now lives at a
custom address of its own, or a redirect to one of their pages (so a script
made as "Melancholia" and moved to `graveyard-rotations` does not keep a new
Melancholia off `/s/melancholia`). A live custom address never is, and nobody
else's page ever is. On the read side `preferCustomUrl()` lets the claimant
answer at that slug. A new script/collection/page never lands
on somebody's custom address, `/api/slug-check` counts them as taken, and
`prepareRestore` pins `customUrl`. Creator pages' URL is still the username.

## Dark mode (the colour table)

A signed-in reader can switch the wiki to a dark theme. **The one switch is
the "Dark Mode" tick on the account page** (the owner's call, 2026-11: a moon
button in the top bar and a row in the hamburger menu were built and taken
out again; do not put a switch anywhere else without asking). It is an
account setting, **light is the default**, nothing follows the device's
setting, and signed out the wiki is always light. The owner asked for the
wiki's own look in purple, textures kept, not a flat dark skin.

- **Where the choice lives:** `users.profile_json.dark` (private; kept by
  `packProfileExtra()`, never sent by `/api/user`). `POST /api/account/dark
  {on}` saves it; `/api/me` and `/api/account` hand it back as `dark`. A page
  cannot wait for `/api/me` before its first paint, so the choice is mirrored
  in the browser (`localStorage botc_theme`, `'dark'` or nothing): data.js's
  `fetchMe()` brings the mirror in line with the account (`syncTheme()`),
  which is how it reaches a second device (one light page there, then dark).
  The head line and `BotcData.theme.choice()` also require the `botc_li`
  login hint, so logging out turns it off with no switch needed.
- **Every colour on the wiki is a CSS variable.** `color: #6b5d49` is written
  `color: var(--fg-6b5d49)`: the name is the ROLE the colour plays (`fg` text,
  `bg` surface, `bd` border, `sh` light shadow) and its light value. One
  colour does opposite jobs (#5b1f21 is body text on parchment and a button's
  fill under white text), which is why the role is in the name. The older
  named variables keep their name for their main role and take a suffix for
  the others (`--maroon` is text, `--maroon-bg` a fill, `--maroon-bd` a
  border).
- **`node migration/theme-vars.mjs` owns the table.** It rewrites any bare
  colour in `assets/styles.css`, `editor.css`, `comments.css`,
  `redesign-create.css`, every page's `<style>` blocks and `style=""`
  attributes, and the `style=""` strings of the scripts in its `JS_FILES`
  list, then regenerates the two blocks between the "Colour table" markers in
  styles.css: `:root` (light, the value in each name) and
  `:root[data-theme="dark"]`. A dark value is `darkOf(role, colour)` (warm
  neutrals take the purple hue, lightness is mirrored about the parchment;
  team colours, gold and red keep their hue) unless `DARK` in that file names
  it by hand. **Run it after adding CSS that names a colour**, then the asset
  build. `--check` (a test runs it) fails on a bare colour or a stale table;
  `--report` lists what was skipped.
- **Left alone on purpose:** `header-redesign.css` (the top bar looks the same
  in both themes), any declaration marked `/*keep*/` before its semicolon
  (the hamburger's bars), any rule whose selector says `data-theme`, theme-kit
  rules (`--pg-`), canvas code (Snapshot, tokens, the jinx map), emails and
  the Worker's draft bars.
- **Textures:** the parchment is `--tex-parch` (root-absolute, see the
  comment on it); dark swaps in `assets/parchment-night-v1.webp`, the same
  sheet recoloured by `migration/make-night-parchment.py` (a changed picture
  takes a new name: it is cached for a year). The page background keeps its
  picture under a darkening layer. The top bar's Community Created Content
  badge swaps to the owner's night version (`assets/ccc-night-v1.webp`, from
  `ccc-night.png`) through `content: url()` on the `<img>`, so no page's
  markup changed. All of these, the purple homepage button and the
  light edge on logos drawn for parchment are the hand-written "Dark theme"
  block at the END of styles.css. Write dark-only rules there, with literal
  colours.
- **No flash:** one inline line in every page's `<head>` (and `EARLY_THEME`
  in `pageShell()`) sets `<html data-theme="dark">` before first paint, from
  the mirror and the login hint. A test checks every page has the identical
  line, so a new page needs it too. `BotcData.theme` (data.js: `choice`,
  `set` for the mirror, `apply`, `ownColours`) is the same rule for anything
  that changes it later; it fires `botc-theme` on `document`, which the editors'
  preview frames (char-preview.js, page-preview.js) follow.
- **A page with colours of its own is never darkened.** `themeAttrs()` adds
  `own-colours` when a theme sets any `THEME_COLORS` key, `panelAlpha` or
  custom CSS (`PageRender.ownsColours`); `pageShell()` turns that into
  `<html data-own-colours>`, which the head line respects, and profile.html
  and starlit.js call `BotcData.theme.ownColours()` once they know. The
  night palette is built for the wiki's parchment, not for a page somebody
  else designed. Fonts, layout and a background image alone do not count.
- **Checking it:** `migration/tests/dark-mode.test.mjs` holds the invariants
  (every dark text colour is light, every opaque dark surface is dark, red
  stays red). A contrast pass over real pages needs a browser.

## Night order (script pages)

Two questions, answered in two places, and keeping them apart is the design:

- **Who acts** belongs to the character: it is on a night list because its own
  `firstNight` / `otherNight` is above zero, and nothing on the script can add
  or remove anyone. Official characters take their positions from
  `assets/night-order.json` through `official-roles.js`; without that merge
  they carry 0 ("does not wake") and drop out of every script's Night Order box.
- **What order** belongs to the script's owner, as
  `nightOrder: {first: [slug], other: [slug]}` in the script's `data`.
  `sanitizeNightOrder()` caps each list at 210 and drops the key when empty.
  Dusk, minion info, demon info and dawn (`night-order.json`'s `meta`) are
  rows in both lists, stored as `@dusk` etc. (no identity has an `@`), so an
  owner can put a character either side of one; unarranged they sit at their
  official positions. The page box, the arranging panel and the export's
  `firstNight`/`otherNight` all read them off `nightItems()`.
  The roster itself takes up to `SCRIPT_CHARACTERS_MAX` (200) and a longer one
  is **refused** with a 400, never trimmed (it used to be cut to 100 in
  silence).

`PageRender.nightItems(entries, nightOrder)` in render-page.js is the single
source of truth. The SSR page renders through it and both arranging panels (the
Script Builder's and publish-script.html's, one widget in
`night-order-editor.js`) arrange through it, so the owner's list IS the reader's
list. A character the arrangement has not seen, added since it was last saved,
is not dumped at the end: `sortNightItems()` slots it in after the last
arranged character that acts before it does. An untouched script stores no key
and keeps following the characters' own numbers, so fixing a character's wake
position still moves it everywhere that never overrode it.

## Jinxes on one script

A jinx normally belongs to the characters: both character editors write it into
the character's own `jinxes`, and any script holding both ends shows it. That is
right for a rule the character carries everywhere, and no help to a script that
wants to drop one or add a rule that only holds here. So a script may carry
`jinxEdits: {off: ["slugA|slugB"], add: [{a, b, text}]}`, capped by
`sanitizeJinxEdits()`.

`PageRender.scriptJinxes(entries, edits)` is the single source of truth: the
page renders through it, `jinx-editor.js` edits through it, the export is built
from it. **Nothing is written back to the characters**, so another script keeps
whatever they say. The pair key is the two slugs sorted and joined with `|`, so
it reads the same whichever end wrote the jinx.

The export is the fiddly half, because the official app reads jinxes off the
CHARACTERS. `jinxExportMap()` rebuilds the list of only those characters whose
jinxes actually changed; one the script never touched exports byte-for-byte as
before, and a jinx it carries with someone *not* on this script is left alone.
An official character normally exports as a bare id, but if this script gives it
a jinx the bare id has nowhere to carry it, so that one is written out in full.

## The official app's script JSON (`_meta`)

The export follows the schema at
`github.com/ThePandemoniumInstitute/botc-release`. Beyond `name`/`author`/
`logo` (the page's **logo**, falling back to its header banner, absolute —
a Bloodstar import has a logo and no banner, and reading the header alone
exported none):

- **`background`**: the page background (`theme.background`) as an absolute
  URL. One upload serves both the wiki page and the app.
- **`hideTitle`**, **`almanac`**, **`bootlegger[]`**: set on publish-script's
  "In the Official App" panel (bootlegger rules have their own "Bootlegger
  Rules" section). Bootlegger rules also show on the script page under
  *Bootlegger Rules*, or a reader would only find them inside the JSON;
  `bootleggerAt` says where — under the characters (unset), `'top'` (above
  the synopsis) or `'side'` (a sidebar card under the information box).
- **`firstNight` / `otherNight`**: the arranged night order as ids. Only written
  when the owner arranged one. Left out, the app orders by each character's own
  number and reaches the same answer, so writing it anyway would freeze today's
  answer into the file.

The night is not only characters: dusk opens it, dawn closes it, and the first
night has the minion and demon info steps in the middle. Those live in
`assets/night-order.json` under `meta`, positioned from their neighbours on the
official sheet (minion info after Tor, between the Magician and the Snitch, demon info
between the Summoner and the King). Whoever loads that file hands them to
`PageRender.setNightMeta()`; **without them the sequences are not written at
all**, rather than publish a night order those steps are missing from.

## Public editing, and page history

A page belongs to whoever made it. Its creator may open it to other people,
stored on the page's `data` as `publicEdit`:

- **`'all'`**: anyone with an account may edit the page.
- **`'all-but-ability'`**: the same, except the **ability text**. Characters
  only. The save handler re-pins `ability` from the stored row for this
  mode, and `customJson` with it (a custom JSON replaces the page's JSON box
  outright, so it would be a second way to rewrite the ability). The editor
  locks both boxes and says so. On a script or collection
  `sanitizePublicEdit(v, type)` stores it as `'all'`.
- **`'tags'`**: anyone with an account may change the tags and nothing else.
  Characters only; on a script or collection it is treated as closed.
- **`'closed'`** (`PUBLIC_EDIT_CLOSED`): the owner chose "Only me". Stored as
  a word rather than as nothing so the choice is remembered — see the
  default below. Reads as closed everywhere (`publicEditMode()` returns `''`
  for it). On a character it switches the tags-open default off; on a script
  or collection it is the choice that closes the owner's characters and wiki
  pages on it (see "A set's choice governs its pages" below), which nothing
  stored — "not set" — never does.
- **`'suggest'`**: anyone with an account may PROPOSE a version for the creator
  to approve. Not write access: every save handler asks `permCanWrite()`, and
  'suggest' is not a writing mode, so it can never be mistaken for an edit.
- **`'approved'`**: only the accounts the creator NAMED may edit — see below.

`editPermission(env, sess, type, row)` is the single answer to "what may this
session do to this row": `'owner'`, `'approved'`, `'all'`,
`'all-but-ability'`, `'tags'` or `''`.
Never open whatever the setting says: a **draft** (except approved editing) and
an **admin-protected** page.

### The default: tags open until the owner tags the page

A **character** whose owner chose nothing is not closed. Its tags are open to
anyone with an account (`'tags'`, exactly as if the owner had picked it) for
as long as the page has no tags of the owner's own. `defaultTagsOpen(type, d)`
in worker.js is the whole rule and nothing is stored for it:

- no stored mode, and not `'closed'`;
- and the page has no tags, **or** its tags are marked `tagsBy: 'guest'`.

It ends the moment the owner acts: an owner save **with tags** (the save
handler deletes `tagsBy` on any owner save, so tags the owner saved are the
owner's), or any explicit choice in the "Who can edit" select, "Only me"
included (that is what `'closed'` exists for). A broader mode (`'all'`,
`'all-but-ability'`) already includes the tags. Tags supplied by a guest —
under the default or under `'tags'` — are stamped `tagsBy: 'guest'` so a
stranger tagging the page does not shut it behind themselves; an admin saving
somebody else's page counts as a guest there. A page carrying tags and no
mark is taken as tagged by its owner, which is every page tagged before the
rule existed. `tagsBy` is in `CARD_DROP_FIELDS`.

`effectivePublicEdit(type, d)` is the mode in force (stored, or the default),
which is what `/api/page-history` reports and history.html prints. `/api/page`
adds `editDefault: true` when a guest's `'tags'` came from the default, so
edit.html's banner says the page has no tags yet rather than crediting the
creator with a choice. The owner's editor draws the status bar from the
select **and the tag picker**: nothing chosen with an empty tag box is
`'default'` in `EDIT_STATUS`; nothing chosen with tags of the owner's own is
`''`. The select's first option is the default, and "Only me" posts
`'closed'`. The dashboard's "Open tag editing" card predates the default and
now mostly finds nothing to do; it treats `'closed'` as a chosen mode.

### Opening the pages nobody looks after

`POST /api/admin/open-editing` ({dryRun:true} first; dashboard card "Open
editing on unowned pages") sets every character with **no owner, or owned by
the import account** (`username`, default `admin` — deliberately not every
admin account) to `'all-but-ability'`. The members of the collections in
`except[]` (default `ravenswood-chronicle`, resolved through
`rosterCharacterSlugs()` / `resolveCollectionMembers()`) are left exactly as
they are. A page already on the mode is skipped, so it is re-runnable; a page
on any other mode, `'all'` included, is moved onto it — these pages have
nobody whose choice that was. Logs `open-editing`, which is in
`FEED_CHANGING_ACTIONS` (so is `tags-open`) because `publicEdit` rides the
feeds. Rows whose JSON cannot be parsed are reported and skipped
(`readRowDataStrict()`, shared with the tags-open card).
`canEditRow()` still means ownership, and everything belonging to the creator
goes through it: renaming, publishing, unpublishing, deleting, rolling back, and
the setting itself. `/api/publish` and `/api/delete` are deliberately left on
`canEditRow`.

The save handlers enforce the rest:

- **Tags-only writes are rebuilt, not diffed.** The stored page *is* the save
  and only `tags` comes from what was posted, so nothing else a client sends
  can reach the row. Capped at `PUBLIC_EDIT_TAGS_MAX`.
- A non-owner save carries the stored `publicEdit`, `curata` and `status`
  forward: a guest can neither open a page further nor close it behind
  themselves, and cannot publish or unpublish it. A guest save that would fail
  `missingForPublish()` is **refused**, not demoted to draft, or clearing one
  field would unpublish somebody else's live page.
- A non-owner payload over `PUBLIC_EDIT_MAX_BYTES` is refused (413).
- The editor makes the **name read-only** for a guest: renaming moves the URL,
  and that stays with the creator.
- **An open page is open to its art too.** Image uploads go through
  `canEditPageArt()` — ownership, an approved editor, **or** a guest on a page
  whose mode is `'all'` / `'all-but-ability'`. They used to go through
  `canEditPage()`, which is ownership or an approved editor and nothing else,
  and the mismatch showed: the editor offered a guest the art pickers, took
  their icon, and the upload came back *"the art slot for X already belongs to
  a character on another account — give your character a different name"*, on
  somebody else's page they cannot rename. The save handler had already
  settled it the other way, since a guest's save carries `art`/`image` and the
  alternates straight through — they could always repoint a page at an image
  hosted anywhere, and were refused only when uploading into the slot named
  after the page itself, so the block protected nothing. `'tags'` and the
  tags-open default stay out (that editor shows nothing but the tag picker),
  and so does `'suggest'`: a suggestion is stored rather than applied, so it
  must never land in the live page's R2 slot — which is why edit.html disables
  the art inputs there. `canUploadArt()` in edit.html is the same answer on the
  browser side, and it is what gates the automatic printable token.
- Every public edit notifies the owner (`notifyPageEdit`) through the same `dms`
  row comments use, so it rides the unread count and the mail flag.

### Approved editing (`publicEdit: 'approved'`)

The mode that shares a page with **named accounts** instead of opening it to
everyone. They edit it as the creator would; the creator keeps the page.

- **The list lives on the page's `data` as `editors`**, one `{id, username}`
  per account. The **id is the authority** — it is what every permission check
  reads, it costs no lookup (a session already carries `userId`) and it
  survives a change of handle. The **username** is only what the owner's editor
  shows back. `sanitizeEditors()` resolves whatever a client posts (pairs, or
  the bare names the owner typed) through `selectUserByName()`, so a name
  nobody answers to can never become a permission; what it could not resolve
  comes back as `editorsUnknown` and the editor says so rather than dropping it
  in silence. Capped at `PAGE_EDITORS_MAX` (20). The owner is never on their
  own list.
- **`editors` never goes on the wire.** `buildPublicJSON` deletes it: it is the
  creator's administration, it holds account ids, and nothing public reads it —
  an editor loads the page through `/api/page` like the owner does. The page's
  Editing row says *shared* and stops there; who the editors are is not
  announced.
- **An approved editor reaches a DRAFT**, which no other mode does. A
  collaborator is most use before the page goes live, and there is no stranger
  to hide it from. `canEditPage()` is that gate — ownership **or** an approved
  editor — and it is what the `/c/`, `/s/` and `/collection/` draft checks and
  `/api/page` ask. `canEditRow()` is untouched and still means ownership.
- **They cannot publish it.** Every save handler pins `status` from the stored
  row for anyone but the owner, so a shared draft stays a draft until its
  creator publishes it. The editors say so instead of showing a Publish button.
- **They cannot change who else may edit.** `publicEdit` *and* `editors` are
  both carried forward from the stored row for a non-owner save, so an editor
  can neither add a friend nor take the others off.
- **They can replace the page's art.** `/api/upload` checks the image slot's
  page with `canEditPage()`, and a slot whose page said yes skips the
  "somebody else's file is already here" catch-all — otherwise a shared
  character could never get the icon that is keeping it out of drafts.
- **They can rename**, unlike an `'all'` guest (whose name field the editor
  locks). Renaming is an address change and nothing else now, and this is
  somebody the creator picked by hand.
- Being added arrives as the notification the site already has: a `dms` row
  (`notifyEditorsAdded`) that rides the unread count and the mail flag. It
  scrolls away, so **`GET /api/shared-pages`** is the standing list, shown as
  *Shared With You* on the account page. Without it there is no way back to a
  shared draft: by design it is in no feed, no search and no browse page.
- **A set's choice governs its pages: a script or collection's "Who can edit"
  choice is the one in force on the character pages on it**
  (`governingParent()` / `sharedParentPages()` in worker.js; `waterfallParent()`
  is the approved-editor half of it). The roster IS the
  work: a creator who set their collection to approved editing, or to "Only
  me", meant the set — and an editor who can fix the script's synopsis but not
  a typo in any of its characters has been given the smaller half. So a chosen
  mode on the set — `'closed'`, `'approved'`, `'suggest'` or `'all'` — is the
  mode in force on every character on it that the same account owns, and the
  character's own `publicEdit` is dormant while it is; the tags-open default
  never applies under a governing set either. A set whose owner chose nothing
  ("not set", the empty value every set carried before this existed) governs
  nothing. `'approved'` grants exactly `'approved'`, so everything above still
  holds — drafts yes, publishing no, the editor list no — and the character's
  own named editors still count beside the set's. Derived on read, never
  written through: a character added to the set later is covered without
  anyone re-saving, taking the choice off the set puts every page back on its
  own setting, and nothing bulk-writes a hundred rows. It was built because an
  owner set a 96-character collection to approved editing and every page
  stayed open: the admin sweep had put `'all-but-ability'` on each of them
  while they were still unowned, and the collection's choice reached none.
  **It reaches only characters owned by the SAME account as the parent page.**
  A collection can list anybody's characters, so without that rule a choice on
  one would open or close strangers' pages, which is not the owner's to do. An
  unowned page (half the wiki) is reached by nothing. A character on two
  governed sets takes the collection's choice over the script's, then the
  first in table order — the precedence `characterQualifier()` uses to file it.
  `sharedParentPages()` is the lookup: the few script/collection rows that
  carry a `publicEdit` at all, memoised per isolate against `contentVersion()`
  exactly like `curataCollections()`, so the check costs one cached query
  rather than a scan per page view. Membership goes through
  `resolveCollectionMembers()` with the single character as the whole corpus —
  one membership rule, not a second copy of it. **That makes the roster a
  permission, so the owner's own characters on it are the owner's to add or
  remove.** A non-owner save of the set (an `'all'` guest, an approved editor)
  keeps exactly the membership the stored row gave the set owner's characters
  (`pinOwnerMembership()`: additions dropped, removals put back where they
  stood) — otherwise adding the owner's closed character to a set open to
  everyone opened it, and an approved editor reached its drafts. Everybody
  else's characters stay theirs to add and remove, and a collection's `match[]`
  is pinned for non-owners outright, since a match term sweeps pages in by
  their "Appears in" text and there is no telling whose it would catch.
  The characters are deliberately
  **not** listed in *Shared With You* (a 200-character roster would bury the
  pages actually shared); the parent's row says "and its characters" and is
  the way to them. `/api/page` returns `editVia` naming the parent, so
  edit.html's banner can say where the permission came from instead of
  claiming somebody named you on this page, and `governedBy`
  (`{type, key, name, mode}`) so the owner's editor can lock its own "Who can
  edit" control on the set's choice and send them to the set to change it —
  the control and the status bar must never disagree, and the select's value
  is what the save posts, so a governed page's stored setting follows the
  set's on its owner's next save. `/api/page-history` and `/api/suggest` read
  the mode in force through `effectiveModeFor()` (`publicEditVia` on the
  history response says which set). The set editors' select offers "Not set"
  (`''`) and "Only me" (`'closed'`) as two options for exactly this reason,
  and their status bar asks `editStatusHTML` for `'unset'` with a `what` that
  names the set and its pages.
- **The set's choice reaches its custom wiki pages (`/p/`) the same way**
  (`wikiPageAccess()` / `parentSharingMode()` / `isParentApprovedEditor()` /
  `mayAddWikiPage()`), with the same boundary: only pages owned by the parent's
  owner. A wiki page has no `publicEdit` of its own, so the parent's choice is
  the whole of its answer: `'approved'` admits the named editors to the content
  (drafts included), the page's image slots, the parent's Pages section with
  drafts, and **adding** pages — which are saved as drafts owned by the
  PARENT's owner, so they stay inside the share and going live is still the
  owner's call; `'all'` admits anyone with an account to a PUBLISHED page (a
  draft stays the owner's and the named editors'), editing but never adding;
  `'suggest'` reads as closed, because a wiki page has no send path for a
  suggestion; `'closed'` and "not set" keep it the owner's. Every non-owner
  save keeps the stored status, is size-capped, and DMs the owner
  (`notifyPageEdit`); delete and rollback stay `canEditRow`. `/api/wiki-page`
  returns `access` (`'owner'`|`'approved'`|`'all'`|`''`) and `editVia`;
  `/api/wiki-pages` returns `isOwner`; publish-page.html hides Publish/Move to
  Draft/Delete for anyone but the owner and says where the permission came
  from.
- `assets/approved-editors.js` is the one naming widget, mounted by all four
  editors (`create.html`, `edit.html`, `publish-script.html`,
  `publish-collection.html`) so the three page types cannot drift apart. It
  confirms a handle through `GET /api/account-lookup` as it is typed; the
  Worker resolves the list again on save regardless — the lookup is a courtesy,
  never the check.

Wiki pages (`/p/`) carry no `publicEdit` of their own: giving them one would
mean teaching `/api/wiki-page` the whole machinery. The one way in for anyone
but the owner is the parent's choice, waterfalled as above.

**History is public and drafts have none.** `saveRevision()` skips any row whose
stored status is not `published`: a draft is saved over constantly while it is
written and nobody wants those versions back, so a page's history starts at the
version that went live. What is snapshotted is the version being *replaced*, so
taking a published page back to draft still records what was live.
`REVISIONS_KEEP` is 50.

- `GET /api/page-history`: the log, one entry per revision with who saved over
  it, when, and **what changed** (`diffFieldLabels` compares the top-level keys
  of the two blobs; `FIELD_LABELS` names them). Public for a published page,
  owner-only otherwise.
- `GET /api/page-revision`: one entry in detail, every changed field with its
  before and after text (`diffFieldValues`).
- `POST /api/page-rollback`: put a version back. Owner or admin, and it
  snapshots the current version first, so a rollback is itself undoable.
  **Content comes back; the page's administration does not**
  (`prepareRestore()`, shared with `/api/admin/rollback` and an approved
  suggestion): `curata`, `curataOptOut`, `creditUnlinked`, `publicEdit`,
  `editors`, `tagsBy` and `_draftNote` stay as they are now, a collection keeps
  its id, the team is normalised, an exact official copy is refused, and a
  character's address is recomputed from the restored name and set, with a
  redirect left behind, exactly as a save does.

## Suggested edits

A page set to `publicEdit: 'suggest'` collects proposed versions in the
lazily-created `suggestions` table (`entity_type`+`slug`, the suggester, an
optional `note`, the whole proposed page as `data`, `base_updated_at`, and a
`status` of open/approved/declined/withdrawn). A suggestion is the same object
the editor would have saved, stored rather than applied.

- `POST /api/suggest`: propose one. Refused for the page's own owner (they just
  save), a page not in suggest mode, a protected or unpublished page, and a
  proposal identical to the page as it stands. Owner-only fields (`publicEdit`,
  `curata`, `status`, `slug`) are stripped on the way in.
- `GET /api/suggestions?type=&slug=`: a page's suggestions, each with the
  field-by-field difference from the page **as it stands now**, and a `stale`
  flag when that differs from what it was written against. Visible to the owner,
  to admins, and to each suggester for their own — and only while the page is
  one the reader could open: a draft or deleted page is a 404 to everybody
  else, the suggester included (their entry comes back with the page), and the
  diffs never carry `PRIVATE_DATA_KEYS` to anyone but the owner.
- `GET /api/suggestions?inbox=1`: everything open on pages this account owns.
- `POST /api/suggestion`: `approve` / `decline` (owner or admin, with an
  optional reply) or `withdraw` (the suggester). **Approving is an ordinary
  save**: `saveRevision()` snapshots the current version first, so it shows up
  in the history and can be rolled back, and owner-only fields are re-pinned
  from the row rather than taken from the suggestion. It goes through
  `prepareRestore()` (see the rollback above) with the publish bar on, so a
  live page cannot lose what it needs to stay live through an approval.

`suggestions.html` serves both `/suggestions?type=&slug=` (one page's queue,
with Approve / Decline / Withdraw) and `/suggestions` (the owner's inbox).

**Only characters can be suggested against so far.** `POST /api/suggest` is
called from `edit.html` alone: the full form, a note box, the name locked and
**the art inputs disabled**, because an upload would write into the page's own
R2 slot, which is the one thing an unapproved suggestion must not touch.
publish-script.html and publish-collection.html have no send path, so they go
read-only in suggest mode and say so. A script or collection set to 'suggest'
therefore advertises a queue nobody can add to; either wire the send path into
those two editors or take 'suggest' out of their dropdowns.

### Where the edit status is shown

**A page's edit status lives on its EDITING page, not on the page itself.** It
used to be an "Editing:" row in the reader's info box on `/c/`, `/s/` and
`/collection/` (`openEditRow()` / `openEditRows()`, both now gone), which told
the one audience that cannot act on it and never told the owner, whose setting
it is. `Render.editStatusHTML(mode, {links})` is the single source of the
wording, used by `edit.html`, `publish-script.html` and `publish-collection.html`
to draw a bar at the top of the form (`.edit-status-bar`). Three rules:

- **It is the owner's bar.** A guest editing an opened page already gets the
  editor's own banner (`guestBanner()` / `applyEditMode()`), which says the same
  thing from their side, so the wording in `EDIT_STATUS` addresses the owner.
- **It is drawn from the `<select>`, not from what loaded**, and re-drawn on
  change — so the bar and the control can never disagree. It says what the next
  save will store.
- **A page that does not exist yet has no bar**: `create.html` never mounts one,
  and the two publish editors wait for an edit slug.

Nothing on a reader-facing page announces who may edit it any more. The way in
is the pencil in the top bar, which is unconditional.

`history.html` (`/history?type=&slug=`) is the reader-facing page: the current
version, every edit under it, "What changed" per entry, and "Put this version
back" for the owner. Linked from the edit status bar above, from the account
page's row actions, from the guest banner in the editor, and — for the person who can actually act on it — from the
**Sharing** section of `edit.html`, which fills a panel from `/api/page-history`
so it says how many edits there are and who made the last one instead of being
a link into the unknown. A draft says why it has none rather than showing an
empty list. That panel and the "Who can edit this page" control are one
section now (`redesign-create.js`'s `sharing` group): the sharing control used
to be swept into Advanced Options with the jinxes and the custom JSON, where
the one setting deciding who else may touch a page sat under a summary that
never mentioned it.

## Formatting on a character page

Every prose field on a `/c/` page goes through the wiki's text engine, in a
**restricted mode** — `WikiRender.inlineFormat(text, {marks: 'links'})`, reached
through `inlineLinks()` in render.js. A small set and no others:

- `[label](url)` — a link, href-whitelisted by `safeHref()` like everywhere else.
- `[[Character Name]]` — **a reminder-token pill if the name is typed in ALL
  CAPS** (at least one `A-Z`, no `a-z` — that is how the official almanacs
  write reminder text, and it holds on every page type, jinx text included),
  then **one of this character's own reminder tokens** if the
  name is on its `reminders` / `remindersGlobal` list, then **the official
  wiki** if it is one of the game's own characters, then this wiki's page for
  it, then the reminder-token pill these fields have always rendered
  `[[TOKEN]]` as. So the mark is a superset of the old `tok()`, not a
  replacement for it. The all-caps step exists because the per-character
  registry can only vouch for the page being rendered, so `[[UNDEAD]]` on any
  *other* page used to link to whatever homebrew character answered to
  "undead". `[[Undead]]` still means the character.

  **The reminder-token step is why "Place the `[[Drunk]]` reminder token on
  them" is a token and not a link.** Official-first is right for a name a
  writer typed loose, and wrong the moment the character itself carries a
  token of that name — a Drunk token is not the Drunk. Nothing else moves:
  only a name this character has a token for wins, and only on its own page.
  `WikiRender.setReminderTokens()` is the registry, set and **cleared** by
  `renderCharacter()` in the same frame `curRoot` uses, so a token on one page
  can never leak into the next render in a reused isolate. A writer who does
  mean the character says so with `[Drunk](https://wiki.bloodontheclocktower.com/Drunk)`.

  Official beating this wiki is the same order and the same reasoning as
  `resolveJinxTarget()` (gotcha 8): there is more than one homebrew
  "Sculptor", and a page here whose name matches an official one is by
  definition *not* that character — an exact match is refused on save. A
  writer who does mean a particular homebrew page names it outright with
  `[label](/c/slug)`. `WikiRender.setOfficialNames()` is the registry;
  `Render.setOfficialNames()` **forwards into it**, so the `/c/` route and both
  character editors feed both engines with the call they already made, and
  `/s/`, `/collection/`, `/news/` and `/p/` fetch both in their parallel
  read and set the pair together, with no `await` before the render
  (`setWikiTextRegistries()` is the helper for anything else). Setting char
  links without the roster would quietly send `[[Imp]]` to a homebrew Imp.
  **Every char-link map is keyed with `WikiRender.linkKey`** (accents folded,
  any script's letters kept, never an empty key), and the name is matched on
  what was typed, not on its escaped text — so `[[Médium]]`, `[[太一]]` and
  `[[Tea & Crumpets]]` all resolve. The registries are own-key lookups: a
  page called Constructor is a page, not `Object.prototype.constructor`.
- `{{red|Imp}}` / `{{blue|Undertaker}}` (and `{{evil|…}}` / `{{good|…}}`, the
  same two under the game's names) — the character name coloured the way the
  official almanac colours it, in `--evil` / `--good`, bold. `.wiki-red` /
  `.wiki-blue` in styles.css. On top of the pair, **one mark per team**:
  `{{townsfolk|…}}` `{{outsider|…}}` `{{minion|…}}` `{{demon|…}}`
  `{{traveller|…}}` (both spellings) `{{fabled|…}}` `{{loric|…}}` →
  `.wiki-{team}` classes. Townsfolk and demon reuse `--good`/`--evil`;
  outsider/minion/fabled/loric have their own `:root` vars, darker than the
  Related-ribbon fills because these paint bold text on parchment.
  `.wiki-traveller` is the team's half-blue/half-red split as a gradient
  clipped to the glyphs (`background-clip: text`, solid-blue fallback for
  browsers without it). All of them live in one `COLOR_RE`/`COLOR_CLASS` pair
  in render-wiki.js, so `plainText()` strips a new colour for free.
- `**bold**` and `{{i|italic}}`. Bold is the one symmetrical mark links mode
  admits, because it takes a **doubled** pair, which the "Each night\*"
  convention's lone asterisks can never form. Italics are the brace mark
  `{{i|…}}` (`EM_RE`), applied on **both sides** of the colour pass — before
  it, `{{red|{{i|Imp}}}}` hands the colour a brace-free body; after it,
  `{{i|{{red|Imp}}}}` finds the colour's braces consumed — so both nestings
  are a red italic name.
- `{{drop|T}}` — the almanac drop cap: one big initial to open a paragraph.
  **Typed, never automatic** — which paragraphs get one is a writing decision,
  and a rule that capitalised every lede on the wiki would be a redesign of
  600 pages nobody asked for. The body is **one character**, and that is
  load-bearing: the colour pass consumes its own braces, so a permissive body
  running after it would wrap a whole phrase — rendered HTML included — inside
  the drop cap. `.dropcap` in styles.css **floats only inside a `<p>`**; in an
  `<li>` a float taller than its line box escapes into the *next* bullet, and
  `.ex` / `.callout` / `.quote` are centred italic, so those all get a large
  inline capital instead. `DROP_RE` is applied **before** `COLOR_RE` in both
  `inlineFormat()` and `plainText()`, which is what makes `{{red|{{drop|T}}}}`
  a red initial; the other nesting can never work, since neither body admits a
  brace.

**Every tag the engine generates is held behind a placeholder** (`hold()`)
until `inlineFormat()` ends, so a later mark can never match inside an
attribute an earlier one wrote. A new mark's tags go through `hold()` too, and
link and image addresses refuse square brackets.

**The marks combine**, which is why the colour mark is applied *last*:
`{{red|[[Imp]]}}` is a red link to the Imp, `{{blue|[a rule](url)}}` a blue one
to anywhere. `.wiki-red a, .wiki-blue a { color: inherit !important }` (and
every `.wiki-{team}` class in the same list) is what
makes that hold, and the `!important` is load-bearing: at `(0,1,1)` that
selector loses outright to `.char-parchment .ex a` at `(0,2,1)` twenty lines
below it, so a red link in an example rendered plain link-blue and the mark
looked broken. Out-specifying each link rule in turn only works until the next
one is written; the declaration means "this text is this colour, full stop".

**What is deliberately NOT in that set is `*italic*` by asterisk**, and it is
the reason the mode exists at all. The official "Each night\*" convention puts
a lone asterisk through a very large share of the text on this wiki, and two
of them in one paragraph would italicise everything in between — silently, on
pages nobody edited. That is why italics are offered as `{{i|…}}` instead, and
why `` `code` `` and `~~strike~~` stay out (accident-typable). `**bold**` is
in, as above, because a doubled pair cannot happen by accident there. The full
set still applies to the short lines somebody writes *about* a character —
`pronunciation`, a jinx rule, the info box's `translatedBy` / `iconBy` — which
go through `inlineText()` as before.

The fields in links mode: `lede`, `summaryBullets`, `howToRun`, `callout`,
`examples`, `tips`, `bluffing`, `fighting`, the flavour quote and the custom
sidebar boxes.

**Tables**: a How to Run paragraph or a custom-box paragraph that is nothing
but `| a | b |` rows (two or more) is drawn as the wiki's table
(`Render.paraHTML()` over `WikiRender.tableHTML()`, cells in links mode), and
so is such a paragraph in a script or collection's synopsis, gameplay and
strategy (`prose()` in render-page.js). Asked for to show how a character
changes the character counts. Everything else stays a paragraph, so no
existing page changes. The Snapshot poster does not draw tables yet: it
shows the raw `|` rows.

**`callout` is a LIST** — the How-to-Run notes, one box each, drawn after the
How to Run paragraphs. It was a single string for years and thousands of rows
still hold one, so nothing was migrated: `renderCharacter()` reads a bare
string as a list of one, `classify.js` counts either shape as almanac text
(or a page with a note and nothing else would read as Partial), and the
editors' box is one note per line. The two importers still write a string,
which is a single box exactly as before.

**`ability` is deliberately NOT one of them** and stays escaped. It is not
writing *about* the character, it is the character's rule: it goes verbatim
into the official-schema JSON the app and every script tool read, it is
printed on physical tokens, Grimforge lints it, and eight card surfaces show
it flat. A mark typed there would render on the character's own page and
nowhere else, which is worse than not offering it at all. `appearsIn` is out
too — it is a set name that has to match a collection, and charpage.js links
it already.

**A mark never leaves the page.** Keeping `ability` out of links mode is most
of what makes that true — nothing that leaves a character page in bulk carries
marks, so no card renderer, no feed and no export needs to know about them.
Two fields that DO take marks still leave, and both go through
`WikiRender.plainText()`:

- `buildSchema()` in render.js — `flavor` (the quote) and a jinx's `reason`,
  for the official-schema JSON box. The app renders no markup.
- The `<meta name="description">` on the `/c/` page, which falls back to the
  `lede`. See "The character link unfurl" below for what else that carries.
- The **Featured Character** card on `index.html`, which `esc()`s the `lede`
  into a strip of markup with no engine behind it. It had no `plainText()`
  call for a year and printed `{{red|Imp}}`'s braces on the homepage — the one
  place the invariant was quietly false. `index.html` already loads
  `render-wiki.js` (for announcements), so the fix was the call, not the
  script tag. **Any new surface that prints `lede`, `quote` or another
  marked field without the engine needs the same call.**

Both editors carry a `.fmt-help` callout beside the Examples box naming the
marks (create.html and edit.html are the same form — change one, change both),
and they feed `WikiRender.setCharLinks()` off the `characters.json`
fetch they already make, so `[[Name]]` links in the live preview exactly as it
will on the published page.

## The Alternate Almanac (`almanacAlt`)

A character can carry its almanac written twice, the way the official wiki
gives God of Ug a "Big Word Mode" and an "Ug Mode". The owner ticks "This
character has an Alternate Almanac" in Advanced Options
(`assets/almanac-alt.js`, mounted by both editors) and names the two versions.

- **Stored as `almanacAlt`** on the character: `label`, `altLabel`,
  `ability`, `quote`, `lede`, the info-box credits `creator`, `iconBy`,
  `translatedBy`, the lists `summaryBullets`, `howToRun`, `callout`,
  `examples`, `tips`, `bluffing`, `fighting`, and its own icon as
  `art` / `image`. The icon lives at **`art/{identity}-alm.png`**, a slot
  suffix like `-alt` / `-token` (`ART_SLOT_SUFFIX_RE` in worker.js, so
  `uploadSlotDenied`, `artSlotClash` and `artRowSlugs` all know it). The
  editors upload it
  on save; until then the preview draws the picked file through
  `renderCharacter(d, src, root, {altArtSrc})`. `art` must be an `art/` path
  and `image` an https URL, or the sanitizer drops it. An icon of its own
  replaces every version of the main one in the alternate's info card; the
  hidden one loads lazily. Pieces the Alternate Almanac does not change are
  printed once (`pair()` in `characterBody`).
  `Render.sanitizeAlmanacAlt()` is the one owner of the shape: the save,
  `pinSuggestedFields` and the renderer all go through it. Nothing typed means
  no key. It is in `CARD_DROP_FIELDS`.
- **An empty box reads the main version's text**, so a variant only writes
  what differs. Name, team, jinxes, tags and the JSON export (and the
  Snapshot poster, cards and tokens) are always the main version's.
- **The switch is CSS only**: two radio buttons at the top of the parchment
  (`.alm-switch`), both versions on the page in `display: contents` wrappers
  (`.alm-v0` / `.alm-v1`, the quote included), and `:has(.alm-r1:checked)`
  swaps them. So the SSR page, the editors' preview frame and a reader with
  scripts off all switch the same way; a browser without `:has` shows the
  main version. The Alternate Almanac's section anchors carry `-alt`.
- **The Alternate Almanac's ability is the rule too**: an `'all-but-ability'`
  guest has it re-pinned from the stored row, and edit.html locks its box.

## The character link unfurl (what Discord shows)

A `/c/` link posted in Discord used to unfurl as the name, the icon and the
ability — the one thing the picture already tells you. What places the
character (what it is, who made it, what set, whether the wiki has marked it)
was missing, so three pieces of `pageShell()` carry it. **The split between
them is Discord's, not ours:**

- A scraped link embed draws exactly three pieces of text — title,
  description, site name — and **the title is the only one that is a link**,
  so it is the only place a word can be blue.
- **`og:description` is rendered as PLAIN TEXT.** Markdown in it is not
  parsed: `**bold**` stays literal and `[label](url)` never becomes a link.
  There is no second way to colour or link anything (the only known trick is
  spoofing a Mastodon API, which is not something this wiki is going to do).
  It is also capped around 300 characters; the title is not.
- `twitter:label1`/`data1` pairs are a Twitter/Discourse thing and Discord
  ignores them. An **oEmbed** `author_name` does render, above the title, but
  bold white rather than blue — and it would need a route of its own that
  Discord fetches through undocumented behaviour. Neither is worth it.

So:

| what | where | why |
|---|---|---|
| name + team + Curata/Partial | **`og:title`** (`charTitle()`) | the statuses classify the page, and this is the only blue, untruncatable line |
| `by {creator}` + the set | first line of the **description** (`charCreditLine()`) | the long strings, where a set name is not competing with the name for the top line |
| the ability | second line of the description | unchanged |
| the team's colour | **`theme-color`** (`Render.TEAM_COLOR`) | the bar down the side of the embed |

Things worth knowing:

- **`og:title` and `<title>` are two fields now.** `pageShell()` takes an
  optional `ogTitle` defaulting to `title`, because the browser tab and the
  Google result want the page's own name and nothing else, while the unfurl's
  title is the one line that can carry more.
- **Every part is optional and a missing one leaves no gap.** An uncredited
  character from no set with no team unfurls exactly as it did before any of
  this. **Standard adds nothing**, because the absence of a class is what
  Standard is — the same reason `classBadgeHTML()` draws no mark for it.
- **The set comes from `charSetName()`**, which reads the same two fields in
  the same order as the page's own "Appears in" row (`appearsInRow` in
  render.js): the typed `appearsIn` first, then the collections that list the
  character by hand. The preview cannot claim a set the page does not show.
- **`Render.TEAM_COLOR` sits beside `TEAM_LABEL`** in render.js and mirrors
  the `:root` team vars in styles.css. Traveller is the wiki's one gradient,
  so it takes the same solid blue `.wiki-traveller` already falls back to.
  It is an eighth place the team list is re-declared by hand — see
  "Frontend conventions".
- **`theme-color` is a real browser tag too**: Chrome and Safari on a phone
  tint their toolbar with it, so a `/c/` page now tints and every other page
  on the wiki does not. That is the cost of the coloured bar; only the
  character route passes it (a script or collection has a theme kit of its
  own and no team).
- Changing any of this means **bumping `SSR_RENDER_V`** — see "Caching".
- Discord caches an unfurl per URL, so a link already posted keeps its old
  card. Post it with a query string appended to see a change.

## A character's three icons (and traveller good/evil art)

The official script schema (`ThePandemoniumInstitute/botc-release`) gives
`image` **one to three entries**, and what each position means depends on the
team:

```
non-traveller   [regular, flipped]
traveller       [unaligned, good, evil]
```

So the wiki's art slots **are** those positions:

| slot | fields | index | non-traveller | traveller |
|---|---|---|---|---|
| 1 | `art` / `image` | 0 | regular | **unaligned** |
| 2 | `artAlt` / `imageAlt` | 1 | flipped | **good** |
| 3 | `artAlt2` / `imageAlt2` | 2 | — | **evil** |

Each slot has a relative path (an R2/repo file under `/assets/`) **and** an
absolute URL, and either can be the only one present: bulk imports write
absolute URLs for art hosted elsewhere, and older rows carry the whole thing
as an `image` array with no `art*` fields at all. R2 keys are
`art/{identity}.png`, `art/{identity}-alt.png`, `art/{identity}-alt2.png`.
Nothing migrated — `artAlt` has always meant "the second entry".

**`Render.artVersions(d, root)` is the single answer** to "what icons does
this character have", asked by the `/c/` emblem, by `buildSchema()` and by the
Token Tool. They each resolved it their own way before and disagreed in both
directions: a row with `artAlt` and no `imageAlt` swapped on the page but
exported one icon, and a row carrying `image:[a,b]` with no `art*` fields
exported both while the page showed no second version at all.

Things worth knowing before touching any of it:

- **A traveller carrying evil art but no good art repeats its unaligned icon
  into the good slot** — `[unaligned, unaligned, evil]`. The app reads
  position one as GOOD, so `[unaligned, evil]` would render the evil token as
  the good one and leave it with no evil token. **A traveller's array is
  never de-duplicated** — it is positional, so good art that is the same file
  as the unaligned icon still exports `[A, A, E]`. Everyone else exports at
  most `[regular, flipped]`, de-duplicated; a hidden slot three is not
  exported.
- **Slot three is drawn for travellers only** (`assets/art-labels.js`), since
  nobody else has a third entry — but it is *hidden*, never cleared. Retyping
  a character off Traveller must not silently drop art somebody uploaded.
- **The reader's switcher is a row of faint pips**, not labelled buttons
  (`.emblem-versions` / `.emblem-ver` in styles.css). The `/c/` info card is a
  reading surface and the switcher sits directly above the flavour quote,
  where filled pills read as app chrome bolted onto an almanac page. The
  version **names are deliberately not printed**: each pip carries its label
  as `title` + `aria-label`, and the icon itself is the real answer to which
  one is showing. Three details are load-bearing — the **group** carries the
  opacity, not each pip, so the ring and the filled dot fade as a set and the
  active one never brightens out of it; the pip's visible dot is its
  `::before`, so a 6px mark can sit inside a 19px touch target; and the
  buttons are **empty elements**, so nothing here needs escaping but the
  attributes. Tapping the picture walks through the versions, a swipe or a
  drag dissolves it into the next, a pip jumps straight to one and the arrow
  keys work from the pips — all four through `emShow()`, so the picture and
  the pips cannot disagree.
- **Every version is its own `<img>`, stacked in the same place; switching
  is a fade and never a new `src`.** It used to be one `<img>` whose `src`
  was rewritten, and R2 serves art `no-cache, must-revalidate` — so every
  switch, back to a picture already seen included, cost a round trip to
  revalidate before anything could be painted, and the `<img>` sat empty in
  the meantime. Half a second a click, a second for the printable token, and
  a blink of the card's background each time. Three things hold the
  replacement up:
  - **Only the version on screen carries a `src`**; the rest arrive as
    `data-src` and are fetched on idle (`hydrateEmblems`), or on first touch,
    whichever comes first — so the picture everybody wants is never held up
    by three they may not ask for. The idle fetch is skipped on a metered or
    2g connection; the first tap still works, it just pays for itself.
  - **Only the version on screen is hit-testable** (`pointer-events: none`
    on the stack's images, `auto` on `.is-on`). The versions all sit in one
    box and the last in the markup is on top, so a long-press or right-click
    on the icon used to land on an invisible picture, and "Open image in new
    tab" opened the alternate art whichever version was showing. The gallery's
    listeners are on the document and resolve the stack from whatever was
    hit, so this costs the tap and the swipe nothing.
  - **`mountEmblemGallery(doc)` takes a document** rather than assuming
    `document`, because the editors' live preview is an iframe with one of
    its own. That copy used to be hand-duplicated inside a string in
    `char-preview.js`; the frame calls this instead, and `__cpEmb` re-runs it
    after each repaint.
  - **Nothing ever moves sideways, and nothing is ever clipped.** A drag did
    carry the pictures across and clip them at the edge of the stack, the way
    a carousel does — but a carousel is cut off by something a reader can
    see, a screen edge or the side of a card, and this icon floats in the
    middle of a parchment panel with no edge anywhere near it. A picture
    sliced off in open space does not read as "there is more this way", it
    reads as a page drawn wrong. So a swipe dissolves one picture into the
    next: the one leaving fades and shrinks by `EM_DIP`, the one arriving
    grows into place, both centred and whole. `emPaint()` is the whole of it
    — how solid each picture is *is* the state, and the shrink is derived
    from that rather than tracked beside it. It also costs the ring nothing:
    with no left and right there is no shortest-way-round, no side to get
    right when there are exactly two versions, and no picture having to swap
    ends mid-step (which, when it was animated, sent it straight through the
    middle of the frame behind the version arriving).
- **A flick commits, however short it was.** Dragging past `EM_COMMIT` of
  the way through keeps the change, but a thumb flicked across a phone
  covers nowhere near a quarter of the icon before it lifts, so a speed past
  `EM_FLICK` counts too — measured from the last move rather than averaged
  over the drag, or a slow hunt ending in a flick would not register.
- **The stack sets `touch-action: pan-y`**, so a sideways drag is ours and an
  up-and-down one is still the page scrolling; a vertical drag that starts on
  the icon is handed back and its click swallowed. A transparent
  `-webkit-tap-highlight-color` (on the stack and on the pips) is what stops
  a phone flashing a blue rectangle over the whole icon on every switch, and
  `user-select: none` + `draggable="false"` stop a drag selecting the card's
  text or picking the picture up.
- **`uploadSlotDenied()` strips a trailing `-alt` / `-alt2`** when the key
  matched no row, so the alternates inherit the character's own permission
  check. Without it those slots had no row behind them and only the R2
  "somebody else's file" catch-all guarding them, so an approved editor — or
  an owner assigned through the dashboard, whose R2 objects still carry the
  importing admin as `owner` — could replace a character's main art and got a
  403 on its alternates. A single hardcoded suffix, **never** the
  longest-prefix match `pages/` uses: character art is uploaded *before* the
  row exists, so a prefix rule would refuse every new character whose name
  merely starts with an existing one's. **A key can name two rows**
  (`art/imp-alt.png` is "Imp Alt"'s icon and Imp's second one;
  `scripts/night-logo.png` is script `night-logo`'s header and `night`'s
  logo), so when both exist both are asked (`slotVerdict()`): yes from both
  skips the catch-all, no from both refuses, and one of each leaves it to the
  catch-all — the key is writable only while nobody else's file is in it.
  `artRowStamp()` / `touchArtRow()` likewise try the exact identity first.
- **The emblem draws each version's DISPLAY copy** (`display`, a WebP of
  the same picture — see "Caching", part 3), never `src`; `src` and `url`
  keep the PNG. The printable token has no display copy and draws its PNG.
  An explicit picture handed to `renderCharacter()` (the editors' preview of
  a file just picked) replaces both; the `/c/` route passes the art's own
  address, which keeps the display copy.
- **`iconByLabel: 'from'`** makes the info box's icon credit read "Icon
  from:" instead of "Icon by:" (a select in the label of both editors'
  Icon by field; the Snapshot poster follows). Nothing stored means "by".
- **`artAlt`/`imageAlt`/`artAlt2`/`imageAlt2` stay in the card feed.** The
  Token Tool reads `characters.json?fields=card` and prints one token per
  version. `CARD_DROP_FIELDS` used to carry a misspelled `'altArt'` matching
  no field in the repo, which was the only reason they survived at all.
- **The Token Tool prints one token per version**, defaulting to good + evil
  for a traveller that has both and to the primary alone for everyone else.
  Chips on each set row change it, stored tri-state in `adjState.per[slug].vers`
  so "switched off" stays distinguishable from "never touched". It needs no
  Python change: `token-worker.js` writes each art item to `art/{slug}.png` in
  the Pyodide FS keyed by the item's own `slug`, so a version is just a second
  entry under `{slug}-alt`. Only the lead payload carries `_rem`, or a
  traveller prints two of every reminder. Alternate URLs are resolved
  **strictly and never guessed** — a legacy alt lives at
  `art/vampire-good.png`, and a wrong path fails *silently* (the worker
  swallows the fetch error and the Python skips any payload whose file is
  missing).

## Icon size in the official script tool

A script exported from here prints its icons in the official script tool
(script.bloodontheclocktower.com) **at the same box size as the tool's own
icons**, contain-fit — its Typst print template and its on-screen preview
both do that — so the transparent margin inside the file IS the icon's size.
Nothing in the JSON can set it. Three things decided how big a wiki icon
came out, and all three were pushing the same way:

- **The tool scales every non-bundled image by 1.1×** in the PDF
  (`(0.1 + iconScale)` in its `data.typ`; the "Custom Icon Size" slider in
  its Export Options is that number, default 1). It is the tool's choice and
  applies to homebrew art from anywhere; a reader who wants it exact sets
  the slider to 0.9.
- **The wiki's standard was 70% fill and the official icons are not.**
  Measured by alpha bounding box, longest side over frame: the 191 official
  icons in `assets/icons/` sit at median 0.63, the tool's own bundled icons
  at 0.61. So even a standardized wiki icon printed ~25% larger than the
  character beside it. `ART_FILL` in `art-normalize.js` is now **0.60**,
  which lands on the tool's own size after its 1.1× and is inside the
  official spread on the wiki's own pages (the Token Tool trims alpha itself
  and is unaffected).
- **Standardizing was opt-in, so a sixth of the live art never was.** A
  live sample of 139 icons had 24 above 0.75 and 15 at 0.85+ — a figure
  cropped to its ink, which then printed at half again the official size.
  Both character editors and `mass-upload.html` now
  standardize art as it lands (Adjust by hand still opens on the file as
  picked, so a deliberate crop is one click away). Bloodstar's server-side
  copy never passes through a canvas, so `putArt()` reads the copied file
  back from our own origin, and uploads a standardized version only when
  `{ifNeeded: true}` says the file is not already on the frame — the thumb
  is made after, from whichever version is stored. Only `art/` keys: a logo or a background is not an icon.

**One file serves every surface**, so this is visible on the wiki too:
cards, the `/c/` emblem, search results, jinx boxes and the Script Builder
all contain-fit the same PNG, and a re-standardized icon's figure is
one-seventh smaller than at the old 0.70 (and much smaller than a
never-standardized one). **The `/c/` emblem is more than compensated**:
`.emblem` and `.emblem-stack` in styles.css grew by 0.70/0.60 (86% → 100%,
286px → 334px), which alone would keep the figure on a character page the
size it always was, and are then **scaled by a further 8/7** (the owner
wanted the icon a touch larger than before: 8/6 of the original in all).
The second step is a `transform`, not a wider box, because on a phone the
box is already the full card width and a wider one would push the page
sideways; only transparent margin reaches past the column. The stack's
child images carry only their own dip: `emPaint` writes it as a CSS
variable (`--em-s`) and `.emblem-stack .emblem` scales by it, so a version
can fold a base scale of its own into the same rule. **The printable token
is that version** (`.emblem-token`, a class render.js puts on the token's
`<img>` in the stack and on a lone one): it is a full-bleed disc with no
transparent margin, so both growth steps were real growth on it, and on a
phone it ran a seventh past the card. It is drawn at exactly the size the
box was before any of this (6/7 of the box: 86%, 286px), and the owner's
`--art-scale` stays off it, because that setting is how big the **icon** is
displayed and a token is not an icon. The homepage's **Featured
Character card** (`.featured-art`) takes the same 8/6 transform: it is the
other surface that shows one icon on its own. Cards, search rows
and the jinx boxes are not, deliberately — there a homebrew icon sits
beside official ones drawn from `assets/icons/`, and matching them is the
point. The Token Tool is the one consumer that is not affected, because it
trims alpha itself.

**The bulk tool leaves a hand-placed icon alone.** Nothing in the file
marks a deliberate crop, so `isPlacedFrame()` in art-normalize.js tells
one apart by elimination: art already on the 591 frame that is on neither
the current standard nor a legacy one (`LEGACY_FILLS`, the fills the
wiki's own tools wrote before — 0.70) was put there by a person, with
Adjust by hand or Icon Forge's own margin, and `normalizeArtDataURL(src,
{keepPlaced: true})` resolves **false** for it (null is "already standard",
a string is the re-fitted picture). A 591 square exported from somebody's
own tool reads as placed too, which is the side to err on: the run exists
to catch art that was never fitted, not to undo choices. /normalize-icons
passes it unless its "Also reset icons placed by hand" box is ticked, which
is the old behaviour and undoes every one of those choices at once. Only
the bulk tool asks for it — an editor re-fitting a freshly picked file
wants the answer either way. Adding a future standard means appending the
one being retired to `LEGACY_FILLS`, or every icon it fitted will read as
placed and stay where it is.

**A creator can still make their icon draw bigger (or smaller) on its own
page: `artScale`**, the "Change how big the icon is displayed on this page"
box in both character editors. It is a **display setting and nothing else**:
a whole percentage (`Render.ART_SCALE_MIN`..`ART_SCALE_MAX`, 50–200) that
`renderCharacter()` writes onto the `/c/` emblem as an inline `--art-scale`
variable, which styles.css multiplies into the 8/7 transform the emblem
already has. The file in the art slot, the JSON box (`buildSchema()` never
reads it), the cards, the search rows, the jinx boxes and the Token Tool all
keep the true size, and `artScale` is in `CARD_DROP_FIELDS` so it never
reaches a card feed. The slider is greyed out until the box is ticked, and an
unticked box posts nothing; 100 is never stored either (`Render.artScaleValue()`
answers 0 for it and for anything outside the range, and `/api/character` runs
it on save), so an untouched page grows no key and keeps following the
stylesheet. The editors' live preview follows it, since the frame carries the
same stylesheet. **A size above 100% stays inside the info card**: the
emblem's margins grow by the height the scale adds (so it pushes the title
and the quote apart instead of covering them), sideways it is clipped to the
width it is drawn at by default, and the card takes `overflow-x: clip` so
the transformed box no longer widens the page on a phone (`clip-path` alone
hides the spill but it still counts as scrollable width). All of it is keyed
on `[style*="--art-scale"]`, so a page nobody sized draws as before.

Existing art is fixed by running the admin page **`/normalize-icons`**
("Standardize Icons") once after deploy: it now skips anything already on
the standard (`{ifNeeded: true}`) and anything placed by hand (above), so a
re-run costs only the icons that moved. It writes through `/api/upload`, so the wiki must be unlocked, the
thumbnails follow by themselves, and — because that route now touches the
row (see "Caching", Images) — the new picture reaches cards and emblems at
once instead of hiding behind the year-long versioned cache. About 2,100
icons from the admin's browser, `PARALLEL` (6) in flight at once: expect
ten to fifteen minutes, and leave the tab open. It cannot run anywhere
else — the Worker has no image encoder, so the resize is a canvas job. The credits Fabled the Script Builder
appends had the same problem for the same reason — the top bar's skull is
cropped to the ink — so `buildCreditsFabled()` points at the logo's `icon`
size (`/assets/logo/icon.png`), the same picture on a padded 320px square.

## The printable token (`tokenArt` / `token`)

A character can carry the Token Tool's **finished token** as page content, on
two fields in its `data`: `token` (+ `tokenImage` absolute), the saved image at
**`art/{identity}-token.png`** in R2, and `tokenArt`, the owner's tick that
puts it in the `/c/` gallery. They are two fields on purpose — the saved token
is worth having (the Token Tool prints it) whether or not the page shows it.

- **`artVersions()` grows a fourth version** (`key: 'token'`, label
  "Printable token") only when `tokenArt` is set AND an image exists, so the
  emblem pips pick it up with no new UI code and 1,600 untouched pages change
  nothing. `buildSchema()` indexes versions by `main`/`alt`/`alt2` and never
  exports it — the official schema's `image` positions mean alignment, and a
  token is not an icon. In the gallery it is drawn **smaller than the icons**
  (`.emblem-token`, see "Icon size in the official script tool"): the emblem's
  8/6 growth is room for an icon's transparent margin, and a full-bleed disc
  has none.
- **The editors have a "Printable token" slot** (create.html + edit.html, same
  form): the tick, a thumb, a direct upload (deliberately no Resize/Adjust —
  those fit art into the 591 frame, which would wreck a full-bleed round
  token) and, on edit.html only, an "Edit in the Token Tool" button opening
  `/tokens?edit={identity}` — create has no identity yet. `tokenArt` is
  explicit in edit's save (Object.assign would keep the loaded value forever);
  `-token` is in `uploadSlotDenied()`'s suffix strip so the slot inherits the
  character's own permission check.
- **Ticking the box draws a default token by itself** — nobody has to visit
  the Token Tool just to have one; the Tool is the opt-in for fine-tuning.
  `assets/token-auto.js` owns it: a lazy second copy of the same engine
  (token-worker.js — nothing loads until the first render, because the
  engine is ~15 MB on first use), and the `mount()` logic both editors
  share. The rendered image lands in the page's `tokenDataURL` exactly as an
  upload would, so the thumb, the live preview and the save need nothing
  new. It is redrawn (debounced, and keyed on what the token actually
  prints) as the form changes — but only while the current token is one it
  drew itself: a saved token and a hand-uploaded file are never redrawn
  over, which is what `manual()` marks (a drawing already under way is thrown
  away; `drawn()` says whose the current token is). edit.html passes `allowed()` so a
  public-edit guest, who cannot upload into the slot, gets a message instead
  of a token that would fail their save.
- **The Token Tool prints a saved token instead of generating one.**
  `premadeUrl()` in token-tool.js reads `token` off the card feed (it is NOT
  in `CARD_DROP_FIELDS`); the lead payload carries `_premade` and
  `web_render.py` uses that file when it exists — missing from the worker FS
  it silently falls back to generating, so a failed fetch costs nothing. Only
  the LEAD payload: a traveller's extra good/evil versions are exactly the
  tokens the one saved image is not. The per-token editor renders live
  (`ignore_premade`) or every slider would be a no-op.
- **The Token Tool and an open editor share one row.** Its save announces
  itself on `BroadcastChannel('botc-page-saved')`; edit.html takes over the new
  token and stamp when it held the version that save started from, or its own
  next save would be refused as somebody else's edit.
- **Letters no token font has** (Chinese, Japanese, a symbol) are drawn by the
  reader's own device in token-worker.js and handed to `glyphs.py` as pictures.
  What came out short (art that did not load, an ability too long, a letter
  nothing could draw) is named after a run, never dropped in silence.
- **`?edit={identity}` + "Save to page"**: the editor modal's save renders the
  tuned token at full size (`preview_scale: 1`), uploads it to the `-token`
  slot and re-saves the row iconforge-style (full data from `/api/page`,
  `status` pinned so saving a token never publishes a draft). Its "show in the
  gallery" tick opens on what the page says now (`tokenArt`; ticked for a
  page's first token) and the save writes the tick either way, so saving a
  better token never switches a gallery the owner turned off back on. An
  untouched tick re-reads `tokenArt` from `/api/page` at save time. **`?edit=` resolves through `/api/page`, not only the card
  feed**: the feed is published-only, and the page most likely to arrive
  through this door is a draft fresh out of create.html — matching it against
  the feed alone made the door silently do nothing for exactly the people it
  was built for. Touching `web_render.py` means bumping
  `assets/tokens/manifest.json`'s `v`, or the cached toolkit keeps running the
  old code.

## The id a character exports under (`Render.exportId`)

The official schema's `id` is what every tool pairs characters by, and this
wiki has 166 names more than one page answers to — four Wardens, two
Changelings. Squashing the name (`slugId('Warden')` -> `warden`) gave all four
the same id, so loading two of the wiki's scripts into one tool made three of
them disappear into the first. So an id is qualified:

```
{name}_{creator}_{set}      warden_djclocktower_odyssey
```

- **`creator`** is the account that uploaded the page (`ownerName`), falling
  back to the first name on the free-text credit. Half the wiki was
  bulk-imported with a credit string and `owner_id NULL`, and that string is
  the only name those pages have.
- **`set`** is the script or collection the export is FOR — so the same
  character exports as `warden_alice_fall_of_rome` out of that script and
  `warden_alice_odyssey` out of that collection, which is what stops two
  scripts loaded into one tool from colliding. With no export around it (a
  character's own JSON box, the Script Builder's ad-hoc roster) it is the set
  the character's own address files it under, read off `page`.
- A part that is empty is **left out**, never written as a gap: a page with
  neither still exports as `warden`.

**`Render.exportId(c, opts)` is the single source of truth**, called by
`buildSchema()` (render.js) and by `exportId()` in render-page.js, which every
whole-set export goes through. Two things never take any of it:

- **An official character keeps its official id** (`imp`, `poisoner`). That is
  the app's own key for a character it already ships; qualifying it would hand
  the app a Fabled it has never heard of instead of the Imp.
- The **credits Fabled** is built whole by `buildCreditsFabled()` and never
  comes through here.

### Jinxes have to follow, and that is the fiddly half

The app reads jinxes off the CHARACTERS and pairs them by id, so a jinx has to
meet its target inside the file. The stored `j.id` is whatever its writer or an
import typed years ago, so it is **rewritten to the id its target actually
exports under**:

- `jinxIdWriter()` in render-page.js builds one index of the export's own
  roster (`Render.jinxCharIndex`) and resolves each jinx through
  `Render.jinxTargetCheck` — the same resolver the page's jinx list uses, so
  the two cannot disagree. A target that is **not** on this script, and any
  **official** character, keeps the raw id.
- `schemaJinxId()` in render.js is the same job with no export around it: the
  `/c/` page's own JSON box resolves through the wiki registries
  (`setWikiChars` / `setOfficialNames`) instead of a roster.
- This is why the `/s/`, `/collection/` and `/api/page-json` routes now call
  `Render.setOfficialNames()`. Without it an official character is not
  recognised as one and its id would be rewritten to a homebrew page of the
  same name.

### The owner's setting (`data.exportIds`)

A script or collection may carry `exportIds: {mode, prefix, suffix}`, validated
by `sanitizeExportIds()` in worker.js. `mode` is one of
`Render.EXPORT_ID_MODES` — `full` (the default, all three parts), `creator`,
`set`, or `name`, which is the bare id the wiki wrote before this existed and
still honours an import's own `jsonId`. `prefix` / `suffix` are the owner's own
text (letters, digits, spaces, `-`, `_`, 24 chars), wrapped around the finished
id and never applied to an official character.

**The default is stored as nothing.** An `exportIds` equal to the default is
dropped on save, so a page nobody has touched keeps following the site's rule
instead of freezing today's answer into the row — the same reasoning as
`logoSize`.

`assets/export-ids-editor.js` is the one widget, mounted by
`publish-script.html` and `publish-collection.html` so the two page types
cannot store the setting differently. Its sample line is the point of the
control — a mode name means nothing beside the id it produces — so it asks the
page for a character off its own roster and shows what that character will
export as, redrawn as the roster and the page's name change.

### `ownerName` is derived on read, never stored

`ownerNames()` in worker.js is one `users` query memoised per isolate against
the content version — the same shape as `curataCollections()` — and it stamps
`ownerName` onto every character row in `buildPublicJSON`, `charsBySlug`, the
`/c/` SSR route and `/api/page`. The save handler **deletes** any `ownerName` a
client sends back, exactly as it does `appearsInFrom`: a stored copy could only
ever be stale, and a forged one would put somebody else's name in this page's
id. `charsBySlug` also stamps `slug`/`page` off the row now, because the stored
`page` is whatever an editor wrote there years ago and it is what says which
set an id is qualified by.

### Reading the new ids back in

- `Render.jinxQualKeys()` registers the exported ids as extra jinx lookup keys
  (`name+creator`, and `name+creator+set` for each set the page is filed
  under), so a script this wiki wrote and imported back into it still finds the
  pages its jinxes name. Strictly extra keys, claimed only where free — the
  same rule as every other key there.
- `script.html`'s import map registers every shape this wiki writes, **plus**
  the `name+creator` stem: a script exported under a set the character is not
  filed under (`warden_alice_fall_of_rome`) is an id the map has never seen,
  and it begins with a stem the map has. Longest stem wins, and a stem is only
  registered when the creator half actually says something — otherwise it
  would be the bare name and would sweep up every id starting with it.

## Character identity vs address (`/c/{set}/{character}`)

A character has **two** strings and they do different jobs:

| | column | example | changes? |
|---|---|---|---|
| **identity** | `characters.slug` (PK) | `witcher-odyssey` | never |
| **address** | `characters.url_slug` | `odyssey/witcher` | freely |

**Everything that points at a character points at the identity** — `comments`,
`page_views`, `revisions`, `activity_log`, the roster slugs in
`scripts.data.characters`, collection `include[]`/`exclude[]`, profile pins,
admin protection, and the art objects in R2 (`art/{identity}.png`). So renaming
a page is an address change and **nothing else**: one `UPDATE` plus one
`redirects` row. A new feature can store a character reference without
registering itself anywhere — the old `rewriteSlugRefs()` warning is gone,
because nothing has to be rewritten.

`url_slug` is a lazily-ALTERed column (`ensureUrlSlugColumn()`), unique-indexed.
A row without one still resolves at `/c/{identity}`, so a half-finished backfill
can never 404 a page.

**The two namespaces cannot collide**: an address always carries a slash and an
identity never does. `/c/{one-segment}` is therefore always an identity (or a
flat address from before nesting) and **301s** to the canonical nested URL — no
redirect row needed, the primary key does that job. Old *addresses* live in
`redirects` and always point at the **identity**, never at another address, so a
page that moves twice needs no chain rewriting.

### Which set a character is filed under

`characterQualifier()` in worker.js, in this order:

1. a **collection** named in `appearsIn` → `odyssey/witcher`
2. a **script** named in `appearsIn` → `fall-of-rome/actor`
3. the set named in `appearsIn` even when this wiki has **no page for it** —
   "Master Observatory Character Collection" is a real set nobody registered,
   and its 38 characters read better under it than scattered under six authors
4. a collection's `include[]`, then a **script roster** that lists it (this is
   what catches the Blood on the TARDIS cast: 71 characters with no `appearsIn`
   that plainly belong to one script)
5. the **author** (`creditNames()[0]`) → `gobinator/archer`
6. their account, then `misc`

Steps 1–2 match **loosely** (case, punctuation and apostrophes ignored, and
`display_name` counts) because `appearsIn` is free text people typed: "Tales
from Tir-Far's Archive" has to find `tales-from-tir-fars-archive`, and
"Trouble Homebrewing" is the display name of the `imppreposterous` collection.
Collections beat scripts outright. Two characters with the same name in the same
set get `.../carpenter` and `.../carpenter-2`; there is nothing left to tell
them apart by.

The address is recomputed on **every save** — that is what makes renaming
automatic, and it also means moving a character into a collection moves its URL,
with a 301 left behind. A save that changed neither the name nor the set keeps
the address it has, numbered suffix included, so nothing shuffles when a sibling
moves away.

### Retroactive nesting

`POST /api/admin/nest-urls` ({dryRun:true} first; dashboard card "Nested
character URLs") files every existing character. It builds its lookup maps
**once** and holds `taken` in memory — 1,647 characters times a collection scan
each would be thousands of queries — and reserves every address it touches,
including ones it vacates, so nothing in a run can hijack another page's
redirect. Re-runnable: settled rows are skipped, so a second pass after
registering a collection only moves the pages that collection just claimed.
It bumps `content_version` (see Gotcha 13) — without that the feeds keep
serving the old addresses. It files each page through **`qualifierFrom()`**,
the same rules `characterQualifier()` applies on a save (only the lookups are
pre-read: `matchCollectionRow()` / `matchScriptRow()` over rows in hand), so the
sweep can never file a page somewhere its next save would move it out of. A
batch that fails to write is counted in `failed`, not swallowed, and a lookup
that cannot be read stops the run rather than filing pages from half the data.
A page on a numbered address (`-2`) moves onto the plain one when nothing live
holds it. The nightly cron gives any published page with no address one
(`fillMissingAddresses()`).

### Other things worth keeping

- `/api/page` resolves a character by identity **or** address, so `edit?c=` works
  from a copied URL.
- The canonical 301 in the `/c/` route fires **after** the draft and deleted
  gates. A 301 where a stranger should get a 404 would reveal that an
  unpublished page exists.
- `pageShell({root})`: every path in the shell is relative. `/s/`, `/collection/`,
  `/news/` and `/p/` are one level deep and default to `../`; a nested character
  page passes `../../`, computed from the address depth. `window.LINK_ROOT`
  carries the same value, and `BotcData.root()` (data.js) is the one answer
  every browser-side caller takes it from, so both follow automatically.
  It reads `window.LINK_ROOT` **first**, then falls back to **our own**
  stylesheet href — a link whose text before `assets/` is nothing but `./`
  and `../` steps. Both halves are load-bearing and neither was there at
  first: the old code took the FIRST `link[rel=stylesheet]` in the document,
  and an **ad blocker injects its element-hiding stylesheet at
  `document_start`**, so for those readers the first stylesheet was
  `chrome-extension://...` — every nav link site.js builds (Tools, Create a
  Character, My Account, Messages, search results) pointed into the
  extension, and tapping "My Account" opened the blocker's own filter list
  instead of the wiki. It also returned early when no stylesheet was found,
  throwing `LINK_ROOT` away and resolving `account` against `/c/{set}/`.
- **A redirect whose page has been deleted parks nothing.** An address is
  taken when a live page has it or a redirect for it points at a live page
  (`LIVE_REDIRECT_SQL`, used by `freeCharAddress()` and the nest-urls sweep).
  One pointing at a deleted page is a dead end — the `/c/` route 404s it
  anyway — so the next page whose name and set ask for that address takes it,
  and `setCharAddress()` replaces the stale row. It was built because a
  creator renamed Anthropologist to Cryptographer and back within half an
  hour, which parked `principia-horologica/cryptographer` for the
  Anthropologist page; the real Cryptographer they made next was pushed to
  `-2`, and deleting the Anthropologist page turned the parked address into a
  404 that nothing could reclaim. A page already settled on a numbered
  address keeps it on a save (`characterAddress()`); the nest-urls sweep is
  what moves it to the plain one.
- **A deleted page's own address is free too.** `freeCharAddress()` counts
  live rows only and `setCharAddress()` clears the deleted holder, so deleting
  a page and making it again gives the plain address back. A restore re-files
  the page (`restoredAddress()`), since somebody may have taken its address.
- **A failed read is never "free".** `freeCharAddress()` and `/api/slug-check`
  answer 503 when the lookup fails, and the editors stop there: guessing would
  upload art into somebody else's slot.
- `/api/slug-check` is about the **identity** (the PK and the art slot), not the
  URL. Its suffix ladder still looks like a URL and still matters, because
  identities name the art slot. For scripts and collections the slug **is** still
  the URL and nothing about them changed.
  **A new identity never shares an art file with another character**
  (`artSlotClash()`): "Imp Alt" as `imp-alt` would draw `art/imp-alt.png`, which
  is Imp's flipped icon, and a new `ghost` would own the `-alt` slot an existing
  `ghost-alt` uses as its main art. Both slug-check (taken, and skipped by the
  ladder) and the save (409) refuse it, so no two pages ever draw one file and
  `uploadSlotDenied()` never has to guess between two owners.
- Nothing re-keys a character. The old `renameCharacter()` was removed: a
  rename is an address change, always.

## Creator identity (which names belong to which account)

A page's **Creator** is free text; an account is a row in `users`. They are not
the same thing and never will be — roughly half the wiki was bulk-imported with
a creator string and `owner_id NULL`. The creator page needs to know when a name
and an account are the same person, and decides it two ways
(`resolveCreatorAccount()` / `creatorNamesFor()` in worker.js):

1. **Proof by ownership** — the account owns at least one **published** page
   credited to that name; whoever owns the most wins, ties on lowest user id.
   Published is load-bearing: counting drafts would let anyone claim any name by
   saving an unpublished page credited to it. Do not relax it.
2. **Admin override** — a `settings` row, key `creator_alias:{lower(name)}`,
   value = the username. An **empty value** pins the name as deliberately
   unlinked, overruling a wrong ownership match. This is the only way to attach
   bulk-imported pages, which can never prove anything. Set from the admin box
   on the creator page itself (`POST /api/admin/creator-alias`).

A creator page then shows the union of *pages the account owns* and *pages
credited to any name it has claimed*, so a page counts either way round.
Nothing is written to the pages, so it all stays correct as pages change hands.

Extra profile fields (links + pinned pages, up to `PROFILE_PINS_MAX` = 10)
live in one lazily-ALTERed `users.profile_json` column — same hybrid-JSON
reasoning as the content tables.
`sanitizeProfileExtra()` caps and validates them (http(s) links only, Discord is
a handle not a URL); pins are re-checked against what the account actually owns
on save **and** on read, so a pin that goes draft quietly drops out.

A pin is `{type, slug}` and **any of the three content types** can be pinned —
characters, scripts and collections — but not a custom wiki page: pinning is
verified against `CONTENT`, so account.html leaves wiki pages out of the picker
rather than accepting a tick the save then drops. **The array's ORDER is the
setting**: the strip on the creator page is drawn in it, `sanitizeProfileExtra`
and the save's ownership re-check both keep it, and account.html arranges it
with ▲▼ above the tick list. Ticking a page appends it, so a new pin lands at
the end instead of jumping the queue.

A credit can name several people ("Taiyi (太一), Saki") and each of them gets
their own creator page, so every match is done one comma-separated segment at a
time — `creditHas()` / `creditNames()` in worker.js, `splitCreators()` in
creators.js. Never compare a whole `creator` column against a single name.
**The match itself is made in JS, never in SQL**: D1's `lower()` folds A–Z and
nothing else (gotcha 12), so an SQL segment match never found "Ólafur". SQL
only narrows (`creditProbeSQL()` with `creditProbe()`, the longest run of the
name SQL's `lower()` agrees on) and `creditHas()` decides.

**Being co-credited is not owning the name.** `creditOwner()` is the one
pick (most published pages, ties on lowest id, disowns out, characters before
scripts): `resolveCreatorAccount()` asks it for one name, and
`creatorNamesFor()` keeps a name it proved only when `creditOwner()` picks
that account. Without the second half, one page credited "Gobinator,
Questionably" made Gobinator's profile claim "questionably" and list all of
Questionably's pages, while `/author?a=Questionably` went to Questionably.

**Proof by ownership needs pinning where a bulk import owns the pages.** The
admin account owns most of the imported wiki, so every name credited on those
pages resolved to it and `/author?a=` 302'd the lot to `/u/admin` — Taiyi, Gstone
Games, Hystrex and the rest all landed on one profile. Twenty-eight names are
now pinned unlinked (empty `creator_alias:` rows), so each renders its own
creator page; the same thing had happened to seven co-credits and attribution
fragments under christoph-ehm ("idea by Lins", "based on TPI"), plus one each
under teobius and dashieswag92. `DJ_DJ_DJ` is deliberately left resolving to
`admin`. **Any future bulk import owned by one account needs the same pass**, or
it quietly swallows every name it is credited to.

### "This credit isn't mine" (`creditUnlinked`)

The per-page answer to the same problem, in the creator's own hands rather than
an admin's. Uploading somebody else's character or script on their behalf makes
you the row's **owner** — you made the page, you maintain it — and proof by
ownership then read that as "the credited name is this account": `/author?a=Moll`
302'd to the uploader's profile, and every other page credited to Moll was
gathered onto it. There was nothing the uploader could do about it short of
asking an admin for a `creator_alias:` row.

So all three content types take **`creditUnlinked: true`** on their `data`, a
tick beside the Creator / Author field in all four editors (`create.html`,
`edit.html`, `publish-script.html`, `publish-collection.html`). Ticked, the
name renders its own accountless creator page exactly as a bulk-imported one
does, and the pages are listed there rather than on the uploader's profile.
Unticking it links the name back. Nothing else changes — the row keeps its
owner, the credit line still points at `/author?a={name}`, and the page is
still on its owner's account page and in `/drafts`, which is where they
manage it.

**The tick is a statement about the NAME, not about the one page it was made
on**, and that is the whole of the rule: an account that has ticked it on ANY
page it owns under a credit cannot claim that credit at all, however many
other pages it owns under the same one. It was per-page first and that was
useless in practice — four characters credited to "Kinky Clocktower", the box
ticked on one, and the other three went on proving ownership, so
`/author?a=Kinky Clocktower` still 302'd to `/u/cute-mage` and the feature
looked broken. Nobody ticks it meaning "this one page isn't mine but those
three are"; somebody genuinely credited alongside a name on some pages and not
others writes a different credit, which is what the credit string is for.

- **A tick on a credit naming several people spares the owner's own name.**
  "Luis S, TheDarkArtist" ticked once took "Luis S" off the account behind 82
  "Luis S" pages. `disownTally()` is the one rule every ownership query feeds
  its rows through: a ticked single-name credit gives that name up; a ticked
  multi-name credit gives up each name EXCEPT one the account also publishes
  under by itself on an unticked page.
- **`CREDIT_UNLINKED_SQL` is the per-row test and `CREDIT_DISOWNED_COUNT` is
  what the ownership queries group by** — an owner whose count is above zero
  is skipped for that name. Every one of them carries it:
  `resolveCreatorAccount()` (which now reads **both** tables together and
  unions their disowns, rather than characters-first-scripts-on-a-miss, so a
  disown recorded on a script reaches a decision the characters would
  otherwise settle alone), `creatorNamesFor()` (which returns
  `{names, disowned}` — the second half is what keeps those pages off the
  account's own creator page), the `owners` tally in `/api/creators` (which
  reads both tables the same way and attaches no suspended account), and the
  `owner_id` half of `/api/user`'s listing (its collections are filtered in
  JS, same rule). Miss one and the name half-resolves.
- **`/api/user` tests twice and both are needed**: the NAME test takes the
  whole credit off the uploader's profile (the siblings nobody ticked), and
  the per-row `CREDIT_LINKED_SQL` still catches a ticked **draft**, whose
  credit is not disowned because drafts prove nothing either way.
- **`CREDIT_RULE_V` is salted into the three edge-cache keys that carry an
  answer to "who owns this name"** — `cachedCreatorAccount`, the anonymous
  `/api/user` body and `/api/creators`. Those keys roll on `content_version`,
  which moves when CONTENT moves; a deploy does not touch it and
  `caches.default` outlives a deploy, so the per-name fix went live and kept
  serving the old rule's cached answer for the full 30-minute `PEOPLE` ttl —
  `/author?a=Kinky Clocktower` still 302'd after the merge and the fix
  looked broken twice over. **Bump it whenever the rule changes** and the
  stale answers die with the deploy. Also worth knowing while testing any of
  this: Cloudflare's build queue on this account has taken **16 minutes**
  from merge to live (#130), so "still redirects" five minutes after a merge
  means the old Worker is still up — `workers_list`'s `modified_on`, or the
  editor's hint text, says which code is actually serving.
- **The test is a substring of the JSON blob**, not `json_extract()`.
  `JSON.stringify` spells the pair `"creditUnlinked":true` and nothing else —
  no spaces, one casing — and a writer who types that sequence into an ability
  has their quotes escaped to `\"` on the way in, so it can only ever match the
  real key. `json_extract()` would be tidier and **throws** on a row whose
  `data` is not valid JSON, taking the whole query with it. Same reasoning as
  the `LIKE '%"related"%'` narrowing in `/api/page`.
- **It is the owner's field**, like `curataOptOut`: `setCreditUnlinked()` reads
  it off the form only for `perm === 'owner'` and carries the stored answer
  forward for a public, approved or suggested edit, so a guest can neither
  disown somebody's page nor claim it. `/api/suggest` re-pins it on the way in
  and `/api/suggestion`'s approve re-pins it again. All four editors hide the
  tick for a guest rather than showing a control the save would ignore.
- Stored **only when true**, so the pages nobody ticks it on grow no key, and
  it is in `CARD_DROP_FIELDS` — nothing that draws a card needs it.
- **Ticking it keeps the uploader's key to the page** (`keepUploaderEditing()`,
  called by all three save handlers right after `setCreditUnlinked`). The tick
  is very nearly a request to hand the page over, and the usual next step is
  an admin doing exactly that with `assign-owner` — at which point edit rights,
  which hang off ownership, left the person who had written every word of it
  unable to fix a typo. So the tick also names the **uploader** in the page's
  own `editors` list and moves it onto `publicEdit: 'approved'`. Four rules:
  - `sanitizeEditors()` drops the current owner from their own list on purpose
    (an owner is not a guest on their own page), so this entry is appended
    after it and is the one deliberate exception. It does nothing at all while
    they still own the page; the day it moves it is the whole of what they keep.
  - The mode is left alone when it is **`'all'` or `'all-but-ability'`** —
    those already let any account edit, so forcing `'approved'` over one would
    close a page its owner had opened to everyone. Everything else (`'closed'`,
    `'tags'`, `'suggest'`, or nothing chosen) is moved onto `'approved'`,
    because `editPermission()` asks for the mode **and** the list, so a named
    editor counts in no other mode. The cost is that a character on the
    tags-open default stops being open to strangers' tags.
  - **Unticking undoes exactly that**: the uploader's own entry goes, editors
    they named by hand stay, and an `'approved'` page left with nobody named
    drops the mode rather than sitting on one that reads as closed.
  - **Owner saves only.** The tick is the owner's field, so a guest's save must
    not be what writes the entry. A page ticked before this existed picks it up
    on its owner's next save (10 rows on the live wiki when it shipped).
  `ApprovedEditors.mountCreditUnlink()` is the browser half, mounted by all
  four editors: it moves the "Who can edit" select as the box is ticked, because
  the edit-status bar is drawn from that select and says what the NEXT save
  will store — a mode the Worker is about to set with the control still showing
  something else is the one thing that bar must never do.
- The **admin `creator_alias:` override still wins**, in both directions: it is
  checked before proof by ownership, so an admin can link a name every page of
  which disowns it. `creatorNamesFor()` clears the name out of `disowned` when
  an alias grants it, or the pages would stay off the profile the alias just
  pointed them at.
- The importer (`mass-upload.html`) does **not** offer the
  tick yet, so an imported page is ticked afterwards in its own editor.

## Jinxes

A jinx is a rule about a **pair** of characters, but it is stored on one side
only: `data.jinxes` on the character whose editor typed it, as
`{name, align, text}` plus **one** of `slug` (a character on this wiki) or `id`
(an official character). Older rows use the official-schema `{id, reason}`
shape and bulk imports use `{id, name, text}`; every reader normalizes with
`j.name || j.id` and `j.text || j.reason`, and `sanitizeJinxes()` in worker.js
caps and whitelists the fields on save. There is **no cap on how many** a
character (or a script's `jinxEdits`) may carry; the owner asked for the old
60 to go.

- **`resolveJinxTarget()` (render.js) answers "who is this jinx with"** for
  every consumer: the `/c/` sidebar box, the script and collection lists, and
  `/jinxes`. See gotcha 8 for the resolution order and why official wins.
  It needs two registries, injected the same way `setOfficialIconUrls()` is:
  `setWikiChars()` (this wiki's characters) and `setOfficialNames()` (so a
  jinx typed as "leviathan" prints as Leviathan). Unset, jinxes still render:
  official ones resolve, homebrew ones fall back to plain text.
- **A picked jinx pairs with that character or nobody.** Its `slug` never falls
  back to the name, or it would land on a namesake. `jinxEdgeTarget()` in
  worker.js is the one answer shared by the index, the mirroring and
  `POST /api/jinx`.
- **Ids in one exported script are unique** (`exportIds()` in render-page.js):
  two characters of one name are ordinary here and the app tells them apart by
  id alone, so the second takes its identity as its id, and the jinx lists and
  night order follow. `exportIdOf()` (render.js) is one character's id; it is
  never empty, a name in another script included.
- **Mirroring is derived on read, never stored.** A `/c/` page shows its own
  jinxes plus every jinx another character declares with it
  (`mergeMirroredJinxes()`), flagged `mirrored` so the renderer can say which
  page to go to to edit it. A pair both sides declare is shown once, and the
  character's **own** entry wins, because that is the text its owner wrote.
- **`jinxIndex(env, ctx)` is where "who points at me" comes from.** A single
  page view cannot scan every character (see the comment above
  `charactersForCollection` for why that was removed), so the whole edge list
  is derived once and cached in-isolate **and** in `caches.default` under a key
  carrying `contentVersion()`. `logActivity()` bumps that on every content
  write, so it self-invalidates. No table, no migration, no rebuild tooling.
  `buildJinxIndex()` is pure and can be tested without a database.
- **`POST /api/jinx`** adds, edits or removes one jinx. You need to own (or
  admin) **one** of the two characters; it is stored on the side you own and
  the other page gets it by mirroring. The other side must exist: an official
  id is checked against roles.json, a wiki slug against the table.
- **Jinx rule text goes through `render-wiki.js`** like every other
  writer-supplied string, so `**bold**` and `[[Character Name]]` work in it.
  The `/c/` route therefore has to call `WikiRender.setCharLinks()`.
- **`assets/official-jinxes.json`** holds jinxes between two OFFICIAL
  characters: the official list from `botc-release` (131 pairs, refreshed
  2026-10-23; the `source` and `note` fields say where from and how to
  refresh it). They are an **opt-in layer** on `/jinxes`, off by default: the
  base game's own rules would drown what this wiki made. Served in
  `/api/jinxes` as `baseEdges`, drawn hidden so switching them on does not
  move the layout.
  **On a script page they are always on**: `buildOfficialRoles(roles, night,
  officialJinxes)` hangs each pair on its `a` side's roster entry as a jinx
  naming `off-{b}`, so a script holding both ends lists it through
  `findScriptJinxes` (and its jinx editor can switch it off). The Worker,
  script.html and publish-script.html all pass the file in.
### Warning about a jinx before it is written

`Importer.jinxes()` reports `byName`: jinxes whose other end is neither a
character in the source nor an official one. They can only be stored by name,
and a name is not unique here (gotcha 8), so /mass-upload lists them before
anything is written; ticking that character back in fixes it. Jinxes neither
of whose ends gets a page here (`dropped`) are listed too. The warning is
worked out by the same function the run writes with, so the two cannot drift.

- **`GET /api/admin/jinx-health`** counts jinxes that point at nothing (a
  typo, or a bulk import naming a character never brought over) and pairs
  where both characters wrote a rule, since only one wording is ever shown and the
  other is invisible. Dashboard card: "Jinx health".

## Related pages on a character (`data.related`)

The ribbon cards a `/c/` page shows after its Summary bullets and before How
to Run (on a phone that is literally the order; on desktop they close the
summary column). Owner-picked links to the pages a character is about — a
character its ability names, the wiki page for a condition it inflicts, a
script, a collection, or any web link. **The box only exists when entries
do**: adding the first entry is how the feature is enabled, so it can never
render empty.

- One entry is `{type: char|official|page|script|collection|url, slug|id|url,
  name, note, team, image}`, capped and whitelisted by `sanitizeRelated()`
  in worker.js (`RELATED_MAX` 12). The coloured edge is the whole
  classification: team colour for a character (blue good, red evil,
  half-and-half traveller, gold Fabled, green Loric), beige for a page on
  this wiki, white for an external link. `relatedHTML()` +
  `resolveRelatedTarget()` in render.js draw it; `.rel-*` in styles.css.
- A `char` entry resolves through the same registries as the jinx box
  (`setWikiChars`), so icon, address and team stay live; the stored `team`
  is only the fallback. An `official` entry's team IS the stored one — the
  official registries carry no team and that roster never changes; the jinx
  picker records it (`dataset.team`) at pick time.
- **Relations are one-way and never mirrored.** Nothing shows on a page its
  owner did not put there. The other side is told instead: `/api/page`
  returns `relatedBy` (published pages whose related list names this
  character) for a reader who can edit, and edit.html offers a one-click
  "Add it here". No index, no cache — a `LIKE '%"related"%'` narrows the
  scan to the few rows that carry a list at all.
- `assets/related-editor.js` is the one repeater, mounted by create.html and
  edit.html (same form — change one, change both); `related-fld` is filed
  under the Page section in redesign-create.js, NOT Advanced Options. The
  `image` embed (custom links only) is https-only, enforced server-side and
  again at render.
- `related` is in `CARD_DROP_FIELDS`, so the Token Tool and the card grids
  never carry it, and notes take `inlineText()` marks like jinx rules —
  nothing in it leaves the page.

## Favorites (a reader's saved pages)

Any account can save a character, a script or a collection, and get it back
three ways: the **Favorites** chip in the filter boxes, the **Your Favorites**
panel on the account page, and `/favorites` (cards). Saving a script or a
collection is also saving **every character on it**: the chip admits the
saved characters PLUS those rosters, resolved server-side.

- **The table is `favorites`** (`user_id`, `entity_type`, `slug`, `ts`; PK on
  the first three), lazily created like every other satellite table. The
  slug is the page's **stable key** — a character's identity (never its
  address), a script's slug, a collection's **PK slug** (not the kebab id;
  `favoriteTarget()` resolves either on the way in through
  `resolveCharacterPath()` / `getEntityRow()` / `findCollectionRow()`, the
  same resolvers every other route uses). Nothing is stored on the page and
  nothing public reads the table: who saved what is that reader's business.
  `/api/admin/purge` deletes them (a soft-deleted page keeps them, since it
  can come back).
- **`POST /api/favorite {type, slug, on}`** saves or unsaves one page.
  **Published pages only** — a draft is not a page a reader was shown — and
  a page that is not published answers exactly like one that does not exist
  (404, no name), or the route would tell anyone a draft's or a deleted
  page's name. The one exception is un-saving a page this account already
  saved, which must keep working after it goes to draft; that reply carries
  no name either. There is **no per-account cap** (the owner asked for the old
  500 to go). Rate-limited on its own bucket (`fav`, 300/hour). **Not a
  content write**: nothing about the page changes, so it is not in
  `isContentWrite`, bumps no feed version and logs nothing — a bookmark is not
  an edit and does not belong in "Your Recent Edits".
- **`GET /api/favorites`** is the three slug lists, newest first, and is what
  every button asks. **`?expand=1`** adds `items` (name, status, link key,
  roster count per page — the account page's table) and `characterSlugs`,
  the set the Favorites chip filters on: the saved characters that are
  published, plus the roster of every saved script and collection that is
  published, through `rosterCharacterSlugs()` — the one membership rule,
  shared with the owner waterfall, with one character read across every
  collection. A saved page that has gone to draft **stays saved** (it comes
  back with the page) but is out of `characterSlugs` and reported with its
  `status`. One that was deleted, or no longer exists at all, is listed with
  `status: 'deleted'` and only the key that was saved as its name: it has to
  stay visible and removable (the account page shows it unlinked, with Remove).
- **`assets/favorites.js` is the whole browser side**, and the reason the
  five places that touch favorites cannot drift. `mountButton()` draws the
  button unsaved at once and corrects it when the list arrives, so no page
  waits on the request; a logged-out tap goes to `login?next=` and comes
  back. A toggle is optimistic, reverts on failure, patches the plain cache
  in place and drops the expanded one (its character set depends on rosters
  this file cannot resolve), then calls every `onChange()` listener, which is
  how the chips re-count without a reload. Login is read off the same
  `botc_me` sessionStorage entry site.js keeps, so a logged-out reader costs
  no request.
- **Where the button is.** On a `/c/` page it is the **third full-width
  button in the info card**, under the JSON bar with Add to Script and Add
  to Token Tool (`charpage.js`, skinned by `.add-to-script-btn`), stored on
  the ACCOUNT where those two are localStorage. The owner chose this from
  five mocked placements (stacked button, corner tab, heart badge on the
  icon, bookmark ribbon, sticky phone bar); the corner tab and the sticky
  bar were each built and taken out again in the same PR, so do not
  reintroduce either without asking. On `/s/` and `/collection/` it is a
  `.page-fav-bar` that `pageview.js` inserts right after the
  `#page-owner-controls` slot. It is mounted in the browser, never rendered
  by the server, because the published HTML is one shared cache entry for
  every reader (see "Caching") and saved/unsaved is one reader's state. The
  heart is a plain outline in `currentColor`, filled when saved — the fill
  IS the state (`.fav-btn.on`), so it reads without the label. (A tribal
  flame heart after the owner's art was tried and rejected too.)
  **All three stacked buttons share one skin.** `.tog-ico` (an outline glyph
  in `currentColor`, filled when the button is on) and `.tog-pop` (a 5%
  swell over .3s, none under reduced motion) in styles.css, and
  `-webkit-tap-highlight-color: transparent` on the lot. charpage.js draws a
  page glyph for Add to Script and a disc for Add to Token Tool with the same
  markup and `aria-pressed` the heart uses, so the fill and the swell are the
  same on all three. The owner asked for that parity after the heart alone
  had an icon and a pop; the pop itself started at 135% and was toned down
  to barely moving at the owner's request — keep it faint.
- **On every character card too** (`assets/card-actions.js`): the heart
  and the Add to Script page, in the same `.tog-ico` / `.tog-pop` skin. The
  owner asked for them on every card including Featured and the search
  results, and then settled the look: **bare icons with no box, stacked one
  above the other under the character's icon**; on the Featured card they
  sit side by side on the credit line right after "by {creator}"; on the
  homepage's Recently Added cards they sit side by side under the team
  name (the last line of the card); and the
  **search results alone keep the first version** — two small boxed buttons
  side by side under the result's icon. Change the one without the others
  only on purpose. They toggle the same two
  stores the info card does, so a card and the page never disagree; a
  logged-out heart goes to login and back, like the page's. Toggling a heart
  fires `onChange`, and the Favorites chips re-count through it — which is
  why all-characters.html and card-filters.js only re-draw the grid on that
  when the chip is ON: re-drawing 1,500 cards for one tap threw the reader
  back to the top of the page. `Favorites.me()` is exported for it.
- **Lists.** Favorites is list 0, which everyone has and nobody can rename
  or delete; a reader can make up to `FAV_LISTS_MAX` (10) more on
  `/favorites` (`POST /api/favorite-lists {action: create|rename|delete}`,
  table `fav_lists`; a page's list is `favorites.list_id`). A page is on ONE
  list. The owner's use case: a "Not for me" list, struck out in the filter
  box, instead of a Hide button. No colours, no dialogs (the owner's call):
  a **double click on a heart** moves the page to the next list and names it
  for a moment (`Favorites.cycle` + `flash`); a **double click on a list's
  name** (a filter chip, or its tab on /favorites) renames it in place. With
  one list a tap acts at once; with more, it waits 260 ms for a second tap
  (`Favorites.onTap`). `/api/favorites` sends `lists` and `where`
  (`{type: {slug: listId}}`, list 0 left out); `?expand=1` adds
  `characterLists` (`{listId: [slugs]}`, each list's saved characters plus
  its saved scripts' and collections' rosters) and `items[].list`.
  `characterSlugs` is list 0's, so a character on "Not for me" is not under
  Favorites. Deleting a list takes its pages off.
- **The chip.** `card-filters.js` takes `favChip: true` (collection pages,
  the creator page, the Script Builder's Add sidebar, `/favorites`);
  all-characters.html, scripts.html and all-collections.html carry their own,
  matching their own filter code. There is **one chip per list**, drawn by
  `Favorites.listChips()` (3-state like the Status chips: only these, struck
  out, off; state `fav: {listId: 1|-1}` in char-filters.js, checked with
  `Favorites.passes()` on /scripts and /all-collections). A small heart
  button after the chips (`menu()` in `listChips`) opens a row under them:
  "Hearts save to", every list with its count (the empty ones too) and a box
  that makes a new list. The list picked there is where a heart's first tap
  saves (`Favorites.target()` / `setTarget()`, localStorage
  `botc_fav_target`; `toggle()` hands a new save to `move()`), and the button
  names it when it is not Favorites. Any signed-in reader gets the button,
  saved pages or not (`refresh()` answers `any` for it). Every chip is **built hidden and
  shown only once something on that page is saved** — a chip that can only
  ever empty the page is worse than no chip, and a logged-out reader never
  sees one. Cards must carry **`data-slug`** (renderRosterCards writes it;
  the Script Builder's rows too) because the link's href is the address and
  a saved character is keyed on the identity. `?favorites=1` opens a browse
  page on the chip; the account page links that way.

## No official characters

The wiki is for homebrew. A page that **is** an official character duplicates
one the official wiki already has, hosts art that is not ours, and takes the
name from anyone writing a real homebrew character of it. So nothing here may
be one, and that is enforced rather than asked politely.

**`OfficialRoles.officialMatch(roster, {name, ability})`** in
`assets/official-roles.js` is the single answer, and it grades rather than
guessing:

- **`exact`** — the name **and** the ability are the official character's. This
  IS that character. Refused everywhere, retired retroactively.
- **`named`** — the name matches, the ability does not. Ordinary homebrew: this
  wiki has a Pope and a Nightwatchman that are nothing like the official ones.
  **Never refused on this basis**, only ever reported for a person to look at.

Abilities are compared through `abilityKey()`, which turns **`&` into `and`**
before dropping punctuation. Without that the official Dreamer imports as
homebrew, because `1 good & 1 evil` and `1 good and 1 evil` fold to different
strings — which is exactly how it got onto the wiki. Numbers are left alone:
"choose 2 players" and "choose 3 players" are different rules.

Three places ask:

- **`POST /api/character`** refuses an exact match, for everyone including
  admins — "never" is the point, and an admin saving one is how two of the
  three already on the wiki got there. It is the one door every route goes
  through (both editors, `mass-upload.html`, Grimoire Forge's
  "+ Add to Drafts"), so there is one rule rather than five that can drift.
  It **fails closed**: if `roles.json` cannot be loaded the save is refused
  with a 503 and a retry message (as is `/api/bloodstar`), and the failed
  load is not memoised, so the next request tries again.
- **`/mass-upload`** has no option for it: an exact match is always pointed at
  `off-{id}` and never becomes a page. A script keeps the character either
  way — `charHref()` in render-page.js sends an official roster entry to the
  official wiki, `offsite()` opens it in a new tab and `offMark()` adds the ↗.
- **`POST /api/admin/official-cleanup`** ({dryRun:true} first; dashboard card
  "Official characters on the wiki") retires the ones made before the guard.
  Script rosters are **repointed** at `off-{id}`, so the script still lists the
  character and the name links out; collections **drop** it, because a
  collection resolves against pages on this wiki and `off-` matches none of
  them. The page itself is **soft-deleted** the same way `/api/delete` does it,
  so it lands in the dashboard's deleted list and can be restored. Nothing is
  purged and no art is removed.

## Mass Import (`/mass-upload`)

One page for every bulk import: a **Bloodstar link** or a **script JSON**
(file or paste). It replaced two tools (the old JSON mass upload and the
separate `/bloodstar` importer, now a redirect stub) that had grown two copies
of every rule and kept disagreeing. The owner asked for it rebuilt from
scratch (2026-10).

**Both sources become one bundle, on the Worker.** `GET /api/bloodstar?url=`
fetches a project's `script.json` and `almanac.html`; `POST /api/bloodstar
{script}` takes a pasted JSON. Both go through `buildBundle()` in
`worker/bloodstar.js`, so there is one list of characters, one official test
(`OfficialRoles.officialMatch`) and one shape for the page to read. A bundle
character carries the official schema's own `jinxes` list and the entry as
written (`raw`, for "Keep the JSON from the source") beside the almanac prose.

Three files, one job each:

- **`worker/bloodstar.js`** — the reading. URL normalisation, the almanac
  scanner, HTML→text, and `buildBundle()` merging the two files into one
  normalized object. Worker-only (Workers have no DOMParser, and `worker/` is
  out of the asset upload). The almanac is machine-generated from a fixed
  template, so it is **scanned, not parsed**: `<li class="page" id="…">` blocks,
  then `h2` / `p.ability` / `div.flavor` / `div.overview` / `div.example` /
  `div.how-to-run` / `div.tip` inside each. `divBlock()` counts `<div>`s rather
  than using a lazy regex, and `<style>`/`<script>` are stripped **before** the
  structural scan (a project injects its own CSS *inside* the first page's
  `page-contents`, and a `</div>` in a selector would close a block the scan is
  counting). The background image is read off that CSS first, since it exists
  nowhere else.
- **`assets/importer.js`** — the rules (see the repo map). No DOM, no fetch.
- **`mass-upload.html`** — the form, the table and the runner.

**Bloodstar is two hosts and both are read.** The reworked tool publishes at
**bloodstar.clocktica.com** and the original is still up at **bloodstar.xyz**,
with years of projects on it people are still linking to. Nothing else about a
project differs — same `/p/{User}/{Project}/` layout, same `script.json`, same
generated almanac — so the host is the whole of the difference.
`BLOODSTAR_HOST_CANON` in `worker/bloodstar.js` is the list, and it is a map
rather than an array because both spellings of each host are accepted while
neither site answers on both: only `www.bloodstar.xyz` has an address on the
old side and only the bare `bloodstar.clocktica.com` on the new one. A pasted
link is moved onto the spelling that serves (`bloodstarHost()`) before
anything is fetched, and `/api/bloodstar-art` does the same to an image URL —
an old project's export writes whichever spelling it was written under. Adding
a third host is one row of that map.

### The rules

- **An exact official character (name AND ability) never becomes a page.** It
  stays on a script roster as `off-{id}` and links to the official wiki — see
  "No official characters". A character that only shares an official name is
  ordinary homebrew and gets a page.
- **A name matching one of YOUR pages updates that page**, oldest first, so a
  re-import lands on the pages the last one made. The table shows it per row
  ("Update my page" / "New page") before anything is written. An update reads
  the page back (`/api/page`) and `Importer.merge()` takes the mechanics from
  the source (empties included), quote/edition/custom JSON only when the
  source has one, almanac prose only into empty fields, ADDS the tags, and
  keeps everything else: art slots (unless "Replace the icons" is ticked), the
  token, sharing, publish state. A page that cannot be read is not written.
- **A character already on the wiki under somebody else is pointed at, not
  copied.** Same name AND same ability (`Importer.abilityKey`, the
  `OfficialRoles.abilityKey` fold) as a published page here: the row is
  `existing` ("Use the page already here", switchable to "Make my own copy"),
  the roster gets that page, and no page, art or tags are written. A script
  JSON is often half other people's characters (Necrovitality was 12 of 20),
  and copying them made a second page of each credited to the importer's
  Creator box. The page reads the grid feed for it (`Importer.wikiIndex`). A
  jinx between such a page and a character with no page of its own is left
  to the page that is already here; one with a character outside the file is
  pointed at its page when exactly one page has that name (an export's id,
  `matsuraid_hblreleased`, is read as the name before the underscore).
- **A script JSON's own night order** (`_meta.firstNight` / `otherNight`, ids
  with dusk / minioninfo / demoninfo / dawn) becomes the script's arranged
  `nightOrder` (`Importer.metaNight`), ahead of an almanac's. A character it
  lists that has no number of its own is given one between its listed
  neighbours (never towards dawn's 9999), because only a number above 0 puts
  a character on a night list at all: the Necrovitality Observer, Katana and
  Necromancer would otherwise wake on no night. Night reminders lose HTML
  entities and `:reminder:` marks on the way in (`cleanNightReminder`, as
  official-roles.js does for the official ones).
- **A new page asks `/api/slug-check` with `avoid=`** (the identities this run
  has claimed), so same-named characters in one file get separate pages.
- **Two characters sharing an id** in one file are both kept: the second
  becomes `id_2`. Only a true repeat is skipped. Names match on `nameKey()`,
  which keeps every script's letters.
- **Text over a page's limit is cut to fit and listed** at the end of the run
  (`Importer.fit()`), since the save would refuse it.
- **If your own page list or the character list cannot be read, nothing is
  imported**: every character would look new and be made twice.
- **The set page.** "Make a page for the set" offers a script or collection;
  if you already own one of that name it is offered first, and a re-import
  updates it (`mergeSetPage()`: roster, night order, jinxes and bootlegger
  rules from the source; prose, logo and background only fill what is empty;
  a collection ADDS to its members). The changelog becomes a `/p/` page, only
  when the set page is new.
- **Jinxes** from both shapes (Bloodstar's pair entries, the schema's per-
  character `{id, reason}`) are written onto whichever end gets a page; two
  official ends become the script's own `jinxEdits.add`. See "Warning about a
  jinx before it is written".
- **Order of a run:** every identity first (a jinx names the other one's),
  then each character (art, then a re-read of the page if art touched it, then
  the save), then the set page. A 429 stops the run; rows already done are
  skipped on the next press, and a set page made in this sitting is updated,
  not made again.
- **Art** is read through a canvas and standardized (`art-normalize.js`,
  icons only) before `/api/upload`. When the host will not allow that and the
  image is on Bloodstar, `/api/bloodstar-art` copies it server-side and the
  page reads it back to standardize. Anything else that cannot be read stays
  linked where it is. Thumbnails, display copies and logo sizes follow through
  `ArtThumb.uploadFromUrl()`.
- **Where the text goes** is a card of selects, one row per thing the source
  actually has (`syncAlmanac()`): flavour (quote / flavour line / skip), the
  Overview (lede + summary / summary / How to Run / skip), tips (Tips /
  callout / skip), and, with a set page, the project's synopsis, overview and
  changelog (wiki page / box / skip). `Importer.character()` and
  `setPage()` read them; the defaults are the old Bloodstar importer's.
  Examples and How to Run always map to their own fields; an attribution
  crediting art fills "Icon by", any other becomes a Credit box.
- **Icons: copy or link.** "Character icons" sets every row, and each row
  with a picture has its own Copy / Link select. A linked icon stores the
  source's URL in the slot (`image*`) and clears the slot's `art*` path, so it
  wins on a page being updated.
- **"Publish new pages straight away"** is a tick, off by default (drafts).
- **"Use the uploaded JSON as the pages' JSON"** keeps each character's entry
  as its `customJson` AND the whole file (`bundle.script`) as the script or
  collection page's, unless the file is over the 100 KB `PAGE_JSON_MAX`, which
  the finish message says.
- **Tags** are per character: pick a tag, tap it on each character it fits,
  or give it to all. "Suggest tags for every character" runs the editors'
  `/api/suggest-tags` per page (three at a time) and ADDS what it suggests;
  past the suggester's 40-an-hour limit, or on a failure, a character gets
  the wording rules alone (`quick`), which have no limit.

`migration/scp-fragmented-veil/build.mjs` is a one-off from before this and
still requires the deleted `assets/bloodstar.js`; it is history, not a tool.

## Custom wiki pages (`/p/{slug}`)

Text-first pages hanging off one script or collection — modelled on the
official wiki's reference pages (States, Night Order and friends). The `pages`
table holds them; `data` carries `{title, subtitle, blurb, author, body,
header, images[], boxes[], infobox{}, theme{}, toc, comments}` — all optional
except title and body, all capped and validated by `sanitizeWikiFields()`.

- **Unlisted by design.** `/p/` sends `noindex`, is absent from
  `sitemap.xml`, the JSON feeds, `/random`, the homepage strips and every
  browse page. The things that link to one: the **Pages** section on its
  parent script/collection page, and its author's `/author?a=` and
  `/u/{username}` pages. If you add a new listing anywhere, do **not** add
  wiki pages to it — being unlisted is the feature. Two exceptions, both
  asked for: **Featured Articles** (below), only because an admin picked the
  page, and the **site search**, which the owner decided should find every
  published wiki page whose parent is published (2026-09; see "Site search").
  Search is something a reader asks for, which is why it is not a listing.
  **Standalone articles are the deliberate exception** — a page with no set,
  listed on `/articles`; see "Standalone articles". All of this bullet is
  about a set's own pages.
- **Featured Articles** — the grid on `/news` (all of them), drawn with the
  news card
  (`NewsRender.renderPageCard()`: byline + parent in place of the date, then
  title, blurb, "Read more"). **Admin-picked, never automatic**: a toggle in
  the page's own head (`wikipage.js`, admins only, drawn in the browser
  because the published HTML is shared) or a paste-a-link box on `/news`, both
  `POST /api/admin/featured-article {slug, on}` (slug may be the whole
  address). The picks are ONE `settings` row, `featured_articles` =
  `[{slug, at}]`, newest first, capped at `FEATURED_ARTICLES_MAX` (24) —
  nothing is written onto the page, so no owner save can touch it. A pick
  whose page goes to draft, or whose parent is deleted or a draft, is hidden on read and
  comes back with it; `?all=1` (admins) lists those too with a `hidden`
  reason. Deleting the page drops the pick (`unfeatureArticle()`), or a new
  page reusing the slug would inherit it. `GET /api/featured-articles` is
  cached like `/api/news` on `FEATURED_DEPS` (wikipage, script, collection);
  `feature`/`unfeature` are in `FEED_CHANGING_ACTIONS`. The page itself stays
  `noindex` and out of every other list.
- **Who may write one:** the owner of the parent script/collection (or an
  admin), and the parent's approved editors. The owner's page belongs to the
  writer; an editor's is filed under the parent's owner as a draft, so it
  stays inside the share. Afterwards, who may edit it is the parent's "Who can
  edit" choice — its owner and an admin always, the named editors under
  approved editing, anyone with an account under "anyone can edit" (published
  pages only), nobody else under suggestions or "only me" (see "Approved
  editing"). Parentage is frozen at creation — moving a page would break its
  links.
- **Slug** is derived from the title once and frozen, with a `-2`, `-3` …
  suffix if that slug is taken. Slugs are global across all wiki pages.
- Images live in R2 under `pages/{slug}-*`; the banner is
  `pages/{slug}-header.png`, the background `pages/{slug}-bg.png`. The upload
  route pins that prefix to the page's owner (longest matching slug wins).
- Comments work like every other page type (`entity_type='wikipage'`), and can
  be switched off per page.
- Deleting one is **permanent** — unlike scripts/characters there is no soft
  delete, so the account page offers Edit only and the editor owns the rest.
  It takes its history, comments (and their reports), suggestions, views and
  protection with it (`dropPageRefs()`, which `/api/admin/purge` and news
  delete use too): the slug is free for the next page, which must not inherit
  any of it. Purging a script or collection deletes its pages the same way.
  An admin's protection (the page's own, or its set's) holds against a
  non-admin deleting it.
- **A set's page is public only while its set exists and is published**
  (`wikiParentPublic()`): the `/p/` route, `/api/wiki-page`, comments, both
  creator-page listings and Featured Articles all ask it. Its owner, the set's
  owner, the set's approved editors and admins still reach it
  (`mayReachHiddenWikiPage()`); an "anyone can edit" guest does not.
- The first set of these is the **Odyssey glossary**: nine pages (Attack,
  Delay, The Final Day, Variable X, Other (Players), From the Storyteller,
  Use Vote Token / Give Up Vote Token, The Traveller Exclusion Principle,
  Jinxes) hanging off the `odyssey` collection, each carrying a fact box and
  a nav box linking the other eight. Their slugs are **collection-prefixed**
  (`/p/odyssey-attack`, `/p/odyssey-jinxes`, …) because slugs are global and
  a term like "attack" belongs to no one collection — prefix any future
  glossary the same way. They live in D1 like all page content;
  `migration/odyssey-glossary-pages.json` is a copy of the rows as written,
  kept for reference the same way the `*-import.json` files are. Their text
  follows the Odyssey house style set by `migration/odyssey-cleanup.js`: no
  em dashes, they/them pronouns. 审判日 is **"the final day"** throughout, the
  wording the character almanacs already use — not "judgment day", which is
  what the source wiki's subtitle says, and not "last day".

The **same text engine and editor kit** power news articles: `publish-news.html`
and `publish-page.html` share `render-wiki.js`, `wiki-editor.js` and
`theme-editor.js`, so a formatting mark added in one place works in both (and
in custom boxes). News backgrounds live in R2 under `news/{slug}-bg.png`;
`news/` uploads are admin-only, like `tokens/`.

## Standalone articles (`/articles`)

Writing for the whole wiki (a guide, an essay, a design note) rather than for
one set. The owner asked for it to be its own kind of page, distinct from a
set's custom pages, which were meant for that set's own mechanics.

- **An article is a `pages` row with `parent_type 'article'` and an empty
  `parent_slug`.** Nothing new to store, and the editor
  (`publish-page.html?article=1`), the renderer, comments, images, history,
  Featured Articles and search all work unchanged. `wikiParentRow()` answers
  `articleParent()` for it — a virtual parent named "Articles" with no owner —
  so every "which set is this under" lookup has an answer without a special
  case. Its breadcrumb goes to `/articles` (render-wiki.js), and the news-card
  byline leaves the parent name off (render-news.js).
- **Any member may write one, and it is theirs alone.** `POST /api/wiki-page`
  with `parentType: 'article'` makes the writer the owner. Because the virtual
  parent has no owner, `wikiPageAccess()` admits nobody but the owner (and
  admins): no set's sharing choice reaches an article.
- **Its credit is free text, so it is not proof.** A creator page lists an
  article by its credited name only when that name resolves to the article's
  owner, or the article has no owner or an admin's (`articleCreditStands()`);
  otherwise a member could file an article on somebody else's creator page.
  Its writer's own page still lists it, by ownership.
- **It is LISTED, unlike a set's page**: `GET /api/articles` (published, plus
  `?mine=1` for the reader's own drafts), the sitemap, and no `noindex` on its
  `/p/` page. A set's pages stay unlisted and `noindex` exactly as before.
- **A set's page can also be an article, if its owner ticks "List as an
  article"** (`data.article`, the page owner's field: a non-owner save keeps
  the stored answer). It stays under its set and is listed with the
  standalone ones (`/api/articles`, the homepage panel, the sitemap, no
  `noindex`) while that set is published — `listedArticleSQL()` /
  `listedArticleRows()` are the one test. Every set's page names its set
  beside the author credit ("by X · in Set"), as a link back.
- **The homepage's Articles panel** (under News, where Featured Articles used
  to be) is the 3 newest published articles: `GET /api/articles?format=cards
  &limit=3`, the news card built on the server (`cachedArticleCards()`,
  cached on the `wikipage` version) so the homepage loads no renderer.
- **A set's page can be made an article, by an admin only**:
  `POST /api/admin/page-to-article` with `{slug}` (the "Make this a
  standalone article" button in a page's head, next to the Featured toggle)
  or `{featured: true}` (every Featured pick still under a set; dashboard
  card "Featured Articles → standalone articles", `{dryRun}` first). Only
  `parent_type`/`parent_slug` change — address, text, images, comments,
  owner and a Featured pick all stay — so it is safe; the page leaves its
  set's Pages section and the set's sharing choice stops reaching it. Logs
  `to-article` (in `FEED_CHANGING_ACTIONS`). There is no way back, and an
  owner still cannot move a page: the parent is frozen for everyone else.

## Tag suggestions (Workers AI)

The editors' **Suggest tags** button (`assets/tag-suggest.js`, loaded by
create.html and edit.html) asks **`POST /api/suggest-tags`**, which hands
`worker/autotag.js` the name, team and ability, **and nothing else** (the
owner's call: the lede and summary bullets went too, after Scout's rules
note "sober & healthy when their ability triggers" was read as the Sober &
Healthy tag; the scorer only ever measured the ability alone anyway). It builds a
prompt from tags.js's list and descriptions plus the 8 tagged characters
whose abilities share the most rare words with this one: published wiki
pages (read off the cached grid feed, no query) and, for up to 3 of the 8,
official characters (`worker/official-tags.js`, tagged from the official
Chinese wiki's ability categories, which the owner ranks as the most reliable
source). The 44 Chinese-edition characters this wiki has pages for (Temple
Fair and The Storm Is Coming, under Festival of Lanterns) count as official
examples too: `OFFICIAL_WIKI_TAGS` adds their category tags to the page's own
when one is shown, and writes nothing to the page. Every example is shown with its own tags plus the sure cues it
trips (`exampleTags()`), so the examples follow the owner's wording rulings
where their taggers missed one. It runs `AUTOTAG_MODEL` through the `[ai]`
binding in wrangler.toml, and filters the answer back to the tag list. The
button ticks what is new and outlines it (`.tag-pick-btn.suggested`); it never
unticks and never saves, so a person always decides. **Nothing a writer
sees says "AI"** (the owner's call, as for Icon Forge): the button is
"Suggest tags from the ability", a strip joined to the top of the tag box
(`.tag-suggest` in editor.css), and when only the wording cues ran the note
says only the surest tags were ticked. The admin dashboard still says AI.
`Joke` is never suggested. Login required, 40 an hour per account (`autotag` bucket),
admins exempt. About 25 neurons a call. **The model's thinking is off**
(`chat_template_kwargs: {enable_thinking: false}`, 300 tokens): it was most
of the wait, for an answer that is one short list; a model name ending in
`:think` turns it back on, which is how the dashboard scorer compares the
two. `temperature: 0`, so the same character gets the same answer on every
press and a change in the scores is a real change; the answer still moves
as the examples (and the answer key) change. Everything ticks at once when the answer comes (the owner's call: the
keyword tags used to tick first, with the model's following). `quick: true`
(the sure cues alone: no model, no feed read, no rate limit) is asked only
when the full answer fails, so a writer still gets the surest tags.

**Wording cues** (`CUES` in autotag.js) are the other half: phrases that
mean a tag because of how the game is written (`[+1 Outsider]` is Outsider
Modification, `(once)` is Once Per Game, "gain ... ability" is Ability Gain),
each measured against the tagged pages. `sure` cues are added whatever the
model says, and are the whole answer when the model is off or fails, so the
button still works without the binding. `hint` cues go into the prompt with
the words they matched, for the model to keep or drop. Single-Kill stops
being sure when a Multi-Kill phrase is present, and "even if you die" is Even
If Dead, never On Death. On the tagged pages most sure-cue hits that
disagree with the stored tags are tags the taggers missed; 1,194 of the 1,475
untagged pages get at least one tag from the sure cues alone.

**The tag definitions are the owner's** (settled 2026-10, tag by tag): they
are `RULINGS` in autotag.js, which is what the model is told each tag means,
and the cues follow them. The hover descriptions readers see stay in tags.js
and are deliberately the older, shorter wording (the owner asked for them
back); the prompt does not read them unless a tag has no ruling. The rulings that decide cues: a tag the owner called word-based
(Safe, Execution, Nominations, Votes, Win/Loss Condition, Death, Public,
Reverse, "false" for False Info, "true info", "start knowing") is a sure cue on the
word alone; Information is only this character's own player learning, and
anybody else learning about it is Ping, which is never public; Single-Kill
and Multi-Kill are any team and include once-per-game kills, but never "a
player might die"; Timer is only a win or loss tied to a set day or night;
Safety Net is only about the game's win or loss, never a personal backup;
On Death covers any death the ability cares about; Quiet is an evil character
nobody notices (Poisoner) and Hidden an Outsider that hides or does not know
it is one (Sweetheart, Drunk); Passive is no choice and no waking, an
ability that fires by itself included, so it is a sure cue on the absence of
any choose / pick / guess / visit / learn / wake / each night / once wording.
Word rules the owner approved from a data pass (2026-10): Magic on making
a wish (never "as you wish"), Think on "thinks" / "think you're" (but "the
Storyteller thinks / believes" is Subjective Info, with "advice"),
Resurrection on rise / reborn / regurgitated / "is raised" (never a raised
hand), Loud on "all players learn / know" and "announce", Nonconformist on
"unlisted", Setup on the word "setup", Votes on "majority", Protection on
"protect" only (not "safe from"), Demonsbane on "if the Demon kills you" and
"if you die at night" (not "even if you die at night"), Ping on "a good /
evil player learns / knows", Multi-Kill on "choose 2 players: they die",
Character Change on "becomes a/an …" with any subject. A second pass added:
Duplication on a "[+0 to +2 Legionary]" bracket (never a team) and "same
character", Execution Survival on executed-but-lives wording, Social on
speak / talk / whisper / silence / hand signals / sing / wink / clap / hug /
point at, Multi-Kill on "2 players die", "both die", "all die", Binary Info
on "learn their alignment", Safety Net on "a Minion becomes the Demon" and
"if the Demon dies", Execution Failure on "executions fail", Day Deaths on
"dies at dusk / immediately", Death Modification on "registers as alive /
dead", Subjective Info on clue / hint / "learn something", Confirmation on
"learn you are the …", Hidden (Outsiders) on "you think / don't know you
are", Nonconformist on breaking the rules or a new / extra rule, and Ping on
Minions / the Demon / good or evil players learning or knowing (never "all
players", which is Loud). Quiet on "secretly" was turned down.
Change a ruling and its cue together.

**The model stays `@cf/google/gemma-4-26b-a4b-it`, thinking off.** Scored by
the owner (2026-10, 20 pages each): the wording cues alone 60% right / 44%
found; Gemma 56% / 70% in under a second; Gemma thinking 60% / 45% at 30 s a
page (it ran out of room before answering, leaving only the cues); Llama 3.3
70B 57% / 63%, at several times the price. Many "extras" are the owner's
word rules being right where the stored tags are not.

**`POST /api/admin/autotag-eval {n, model?, untagged?}`** (dashboard card "Tag
suggestions") scores it against random pages people already tagged (`model:
'phrases'` scores the wording cues alone, costing nothing), or shows
what it would say about untagged ones, writing nothing. `compare: true`
(the card's "Compare" button) runs the SAME pages three ways —
`phrases`, the model in use, and the model typed in the box (or, with the
box empty, the model in use with `:think`) — and returns each run's
precision, recall and seconds per page, plus every page's three answers, so
a change of model or of thinking is measured on one sample rather than two
random ones. `checked: true` (the "Test on the pages checked by hand" tick) samples
from the answer key below instead, scores against it, and also reports how
the tags those pages already carried did against the same answers
(`oldTags`). Read its numbers with
care: the existing tags are incomplete (in 2026-10, 108 of the 342 tagged
pages with `[setup]` text lacked Setup), so an "extra" tag is often right.
A bulk "tag every untagged page" run is deliberately not built yet.

**The answer key: "Check tags"** (dashboard card, `POST /api/admin/tag-check`
`{action: 'next' | 'save' | 'undo'}`). `next` picks a random published
character nobody has checked and runs the suggester on it; the card ticks
the union of what the AI said and what the page has, the admin unticks the
wrong ones and adds what was missed, and `save` stores the result in the
lazily created `tag_checks` table (`slug` PK, `tags`, plus the page's
`stored` tags and the `suggested` ones at that moment). **Nothing is written
to the page.** Checked rows then do two jobs: they are the test the scorer
can run on (above), and `applyChecks()` swaps their tags in for the page's
own wherever the suggester picks examples, marked `checked` so they score
1.5x in `pickExamples()`, are shown as "(team, checked)" and are given
exactly the checked tags, without the sure cues on top (the admin already
overruled those). `loadTagChecks()` memoises the table for a minute per
isolate; a save clears it in its own isolate.

**A hard daily ceiling on the AI: $25 a UTC day (`AI_DAILY_DOLLARS`, the
owner's number).** The Workers Paid plan has no spending cap: past the
10,000 free neurons a day it simply bills, so the wiki caps itself. Every
call's real token use (`out.usage`, or the most it could have been when the
answer carries none) is priced from `AI_PRICES` in autotag.js, Cloudflare's
published $/M-token rates, and added to a `rate_limits` counter (key
`ai:spend:YYYY-MM-DD`, millionths of a dollar). A model missing from
`AI_PRICES` is charged as an expensive one, so add a model's row before
switching to it. Once the day's spend reaches the ceiling,
`suggestWithinBudget()` answers with the wording rules alone (`capped:
true`, and the button says so), and a dashboard Score or Compare whose
worst case (`aiCallCeiling()`) would not fit what is left is refused up
front with a 429. Admins are not exempt. It FAILS CLOSED, unlike the other
limiters: a counter that cannot be read refuses the AI.

**What writers did with it: `tag_feedback`.** `tag-suggest.js` keeps what
the button offered and what was ticked before the first press, and both
editors post it with the save as `_tagSuggest` (read once, then cleared;
edit.html also drops it from its baseline so a second save cannot carry it
again). `/api/character` takes it off the page before anything is stored
and, after the save, writes one row to the lazily created `tag_feedback`
table (`slug`, `user_id`, `suggested`, `before`, `saved`). The dashboard's
"What writers did" button (`/api/admin/tag-check {action: 'feedback'}`)
counts per tag what the button added and the writer kept or removed, and
what they added that it never offered. A press nobody saves after leaves no
row.

**Training on existing tags was measured and not built (2026-10).** A
per-tag classifier trained on the wiki's tagged pages, scored on pages it
had not seen, lifted the share of existing tags found from 50% to 62% with
the cues, while the share of its picks matching an existing tag fell from
68% to 60%. Adding Lady Mist's Constellation spreadsheet (795 characters,
its own tag names) or the official tags moved neither number: the sources
agree on only about half the tags of the characters they share, so each
teaches its own taggers' habits. The fix is an answer key in the owner's own
definitions first. Scored against the official tags, the sure cues are right
78% of the time and find 63% of them (Death aside, which the cues give to
any death by the owner's ruling and the official category reserves for
extra deaths).

## System text (`/text-editor`)

The wiki's own wording — page copy, buttons, labels, notices, the banners the
Worker prints — listed in one admin-only page so it can be searched, filtered
and rewritten without a deploy. **Not** anything anyone typed into an editor:
characters, scripts, collections, wiki pages, news and comments belong to
whoever wrote them (the admin account included) and are edited on their own
pages. The tool never fetches D1 content.

How the three pieces fit:

1. **The catalogue is derived, never stored.** `assets/text-scan.js` runs in
   the admin's browser, fetches every static page and every `assets/*.js`, and
   pulls the human-readable strings out. Nothing is written to the database
   until something is actually changed, and every visit re-scans, so text
   added by a later deploy is simply there — that is what keeps the list
   current with no upkeep. New pages/assets are found by crawling `<a href>`
   and `<script src>` on top of the seed lists; `assetPath()` maps a built
   `assets/immutable/name.HASH.js` back to `assets/name.js` (so a string keeps
   one key across deploys) and takes subfolders, not the sealed vendor ones.
   On a page that arrives with cards in it, it skips what people wrote
   (`SiteText.skip`, plus the rest of each card).
2. **Only the changes are stored.** `POST /api/admin/site-text` writes one row
   per rewritten string into `site_text` (`scope`, `original`, `replacement`).
   Saving a replacement equal to the original — or Undo — deletes the row and
   hands control back to the source file. The public `GET /api/site-text`
   serves the map; it is usually empty, is cached per isolate for a minute and
   sent `max-age=120`.
3. **`site.js` applies them in the browser.** It rewrites text nodes and the
   reader-visible attributes only — never `innerHTML`, never markup — with a
   MutationObserver so client-rendered content is covered too, and a
   localStorage cache so a repeat visit never flashes the old wording. Put
   `data-no-text-override` on anything that must show text verbatim (the text
   editor's own results list does). **It never touches what people wrote**:
   `USER_CONTENT` in site.js lists the wrappers the renderers already print
   around user text (a character's prose and ability, script/collection
   synopses, wiki and news bodies, comments, messages, cards, search rows,
   profiles) and those subtrees are skipped — without it, rewriting "Each
   night" rewrote every ability on the wiki in every reader's browser. A new
   surface that prints user text adds its class there or carries
   `data-user-content`. Live mode asks the same list (`SiteText.skip`). The
   walk rejects a user-content element once, with its whole subtree, and an
   added node's own ancestry is asked with one `closest()` — so this check
   costs the observer a selector match per element, not a scan per text node.
   **The observer must stay near-free**, because it runs on every page with
   a site-wide override, while the page draws hundreds of cards. Three rules
   keep it linear (before them, one Script Builder load was a 17 s task at
   4× CPU throttle): the opt-out scan (`document.querySelector` over the whole
   page) runs **once per batch of records**, never per added node;
   `rootsOf()` walks only the outermost touched nodes of a batch; and a
   subtree whose `textContent` contains no rule's literal text (`needlesFor()`:
   a `{placeholder}` rule contributes its longest literal run) is skipped
   without walking it. A node it already rewrote and that comes back
   unchanged (a card moved by a re-sort) is not rewritten twice; that memo
   resets when the rules change, so Undo still repaints. `card-filters.js`
   re-sorts through one DocumentFragment per grid and `card-actions.js` fills
   only the slots it was handed as ADDED nodes, so neither floods the observer.

**Live mode** (`assets/text-live.js`) is the same three pieces worn differently:
switched on from /text-editor, it lets the owner browse the wiki normally and
double-click (double-tap) any of the site's own wording to rewrite it where it
stands. The catalogue is cached in localStorage (`botc_text_catalog`, text +
scope only, ~100 KB, rescanned in the background after 12 h) so every page
knows instantly what is editable. Two things keep it honest:

- **Nothing outside the catalogue is offered.** That is what stops anyone's
  ability text or comment being rewritten from the page it sits on.
- **A short string is only editable when it IS the text that was clicked.**
  "Each night" is genuinely in `sao.js` *and* opens half the abilities on the
  wiki; a site-wide override of it from a character page would be a disaster.
  Anything the guard turns away is still in the list on /text-editor, where
  the source file is shown beside it.

**A double-click opens the whole BOX, not one text node.** Overrides live on
text nodes, so a paragraph with a link in it is three catalogue strings (the
words before, the link, the words after); the editor finds the nearest
element that is not laid out inline and shows one field per piece, so the
paragraph is rewritten in one go and the link keeps working. Pieces are
matched on what the page said BEFORE any override: site.js remembers each
rewritten node's source text (`SiteText.sourceOf()`) and re-applies a new
rule set from it, which is also what makes an edit that only deletes words,
and its Undo, repaint correctly (the old text-based undo pass could not).
**Emptying a field removes the wording**: it posts `action: 'remove'`, which
stores an empty replacement; an empty box with any other action is still a
revert, so /text-editor asks before it sends one. The bar offers Undo for
ten seconds after a save.

A click on an editable link or button is held ~320 ms and replayed if no
second click follows, so double-click can reach a nav label without the first
click navigating away. Anything NOT editable is never intercepted, so ordinary
browsing keeps its normal speed. Because site.js re-applies every rule
change from each node's remembered source text, pressing Undo — or editing
the same words twice — repaints instead of leaving the old wording behind.

Two rules worth knowing before changing any of this:

- **Scope.** A string found in a shared `assets/*.js`, or on more than one
  page (the topbar and footer are hand-copied into every page), is edited
  **once** and applies site-wide. A string found on exactly one page is scoped
  to that page, so a short label can be changed without touching a page that
  happens to use the same word. Matching is by substring inside a text node —
  a whole node is not required, because the site builds a lot of its sentences
  by concatenation — but on **word edges** (so "Go" never lands inside
  "Good"), the same test as live mode's `bounded()`.
- **Short site-wide phrases need a confirmation.** The list on /text-editor
  cannot know where a phrase stands, so a site-wide original under 25
  characters asks first, and `POST /api/admin/site-text` refuses one without
  `confirmShort: true` (live mode sends it: its guard is the confirmation). A
  one-character original is refused outright. Reverting is always allowed.
- **`{placeholder}`** in an original marks a slot the site fills in
  ("Add {missing} to fix."). It compiles to a capture group, so the filled-in
  value survives; a replacement must keep the placeholder.

**The Worker's own page text lives in `assets/system-text.js`**, not inline in
worker.js — the scanner fetches the site's files as static assets and
`worker/worker.js` is excluded from the asset upload. Add new server-rendered
wording there and reference it, or the owner cannot edit it. API error
messages are deliberately out of scope: they come back as JSON, usually into
an `alert()`, and there is no DOM to patch.

## Icon Forge (`/iconforge`)

A client-side icon maker: line art, a scan or a photo in, an official-style
character icon out (textured body, parchment details, white border,
transparent PNG). It is a **static page** — no Worker route, no D1, nothing
uploaded — except for the one opt-in save described below.

- **The engine is ported, not rewritten.** `assets/iconforge/engine.js` is the
  handoff's `iconEngine.ts` with its types stripped by `tsc` (comments kept).
  Two rules from its design are load-bearing and easy to break:
  1. Any new option read by `prepSource`/`buildMasks`/`buildLighting`/
     `buildBevel` **must be added to `MASK_OPTS`**, or the mask cache goes
     stale and the control appears to do nothing intermittently.
  2. The texture field is **centred** on the icon and its tiles are
     **never mirrored**. Both were once the other way round, and together
     they kaleidoscoped every icon with a large unbroken area: the tile was
     laid out from the canvas centre as its top-left corner, so four
     mirrored tiles met on both centre lines. `grainSheet()` is what makes
     plain tiling possible — it grows each sheet once into a seamless,
     symmetry-free 2× sheet (see the guide's Stage D): the original in
     the middle, and around it the broad shading mirrored at half
     strength plus the grain shuffled from unflipped crops, blended so
     overlaps keep their contrast. Shuffling whole crops with soft rims
     (the version before) made large areas look muddy and jumbled. Its crop size is a
     fraction of the SOURCE texture, never of the grown sheet.
     The one exception is opt-in: the "Original tiled texture" switch
     (`texTile`, off by default) tiles the plain sheet mirrored with its
     corner at the centre, exactly as before — the owner asked for it back
     as a choice. Keep it in `TEX_OPTS` or the field cache ignores it.
  3. `clipToMask()` and `adjustField()` **mutate their input canvas**. Cached
     stages are `cloneCanvas()`d before being fed to them — keep the clones.
     Also: any helper that sets a canvas transform resets it before returning.
  The full reasoning is in `migration/icon-forge-guide.md` (§2, §3, §7), which
  is the reference for the pipeline. Its §1 and §8 describe the original React
  project and do **not** apply to this repo.
- **The page owns the UI.** `iconforge.html` carries the markup and all
  page-local CSS (sliders, switches, segmented pickers and the preview stage,
  all rebuilt in wiki furniture). It sits in the Script Builder's frame
  (`.sbx-*`): the settings are the side panel, one card per group, Open
  artwork / size / Download PNG are the bar, and the icon is a square as
  large as the main column and the screen allow. On a phone the settings
  open as a sheet over the lower half and the icon is pinned above it
  (`html.if-split`, toggled by `side()` in app.js), as on Fancy Scripts. Every control declares
  `data-opt="<option name>"` and `assets/iconforge/app.js` binds them
  generically — state is the truth, the DOM is a view of it, so a new knob is
  one markup block plus (if it needs one) a formatter in `FORMAT`.
- **Blur has a software fallback** for browsers where `ctx.filter` does nothing
  (Safari), detected by drawing. Paint-bucket spots are stored un-turned:
  `unturnedSpot()` maps a tap in and `turnedSpot()` a pin out. Exports above
  2048px are drawn at 1x, or a phone runs out of memory.
- **The preview keeps one cached renderer** and draws a fast pass at
  supersample 1 immediately, then a crisp pass at 2 after 220 ms idle. Export
  always renders one-shot at full quality. Do not "simplify" that into a
  single render — a full pipeline run is ~750 ms.
- **"Smart remove" runs in a Web Worker** (`bg-worker.js`) and must stay there. The
  segmentation is one uninterruptible burst of CPU: on the main thread it
  froze the whole tab — no scrolling, no clicking, and the progress bar could
  not even repaint, so it read as a crash. `bgremoval.js` keeps a main-thread
  fallback **only** for browsers without module workers (Firefox < 114,
  Safari < 15); it is chosen solely when the worker fails to start, and it
  still freezes. The progress card (`#if-busy`) is fixed to the viewport, not
  parked in the preview stage, because on a phone the stage is scrolled far
  off screen while you are using the Background controls — and it carries a
  Stop button, which terminates the worker (an abandoned one keeps a core
  busy).
- **`assets/iconforge/vendor/` is third-party** (see its README):
  `@imgly/background-removal` and the `onnxruntime-web` wasm build, both
  vendored from npm because there is no bundler. The imgly file carries a
  documented two-line patch pointing its ONNX imports at the vendored file
  instead of the bare specifier `onnxruntime-web` — **import maps do not
  apply inside workers**, so a bare specifier there is unresolvable. Re-apply
  that patch on any upgrade or Smart remove dies. The ONNX wasm (~12 MB) and the
  model (~44 MB) are fetched from imgly's CDN on first use; they can never be
  committed (the model alone exceeds Cloudflare's 25 MiB per-asset limit and
  would fail the whole deploy). If that fetch fails the tool toasts and falls
  back to "Keep". **The page never says "AI"** — the control is "Smart
  remove" and the progress card just says "Removing". That is deliberate; keep
  it that way in anything reader-facing. These notes stay technical.
  `minipaint/` is likewise sealed — a prebuilt, minified miniPaint bundle with
  a custom lasso tool. It is only re-skinned (CSS variables injected into the
  same-origin iframe by `editor.js`); never hand-patch `js/bundle.js`.
  Two of its quirks are answered from `editor.js` instead
  (`watchToolOptions()`): the Fill and Magic Eraser "Contiguous" toggle is
  wired BACKWARDS in the bundle (off floods one patch, on takes every matching
  pixel), so the button is relabelled "Whole image" to match what it does; and
  while the Crop tool is chosen, the hint under the title says to drag a box
  and then press the Crop button in the top bar.
- **Artwork can be pasted**: Ctrl/Cmd+V anywhere on the page takes an image
  (or copied SVG markup, outside a text field) off the clipboard, and the
  "Paste image" button does it through `navigator.clipboard.read()` for a
  phone; the button stays hidden in browsers without that API. A paste while
  the art editor is open is left to the editor, and a text paste into a field
  is never intercepted.
- **Save to a character** is the only server call (`assets/char-icon-save.js`,
  shared with the Starlit Gallery). It uploads the 591 px
  render to `art/{slug}.png` — the same R2 slot the character editor uses —
  and then re-saves the row through `/api/character` with `art`/`image`
  pointing at it, so a page whose art lived elsewhere still picks it up. The
  Worker is the enforcer on both calls (`canEditRow`); the page only decides
  what to ask for. It sends the row's existing `status` back so saving an icon
  never publishes a draft.
- Textures and the editor are pinned content and cached `immutable`
  in `_headers`; the tool's own `.js` modules — and `vendor/`, which carries
  that local patch — are deliberately left on the site-wide revalidate rule so
  a change shows on a normal refresh.
- **The Galleries** (next section): `?from=starlit` opens the icon a
  gallery left in localStorage (`botc_starlit_forge`, read once, whichever
  gallery it came from) with the forge's border and hole filling off; every
  gallery's textures are added to the picker from
  `/api/starlit?textures=1&g={id}` (`GALLERY_TEXTURES` in app.js). The seed
  packs every gallery starts with are listed once, from the Starlit Gallery.

## The Galleries (`/galleries`, `/starlit`, `/fridge`)

Icon galleries, each kept by its own team, and **one implementation**. The
owner asked for the Fridge Gallery as an exact replica of the Starlit one
(2026-11), so nothing was copied: a gallery is a row in `GALLERIES` in
worker.js (id, name, R2 prefix, table prefix, `owners`) and in `GALLERIES`
in assets/starlit.js (name, path, default artist credit, the download's
filename suffix, the page's default text). Adding a third gallery is those
two rows, a `GALLERY_PAGES` entry (its head and hero), its route in
`run_worker_first`, its R2 prefix in `R2_SERVE_PREFIXES`, a card on
`/galleries`, and its id in starlit-picker.js's `GALLERY_PATHS` and Icon
Forge's `GALLERY_TEXTURES`.

- **One page.** `starlit.html` is served as itself at `/starlit`; `/fridge`
  is the Worker reading that same file (`galleryPageHTML()`) and swapping
  its `<!--gallery:head-->` and `<!--gallery:hero-->` regions and
  `data-gallery` on `<html>`. A template missing either marker pair 404s
  rather than serving the Starlit Gallery under another name. starlit.js
  reads `data-gallery` and sets the few labels in the markup that name a
  gallery (the pick header, the search box's label, two placeholders).
  The Fridge Gallery's head and line under its title are in
  assets/system-text.js (`fridge*`); its team can replace the line in
  Settings like any gallery's.
- **Everything is per gallery**: tables `{id}_icons`, `{id}_textures`,
  `{id}_files` (`ensureGalleryTables(env, g)`), settings `{id}_uploaders`,
  `{id}_page`, `{id}_order`, R2 prefix `{id}/` (page slots
  `{id}/page-bg.*`), log actions `{id}-add` etc. with entity type `{id}`.
  Every call names its gallery: `?g=` on the GETs and on
  `/api/starlit-file`, `gallery` in the POST bodies (starlit.js's `api()`
  adds it); absent means starlit, so old clients keep working, and an
  unknown id is a 404. The routes kept their `/api/starlit*` names.
- **A gallery only deletes its own files**: `dropFiles` takes only keys
  under the gallery's prefix and never `starlit/tex/` (`GALLERY_SEED_TEX`),
  the committed seed packs every gallery is seeded with. So the Fridge team
  removing its copy of Default leaves the Starlit Gallery's alone.
- **`owners`** are the handles a gallery's team starts as, resolved by name
  while no `{id}_uploaders` row exists (`galleryUploaders()`): the Fridge
  Gallery is `blubber-nibble`'s (credit name "blubber") from its first day.
  Once an admin saves a list in the team panel, that list is the whole
  answer.
- **`/galleries`** (galleries.html) is the hub, and what the Tools card
  ("The Galleries") and the editors' "Browse the Galleries" open. In pick
  mode its cards open a gallery with `?pick=1`, whose header has an "All
  galleries" link back. A picked icon's "Icon by" credit links the gallery
  it came from (`[Fridge Gallery](/fridge?icon=…)`).

Everything below was written about the Starlit Gallery and holds for every
gallery, with its own names: `starlit_` tables, `starlit_` settings and
`starlit/` keys are the Fridge Gallery's `fridge_`, `fridge_` and `fridge/`.
The Starlit team's terms and words are theirs alone; the Fridge Gallery's
page starts with a one-line intro and nothing else until blubber writes it.

### The Starlit Gallery (`/starlit`)

Character icons by **Harry & Co & Bendan** (wiki account `harryandco`; the
makers of the Travel by the Starlight collection), hosted here after the
platform they were on broke. Credit them: the hero names them with their mark
and links each of them to their wiki profile (`/u/harryandco`, `/u/Bendan`),
every icon shows its `artist` (theirs by default) as plain text with its
mark, deliberately NOT a link (the team's call: the credit links led to
creator pages that did not match), and an icon put on a character from the
editor fills its "Icon by".
The page's text about the gallery is copied word for word from their
Magma page (magma.com/s/starlit-gallery/profile/about), the owner's call:
never rewrite it in code; only its "How to Use" part, which is about Magma,
is left out. The line under the title reads "a free to use icon collection"
(the owner's wording). **The team can now change both themselves**, and the
page's look: Settings → "The gallery page" (see the bullet below), so the
static HTML is only what shows until they save something. The title is the team's own lettering,
`assets/starlit-logo.webp`, not text. Their terms, from that page, are on /starlit: credit is not
required but a shout-out is appreciated, and no commercial use.

- **An icon is two layers**, as the original gallery drew them: the BLACK one
  takes the reader's texture, the WHITE one (the outline) takes parchment, and
  a drop shadow goes under both. The layers are only masks (`source-in`).
  `compose()` in `assets/starlit.js` does all the drawing: the figure is
  fitted to `ART_FILL` of the frame (`artTrimBox`) and the texture spans the
  whole frame, as official icons are cut from their sheets. The preview is an
  `<img>` so a phone can long-press it. The two layers must be the same size:
  a layer exported trimmed to its drawing (Photoshop's "Export As" on one
  layer) has lost its place on the canvas, so the form refuses the pair.
  Under each layer's file box sits a box
  that takes a pasted image or an image link, plus a Paste button where
  the browser can read the clipboard (`pasteImageInto()`). What arrives is
  put INTO the file box (DataTransfer) and a change event fired, so the
  form cannot tell it from a picked file. A link is fetched by the browser,
  so it works only from a site that allows it (CORS); otherwise the form
  says to save the image and pick it. Deliberately no server-side fetch: a
  Worker fetching any URL a member types is an open proxy.
- **Textures come in PACKS the team keeps** (the owner's call, 2026-11).
  A pack is rows of `starlit_textures` sharing a `pack` name, one per `kind`
  (`STARLIT_KINDS`: Base, Good, Evil, Traveller (blue | red), Traveller Good
  (blue | brown), Traveller Evil (brown | red), Fabled, Loric, and Outline,
  which paints the white layer whichever of the pack's sheets is picked), an
  optional `name` label (Official's base is "Monochrome") and a 160px
  `thumb`. The six the page shipped with (the team's Photoshop sets Default,
  Vibrant, Treasure Hunt, Starlit, Glitchy, and Official, Icon Forge's sheets)
  are committed files, `assets/starlit/tex/{set}-{kind}.webp` + `-s`, written
  in as rows ONCE by whichever request's `ALTER … ADD COLUMN pack` succeeds
  (`STARLIT_SEED_PACKS`; a second isolate's ALTER fails and seeds nothing),
  served through the `starlit/` R2 fallback. So every pack is edited the
  same way: Settings lists each pack with a tile per sheet (tap to add or
  replace, Remove), Add several, Rename (409 on a name in use) and Delete
  pack (which leaves the repo's files alone). "New pack" takes a name and
  several files at once; `guessKind()` files each by its name (good, evil,
  traveller good, outline…), else the first sheet the pack lacks. Sheets are
  re-encoded to WebP (1182px max) in the browser. `POST /api/starlit`
  `texture {pack, kind, image, thumb}` upserts by pack + kind; `pack {from,
  to}` / `{from, remove}`. GET lists packs in order of their first row. Icon
  Forge lists every pack's sheets as `starlit-{id}` "Pack: Sheet", leaving
  out outlines and the Official pack (it has those already). "Your own" is
  a local file that is never uploaded. The picker is a drop-down (a
  `<details>`) showing the texture in use, open to
  every texture grouped by set. There are two, one per layer (`PICKERS`):
  the blacks' (Plain black, then every pack's sheets) and the whites' (Match
  blacks, which takes the blacks' pack's Outline and is the default, Plain
  white, each pack's Outline, Your own). Match blacks with Plain black is
  plain white. Under each picker is the CUT
  (`view.bcut` / `view.wcut`, `{x, y, z}`): Icon Forge's placement pad,
  arrows round a dice for a random cut, a zoom slider (1-4) and Reset,
  read by `cover()`. Zoom 1 is the sheet just covering the frame, so an
  arrow there zooms in to `CUT_MIN_PAN_ZOOM` first; pan is -1..1 of what
  the zoom leaves spare. Hidden while its layer has no texture (texture
  off, or Plain). The window's sizes are 400 (what
  tokens are printed at and the official app uses), 591 (the wiki's) and
  1182. A window closes only on a press that starts AND ends on its
  backdrop, so dragging out past its edge does not close it. "Open in Icon Forge" hands over the picked
  sheet's file, which the forge adds to its list.
  **An icon opens as it was uploaded** (the owner's call): black lines, white
  outline, shadow, no texture (`AS_UPLOADED`), and its grid picture is drawn
  the same way. Picking a texture tile turns the texture on. The upload form
  has no texture choice; `tex` is stored empty, and an older icon that still
  has one gets a new untextured grid picture on its next save.
- **Finding icons**: the search box needs every word typed (name, keyword
  or artist) and leaves out icons matching a word typed `-like-this`. The
  keyword chips (the 30 most used, plus any in use) cycle on a tap:
  required (maroon), left out (red, struck through), off, with Clear while
  any is set (`filter.tags`, `{keyword: 1 | -1}`). Hovering a grid tile
  shows its keywords over the picture ("No keywords" in red when it has
  none), so the team can spot untagged icons; pointer devices only
  (`@media (hover: hover)`). The upload form lists
  every keyword already in the gallery under its Keywords box; a tap adds
  or removes one, so the team reuses keywords rather than inventing near
  copies. Artists work the same way: a second chip row (`filter.artists`,
  shown when there are two or more, one chip per comma-separated name,
  `artistsOf()`), and the form's Artist box has its own chips.
  **Renaming** a keyword or an artist across every icon is Settings →
  "Rename a keyword or an artist" (`rename {what: 'tag' | 'artist', from,
  to}`; an empty `to` takes a keyword off; artists match one name at a time).
- **Downloads** (`#sg-dl`, shown once there is a file, or to the team):
  files that are not icons, PSDs included. `POST /api/starlit-file?title=
  &note=&name=` with the FILE AS THE BODY (base64 JSON would not carry tens
  of MB), streamed into R2 (`starlit/files/{token}-{name}`) after reading
  the first bytes: `starlitFileType()` takes PNG, JPEG, WebP, GIF, PSD/PSB,
  ZIP and PDF by their magic bytes, never their name, and stores them with
  `Content-Disposition: attachment`. 95 MB cap (Cloudflare's request limit
  is 100). Table `starlit_files`; `file {id, title, note}` and
  `delete-file {id}`. Files with the same title are one row, so a PSD sits
  beside its PNG; on a computer the rows sit two to a line. The browser
  sends with XMLHttpRequest for a progress count.
- **Order**: the team moves packs and download rows up and down (the arrows
  on each). Stored as names in `settings` `starlit_order` = `{packs: [],
  files: []}` (`order {what, list}`); GET sorts by it (`byStarlitOrder()`),
  and a name not on the list sorts after the listed ones in the order it was
  added, so a new pack or download lands at the end. Renaming a pack or
  retitling a download carries its place in the list.
- **The page itself** is the team's: `settings` `starlit_page` = `{synopsis,
  intro, overview, credits, theme}` (`page {page}`; `page: null` puts the original
  back). There is no About box any more (the team's call, 2026-11): the
  synopsis sits above the title logo (`#sg-synopsis`), `intro` is the line
  under it, and the overview follows in smaller type (`#sg-overview`). All
  three are wiki text marks, drawn by render-wiki.js (`inlineFormat` for the
  line, `renderBody` for the other two), so nothing typed becomes HTML; the
  editor opens on `DEFAULT_SYNOPSIS` / `DEFAULT_INTRO` / `DEFAULT_OVERVIEW`,
  the original text in marks. Saving one unchanged stores nothing (the page's
  own text shows); an emptied one is stored as `''` and shows nothing.
  A fourth piece, `credits`, is the **Credits** section near the bottom
  (`#sg-credits`, above Settings; the team's ask, 2026-11), also
  `renderBody`. It has no default: readers see no section until the team
  writes one, and the team sees a note saying where to write it. The theme is the full theme kit
  (theme-editor.js, `data-kind="page"`), cleaned by `sanitizeTheme(t,
  'starlit/page')` and applied in the browser like a creator page's
  (`applyTheme()`, custom CSS framing the hero and the gallery). Its
  background and stickers are fixed slots `starlit/page-bg.*` and
  `starlit/page-st{n}.*` (`page-image {kind, n, data}`). Readers load
  render-wiki/render-page/custom-css only when something is stored.
- **Storage**: lazy tables `starlit_icons`, `starlit_textures` and `starlit_files`; files in R2
  under `starlit/`, keys minted by `/api/starlit`. `starlit/` is not in
  `R2_PREFIXES`, so `/api/upload` cannot reach it. A replaced layer gets a new
  key and the old file is deleted. Layers are PNG/WebP (re-encoded to PNG in
  the browser, 1200px at most), textures PNG/JPEG/WebP, bytes sniffed.
  The one exception is what came from the team's own Photoshop template: the
  first icon, Goat Skull, whose files are committed under `assets/starlit/`
  and whose row was written to D1 by hand, so the
  preview could show it before anyone had uploaded anything. A file missing
  from R2 falls back to the committed copy, as for `art/`.
- **Who can upload**: admins and the accounts in `settings` `starlit_uploaders`
  (`[{id, username}]` via `sanitizeEditors()`), set by an admin in the
  gallery's team panel: the list with a Remove per artist, and a box that
  only ADDS. It was one comma-separated box that replaced the whole list,
  and saving it with one new name twice took the other artist off. Any of them can change or delete anything there. No
  public submissions and no mass upload, on purpose: vetting for copyright and
  AI is the team's job, and two-layer uploads do not batch well.
- `starlit-*` / `fridge-*` log actions are not in `FEED_CHANGING_ACTIONS` (nothing else
  reads the gallery, so it must not roll the feed caches). `/api/starlit` and
  `/api/starlit-file` are in the wiki-lock list.
- **Hand-offs**: "Open in Icon Forge" leaves the flattened icon in
  localStorage for `iconforge?from=starlit`; the editors' "Browse the
  Galleries" (`assets/starlit-picker.js`) opens `/galleries?pick=1` in an iframe
  and "Use this icon" posts the PNG back. "Save to one of your characters"
  in the icon window puts the icon, as shown, on a character the reader owns
  (drafts too) through `assets/char-icon-save.js`, Icon Forge's save, and
  fills "Icon by" unless the page credits somebody else; it asks before
  replacing an icon. `?icon={id}` opens one icon. Not
  built: a Token Tool hand-off (an icon reaches it through its character).

## Fancy Scripts (`/fancyscripts`)

Official script-tool JSON in, a set of official-style print pages out: the
classic parchment script sheet (always one page: a long script shrinks to
fit, or the page is made longer) with the damask sidebar, engraved dividers and the gold-leaf
swash title; **First Night / Other Nights** sheets in the official night-order
style (the name beside a team-coloured bar, the title down a ribbon on the
right, the logo bottom right); an optional **jinx & Bootlegger rules page**; and
the damask **back cover**.
Every element on every page can be moved, sized, turned, faded, hidden or
replaced with an upload, and free text/image stickers go anywhere.
Downloadable as a share JPEG, a print PNG, all pages as PNGs, or one PDF.
Client-side, except two routes: a design can be saved with a script or
collection (see "Saved with the script" below), and a logged-in member's
designs are kept on the account (see "Designs on the account"); logged out
the autosave is localStorage and a design file is a download. Both carry only the uploads
the design still uses (`designObject()`); a replaced one stays in memory
for Undo.

Text without spaces (Chinese, a long link) is counted the way a browser
wraps it: `breakPieces()` in util.js lets a word break between CJK
characters, a piece wider than the line counts `ceil(w / line)` lines, and
the ability and reminder nodes carry `overflow-wrap: anywhere` so the
measure and the page agree. Ordinary words are measured exactly as before.
The app view sets its own lines, so `breakRuns()` and `fitNameLines()` in
script.js cut a word wider than the line themselves.
A name too long for its column on the printed sheet is set smaller
(`nameFit` in sheet.js); so is one on a stacked night or jinx row.
`parseScript()` draws a character listed twice once (same id, team, name
and ability), gives a DIFFERENT character under an id already used its own
id (`phantom-2`: rows, night steps and per-character edits are keyed on
it), warns about a team it does not know, reads `_meta` in any case, and
makes a non-text name or ability text. `normalizeOptions()` puts the
defaults back for a section a design file set to null. `proxiedArt()` asks the image proxy for a
logo or background at 1600px (an icon gets 256). The script sheet
comes in two styles, the printed sheet above and the **app view** (see
below); the night sheets in three: the ribbon style (the default), the
classic printed sheet and the app view.

### How the modules fit

- **`script.js` is the engine and the option model**, and it is pure: no
  DOM, `node --input-type=module --check`-able, unit-tested with plain
  node: **`node migration/fancyscripts-test.mjs`** checks the night order
  of the owner's reference sheets line for line (the "Blending In" roster
  in the test file itself), the `_meta` sequences, reminder marks, the option
  model's legacy folding, page lists, per-character overrides and the
  ribbon-style night sheet's defaults — run it after touching script.js.
  `DEFAULT_OPTIONS` (+ `DEFAULT_NIGHT`, `DEFAULT_JINX`, `DEFAULT_BG`,
  `DEFAULT_EXPORT`, `DEFAULT_BACK`) is the whole state of a design;
  `normalizeOptions()` deep-merges anything loaded (an autosave, a design
  file, an older version's options — the first version's `titleDX`/
  `skullScale`/`flourishSpread` sliders fold into element offsets) over the
  defaults so every key exists. Renderers read `options`, controls write it,
  undo snapshots it, autosave and the design file serialise it. **Add a new
  setting by adding a default** — nothing else has to know.
- **`sheet.js`** draws the script sheet in two passes: `layoutSheet()`
  measures every row (word-wrap in the real fonts), solves the density and
  PACKS the sections onto pages; `renderSheetPage()` draws one page.
  **`night.js`** is the night-order renderer, written as a general
  LIST-PAGE renderer (columns → blocks → rows of icon(s) + name + text), so
  the jinx page is the same code with a different spec (`buildNightSpec` /
  `buildJinxSpec`, `layoutList`, `renderListPage`). **`back.js`** is the
  back cover. All three are inline-styled and export-captured.
- **`elements.js`** is what they share: `pageFrame()` + `renderBackground()`
  (the baked parchment, the site's light parchment, a plain colour or an
  upload, with a CSS-filter adjustment and a vignette), the sticker
  renderers (`renderTextElement` / `renderImageElement` — the back cover's
  title words ARE text stickers), `applyEl()` and the **asset resolver**.
- **`drag.js`** is the one pointer layer. Anything a renderer marks
  `data-fs-drag="<kind>:<id>"` can be picked up; a grip marked
  `data-fs-handle="<the same id>"` resizes it. app.js draws four corner
  grips round whatever is selected (`placeGrips()`, an overlay in the
  preview, since an `<img>` holds no children; rows and the ribbon get
  none), and a resize scales the element's one size field
  (`sizeModel()`: an element's scale, a sticker's width or type size, a
  back-cover word's size, a character's icon scale) by the pointer's
  distance from the element's centre over where it started. It reports deltas in sheet units (dx in % of
  width, dy in % of height — which is the same thing as em) and knows
  nothing about the model; app.js's `elementModel()` maps an id to its
  getters/setters and snap targets. **Dragging never rebuilds**: the moving
  node gets a CSS `translate`, the model is patched live (so the panel's
  sliders follow), and the full re-render happens on release. A click with
  no movement selects and commits nothing. Arrow keys nudge the selection,
  Delete removes a sticker, Escape deselects. Three drag kinds are not
  moves: a character's ICON (`char:`) nudges that character's icon
  (`chars[id].iconDX/iconDY`); a script-sheet ROW (`crow:`) dropped
  elsewhere in its team reorders the team (`reorderFront()` renumbers
  `chars[*].order` from the layout the page was drawn with, and switches
  the sort to "As in the script", the only order a hand arrangement shows
  under); a night-sheet ROW (`nrow:`) dropped elsewhere rewrites
  `night.order[list]` as an id sequence, which `nightLists()` follows above
  the file's own. Rows keep `touch-action: pan-y` so a finger on the sheet
  still scrolls a phone; they reorder by mouse, or from the Characters
  card. The character grid and the night list are therefore NOT grabbed
  through their rows any more — they move from the Elements card.
- **`pixel.js` / `pixel-worker.js` / `jobs.js`**: the two per-pixel passes
  (the ribbon tint, the back-cover colorize — millions of HSL conversions
  each) run in a **module Web Worker**. The maths lives in pixel.js, which
  both the worker and the main-thread fallback import, so they cannot
  disagree by a rounding. jobs.js starts the worker on the first job and,
  if the browser cannot run module workers or the worker dies, runs every
  job inline off the current frame instead; callers never know which
  happened. The main thread still does the canvas work (tiling the pattern,
  stretching the vignette, `getImageData`) and hands the buffers over as
  transferables. The old inline passes froze the page for a third of a
  second on every colour change — that is the whole reason for the worker.
- **`util.js`** holds the DOM builders, colour maths and the MEMOISED
  word-wrap measurer: `wrappedLineCount()` and `wrappedRunLineCount()` (the
  night sheet's reminders mix Trade Gothic with bold-condensed info tokens,
  so a row is measured as runs in two fonts) cache per font+width+text and
  are dropped when the fonts arrive (`fontsChanged()`). A slider drag
  re-measures the same 25 abilities sixty times a second otherwise. The
  icon-ink measurements ask for ONE re-render per burst (`normalizeIcons`
  debounces the callback): one per image, a frame apart, rebuilt a fresh
  script's page twenty times and the re-created `<img>` nodes painted
  blank while they decoded again — which is also why the renderers' icon
  images decode synchronously.
- **`app.js`** is the controller: page tabs, the schema-driven control
  cards, the Elements / Characters / Back panels (rebuilt around the
  selection), the drag wiring, uploads, fonts, undo/redo, autosave, design
  files, zoom, export. `window.FancyScripts` is a small console/harness
  handle (`options()`, `patch()`, `load()`, `page()`, `select()`,
  `render()`, `layouts()`, `workerActive()`).

### The element model

`options.el[key]` is a partial `EL_DEFAULT` (`dx` % width, `dy` em, `scale`,
`rot`, `opacity`, `hidden`, `src`) for every movable piece in `ELEMENTS`
(title, author, skull, both flourishes, ribbon, team labels, character grid
and its two columns, dividers, footnote; the night/jinx pages'
title, logo and list). `elGet()` gives the effective
transform; renderers add the offsets to the CALIBRATED position, so a
design with an empty `el` is the reference sheet exactly, and "Reset this
element" is `delete options.el[key]`. `src` is an upload that replaces the
built-in art (skull, flourishes, ribbon, dividers, the step icons) — or,
for the title, an image drawn instead of the text. Stickers
(`options.custom[]`, `newTextElement()` / `newImageElement()`) carry their
own x/y in % and a `page` scope (`'all'`, a page kind, or an exact
`pageKey`), and a `layer` (`STICKER_LAYERS`: `'back'` on the paper under
everything, `'mid'` over the ribbon and art but under the words, `'front'`
over it all; `stickerLayer()` reads it and folds the old `behind` switch).
Each renderer appends each layer at its own point (`renderStickers(...,
layer)`); back and mid paint in DOM order at z-index 0, front is lifted.
Bring forward / Send back step within the sticker's own layer.
Per-character overrides live in `options.chars[id]` (hide,
rename, ability, team, colour, icon, icon scale/nudge, night positions and
reminders, hand-arranged `order`) and `deriveScript()` applies them to a
parse without touching it — clearing an override is a re-derive, never a
re-parse. `hideTeams` is applied there too, so a hidden team leaves every
page.

**Uploads never live in the options.** `addAsset()` stores the data URL in
the app's asset store and the options reference it as `'asset:<id>'`;
`elements.js`'s `resolveSrc()` turns the reference back. So an undo snapshot
is a few KB of JSON rather than a megabyte of PNG, and the design file and
the autosave carry the store alongside (the autosave falls back to a slim
copy without the files when localStorage's quota refuses it). Images are
shrunk to 2000 px on the long side before storing. **Uploaded fonts are
registered as `@font-face` rules with data: URLs in a `<style>`** — not as
`FontFace` objects — because html-to-image embeds fonts by reading the
document's stylesheets and a FontFace added by script is invisible to it;
they are offered as `upload:<family>` in every font menu.

### The night order sheets

Data: `roles.json` carries the official reminder TEXT
(`firstNightReminder` / `otherNightReminder`, with `*INFO TOKEN*` marks and
`:reminder:` placements) and `assets/night-order.json` the wake POSITIONS
plus the non-character steps' positions (`meta`: dusk, minioninfo,
demoninfo, dawn — their wording is `NIGHT_STEPS` in script.js, as the
printed official night sheets word it). `setOfficialRoster(roles, jinxes, nightOrder)` merges them per
id; a custom character's own `firstNight`/`otherNight` numbers and
reminders win over the official ones (the wiki's night-order picker writes
numbers on the official scale, e.g. 33.5691 for "after the Poisoner").
`nightLists()` puts a character on a list when its number is above zero,
follows a sequence arranged by hand on the sheet (`night.order[list]`,
written by dragging a row) or else the file's `_meta.firstNight`/
`otherNight` sequence when there is one (that is what the wiki writes for
an arranged script) and the option is on, and otherwise sorts by number with each step slotted in front of the
first character that acts after it — the same rule render-page.js uses to
write those sequences. `reminderParts()` tokenises a reminder into text,
`*token*` runs (bold caps, bold condensed caps or plain words, `tokenStyle`)
and dots (`dotStyle`: a dot, a little token carrying the character's icon,
or nothing).

The pages are ticked on in the Pages card (`night.first` / `night.other`;
`night.combined` puts both nights on one page in two columns, and is ON by
default (the owner's call), so ticking either night gives that page. Two
columns never run onto a second page, so when they would have to shrink
below `NIGHT_SPLIT_BELOW` (0.6, app.js) each night gets its own page
instead (`counts.split`, read by `pageList()`);
`night.twoColumns` splits one night over two columns by weight). Each
carries its own colours, fonts and background; `''` for a night colour
means "follow the sheet". The list auto-fits down to `night.minFit` and then
continues onto a second page (two-column specs shrink instead); a list that
needs two pages is dealt out EVENLY between them rather than filling the
first and leaving a straggler. The step icons are the official painted discs
(the moon, the sun, the M, the D) bundled as `art/night-{dusk,dawn,minion,
demon}.webp` and named in `STEP_ICONS`; `night.stepIcons` replaces them
with uploads. **There is no footer and no Community Created Content badge**
on the night or jinx pages any more: the owner asked for both off, and
`normalizeOptions()` drops their old keys (`showFooter`, `footer1/2`,
`showBadge`, `el.nightFooter` …) from a design saved before.

**Two styles, `night.style`** (the jinx page has `jinxPage.style` too):

- **`'ribbon'`, the default**, measured off the owner's second set of
  reference sheets ("Valley of Shadows", 1414×2000) into `NIGHT_RIBBON`.
  Each row is the icon, the name set RIGHT-aligned against a thin bar in
  the team's colour (khaki for Dusk/Info/Dawn, `META_INK` in night.js), and
  the reminder beside the bar with its second line indented (`night.hang`).
  Icon, name, bar and reminder are all centred on the reminder: the name's
  and the reminder's CAPITALS are centred on the bar (`NAME_TOP` /
  `TEXT_DROP`, measured off Goudy and Trade Gothic), which is how the
  reference lines them up. The **name column is sized to the longest name
  on BOTH night sheets** (`spec.names`, between `nameMin` and `nameMax`),
  so a page of short names gives the room to the reminders and the first
  and other nights put the bar in the same place; a longer name is set
  smaller, never run into the icon. The run from the icon to the reminder
  scales with the density. The title runs down a **damask ribbon on the
  right edge** (`night.ribbon`, tinted `night.ribbonColor` or else the
  script sheet's `sidebarColor`, drawn flat when the script sheet's ribbon
  is flat, from the same upload when it has one; `appendRibbon()` in
  sheet.js with `side: 'right'`, so it shares the per-colour recolour
  cache), in upright Dumbledor in
  the team-label colour, with a torn paper edge (a fixed seeded clip-path,
  so every render and export is identical) and a "1/2" under it on a
  two-page list. The **logo sits at the foot, bottom right** (the script's
  name in the title face when it has none). Its drawn box comes from the
  image's own size (`logoSize()`, loaded once and re-laid out), and a row
  whose reminder would pass it is measured again narrower and wraps short
  of it; since that moves the rows below, the solve repeats until no new
  row reaches the logo (rows are only ever added, so it settles). A column
  that would be left a sliver beside the logo (the right-hand column of
  two) **stops above it** instead (`floorOf()`). Dots are black circles
  (`night.dotColor`, the owner's choice over the reference's purple; a
  design saved with the old purple is folded to black) and the info tokens
  bold caps in the text face (`tokenStyle: 'bold'`), the reference's look; the wrap measurer
  counts a dot as a fixed-width box and a token's letter spacing.
- **`'classic'`**: the earlier look, `NIGHT`, measured off "Blending In"
  (903×1225): the title at the top left, the logo at the top right, the
  name over the reminder. The jinx page always draws its rows this way (a
  pair's two names do not fit a name column), under whichever chrome its
  style picks.

**Filling the page** follows `FIT`, with night-list numbers of its own on
the ribbon style: the type may grow to `FIT.listGrowMax` (1.6, against the
script sheet's 1.25) and the rows spread to `FIT.listSpreadMax`, and what is
left is split evenly above and below (the list is centred; there is no
title over it to hold a short one up). A first night of six steps at the
script sheet's numbers filled its page only with a hand's breadth between
rows; larger type is the better answer for a sheet read at the table. Every
unit's drawn position is stored on the layout (`u.yEm`), which is what the
drag-to-reorder reads, so a drop lands where the row was let go on a spread
or centred list too.

**Moving every icon at once**: `iconShiftX` (% width) / `iconShiftY` (em)
on the script sheet (Layout card), on `night` and on `jinxPage`, added to
each icon's own position (and, on the script sheet, to a character's own
nudge). On a bar row a name keeps clear of an icon moved right by setting
itself smaller; nothing else moves.

### The script sheet is always one page

The owner asked for it (2026-10): a long script shrinks to fit rather than
running onto a second sheet. `layoutSheet()` and `layoutAppSheet()` solve one
density for every section on the one page (`solveFit`, down to 0.01, so even the whole wiki fits) and
`pack(d)` puts them all there; there is no split team, no repeated label,
no page number. `paginate`, `minFit`, `repeatHeader` and `showPageNumbers`
are gone and `normalizeOptions()` drops them from an old design, as it does
the retired `pageno` element. The night sheets still continue onto a second
page (`night.minFit`): that is a different list. **Sections are measured in
layout em and drawn at `d` of that, so a page holds `availFor / d` of them.**
`columnLayout: 'single'` is one column the width of both (`widthMul`).
A script too long for 3:4 is what **Page shape** is for (below).

### Page shape (`options.pageRatio`)

Every page (the sheets, the night and jinx pages, the back) can be made
longer: the Pages card's **Page shape** offers 3:4 (the default), Letter
(8.5 x 11 in), A4, 2:3, 9:16 and 1:2 (`PAGE_SHAPES`), stored as height /
width. **Letter** (`LETTER_RATIO`, 11 / 8.5) is the one shape shorter than
3:4 and the shortest `setPageRatio()` allows; the owner asked for an 8.5 x 11
export (2026-12). A shape that is a paper size names it as its third entry,
and picking it sets "PDF page size" to that paper, so the PNG, the JPEG and
the PDF are all a full 8.5 x 11 page. It works the other way too: picking a
paper in "PDF page size" (Letter, A4, A3) sets the page shape that fills it.
The owner picked Letter paper, got the 3:4 sheet centred with white at the
sides, and read it as a fault. A 3:4 sheet on a paper is still possible:
pick the paper, then the shape. Three rules make it work:

- **The em stays the same size and the page grows more of them.**
  `setPageRatio()` in script.js moves the LIVE bindings `SHEET_H` and
  `PAGE_EM` (U stays 16.56px), and app.js calls it at the top of
  `computeLayouts()`, so every renderer and the export read the shape the
  design asks for. A longer page holds more rows at the same type size.
- **Whatever sits at the foot is measured from the foot**: `footEm(em)`
  is an em on the 3:4 page moved down by the extra length (`contentBottom`,
  `listBottom`, the footnote, the last ribbon label's run, the night logo's
  `y0`, `garlandOval()`). Anything new anchored to the bottom goes through it.
- **The page art is not stretched where it has a shape.**
  `bandedArt()` in elements.js draws the parchment's top 22% and its bottom
  26% (frame, garland) at their own size, and stretches only the plain band
  between (squeezes it, on Letter). At 3:4 it is one image, exactly as
  before. The ribbon is
  `object-fit: cover` and the night pages' clean parchment and the vignette
  simply stretch. The back cover's canvas is built at the page's own shape
  (`srcH()`, in its cache key).

Drag offsets: drag.js measures down the page in % of its height, and an
element's `dy` is in em, which is the same thing only at 3:4, so
`elementModel()` marks em-based models (`em: true`) and `onMove` converts.
The PDF's "Sheet size" paper follows the shape.

### A sheet fills its page, at both ends of the range (`FIT`)

The three numbers in `script.js`'s **`FIT`** are the only ones in the
engine that are policy rather than measurement, and they exist because the
auto fit on its own went wrong at both ends. They are shared by the sheet
(`layoutSheet`) and the night lists (`layoutList`), so the two cannot
drift apart.

- **`growMax` (1.25)** caps how far the fit may grow the reference pitch.
  It used to be 1.55 on the sheet and 1.0 on the night lists. At 1.55 a
  teensyville was printed half as big again — a poster, not a script sheet
  — and it *still* did not fill the page, because `iconEmFor()` caps an
  icon at the text gutter, so past about 1.2 the icons stop keeping up with
  the names beside them and the rows go text-heavy.
- **`spreadMax` (1.7)** is how far what is left over may be dealt out as
  SPACE. On the sheet the rows and the gaps between sections stretch to it
  (team *headings* are left out: a heading band is type, not space). On a
  night list the rows are moved further APART instead of made taller —
  `rowNode()` reads a row's line count, its zebra band and its rule off its
  own height, so stretching that would grow the band and drift the icon off
  its name.
- **`topShare` (0.42)** splits whatever is still left above and below the
  block, a little above centre. **`listTopMax` (1.6 em)** caps the top half
  of that on a night list only: a sheet is a framed page and a block off
  its centre reads as laid out, but a list is a list under a heading, and a
  hand's breadth of nothing between "First Night" and Dusk reads as a
  fault. A first night of four rows (Dusk, the two info steps, Dawn) is an
  ordinary shape on a script whose roster is fifty.

A page the pack already filled solves stretch 1 and no offset, so **nothing
about a normal script moves** — the fit and the page count are unchanged
from 13 characters up.

One thing follows from the stretch: a character's icon is placed against
the row's **natural** height, not its drawn height (`naturalEm` in
`characterEntry`, `leftNatural`/`rightNatural` off the layout). It belongs
beside the NAME, not in the middle of the padding under it. The section
divider and the ribbon label follow the stretched gaps the same way
(`gapAboveEm` / `gapBelowEm`), and the last label's band down to the
garland is now capped at twice its own height — on a page the content does
not reach the foot of, centring it on that run walked the word away from
the rows it names, and a three-character script printed OUTSIDER halfway
down a blank sheet.

### The night columns style (`columns.js`)

A third style for the script sheet (`options.sheetStyle = 'columns'`, "Night
order down the sides" in the Pages card), built from the owner's own
Photoshop sheets (Axiom of Logic, No Greater Joy, Laissez Un Where?, Golden
Dawn). The owner asked for the layout only, not their colours or Clockwork
Cyborg's jinx box.

- **The night order is on the sheet**: a column down each edge, first night
  on the left and other nights on the right, each a label and a stack of
  icons in wake order (`nightLists()`, so the night settings and a
  hand-arranged order apply). Both stacks share one pitch and one top, so
  the labels always sit level, and the taller stack is centred between the
  top and foot of the page; the pitch shrinks to fit a long night.
  The columns are the classic sheet's ribbon art, drawn twice
  (`sidebarColor` / `sidebarMode` / `sidebarContrast`), with a black inner
  edge. `appendRibbon()` copies its cached canvas when the same colour is
  already on the page, or the second column took the first one's canvas.
- **Header**: one fixed, small band on every script (the owner's call: the
  same sheet every time beats the biggest title), sitting ON the content:
  the author line `headerGap` above the first heading, the title right on top
  of the author, the logo's foot level with the author's. So there is no
  empty band inside the header or under it, and on a short script, whose
  grid starts lower, the header comes down with it. The title in LHF Unlovable
  on one to three lines, whichever is largest in its box (`titleLines()`),
  the logo beside it when the script has one (a logo that fails to load gives
  the title the whole width), the author under it.
- **Teams**: a heading in Optimus Princeps in the team's ink
  (`COLUMN_HEAD_INK`), with the classic sheet's divider art (`divider-taper.png`,
  `ruleH` 0.62 em against the classic 0.5) running from it toward the column,
  its knot against the heading (both sides for the Demon, whose heading is
  centred, the left one mirrored). Characters are a grid: `columnsFor(n)`
  puts a lone character full width (capped at `soloW`, so its text stays
  beside its icon), two or four in pairs, the rest in threes, with a short
  last row centred. Each cell is the icon, the name in capitals and the
  ability centred under it in Arial/Helvetica. Fewer columns, bigger type
  (`COLUMN_SHEET.cell`).
- **Reading order** (`options.colOrder`, `'across'` | `'down'`) and
  **Balance the columns** (`options.colBalance`, one tick per team), both in
  the Layout card, shown only for this style. The character order (Sort: SAO
  and the rest) is the SEQUENCE; reading order is how it flows into a team's
  columns (`columnLists()` in script.js: across fills row by row, down column
  by column with the first columns one longer, so 13 in threes is 5/4/4).
  A balanced team deals each column's spare height between its rows so every
  column ends on the same line; an unbalanced one keeps its rows level
  (across, a short last row is centred; down, each cell stays in its column).
  `balancedTeam()` is the one reading of the setting: a design saved when it
  was a single switch stored `true`, which means every team.
  `measureSection()` hands back `place(y, per)`, which positions every cell
  (`{m, left, topEm, slotEm}`) for any of the four arrangements, so the
  renderer draws them all the same way.
- **Team sizes** (`options.colTeamSize`, one slider per team, 50% to 160%,
  `teamSize()` in script.js clamps it): multiplies that team's icon, name
  and ability sizes. The fit is still one density for the page, so a bigger
  team shrinks the rest to keep it on one page.
- **Name size reaches every name.** A name used to be capped at the column
  beside its icon, so on a short script raising Name size did nothing to the
  names already filling it. A team's icons now give up width (down to
  `iconYield`, 70% of themselves) when the team's longest word of a name
  would not fit beside them.
- **Fit**: one page, at the largest density whose height fits, found by
  halving (`needAt(d)` is measured drawn at `d`). Not `solveFit()`: the
  height here jumps as the density moves (lines re-wrap, the text column
  narrows while icons grow), and its ratio steps stopped well short of the
  room, leaving a band of empty page under the header. Spare room goes under
  the rows and between teams (up to `spreadEm` each) and a small `topShare`
  of what is left above the first heading, so it starts near the same place
  on every script. An icon is at most `iconMaxShare` of its cell's width, or
  a short script squeezed its abilities into a strip a few words wide. Names
  take up to three lines (`fitNameLines`) before they shrink.
- A very large script (90 characters) prints its abilities at about 5.6 px,
  like the other two styles: that is the one-page rule. Page shape (1:2)
  takes it to about 9 px.
- The paper is the classic parchment without its garland, zoomed in as ONE
  picture (`paperZoom`, from the point that lands the frame and the gold edge
  past it, `paperBand`, just under the column). It used
  `renderBackground`'s `squeezeLeft`, which lays a squeezed copy of the
  paper's left strip over the original: where the copy ended the texture
  jumped, a visible seam down the page. The footnote sits bottom
  right, so the export's watermark sits bottom left of the paper.
- Its look is `options.cols` (`DEFAULT_COLS`: Optimus Princeps names,
  headings and labels, centred Helvetica abilities, names in capitals and in
  ink); the shared cards edit it (see "One set of controls" below). Jinx
  icons and marks sit in a row under the ability, jinx rules and mark notes
  in small italic under that, all measured. Ribbon width moves the grid,
  title and footnote in with the column (`geom()`). Rows are not dragged to
  reorder (a grid is not a column); the Characters card orders them.
  Elements: `colTitle`, `colAuthor`, `colLogo`, `colNight`, plus the shared
  `content` and `footnote`.

### One set of controls for the three script sheet styles

The owner asked for the controls to work the same in every style (2026-11).
So the Title, Layout, Colours, Fonts and Background cards are ONE set for
classic, app and columns, and every control shown does something in the
style on screen:

- **A look setting is stored per style.** `STYLE_LOOK` in script.js names
  where a style keeps a shared key when it is not the classic top-level one
  (`app.fontText` for the app's ability font, `cols.nameCase` for the night
  columns'); `lookPath(style, key)` answers it and `withLook(options, style)`
  lays a style's look over the options for a renderer. In app.js
  `bindLook(key)` binds a control to the path of the style being shown
  (`lookStyle()`: the script sheet's style on the script sheet, classic on
  any other page), so switching style keeps each style's own fonts, inks,
  ribbon and paper. A slider's double-click reset can be a function
  (`lookDefault(key)`), for a key whose default differs by style.
- **Only what cannot mean anything in a style is hidden**, by a
  `styleGroup(parent, page, styles)` that shows on its own page in the
  listed styles: the classic sheet's skull, title effects, columns/split,
  label placement, ribbon shading and gold edge; the app's bar and text
  shift (Layout); the night columns' reading order, balance and team sizes
  (Layout). Each style's own structure sits in the same place, the top of
  the Layout card.
- **Shared now, that were one style's before**: Space between characters
  (`rowGap`: `app.rowGap`, the top-level key for the other two, extra rows
  of 1.6 em per step), Section dividers and Divider strength (the app's
  lines, the columns' heading rules), Name and Team label spacing, Name
  style, Setup notes, jinx icons and rules, keyword colours, character
  counts, every ink and font, Pattern strength, and the paper (the
  Background card follows the style; the app's is `app.bg`). Ability
  alignment (left, centred, justified) is classic and columns.
- **The App view card is the app NIGHT sheets' look only.** On the script
  sheet the shared cards edit the same `app.*` keys.
- `tools/parity.js` in the session scratchpad flips every visible control
  in each style and lists the ones that change nothing on the sheet; on a
  script without a logo, Bootlegger rules or a team, those controls are
  the only ones it lists.

### The app view (`appview.js`)

A second style for the script sheet (`options.sheetStyle`, `'classic'` or
`'app'`) and a third for the night sheets (`options.night.style`, `'ribbon'`
by default, `'classic'` or `'app'`), switched separately from the top of the
Pages card. `pageStyle()` answers `'app'` or `'classic'`, and for a night
sheet `'classic'` means the printed family night.js draws, the ribbon style
included: night.js reads `night.style` itself, so the style groups and
cards written for "classic" serve both printed night styles. It copies the official app's own
script view off the owner's screenshots: one column, a red damask ribbon with
the team names turned up it, then icon, name, a coloured bar and the ability;
the night sheets set the names flush right against the bar, mark each
`:reminder:` with a disc in `night.dotColor` (black; the app's is plum) and
put the script's logo after the list (`APP_NIGHT.logoMaxH`, 8 em). A logo
on the app sheet is drawn up to `APP_SHEET.logoMaxH` (8.6 em, against the
text title's 5.39) and the header grows to its real height
(`headerMetrics()`, from `artAspectOf()`). The
jinx page and the back cover have one style.

- **The app sheet's rows**: "Space between characters" (`app.rowGap`, extra
  em under every row, so a full page sets its type smaller to fit; the shared
  Layout slider), and in the Layout card's app group "Move the ability toward
  the icons" (`app.textShift`, % width: the bar and the text slide, the name
  column gives up the room, `appColumns()`) and the bar toggle
  (`app.showBars`). The night sheets have their own pair under "Night sheet rows"
  (`app.nightRowGap`, `app.nightTextShift`: `nightCols(n, shift)` moves the
  bar, the text and the names' right edge together); the bar toggle serves
  every app page. The older "Space between steps" in the Night order card
  (`night.rowGap`) belongs to the printed night styles.
- **`APP_SHEET` / `APP_NIGHT` in script.js are measurements**, like `SHEET`,
  taken off the screenshots and scaled by WIDTH onto the 3:4 sheet, so the
  ability column wraps where the app's does (its width is bounded by where
  ten of the app's abilities wrap). Same rule: one constant at a time.
- **`options.app` (`DEFAULT_APP`) is the style's own look**, shared by both
  app pages: ribbon mode and colour (`#670818`, the app's red), fonts (Trade
  Gothic Bold Condensed names, Trade Gothic text, Goudy team names), bars,
  lines, colours and the paper. On the script sheet the shared cards edit it
  (`STYLE_LOOK.app`); on an app night sheet the App view card does. The name
  colours, sizes, density, sort, footnote and team label text are the classic
  keys, shared. `showCardsFor()` also hides whole cards by `data-fs-style`.
- **It sets its own lines** (`breakRuns()` in script.js, pure and tested).
  The bar beside a block must be exactly as tall as the block, and a night
  line carrying a disc is taller than one without, so the layout pass breaks
  every block and the render pass draws each line as its own nowrap div from
  the same breaks. Runs with no space between them (`(or the RED HERRING).`)
  wrap as one word.
- **Names fit their column** (`fitNameLines()`): wrapped at spaces, shrunk only
  when one word will not fit (the app cuts it off with "…"; the owner asked for
  shrink). Night names shrink a little first (`shrinkFirst`) because the app
  never wraps "Scarlet Woman" there.
- **A short team grows to hold its name** up the ribbon (the lone Imp's band
  is as tall as DEMONS), and the name is always the plural, as in the app.
- **The paper is the aged parchment, drawn 4% high** (`'appfront'` /
  `'applist'` in `renderBackground()`), which crops the dark band along its top
  where the title and Dusk sit; the night sheet's copy also runs past the foot,
  which carries the garland off it. Its burnt right edge stands in for the
  app's torn edge; its garland and oval hold the footnote as on the classic
  sheet. **No skull in the text title**: `skull.png` carries a patch of the
  classic parchment cut to vanish exactly where that sheet puts it, and
  anywhere else it is a pale box. The flourishes frame the name instead.
- **Three art slots are empty until something is uploaded**: `appGarland`
  (flowers along the foot of the sheet) and `nightDecorFirst` /
  `nightDecorOther` (the corner art top right on each night). They are
  ordinary image elements, so the Elements panel adds and replaces them, and
  the App view card has a button for each. The ribbon art is `appSidebar`.
- **The layouts keep the classic shapes** app.js reads: a sheet page's
  sections carry `left`/`leftHeights`/`topPx`, a night page's columns carry
  units with `hEm`, so `reorderFront()` and `reorderNight()` need only know
  the app view is one column. `layout.style === 'app'` is how app.js picks the
  renderer and skips `fitTitle()`/`fitListPage()`.
- **The ribbon recolour is cached per colour now** (`sidebarTint.done`, four
  deep, newest request first), because a navy classic sheet and a red app
  night sheet can be in one design, and one slot had the two pages recolour
  over each other on every render. `appendRibbon()` in sheet.js draws the
  ribbon for every style (`side: 'right'` for the ribbon-style night and
  jinx pages; it wipes an adopted canvas's style first, because one colour
  can be a left strip and a right one in the same design); `ribbonReady()`
  lets an export wait for a page's colour, since the PDF renders pages the
  preview may never have shown, and app.js asks it for a ribbon-style page's
  colour too (`nightRibbonColor()`).
- The app night sheet had an opt-in "Footer lines and badge"; it went with
  the night sheets' footer and badge when the owner asked for both off.
  `appFooter` is a retired key like the others. The app view honours the
  "move every icon" sliders like every other style.
- The controls column is `min-width: 0`: a select with a long option ("The
  script's own background image") otherwise set its width on a phone and
  pushed the whole page sideways once a card holding one was open.

### Every gap between elements was halved (2026-11)

The owner asked for every space between elements halved on all three script
sheets, so these are no longer the reference's numbers: the classic sheet's
`sectionGap` (0.763 → 0.38), the room under a row (`rowTail` 1.05 → 0.75,
`rowIconPad` 0.35 → 0.175), the name-to-ability offset (`abilityTop` 2.5 →
2.31) and the icon-to-text gap (`textOffsetX` 7.8 → 7.167, the text column
widened by the same so it still ends where it did); the app view's
`sectionGap`, `rowPad`, `authorGap`, the space between icons (`rowMin` 3.55 →
3.13) and its icon-to-name and bar-to-text gaps (`nameX`, `nameW`, `textX`);
the night columns' `rowGap`, `sectionGap`, `headBand`'s room under the
heading, `iconGap`, `headerGap`, `authorGap`, `labelGap` and the night icon
pitch. Each constant's comment carries its old value. Auto-fit takes the room
back as larger type, so a full sheet's text grew and its gaps shrank. The
page margins and the night and jinx pages are unchanged.

### A character in a top corner, and the skull on every style

**`topChar`** (a character's id) takes that character off its team and draws
it, icon, name and ability, in a top corner of the script sheet in every
style; **`topCharSide`** is `right` (the default, the owner's call) or `left`. It is an element
(`el.topChar`): moved, sized, and hidden, which puts the character back in its
team. `topCorners()` in script.js is the one answer to what each corner holds,
and `frontCharacters()` leaves the picked character out. The Bootlegger rules
(below) now work in every style too, top right, under the character when it
is on the right as well. The box is `cornerBox()` in sheet.js for all three
styles, sized in em of one font size: the classic sheet shrinks it in the page
(`fitCorners()`, from `fitTitle()`), the app view and night columns by measure
(`cornerScale()`). On the classic sheet a left corner hides the left flourish,
moves the title right (`titleShift()`) and turns off "Move the title left".

**The skull and the flourishes are look settings** (`STYLE_LOOK`): the classic
sheet's `showSkull`, `app.showSkull`, `cols.showSkull` and `cols.showFlourishes`
(off by default on the two newer styles). One skull element (`el.skull`, its
art picker) serves all three; the app view and night columns draw it with
`skullSpec()` / `drawSkull()` in sheet.js, in front of the title, the built-in
one feathered into the paper as on the classic sheet. Night columns size the
decor to the header band, never more than 45% of the title's box.

**Night columns can have a garland** (`el.colGarland`, the pack's garlands or
None, the default): drawn centred between the columns, the rows kept above its
leaves (`contentFloor()`), and the footnote then set in its oval on two lines,
as the classic sheet sets it. With no garland the footnote stays bottom right.

### Bootlegger rules at the top, and the title moved left

Two title-card options on the classic script sheet. **`bootRulesTop`** draws
the script's `_meta.bootlegger` rules in the top right, in the right
flourish's place (the flourish is not drawn while there are rules), with
an icon beside them: `bootRulesIcon` is `bootlegger`, `djinn` or `none`
(`BOOT_ICONS` in script.js). The rules are set in Dumbledor 2, the face
the Token Tool prints character names in (`bootRulesFont`, with a colour of
their own, `bootRulesColor`), beside a gold hairline the height of the text
and with a faded gold rule between one rule and the next; the icon takes the
sheet's own icon shadow. **Rules size** in the Title card is the element's
scale (`el.bootRules.scale`, 50% to 200%); the fit shrinks the icon with the
text, so a size too big for the rules just settles at the largest that fits.
The box runs from the top of the band to the
right column's first row; `fitTitle()` → `fitBootRules()` sets its left edge
just past the title and shrinks its type until every rule fits, so it is
right in an export too. It is an element (`el.bootRules`), so it can be
moved, sized and hidden. With rules there the title's band narrows
(`titleBandW()`). **`titleLeft`** puts the title's left edge just past the
ribbon and the skull (`titleLeftEdge()`), the author follows, and the left
flourish is hidden (it would land on the ribbon). They are separate
options, but rules beside a centred title get a narrow box, so the hint
suggests both. The app view has neither.

### Saved with the script (`/api/fancy-design`)

A design can be saved WITH a published script or collection, so the page's
"Fancy Sheet" button (`/fancyscripts?s=` / `?c=`) opens on its owner's
design for every reader. One JSON file in R2, `fancy/{type}/{PK slug}.json`:
the same object as "Save design file", minus the roster (that always comes
from the page). Nothing in D1, no feed bump, no revision. The prefix is not in
`R2_SERVE_PREFIXES`, so the route is the only door, and it answers a draft's
design only to someone who can edit the draft.

- **Who may save**: `canEditPage()` (owner, approved editors, admins), and
  not a protected page's owner. The GET answers `canSave`; the tool shows
  "Save design to this script" only then (`showWikiSave()`).
- **Which design opens**: the saved one, unless this browser's autosave was
  made from that same saved version (`serverAt` in the autosave, compared
  with `savedAt`), so a reader's own edits survive a reload but the owner's
  next save reaches them.
- Capped at `FANCY_DESIGN_MAX` (8 MB: uploads ride inside). Purging the page
  deletes the file, or a new page on the slug would open with it.
- **A saved design is shown to every reader, and its uploads end up inside
  CSS** (`@font-face … url()`). So the save keeps only `assets` and `fonts`
  values that are plain base64 `data:` URLs (`FANCY_DATA_URL`) under plain
  keys, and the page refuses anything else again when a design is loaded
  (`isDataUrl()` / `registerFont()` in app.js). The POST is answered inside
  the POST gate, after the suspended-account and wiki-lock checks; only the
  GET is dispatched early.

### Designs on the account (`/api/my-designs`)

Logged in, the design being worked on is also kept on the account, one a
script, so it opens on any device; logged out it is the browser's autosave,
as it always was. The owner asked for it to work like My Scripts.

- **One R2 object a design**, `fancy-mine/{userId}/{hash of the key}.json`:
  the same object as "Save design file", script included. The key is the
  page's `scriptKey` (`wiki:{slug}`, `wiki:c:{id}` or `name:{script name}`).
  No table: the list is R2's own, with the key, the name and the stamp
  (`at`) URL-encoded in `customMetadata`. 25 an account (`MY_DESIGNS_MAX`),
  8 MB each. The prefix is served by nothing else and is not in the orphan
  sweep; account deletion deletes it (designs are not in the backup).
  `cleanFancyDesign()` is the one cleaner, shared with `/api/fancy-design`.
- **A save names the stamp it was made on** (`base`). If the account's copy
  has moved on (another device saved), the new save takes the design's place
  and the one that was there is kept as "{name} (copy)" under `key~{6}`.
  Nothing is dropped; the reply's `copy` names it and the page toasts.
- **The browser's side** (`cloud*` in app.js). `botc_fancy_cloud` holds the
  account the browser last synced with (`id:{n}`), the stamp it last had
  for each key, which key has changes waiting (`dirty`) and a copy opened
  from the list (`open`). An edit (never the load itself) marks the design
  dirty and it is sent 15 s after the last change, when the tab is hidden,
  and before another script or design is loaded (`cloudLeave()`). The
  design is read when `cloudPush()` is called; sends go one at a time, each
  on the stamp the one before was given.
- **Which design opens** (`cloudStart()`, after the page is up, so the first
  paint never waits on it): unsent work in this browser goes up; else a
  design the account holds for the open script, saved since this browser
  last had it, replaces what is shown; else, on a plain visit to a browser
  with no autosave, the account's newest design opens. None of that happens
  once the reader has changed anything, and a page owner's newer saved
  design still wins for that page's readers (`serverAt`).
- **Another account on the same browser** starts clean: when the open
  design is one the previous account holds, the autosave is cleared and the
  page reloaded. One that was only ever in the browser stays and joins the
  account signed in.
- The Design section's "My designs" picker opens one and Delete removes it.
  The line under it says where the design is kept.

### Three ticks from the comparison with botc.letshare.fun

- **`colorKeywords`** (Layout card): good, evil and the team words in an
  ability take the sheet's good and evil inks (`keywordParts()` in
  script.js). Colour only, never weight, so the measured wraps stay true.
  Both sheet styles; the app view carries the colour on its runs
  (`breakRuns` keeps a run's `color`).
- **`jinxText`** (Layout card): each jinx's rule printed in small italic under
  the character that carries it, the partner's icon hanging in front
  (`jinxNotes()`: each pair once, under the first in the list; `jinxNote()` /
  `NOTE` in sheet.js). Measured in `rowHeightEm` exactly as drawn, so the
  one-page fit still holds. The jinx page is untouched.
- **Title words** (Back cover card): font, colour, stroke and shadow set on
  every back-cover word at once (`all()` in `buildBackPanel()`, reading the
  first word); one word is still changed on its own from the Elements card.
  "Re-stack the title words" keeps that look.
- **Marks** (Characters card, per character): `options.chars[id].marks =
  [{id, note}]`, another character on the script whose icon is drawn where
  the jinx icons are (beside the name on the printed sheet, after the
  ability in the app view), with an optional note in small italic.
  `deriveScript()` resolves them like the jinx pills: a mark whose character
  is hidden or off the script is not drawn, and a character never marks
  itself. On the printed sheet the note sits in the name's one-line row and
  is cut with an ellipsis rather than pushing past the column.
- **`playerTable`** (Back cover card): the 5 to 15+ setup table
  (`PLAYER_TABLE`) on the back cover, in `back.tableColor`. It is an element
  (`el.backTable`), so it moves and sizes from the Elements card.

### The PDF keeps its text (`exportOpts.pdfMode`)

`'print'`, the default, draws every ticked page into a print-only holder
(`#fs-print`, `@page` sized to the paper) and opens the browser's print
window, whose "Save as PDF" keeps the text as text with the fonts embedded.
`'image'` is the old JPEG-per-page download. Three things make the print one
right: pages are scaled with `zoom`, not a transform (a transform leaves the
full-size box in the layout and the print window shrinks every page to fit
it); canvases are frozen into images (`frozenCanvases()`), because the
preview takes its singleton canvases back after each page; and gradient
lettering (`background-clip: text`, the swash title) is laid over with a
picture of itself (`flattenClippedText()`), because the print path draws a
hairline box round it.

### The page frame

The tool sits in the Script Builder's app frame (`html.sbx-page`, `.sbx`,
`.sbx-side`, `.sbx-bar`, `.sbx-tabs`, `.sbx-scroll`, `.sbx-b` in styles.css):
the settings are the side panel (a sheet under 900px, `#sbx-open`), the
export buttons the bar (PNG, every page and the builder hand-off in its More
menu), the pages the tabs with the zoom at the end of the strip. Everything
page-local in fancyscripts.html is square and flat. Fit is measured against
the preview pane (`#fs-scroll`). **On a phone the settings are a bottom
sheet, not a side drawer**: opening them sets `html.fs-split`, which fixes
`#fs-scroll` to the top 44% of the screen and fits the whole page into it
(`fitPreview()`), so every change is seen as it is made. There is no scrim
there, so the page above stays touchable (tap an element to select it).
The preview covers the bar there, so the page tabs and undo/redo are moved
into `#fs-splitbar`, a strip between the page and the sheet, and back when
the sheet closes (`split()` in app.js).

### The watermark

Every EXPORTED page says "botchomebrew.wiki" (`watermark()` in
elements.js); the preview never does. Each renderer adds it only when
`ctx.forExport`, so it is in the PNGs, the share JPEG, Copy and the PDF
alike. White with a dark halo, in Dumbledor 2 on every page (the owner's
pick, 2026-10; it used to follow each page's name font), in the
bottom right corner (on a script sheet tucked as far right and down as the
burnt edge allows, `watermark(1.2, 0.5, …)`, which keeps it off the
garland; the owner wants it IN the corner, not raised); on a ribbon-style night or jinx page it sits under
the logo (or the script's name) at the foot, right-aligned with it and a
little smaller so it clears the title. The owner picked the corner over
the footnote oval; ask before moving it.

### The Bootlegger tick

The tick sits in the Script card, under the script picker (`buildScriptOpts()`,
`#fs-script-opts`), where it is seen first. Any options swap (undo, a loaded
design, `FancyScripts.patch`) reads the script again (`afterOptionsReplaced()`
calls `reparse()`), since the tick changes the roster.

`options.bootlegger` puts the Bootlegger — the Fabled that says a script
carries homebrew characters or house rules — on the sheet, or takes it off
one that came with it. **It starts unticked on every fresh load**, even for
a file that carries the Bootlegger (the owner's call, 2026-11); a design
being restored keeps its own answer.

`withBootlegger(json, on)` applies it **at parse time**, on the way into
`parseScript()`, so the entry goes through the same door as every other
character and takes its name, ability and icon from the official roster.
The raw file is never touched, so unticking puts the script back exactly
as it was loaded. It is filed under **fabled**, which is where the
official app and the official sheets print it; the wiki's `roles.json` has
it under `loric` (the edition the release feed it came from puts it in)
and going by that would print a LORIC band for one character. A file that
already carries one is filed the same way, so the tick cannot move the
character from one band to another by being unticked and ticked again — an
entry that names its own team is left alone. The Script Builder hand-back
carries it too, or a round trip would come back with the box unticked.

### Art from the decoration pack (`decor/`)

`ART_CHOICES` in script.js lists ready-made art per element: the skull, the
section dividers, the classic sheet's foot garland (`garland`, new with
this), the app view's foot flowers (`appGarland`) and its night corner art.
`makeArtPicker()` in app.js draws each list as a grid of pictures, in the
header card, the App view card and the Elements panel. A pick just writes the
path into `el[key].src`, the same field an upload writes an asset id to, so
the renderers, the design file and the export need nothing new. A skull is
resized as it is picked to 0.85 of the built-in one's height (`ratio`), and
the title hug gives a picked or uploaded skull a gap rather than the
built-in one's tuck (its leaves run to its edge, so the first letter sat on
them); a divider
carries its own shape (`fit`, `h`), and only the built-in one gets the cap.
`DECOR_STICKERS` is the rest of the pack behind "+ Decoration" in the
Elements card, added as image stickers by path rather than stored as assets.
The edition skulls (`decor/skulls/cut-from-logos/*.webp`) are REPAIRED copies
of the cut-out `.png` files beside them (see that folder's README): a skull's
`ratio` in `LOGO_SKULLS` is its webp's height over width, so a re-made file
needs its ratio re-measured or it is picked at the wrong size.

- **Garland "None" gives its room to the rows**: with the garland set to
  None the content runs down to just above the footnote
  (`SHEET.bottomNoGarland` 92.4, `APP_SHEET.bottomNoGarland` 92.6, instead of
  `contentBottom`). The app view's garland list is the classic one (built in,
  the pack, None); its "None" used to keep the parchment's painted garland.
  A pack garland that is shrunk or moved down gives back the room it left:
  `contentFloor()` in script.js puts the floor 0.6 em above the picture's
  own top (`garlandOval().imgTop`), between `contentBottom` and the None
  floor. The painted garland and an upload (whose shape is unknown) keep
  `contentBottom`.
- **The classic sheet's garland is painted into `parchment.jpg`.** Picking
  another (or "None", `NO_ART`) switches the paper to
  `art/parchment-nogarland.jpg`, the same file with the garland painted out:
  the rows below 86% mirrored from above, the top edge's dark band flipped
  down as the grime. `renderBackground(..., {noGarland})` is the switch, and
  the app view uses it too when `appGarland` is set.
- **The footnote is centred in a pack garland's oval by measurement.**
  `GARLAND_OVALS` in script.js holds each file's oval (centre across, top
  down, height over width), measured off the art; the ovals sit about 54%
  across, not the middle, and at different heights. `garlandShift()`
  translates the garland so its oval sits under the footnote, and
  `garlandOval()` + `footInOval()` put the footnote in the middle of what
  shows of the oval, following the garland's own size and nudge. Both
  styles use them (the app view passes its height cap). An upload's oval
  is unknown, so it keeps the fixed spot. A new garland needs a row there.
- The pack's garlands are 800px wide, so they print softer than the painted
  one at the 3x print scale. Custom script and Homebrew are the same files,
  so only one is offered.

### Everything else worth knowing

- **Every number in `script.js`'s `SHEET` is calibration, not layout
  preference.** The geometry was reverse-measured from a reference render of
  the classic generator family (JohnForster/botc-fancy-script-generator) as
  *fractions of the sheet* and then re-trued against that project's own CSS.
  The unit system: 1 em = 1% of sheet height, horizontals in % of sheet
  width, rendered at 1242×1656. Odd-looking values are load-bearing —
  `nameSize 1.318` / `abilitySize 1.031` are wrap-fidelity corrections, the
  and the rest of `SHEET` is the reference's. **The rows do not keep the
  reference's constant pitch any more**: a row is as tall as its icon (plus
  `rowIconPad`, 0.175 em) or its text (plus `rowTail`, 0.75 em under the last
  line), whichever is taller. The constant `rowPitch` left a band of paper under every two-line
  ability and held the auto fit's type small; the owner asked for the sheet
  filled out with larger type (a 25-character script went from density 0.88
  to 0.91 with three-line abilities, from 0.82 with the Bootlegger). Change
  one constant at a time against a known render.
  Two two-column layouts (`columnLayout`): **'even'** (default — both
  columns of a section start together and END together, each column dealing
  the section's leftover height evenly between its rows, like the official
  printed sheets; the first section clears the title/author ink instead of
  giving the title a column slot) and **'shared'** (the classic reference
  layout — one shared row grid, col 2 staggered one row under the title).
  Where a team breaks between the two columns is `columnSplit`: `'count'`
  (the default, the larger half on the left) or `'balance'` (the break
  that evens out the two columns' measured height, `splitTeam()` in
  sheet.js). The printed edition sheets do not agree on one rule: Trouble
  Brewing's Townsfolk are 7/6 by count, Bad Moon Rising's 6/7 by text, so
  it is a choice per design. A line break typed into a character's ability
  (the Characters card's Ability box) is kept on the classic sheet
  (`white-space: pre-line`, and `wrappedLineCount()` counts each line), so
  an ability can be broken where the official sheets break it.
  **The ribbon's width is `sidebarWidth`** (a share of the reference's,
  0.6 to 1.4; the printed edition sheets measure about 0.79), and
  everything that meets the ribbon follows its edge (`RIB` in
  renderSheetPage): the labels, the dividers' knot and cap, and the paper.
  A narrower ribbon draws the parchment's left 14% into the left 14 x
  width % (`squeezeLeft` in `renderBackground()`), so the paper's burnt
  edge comes in with it instead of leaving the dark frame showing.
  `ribbonEdge` (on by default) lays `art/ribbon-edge.png` along that edge
  top to bottom: the parchment's own gold band, cut where it is brightest,
  mirrored out to the full height and darkened with the paper's vignette.
  `sidebarContrast` ("Pattern strength", 1 by default) softens the damask
  by laying a wash of the ribbon's own colour over it (`appendRibbon`, the
  classic sheet and the ribbon-style night sheets). The printed sheets'
  pattern is soft: Trouble Brewing matches at about 0.6, Bad Moon Rising 0.35.
  **The ribbon labels and the dividers are drawn in `ribbonLayer`, outside
  the character grid**: they follow the grid's Vertical offset and Size
  down the page (`cy()`, `cs`) but not across it, because inside the
  scaled grid a Size above 100% walked the labels off the ribbon.
  The sidebar ribbon can be recoloured (`sidebarColor`) — **per pixel in
  real HSL, never with a CSS hue-rotate filter**: hue-rotate is a linear
  approximation that maps the art's near-black navy (the shadowed edges at
  the strip's top, bottom and left) to neutral mud, so a red ribbon showed
  un-tinted bands there. The recolour rotates hue by the offset from the
  art's measured base (`SIDEBAR_BASE` in script.js) and scales sat/lightness
  by ratio, runs once per colour in the pixel worker (cached —
  renderSheetPage shows the newest canvas and re-renders when a fresh one
  lands, like the icon-ink pass), and the default colour bypasses it
  entirely. `sidebarMode` swaps the damask for a flat colour or nothing.
  The colour controls are a HAND-ROLLED picker (SV square + hue slider +
  hex box + recent swatches in app.js), because `<input type="color">` on
  Android Chrome is a grid of ~20 preset swatches with no free choice — the
  one surface the owner reviews from. The density sliders are never
  disabled — under auto-fit they display the solved density ("auto · 96%")
  and dragging one unticks auto-fit; a disabled slider just read as broken.
  Double-clicking a slider's label resets it, and every settings card ends
  in a "Reset this card" that puts back only the option paths that card
  bound (`beginCard()` / `endCard()` in app.js collect them through
  `bindPath`). Team names can be ribbon labels (the official look),
  headings over each section in the team's ink (`labelStyle`, a band the
  layout reserves per section), or both.
- **The sheet fonts are the reference's own** (`assets/fancyscripts/fonts/`):
  LHF Unlovable (title), Goudy Old Style (names — its 700 weight maps to the
  400 file on purpose, because the reference used Chromium's synthetic bold),
  Trade Gothic (abilities), Dumbledor (sidebar labels). All `font-display:
  block`, and the renderer re-measures after `document.fonts.ready`, because
  ability word-wrap is computed with canvas `measureText` and a fallback font
  would wrap differently. Do NOT substitute the visually-similar fonts the
  repo already has (dumbledor2.ttf, trade-gothic otf) — different cuts,
  different advance widths, every wrap moves. Chromium ignores `line-height`
  in vertical-rl/upright text, so sidebar letter pitch is compressed with
  negative `letter-spacing` — that is why the labels carry `-0.15em`.
  A sidebar label shrinks to fit **its own section plus the trailing gap**,
  floored at `labelSizeMin`; the LAST section additionally owns the ribbon
  down to the garland, but only ever as a `Math.max` bonus. That run used to
  BE its band — measured from a fixed 87.5 em bottom against a top that moves
  with the density — so the last label shrank as the sheet filled and the
  span went negative once the rows reached past 87.5 em, i.e. at any density
  above the auto fit, including the default 1.0 the slider starts on. Every
  last label then floored: TRAVELLER, FABLED and a five-letter LORIC alike,
  because the fault is positional, not a long-word problem. A long label in a
  one-row band is still smaller than its neighbours (TRAVELLERS cannot be
  10 letters at 4mm in one row) — that part is the band, not a bug.
- **Every renderer styles itself entirely inline** and must keep doing so:
  the element is what html-to-image captures for export, and page CSS the capture
  library has to chase is a source of export-only bugs. The parchment,
  sidebar, skull, flourishes and dividers in `art/` are the sealed payload
  (immutable-cached in `_headers`) — the skull is a feathered opaque patch
  cut from the same parchment source, so "optimizing" images here breaks the
  blend. The ribbon is TWO files: `sidebar-flat.webp` (q95, 357 KB; it was a
  2.6 MB PNG and is recoloured through pixel.js either way: the damask stretched
  full-bleed over the whole ribbon column — sheet edge to sidebarX+sidebarW,
  full height) and `sidebar-shade.png`, the parchment frame's shading as a
  black overlay whose alpha is 1 minus that column's normalized luminance.
  They were one baked composite at first, which pushed a hard left-to-right
  lightness ramp through the ribbon (measured 9 → 27 luminance): nearly
  invisible in navy, an obvious band in any other colour. So the shading is
  now the `sidebarShade` option, **0 by default** (a solid, even strip); at
  1 it reproduces the old composite exactly, because drawing black at
  opacity IS the multiply that baked it. The overlay element is only created
  when the option is above 0 — it is a 1.6 MB image nobody should fetch to
  see the default. The divider (`divider-taper.png`) is generated to the official
  sheet's shape — a hairline with a small knot where it meets the ribbon,
  near-constant thickness, fading to fully transparent by the right end;
  the handoff's spindle art (thin ends, fat middle) was the wrong shape and
  is gone. `sidebar-full.png` is a **full-bleed composite**: the damask stretched
  to the whole ribbon column (sheet edge to sidebarX+sidebarW, full height)
  with the parchment frame's shading multiplied in (parchment column
  luminance normalized so its inner backdrop = 1.0). The handoff's inset
  strip left the parchment's black frame showing as a bare gap along the
  top/left/bottom — invisible against navy, glaring once the ribbon was
  recoloured. The renderer therefore draws it at left 0 / top 0;
  `sidebarX`/`sidebarW` still place the labels. The pre-composite strip is
  in git history (commit df66f84, as `sidebar.png`) if either file ever
  needs rebaking. Changed art gets a NEW filename (`sidebar.png` →
  `sidebar-full.png` → `sidebar-flat.png` → `sidebar-flat.webp`): `art/*` is immutable-cached, so
  replacing content under an old name strands anyone who already fetched it
  on the stale copy for a year.
- **Official roster data is the wiki's own** (`assets/roles.json`, handed to
  the engine via `setOfficialRoster()`) — but the **icons are the tool's own
  bundled set** (`assets/fancyscripts/icons/{id}.webp`, the real official
  painted art, one per roles.json id; `PageRender.thumbSrc` draws the same
  file for an `off-` row on every card surface, the Script Builder's panel
  included, instead of the app's CDN copy). The wiki's committed
  `assets/icons/{id}.png` set is deliberately NOT used on the sheet: those
  are flat recreations — right at 20px in a jinx pill, visibly wrong on a
  print sheet the reference renders with the real art (the official Imp
  trident isn't even red in that set). Jinxes are NOT in roles.json, so the tool carries
  `assets/fancyscripts/official-jinxes.json` ({id: [{id, reason}]}, from the
  script-tool dataset) — a per-character map, unlike the pair-based
  `assets/official-jinxes.json` /jinxes uses. Jinx icons show beside the
  declaring character when the partner is also on the script; partners are
  matched by id AND by slugified name, because wiki exports write whichever
  the jinx row stored.
- **The preview draws the 192px twin of every wiki icon; an export draws the
  original.** `previewIcon()` in script.js maps `/assets/art/{file}` (site
  relative or absolute, `?v=` kept) to `/assets/thumb/{file}.webp`, which the
  Worker serves as the original where no twin exists; everything else (the
  bundled official icons, uploads, proxied off-site images) passes through.
  `drawIcon()` in util.js applies it unless `setHiresIcons(true)`, which
  `renderPageNode()` sets around a `ctx.forExport` render and clears after,
  and every export goes through `withPageNode()`, which renders that way and
  waits for the originals. Ink normalisation measures the twin and `iconFit`
  is keyed by it whichever copy is drawn, so the two share one fit and an
  export never waits on, or disagrees with, a measurement of the original.
  A twenty-character wiki script costs the preview about 160 KB of icons
  instead of three to eight megabytes. Checked headlessly by
  `fs-round16.js` in the session scratchpad: twelve thumb requests before an
  export, only original-art requests during it.
- **Wiki integration is read-only**: the picker lists `/scripts.json` and
  `/collections.json` (two optgroups, values `script:{slug}` /
  `collection:{id}`), and `?s={slug}` / `?c={id}` (the "Fancy Sheet" action
  on `/s/` and `/collection/` pages, render-page.js) fetch `/api/page-json`
  — the same export the Download JSON button saves, so the sheet can never
  disagree with the page. The Script Builder's "✨ Fancy Sheet" button
  (script.html) hands its roster over through localStorage
  (`botc_fancy_incoming`, the same JSON its Export button saves) and opens
  `/fancyscripts?from=builder`, which reads the key once and clears it. The Script Builder's credits
  Fabled (`botchomebrewwiki`) is skipped like every other importer skips it.
  Off-site images are routed through a resizing CORS proxy (weserv) so the
  canvas capture is never tainted; the wiki's own art is deliberately NOT
  proxied (same-origin can't taint, and the proxy can't see draft art).
- **The Back Cover tab** is the owner's PSD template ("Clockback", A4
  2480×3508) rebuilt as a live editor. The background is BUILT per render,
  not baked: a grayscale pattern tile (`art/back-pattern2.png` — a
  period-aligned 2134×1067 block of the owner's high-res swirl texture,
  illumination-flattened and wrap-blended at the seams; the texture's
  half-drop lattice repeats every 1067px, which is what makes a non-mirrored
  seamless cut possible — its predecessor, a soft resample of the template's
  own damask, is in git history) is tiled at the chosen
  **Pattern size/rotation**, colorized
  per pixel in HSL — the `CAL` constants in back.js were REGRESSED from
  the template crop, then NORMALIZED so `lA + lB·L_avg = 1` for the tile:
  a picked colour paints true to its swatch (the pattern midtone IS the
  picked lightness) instead of ×3ing into white, with the regression gain
  folded into `BACK_BASE`'s lightness so the default look is unchanged.
  **Pattern strength** (`patStrength`, 0–5, default 1) is a gain on that
  modulation, and `L_avg` is the pivot it turns around: each term's
  deviation from the tile's mean is scaled, so 0 is the flat picked colour,
  1 is byte-for-byte the template, and above that the pattern deepens
  without the cover's overall lightness or saturation moving. It exists
  because the template's modulation is a small MULTIPLE of the picked
  lightness (±7%), which on a dark cover works out to a couple of RGB steps
  and reads as no texture at all — scaling the raw terms instead would have
  darkened the whole cover as the pattern strengthened.
  Rebaking the tile changes `L_avg` — re-do that normalization, and
  re-measure the mean. Then
  multiplied by `art/back-vignette2.png` (the template's glow/vignette as a
  luminance ratio, encoded 0..2, glow peak = 1.0) raised to the **Border
  shading** strength. The vignette map is BLURRED CLEAN of the template's
  own damask: the first cut carried it, which painted a blurry second
  pattern layer over the tile — the pattern must come from the tile alone.
  **The back's colour seeds from the sidebar ONCE**: the first time the
  back is actually shown (tabbing over, or a PDF export rendering it
  unseen), `seedBackColor()` in app.js copies `sidebarColor` into
  `back.bgColor`; later sidebar changes never touch the back again.
  **Brightness/Saturation** multiply in the same pass, and the background
  **Gradient** swaps the single target colour for a 256-step two-colour
  ramp along an angle. One cached async canvas job, keyed on all of it;
  the source crops those assets were built from are in git history
  (commit b7c592a, `back-flat.jpg`/`back-shaded.jpg`), and the PSD itself
  is on the owner's Google Drive as "Clockback copy.psd".
  Title text is one DRAGGABLE text sticker per word (`seedBackTexts()`
  builds the stacked official arrangement from the title — connector words
  small and offset, like the template's Axiom/of/Logic), rendered by the
  shared `renderTextElement()`: text, font, size, rotation, letter-spacing,
  fill — solid or a two-colour **gradient fill** (background-clip:text; the
  span gets `padding:.45em; margin:-.45em` because a background only paints
  inside the box and LHF's swashes overhang it — without that the overhang
  showed the stroke layer as bare black) — an outside stroke (a doubled
  centred `-webkit-text-stroke` on a transparent span UNDER the fill span —
  that lower span also casts the drop shadow, so the shadow silhouette
  includes the stroke, matching the PSD's layer styles) and a drop shadow.
  The template's own treatment (gold #bea881, 1.5px black stroke, soft
  downward shadow) is the seed. The words are edited from the Elements card
  like any sticker; `back.bgMode` swaps the built pattern for a plain colour
  or an uploaded image. Every export re-renders the back offscreen with no
  selection, and waits for the background canvas (`backReady`) so a
  recolour in flight can never export stale.
- **Export**: vendored `html-to-image` + `jspdf` (assets/fancyscripts/
  vendor/, lazy-loaded on first export). Grades: Share Image (JPEG at the
  share scale, 1.5× by default, ~1 MB — the print PNG is ~30 MB, which no
  one can post to Discord), Copy (the same as a PNG on the clipboard),
  Print PNG (lossless at the print scale, 3× by default), All pages (one
  PNG per page, in order) and Print PDF (every ticked page — sheets, night
  sheets, jinx page, back — laid on the chosen paper: the sheet's own 3:4
  trim, A4, Letter or A3, centred with the margin colour around it). Each
  page is rendered offscreen for export (`withPageNode`) and waits for its
  images rather than a fixed delay. Downloads go through a Blob + object
  URL, not a data: href — a 30 MB data URL download fails on some phones.
  **On iPhone/iPad the print scale is capped at 2.8×** (`printScale()`):
  Safari refuses a canvas over ~16.7 million pixels and hands back a BLANK
  image rather than an error, and a 3× sheet is 18.5 MP — the export
  settings card says so there. **Copy issues its clipboard write inside
  the click**, with a promise for the bytes (`ClipboardItem` accepts one):
  Safari only honours a write made in the user gesture, and the render
  takes longer than that.
  The PDF pages are embedded as **JPEG, not PNG** — jsPDF stores RGBA PNGs
  this size as raw pixels and the PDF came out 90 MB; as JPEG five pages
  land under 10.
- **Undo/redo, autosave, design files.** Every discrete change (a slider's
  `change`, a toggle, a drag's release, a text field 500 ms after typing
  stops) pushes a JSON snapshot of `options` (80 kept); Ctrl+Z / Ctrl+Y and
  the toolbar buttons walk it. The autosave (`botc_fancy_v2` in
  localStorage) keeps the script, the options, the asset store and the
  uploaded fonts under a key for the script (`wiki:{slug}` or the name);
  on load, a `?s=` deep link restores a saved design for the same slug and
  a plain visit restores the last session outright. "Save design file"
  downloads the same object as `{name}.fancy.json`; "Load design file" (or
  dropping one on the script uploader — it is recognised by `app:
  'fancyscripts'`) restores it, script included.
- **Presets** (`PRESETS` in script.js) are patches deep-merged over the
  current options: they change colours, backgrounds and title style and
  leave layout, uploads and character edits alone. "Ink Saver" is the
  plain-paper look. "Shuffle" rolls one hue for the ribbon, title and back.
- **Things a soak test of 30 random wiki scripts found (2026-10)**, each
  easy to reintroduce:
  - **Every html-to-image capture passes `includeQueryParams: true`.** The
    library caches embedded images by URL with the query stripped, and every
    off-site image is `images.weserv.nl/?url=…`, so without it the first
    off-site picture fetched was reused for all of them (a script's logo
    printed as a character's icon).
  - **Every face a style measures with must be warmed at boot** (the list
    in app.js whose loads end in `fontsChanged()`). OptimusPrinceps, the
    night columns style's names and headings, was missing: it arrived after
    `fonts.ready`, the widths stayed measured in the narrower fallback, and a
    name sized to fit its column ran past it.
  - **Fitting goes through `solveFit()` (util.js)**, all four layouts.
    Rows re-wrap as the type shrinks, so "density = room ÷ need" can stop
    on the wrong side of a step; it ends by stepping down until it fits.
  - **The header is laid out on the title image's real shape**
    (`artAspect`, learnt on the logo's first load, which re-renders once):
    the author line sits under the logo's actual bottom, and an image title
    gets a gap from the skull rather than the tuck a text title gets. A
    text title with a descender (g j p q y) gets an extra 0.9 em
    (`titleDropEm`). In the `'shared'` column layout a logo is capped to end
    above the first row (`artMaxHEm`) and `fitTitle()` nudges the author
    line clear of the left column.
  - The stock skull is drawn with an edge-fading mask: its PNG carries a
    rectangle of baked parchment.
  - `reminderParts()` matches `:reminder:` in any case (homebrew writes
    `:Reminder:`); render-page.js's `nightItems()` strips it from the
    wiki's own night lists the same way.
  - A jinx page with nothing on it (`spec.empty`) is no page at all: no tab, no export, no "No jinxes" note on a page. The tick in the Pages card says so instead (`#fs-jinx-empty`), or it looked broken. Bootlegger rules on it carry the official Bootlegger icon. Its title (`jinxPage.title`) is blank by default and names the page after what is on it: Jinxes, Bootlegger Rules, Jinxes & Rules, Notes, or the sections joined ("Fabled, Jinxes & Rules"). An old design's stored "Jinxes" is folded to blank.
  - **The jinx page is sections**, each under a centred heading between two fading hairlines (no heading when there is only one, the page title says it): the Travellers, Fabled and Loric when `jinxPage.extraTeams` moves them there (`movedTeams()` / `frontCharacters()` in script.js take them off the script sheet, only while the jinx page is on, or they would be on no page), then Jinxes, Bootlegger Rules, Notes. Its rows are kept together (`FIT.jinxGrowMax` 1.75, `FIT.jinxSpreadMax` 1.15) and centred, rather than spread down the page. **A sparse ribbon-style jinx page moves the logo to the top**, large: when the rows are as big as they go and more than 22 em is left, `layoutList()` lays out again with `spec.topLogo` (its height), never past twice the picture's own pixels.
  - **A logo is trimmed to its ink** (`trimmedArt()` in util.js): many sit in a wide transparent margin, which drew them small and left the skull and flourishes standing off the picture. The first render draws the URL as given; once the image has loaded a cropped copy (a data URL, at most 1600 px) replaces it and one re-render is asked for (`onArtTrimmed`, set to `requestRender`). An unreadable (tainted) image or one with no margin is drawn as it is. Every logo goes through it: the classic and app sheets, the night and jinx pages.
  - **The back cover keeps its words on the page** (`keepOnPage()` in back.js): each word's ink is measured with the canvas (`textInk()`, swashes included, which no DOM box sees), shrunk if wider than the page and moved in from an edge. Only the drawing changes, never the stored word. LHF Unlovable's tail on "Carnival" ran off the right edge.
  - Ribbon labels glow in the label colour's opposite (`isDark`), and get
    a halo of it when the ribbon is off: Ink Saver's dark labels were
    smeared into blots by the shadows made for the stock white ones.
  - `seedBackTexts()` counts each capital after a word's first letter as
    wider: an all-caps title ran off both edges of the back cover.
  - The harness is a scratch script, not in the repo: Playwright routing
    `/api`, the feeds and uploaded art to the live site and everything else
    to the checkout, then `FancyScripts.patch()` with random settings and a
    click on "All pages".

## Creator marks (a creator's own symbol)

A mark is a symbol that belongs to ONE creator, drawn beside their name: the
`/c/` credit line, a script/collection's author line and Character Credits
box, comments, the creator page hero, search results, `/creators` — and, when
a script asks for it, after its characters' names. `assets/creators.js` holds
the rules and `markHTML()`, the one way a mark is drawn (a CSS tooltip,
`data-tip`, says whose it is on hover or tap).

- **Account marks** live in `creator_marks` (one row per account, created
  lazily). A mark is a **Unicode glyph and nothing else** — the owner asked
  for it that way (2026-10) because a mark has to work on every platform a
  name goes to: the wiki, exported JSON, the official script tool, Discord.
  An uploaded-picture version was built and taken out again for that reason;
  do not bring images back. Uniqueness is `glyph_key`'s UNIQUE constraint,
  the key being `Creators.markKey()` (NFKC, variation selectors dropped,
  case NOT folded: Spear_'s Δ and Delta's 𝝳 — NFKC δ — are two marks);
  `markProblem()` is the glyph rule, asked by the account page
  and the Worker. `show = 0` keeps the mark the owner's but draws it nowhere.
- **The legacy table** (`CREATOR_SYMBOLS` in creators.js) is the symbols
  handed out by hand, keyed by creator NAME — the owner's list, updated from
  it (2026-10); otherwise never add to it. A legacy glyph stays reserved for
  its name; the account that name resolves to may claim it (and nobody else),
  and an account choosing any mark of its own releases it.
  `LEGACY_ACCOUNTS` names the account behind a one-person name — its wiki
  username, matched by hand against the live accounts, or the Discord handle
  from the owner's list for someone with no account yet. The registry links
  that mark to the account with that username (else that `discord_username`),
  setting `u` on the legacy entry, so it is drawn on their comments and is
  theirs to claim — live, so a handle links the day they sign up. Shared
  marks (The Bazaar, Harry & Co & Bendan) stay the name's.
- **The registry is two parallel queries** (`buildMarkRegistry()`), because the SSR read
  path must not grow: each row stores `names`, the credit names it is drawn
  beside (`markNamesFor()`: what the /creators list gives that account, plus
  its handle and display name unless another person's credit uses them),
  computed on save and refreshed by the nightly cron (`refreshMarkNames()`),
  and at once when a page is saved crediting its owner under a name the mark
  does not list yet (`markNamesAfterSave()`, from `logActivity()`: one PK read
  for an owner with no mark) or an admin links/unlinks a creator name.
  Cached on the content version; every mark change bumps it (scope `all`), so
  the SSR pages that draw marks roll with it. `setMarkRegistry()` installs it
  before an SSR render; a failed read falls back to the legacy table and marks
  the page degraded. Browser pages call `CreatorSymbols.load()`
  (`/api/creator-marks`); comments and the search index carry `markHTML`
  drawn by the Worker.
- **Drawn as text**: `markHTML()` adds U+FE0E after any pictographic code
  point without a variation selector, so a mark like Harry & Co & Bendan's
  Gemini sign (U+264A) draws in the wiki's colours, where a phone would paint
  a coloured emoji. The stored glyph and the export (`nameWithMarks()`) are
  unchanged.
- **Routes**: `GET /api/creator-marks` (public), `GET/POST /api/account/mark`
  (own mark; POST `{glyph, show}` or `{remove:true}`),
  `POST /api/admin/creator-mark` — `{username}` clears an account's mark,
  `{username, glyph, show?}` assigns or changes it; a glyph somebody else
  holds (an account or a name on the legacy list) is a 409 naming them
  unless `move: true`. Dashboard → Users → "Creator marks".
- **Banned marks**: `settings.banned_marks` (`[{g, k, at}]`, matched on
  `markKey`). `POST /api/admin/banned-marks {glyph, on}` bans one (taking it
  off whoever holds it) or lifts the ban; `GET` lists them. The registry
  skips a banned glyph, the legacy list's included, and both mark saves
  refuse it. Same dashboard card, under the list.
- **Creator marks on names**: a script's `creatorMarks: true` (the Script
  Builder's tick and publish-script's "In the Official App" panel, both on
  `botc_script_meta`) puts each homebrew character's creators' marks after its
  name — the roster draws the mark itself (`rosterName()`), the export
  appends the glyph (`nameWithMarks()` in `buildPageExport`, so the official
  script tool prints it). A name with the mark already typed in is not given
  it twice.

## The wiki logo (switchable versions)

The logo is the pirate skull and its lettering. An admin can keep several
versions and switch between them: Dashboard → Site → **Wiki logo**. Asked
for by the owner (2026-11).

- **Six sizes, six fixed addresses** (`LOGO_SLOTS` in worker.js):
  `/assets/logo/mark.webp` (top bar, the Script Builder's credits line),
  `hero.webp` (homepage title), `wordmark.png` (the lettering),
  `favicon.png` (browser tab, and the stand-in every card draws for a
  missing picture), `icon.png` (the credits Fabled in an exported script),
  `og.png` (the link preview of a page with no picture of its own). **Every
  page, renderer and export points at these and nothing else**, so switching
  the logo edits no page. A new place that draws the logo uses one of them.
- **`serveLogo()` answers them with the version in use.** Classic is the
  committed files in `assets/logo/`; an added version's files are in R2 under
  `logo/{id}/{slot}.{ext}`. A size a version lacks draws Classic.
  `/assets/logo/{id}/{file}` (`classic` included) is one version whatever is
  in use, for the dashboard's previews. The six names the files had before
  (`LOGO_OLD_NAMES`: `logo_skull.png`, `favicon.png` …) are answered the same
  way, because old exports and link previews still ask for them; both sets
  are in `run_worker_first`.
- **State is one `settings` row**, `site_logo` = `{active, versions: [{id,
  name, at, by, slots: {slot: ext}}]}`, cleaned on every read
  (`cleanLogoState()`). `active` is `''` for Classic. It is read in the same
  query as the announcement (`bootSettings()`), memoised for five seconds.
- **`POST /api/admin/logo`**: `{action: 'use', id}`, `{action: 'add', name,
  files: {slot: data URL}}`, `{action: 'delete', id}` (deleting the one in
  use falls back to Classic). `GET` lists. Keys are minted by the Worker;
  `logo/` is not in `R2_PREFIXES`, so `/api/upload` cannot write there. Bytes
  are sniffed, PNG or WebP only (the three that leave the site are PNG), and
  capped at `LOGO_SIDE_MAX` a side. A version's files never change: a changed
  logo is a new version, which is what lets its id be the ETag. Not a content
  write (it works while the wiki is locked) and its `logo` log action is not
  in `FEED_CHANGING_ACTIONS`.
- **One upload makes all six** (`assets/logo-admin.js`, `SIZES`), in the
  admin's browser because the Worker has no image encoder: the picture is
  trimmed to its drawing and fitted into each size's frame, so a new logo
  sits where the old one did. The lettering is a second, optional picture.
- **Caching.** The addresses are sent `max-age=3600` plus
  `stale-while-revalidate`; they used to be immutable for a year, which is
  why they could not simply be overwritten. Nobody waits the hour:
  `/api/boot` carries `logo` (the id in use), site.js keeps the last one it
  saw in localStorage (`botc_logo`), and on a difference re-fetches the four
  sizes a page draws with `cache: 'reload'` and swaps them on the page
  (`SiteLogo.refresh()`), so the next page has the new logo from its first
  paint. The dashboard calls the same function after a switch. A failed
  settings read answers Classic with `no-store` and leaves `logo` out of
  `/api/boot`.
- **`assets/logo.png`** (skull and lettering in one picture) is drawn
  nowhere and is not part of this.

## Featured Character (the homepage slot)

A **creator** is drawn first, then one of that creator's characters
(`featuredPick()` in worker/home-data.js). Drawing a character straight out of the hat
gave the slot to whoever had written the most pages, so the same handful of
prolific creators held it most weeks; every creator now has the same chance of
the day however many characters they have made. **Curata is not a condition**
any more — it stays a 3× thumb on the scale for which of that creator's
characters is drawn (`weightedPick`), never a gate on being drawn at all.
Partial pages are still out (`eligible()`), as is a page with no art or nothing
to read, and an uncredited page — the rotation is a turn for each creator, and
a page with no creator is nobody's turn. A credit naming several people gives
each of them a turn, and the page they share can come up under either name.

Three rules shape the implementation, and the third is the one that is easy to
break: the same creator never gets the slot **two days running**; everyone sees
the same character for the same 24 hours; and **nothing is stored**. The server computes it from the UTC day number and public content,
and `/api/home` caches that small snapshot. No per-viewer history is needed.
With two eligible creators the order alternates; with one, a repeat is unavoidable.

So the order is a per-block **permutation** rather than a fresh draw. Block `b`
is the creator list shuffled with `b` as the seed; day `d` takes position
`d % N` of block `floor(d / N)`. Inside a block every creator appears exactly
once, so a repeat is impossible; the only place two neighbouring days can land
on one name is the seam between blocks, and that single case is fixed by
swapping the incoming block's first two names. Both blocks are computable from
the day number alone, which is what keeps it memoryless. Do not "simplify" it
into re-drawing and comparing against yesterday's pick — yesterday's pick is
exactly what the page cannot know.

## Page classification (Partial / Standard / Curata)

`assets/classify.js` is the **single source of truth**, shared by the browser
and the Worker (which stamps `classification` + `curata` onto every row in
`/characters.json`, `/collections.json`, `/scripts.json`).

- **Two bars, both in `classify.js`.** `PUBLISH_REQUIREMENTS` is what a page
  needs to leave drafts at all — **name, icon, ability**. Tags are
  deliberately NOT in it: no tags makes a page Partial, never unpublished
  (tags were the sole reason 231 of 619 published pages failed the old bar).
  `STANDARD_REQUIREMENTS` is that plus **tags, a flavour line (`lede`), a
  summary (`summaryBullets`), how-to-run text (`howToRun`) and at least one
  example**.
  Both are `[label, test]` tables; the labels carry their own articles ("an
  icon", "tags") because they are read straight into "Add ___ to fix." on the
  Partial banner and "needs ___" in the editor. `missingForPublish()` /
  `missingBits()` return the failing labels, `listPhrase()` joins them.
- **Partial** — characters only: anything short of `STANDARD_REQUIREMENTS`.
  **Listed everywhere** — All Characters, Recently Added on the homepage,
  the team and tag pages, creator pages, /search, the Script Builder —
  and taken out only when the *reader* strikes the **"Partial"** chip
  (tapped twice; off by default, `partial: -1` in the state). It
  used to be the other way round, hidden until a "Show Partial" chip was
  ticked, and the owner asked for it turned around (2026-10). What still
  leaves Partial pages out is the wiki's own picks: Featured Character and
  `/random`, through `Classify.eligible()` / `weightedPick()`. Filling the
  gap upgrades a page instantly — nothing is stored.
  **Placeholder text does not count** toward the Standard bar
  (`realText()` / `PLACEHOLDER_RE`): a line needs two letters and must not be
  "TBD", ".", "lorem ipsum", "coming soon" and the like, which were being used
  to get past it. The publish bar is unaffected.
  `hasMechanics()` no longer gates Partial (night order alone is not a
  finished almanac entry) but is still exported and still used to describe a
  page; don't delete it.
- **No team is exempt any more.** Fabled used to be, because it held this
  wiki's rules constructs (States, Conditions, Calls, Alignments, Properties).
  Those 18 pages are now wiki pages under Imppreposterous Syncretastrophy
  (`POST /api/admin/concepts-to-pages`), and all 31 Fabled characters left
  have icons — so the exemption was only letting real characters skip the bar.
  `isRulesPage()`/`needsIcon()` survive as functions (the Worker calls them,
  and a future "this team is different" belongs there) but no longer exempt
  anything.
- **Standard** — the default. No badge, nothing to earn.
- **Curata** — admin-only, on characters, collections **and** scripts.
  Weighted `CURATA_WEIGHT` (3×) in `/random`, the homepage strips and the
  choice of WHICH of a creator's characters is Featured, and filterable on
  its own (a "Curata only" chip on All Characters, All Collections and
  Scripts). It is no longer a condition of being Featured at all.
  A Curata **collection lends the status to every character in it**
  (`applyCollectionCurata()` in worker.js, applied on read in
  `buildPublicJSON` and on the SSR `/c/` page). Inherited status is never
  written to the character row, so un-starring the collection takes it off
  the characters too; a character's own flag always wins and carries
  `curataFrom` for the tooltip.
  The visible mark is a bare **laurel wreath** that inherits the surrounding
  text colour (`.curata-mark`) — deliberately not a coloured pill. It is
  painted as a CSS **mask over `currentColor`**, not as an `<img>`: an image
  would need a fixed fill and would go wrong on every surface that changes
  text colour (theme kits, draft bars, the dark topbar). The span it lives in
  is empty — the wreath *is* the element's background, painted by its
  `::before`.
  Three details there are load-bearing. The element is an **inline-block**,
  and the mask is on the `::before` rather than on the element. It was once a
  bare `display: inline` whose width was a left **padding**, so that it could
  never be a line break opportunity and would always stay on the line of the
  text it follows — and that is exactly what broke it. An empty inline box
  gives the line breaker nothing to break at, so its padding is never wrapped:
  it **hangs off the end of the line**. On a phone, a `/c/` page's Tags row put
  the wreath outside the parchment panel, on the page background; a collection
  tile's footer ran it into the "Browse →" link; a character card's name
  pushed it up to 20px past the card's edge. An inline-block is measured and
  wrapped like any other atomic inline, so it can no longer leave the box it
  belongs to. What that costs is that the mark can now be carried to the next
  line — so the hairline that precedes it is drawn as a **border on the mark
  itself** (`.curata-mark-sep`, asked for with `classBadgeHTML('curata',
  {sep:true})`) and travels with it. It used to be a `.coll-mark-sep` /
  `.info-mark-sep` span of its own, and two elements are two things a line
  break can fall between: the rule stayed on one line while the wreath dropped
  to the next. A word joiner between them does *not* reliably prevent that
  (Chrome breaks in front of an atomic inline anyway); one element cannot be
  split at all. The mask has to move to the `::before` for this, because a mask
  clips everything its element draws, border included.
  Its size is a **fixed 15px**, not a
  multiple of the surrounding text: the wreath is *outlined*, and its leaves
  need about that much room before the strokes between them fall below a pixel
  and smear the whole thing into a ring — scaled to the text it would land at
  11px on a collection tile. `font-size` is kept at that same 15px only so
  `vertical-align: -.2em` reads against the mark's own size, which is what sits
  it on the baseline where the old inline box's descent did. The one cost is
  that a 15px mark on 12.8px tile
  text raises that line box by ~3px; every tile in a grid row grows with it, so
  they stay aligned. And the wreath's SVG is inlined as a
  `data:` URI in styles.css, so it carries no `"`, `#` or `%`; the shape is
  generated, not hand-drawn — two mirrored branches of stem arc, leaves and a
  tied knot, re-tuned and re-emitted with `node migration/curata-wreath.js`
  rather than edited as path data. That script's `VIEWBOX` is deliberately
  tight around the artwork *including stroke*: the mark is drawn with
  `mask-size: contain`, so slack in the viewBox shows up as the wreath
  rendering smaller than the 15px it was asked for.
  On collection tiles the mark sits after the character count behind its
  hairline (`{sep:true}`).
  On a `/c/` page it sits at the end of the **Tags** row behind the same
  hairline — it is a mark, never a link, so it can't be
  mistaken for a clickable tag; a Curata page with no tags of its own
  shows an em dash (`.tag-none`) on the tags side. There is **no Status row
  in the character info box** any more: Curata is that wreath, and Partial
  is shown only to people who can act on it — the Worker renders a
  `.page-notice-partial` banner above the topbar (`partialNoticeHTML()` in
  worker.js) for the page's owner and admins, and nobody else. Scripts and
  collections still carry a Status row (`curataRow()` in render-page.js);
  they have no tags row to hang the wreath off.
  The **`<select>` on the dashboard is the one place with no mark** — an
  `<option>` cannot carry markup — so those read as plain words.

Only `curata` is stored (a boolean in the page's `data` JSON, writable
**only** through `POST /api/admin/curata` or the bulk action — every save
handler overwrites whatever the client sent with the stored value). Partial vs
Standard is derived on every read, so nothing ever needs migrating. A
`classification` key is the Worker's stamp on a served row and nothing else:
the saves drop a posted one, `foldLegacyCurata()` drops a stored one, and
`classifyPage()` never reads one.

**The creator can decline it: `curataOptOut`** on a character's own `data`.
Granting the mark is the admins' call and declining it is the creator's — the
wreath says the wiki is showing this page off, which is not something to do to
somebody over their objection. Three rules:

- **`Classify.isCurata()` is where it is read** (`d.curata && !d.curataOptOut`),
  so the feeds, the browse filters, Featured, `/random`, the weighting and the
  SSR pages all agree without each remembering the second field.
  `applyCollectionCurata()` skips an opted-out character as well, or the
  opt-out would only work on pages no collection happened to cover.
- **It is the OWNER's field**, so `/api/character` treats it exactly as it
  treats `curata`: set from the form only for `perm === 'owner'`, carried
  forward from the stored row for a public, approved or suggested edit.
- The grant is still stored, so an admin's decision is not lost — and
  `/api/admin/curata` and the dashboard's page list both report the opt-out,
  or an admin who granted the mark and saw nothing change would just re-grant
  it. The control is `#curataOptOut` in **edit.html only**, a bare "Disable
  Curata" tick (the owner asked for no explanatory text), drawn only for a
  page that actually has the mark — `/api/page`'s `curataFrom` counts mark
  lent by a collection. If you add
a new almanac prose field to `render.js`, add it to `ALMANAC_LIST_FIELDS` /
`ALMANAC_TEXT_FIELDS` in `classify.js` too, or pages using it stay Partial.

`isPartial()` self-guards on `d.ability` so a collection or script can never
be flagged Partial — do not remove that check.

**Curata was called Starlight**, and the stored flag was called `starlight`.
Rows written before the rename still carry the old key, and **no D1 migration
was run**: `foldLegacyCurata()` in worker.js folds `starlight` into `curata` on
read, so every reader sees one name, and the next save of a row writes the new
key and drops the old one — the database migrates itself a page at a time.
Everything that parses a row's `data` blob itself, rather than going through
`parseData()`, has to call it; revision snapshots and the nightly R2 backups
predate the rename too and are restored through the same path, so **this stays
even once every live row has been rewritten**. The `activity_log` keeps its old
`starlight`/`unstarlight` action rows for the same reason — nothing writes them
any more, and the dashboard's action filter lists them so history stays
searchable. Anything else still saying "Starlight" on the wiki is *content*
(the "Travel by Starlight" collection, the `"starlight": false` keys in the
`migration/*-import.json` archives) and must be left alone.

**A character that misses `PUBLISH_REQUIREMENTS` cannot be published** (Fabled
excepted, above). `/api/character` silently saves it as a draft (and says what
is missing, via `editor-notices.js`), and `/api/publish` refuses.
**A DRAFT needs none of it**: a character can be saved as a draft with no
name, no ability and no icon (only an identity and a team), and finished
later. `/api/character` refuses a *publish* with no name or ability outright
(400) rather than demoting it, so clearing either on a live page cannot
quietly unpublish it. create.html gives a nameless draft a fresh
`untitled-{random}` identity (never the slug check, which would land it on an
"untitled" draft the account already has) and claims the `art/` slot only
when there is art; naming it later is an ordinary rename. A later save in
the same tab goes back to the page the first one made (`savedSlug`), unless
that page is published and the name has changed: that is the next character
typed over the form, and it gets a page of its own. edit.html only asks
for a name and ability when the save is a publish or a suggestion. The
account page and /drafts show a nameless one as "Untitled character".
`POST /api/admin/demote-incomplete` (old alias: `demote-no-icon`) sweeps pages
that went live before the bar was raised; the dashboard card scans first and
reports the count and the reasons before anything moves. Always dry-run it.
**Every one-shot admin sweep is a dry run unless the body says
`dryRun: false`** — demote-incomplete, curata-owner, official-cleanup,
collect-creator, concepts-to-pages, page-to-article, like
nest-urls and open-editing always were — so a request that forgot the flag
reports instead of writing. The dashboard's "go" buttons send it explicitly.
The bulk `publish` action holds the publish bar too: an incomplete character is
skipped and reported (`incomplete`), as `/api/publish` refuses it.
`POST /api/admin/curata-owner` ({username, dryRun}) grants Curata to
every character one account owns. `POST /api/admin/tags-open-owner`
({username, dryRun}) is the same shape for the other bulk gap: it sets
`publicEdit: 'tags'` on every **untagged** character an account owns, so
strangers can supply the one field they can get right without knowing the
character. It skips a page that already has tags and a page whose owner
already chose a sharing mode — it must never quietly NARROW an open page to
tags-only — and it is re-runnable and undoable one page at a time from the
editor. Dashboard card: "Open tag editing". `GET /api/admin/pages` also takes
`?collection={id}`, resolved through `resolveCollectionMembers()`; with
`?owner=none` and the `assign-owner` bulk action that is how a whole
collection's pages were handed to an account before the assignment did it by
itself, and it is still the way to move pages somebody already owns (see
"Assigning an owner"). Curata lifts a page out of Partial, so
this is how admin-written pages stop being hidden for want of a tag.

## Images on a message (comments and modmail)

A comment, a modmail message and a modmail reply can each carry up to four
images. One prefix, one route, one widget — the three places a person can
attach one must not diverge.

**`/api/attachment` is not `/api/upload`, and the difference is the key.**
Every other R2 prefix names the PAGE its image belongs to, so who may write to
a key is a question about that page and `uploadSlotDenied()` answers it. A
conversation image belongs to a message that does not exist yet: there is no
slot, no owner to ask, and two people posting at once must not be able to land
on one key. So this is the one prefix the client never names — the Worker
mints `attachments/{yyyymm}/{userId}-{token}.{ext}` itself, which makes a
collision impossible and an overwrite of somebody else's file *unreachable*
rather than merely refused. Everything else (the PNG/JPEG/WebP/GIF whitelist,
the extension agreeing with the bytes, the `owner` stamp) is `/api/upload`'s,
for `/api/upload`'s reasons — an SVG is a script-execution format wearing an
image extension and these files are served from our own origin.

- **What is stored is the PATH, and it is whitelisted, not escaped.**
  `sanitizeAttachments()` accepts only a string matching `ATTACH_PATH_RE` —
  a path this Worker could itself have minted. So no `data:`, no other origin
  and no other R2 prefix can reach an `<img src>` on somebody else's screen,
  whatever a client posts. It caps at `ATTACH_MAX` and de-duplicates.
  `parseAttachments()` / `packAttachments()` are the column ends of it.
- **Uploads happen on PICK, not on send** (`assets/attach.js`). The API stores
  paths, so the bytes have to be in R2 before the comment is posted; doing it
  at send time would mean a comment that fails halfway with the text already
  gone from the box, on what is usually a phone. The thumbnail is the proof it
  worked, and posting is then one small JSON request.
- **`attach.js` owns the gallery too** (`attachmentsHTML`), so the comment
  section, the account page and the dashboard's moderation queue all render an
  attachment the same way. Both halves guard on the function existing: a page
  that has not been given the script shows a comment without its images rather
  than throwing halfway through the list.
- An image on its own is a comment, and a reply, and a modmail message. The
  server takes body-or-images everywhere; requiring a sentence beside a
  screenshot would only get "this" typed above the picture.
- **Nothing garbage-collects these.** An image whose comment was removed stays
  in the bucket, exactly as character art does when a page is deleted; the
  dashboard's orphan sweep is where that is dealt with. It reads the `images`
  column of comments, modmail messages and replies, sweeps `thumb/` and
  `media/` with their originals, and re-checks every key at purge time
  (`imageReferences()` / `imageOrphaned()`).
- Adding a fifth attachment surface means adding `attachments/` nowhere new:
  the prefix is already in `R2_SERVE_PREFIXES` and in `run_worker_first`. It
  is deliberately **not** in `R2_PREFIXES`, so `/api/upload` cannot write
  there and the minted-key rule cannot be routed around.

## Modmail (the contact-the-admins inbox)

A `messages` row is the **head** of a conversation; `modmail_replies` holds
everything said after it, from either side, with `is_staff` marking the
admins' turns.

**It used to be one row and a DM.** An admin's answer went out as a `dms` row
from that admin to the writer, which made the answer reachable and turned the
conversation into a private DM the moment it was given: the writer's next
message went to one admin's inbox, no other admin could see it — or knew the
question had been answered at all — and the dashboard row kept saying
"replied" beside a thread that had moved somewhere they could not read. Two
admins would answer the same question a day apart.

So **the thread is the record**, and every admin reads and writes the same
one. What stayed is the **notification**: an admin reply still writes a `dms`
row with `sender_deleted=1`, exactly as a comment notification does, so it
rides the unread count on `/api/me` and the mail flag `site.js` puts on "My
Account". It quotes the answer and links `/account?msg={id}#contact`; the
answer itself lives in the thread, and that is where writing back goes.

Things worth knowing:

- **`is_staff` is stored, not derived from `is_admin`.** An admin who is later
  demoted must not retroactively turn every answer they gave into a member's
  message, and a member promoted to admin must not turn their own question
  into a staff reply.
- **A reply reopens the thread** (`touchModmail(env, id, true)`) and stamps
  `last_at`, which is what both inboxes sort on. An admin's own reply reopens
  it too: it is the member's turn now, and closing a half-finished
  conversation on the answer is how it drops out of the queue. **Resolve stays
  a separate, deliberate click.**
- **`waiting`** on the admin list is the flag the queue is actually read for:
  the last thing said was said by the member. A thread with no replies at all
  is waiting too — *unless* it has a `replied_at`, which means it was answered
  before `modmail_replies` existed. Without that exception every historical
  thread would come back flagged "needs a reply".
- **Legacy conversations are reconstructed, never back-filled.**
  `modmailReplies()` synthesises a turn from `last_reply` / `replied_at` /
  `replied_by` when a thread has no staff reply rows, placed by time, so an
  old exchange opens with its answer in it. A read writes nothing; the next
  reply from either side first stores that answer as a real turn
  (`keepLegacyAnswer()`, its original time and admin kept), because the next
  staff reply overwrites `last_reply` and the answer would otherwise be lost.
  Both reply routes share the ceiling `MODMAIL_REPLIES_MAX` (200), and the read
  returns the newest 200.
- **`/api/admin/message-thread` needs no report**, unlike `/api/admin/dm-thread`.
  A message addressed *to the admins* is not a private conversation between two
  members, and the whole point is that every admin can see it.
- **`/api/contact/reply` is in `BANNED_ALLOWED`**, for the same reason
  `/api/contact` is: appealing a ban is the one conversation a suspended
  account has to be able to continue, and a first message they cannot follow
  up is not a conversation. (`/api/attachment` is not, so a suspended account
  writes text.)
- The member's side is the **account page's Contact panel** — each row opens
  its thread in place with a reply box. The admins' side is the dashboard
  Inbox, where "Conversation" loads the thread on demand: the list is 200 rows
  and pulling every reply for a panel that is usually skimmed would be a query
  per row.
- `last_reply` / `replied_at` / `replied_by` are still written on every staff
  reply. They are the list's preview — the last answer without opening the
  thread — and the only home of a pre-thread answer.
- Deleting a message deletes its replies with it, or `modmail_replies`
  accumulates rows pointing at a head nothing can reach. The nightly prune goes
  by `last_at` (a thread still being answered is not old) and takes replies
  whose head is gone.

## Taking somebody's page down, and saying why

`POST /api/admin/draft-page {type, slug, reason}` — the dashboard card **"Send
a page to drafts"**.

An admin could always unpublish anything (`canEditRow` lets admins through, and
the bulk tool does fifty at once), but neither told the creator anything: a
page they published simply stopped being public, with no reason and no notice.
This is the same act with the reason attached.

- **The reason is kept in two places, because they answer different
  questions.** A DM to the owner is what actually *reaches* them (the unread
  count, the mail flag). `data._draftNote` — `{at, by, reason}` — is what the
  page still says a week later, when the DM has scrolled away and the page has
  been sitting in drafts for a month.
- **It is cleared the moment the page goes live again**, through `/api/publish`,
  through a save that publishes, and through the bulk `publish` action. A note
  saying why a page was taken down, on a page that is up, is worse than no note.
- **An ordinary save carries it forward** (`carryDraftNote()`, called from all
  three content save handlers with the status about to be written). The creator
  opens the editor *because* of the note, and fixing one field is not
  republishing — a note that vanished on the first save would be gone before it
  had been acted on. It is re-pinned from the stored row exactly as `curata` is,
  so a client cannot forge one either.
- **Where it is shown:** the SSR draft bar (`draftNoteHTML()` in worker.js,
  wording in `assets/system-text.js` so it is editable on /text-editor) and the
  top of all three editors (`Render.draftedNoticeHTML()`, one function so a
  character, a script and a collection cannot word a moderation notice
  differently — the same reasoning as `editStatusHTML`). Both are inside a
  draft, which only its owner, its approved editors and the admins can see, so
  neither needs an audience check of its own.
- **A reason is required** (5 characters); without one this is just
  `/api/publish` with extra steps.
- **Deliberately one page at a time, and deliberately not a bulk action**: one
  reason typed once and applied to fifty pages is not a reason.
- The response says whether anybody was actually notified — half the wiki has
  no owner account — and the dashboard prints that rather than implying a
  message went out. The log action is `admin-draft` (its own action, so a
  moderation take-down is not lost among ordinary unpublishes) and it is in
  `FEED_CHANGING_ACTIONS`.

### A whole collection at once (`/api/admin/draft-collection`)

The one exception to "one page at a time": a collection is one piece of work,
so one reason fits all of it. Dashboard card **"Send a collection to drafts"**.
`{slug, reason, others?, dryRun}` (a dry run unless `dryRun: false`; `slug`
may be the id, the PK or a pasted `/collection/` address).

- The collection and its **published** characters go to drafts, each with the
  same `_draftNote`, which also carries `set: {type: 'collection', slug}`.
- **Whose characters**: the collection owner's, unowned ones and admin-owned
  ones (the import's leftovers). A character another member owns stays up and
  is counted as `held`, unless `others: true` — a collection can list
  anybody's characters, and sitting on somebody else's set is not a fault.
- **One DM per owner** (`notifyCollectionDrafted()`), not one per page.
- **`action: 'publish'` is the undo**: it publishes the collection and the
  drafts whose note names this collection, and nothing else, so a draft its
  owner never published stays a draft. The publish bar holds (incomplete
  pages are reported and stay drafts), and `markNewlyLive` is not called —
  these pages were live before and must not land in Recently Added. Any
  ordinary publish clears the note, so the marker cannot outlive the take-down.
- The set's `/p/` pages need nothing: a page whose set is a draft is not
  public (`wikiParentPublic()`).

## Account security

The rules below each exist because of a specific hole. Keep them when changing
anything near login, email or the API gate. `migration/tests/security.test.mjs`
covers each one.

- **Passwords are hashed with Argon2id** (`hashPassword` / `verifyPassword`
  in worker.js). The settings are OWASP's recommended `m=19456` (19 MiB),
  `t=2`, `p=1`, with 16 random bytes of salt per password, stored as a
  standard PHC string `$argon2id$v=19$m=…,t=…,p=…$salt$hash`. A check costs
  about 80 ms of CPU, which **needs the paid Workers plan** (the free plan
  allows 10 ms; the site is on Paid). Cloudflare's WebCrypto has no Argon2,
  so it is WebAssembly: `worker/argon2.js` imports the two vendored `.wasm`
  files from `worker/vendor/argon2/` (byte-identical to hash-wasm 4.11.0's;
  provenance and checksums are in that folder's README, and a test checks
  the reference test vector). It runs **one hash at a time per isolate**,
  because every run takes its full 19 MiB and an isolate has 128 MB. The
  test fixture rewrites the `.wasm` imports for Node. `ARGON2_MAX` caps what
  a stored hash may ask for, so a corrupted row cannot make a login allocate
  gigabytes.
  - **The pepper**: `PASSWORD_PEPPER`, a Worker **Secret** (Gotcha 11), is
    passed to Argon2 as its built-in secret key and marked `keyid=pepper` in
    the hash. A stolen copy of D1 or of an R2 backup is then useless without
    the Worker's secrets too. It is opt-in, and accounts move onto it at
    their next login. **Never delete it**: without it, every peppered
    password stops matching until that member resets.
  - **Older hashes are still read and never written.** `pbkdf2_sha256[p]$…`
    was the format before Argon2id. `wrap:pbkdf2…|$argon2id$…` is an old
    PBKDF2 hash with Argon2id run over it: the nightly cron
    (`wrapLegacyPasswords`, after the backup) does this to accounts that
    have not logged in since the switch, so no stored hash stays PBKDF2-only.
    Any account on either form moves onto plain Argon2id the next time its
    password is typed correctly (`needsRehash` / `upgradePasswordHash`),
    which is also how raising `ARGON2` later would roll out.
  - Comparisons are constant-time. A login for a name or email that does
    not exist does the same Argon2 work as a real one (`burnPasswordCheck`),
    so response timing says nothing about who is a member.
- **`passwordProblem()` is the one rule for a new password** (signup, reset,
  account page): 8–200 characters, not the username or email, and not in a
  known breach. Breaches are checked against Have I Been Pwned's k-anonymity
  range API, where only 5 hex characters of the SHA-1 leave the Worker. That
  check fails OPEN if the service is down.
- **Failed logins are counted per ACCOUNT as well as per IP**
  (`LOGIN_FAIL_LIMIT`, 20 an hour, in `rate_limits`). Only failures count. A
  correct password or a reset clears the count, so the worst a stranger can do
  is make you use "Forgot your password?". An identifier no account answers
  to is counted the same way (`phantomLoginId()`), or the 429 would only ever
  appear for a member's email. A Discord-only account is only named as one to
  a login by **name**; an email gets the same vague message as any miss.
- **Sessions are revoked in D1** (`users.session_gen`, lazily ALTERed).
  Every session carries the number from when it was minted; `revokeSessions()`
  (password change, reset, ban, demote) bumps it, and `getSession()` refuses a
  session whose number is behind. The KV index `usess:{id}` is only tidying
  now: it is capped at 40 and could lose tokens, which used to let those
  sessions survive a revoke. `getSession()` also takes `isAdmin` from D1 on
  every call (one primary-key read per signed-in request, shared within the
  request), so a promotion counts at once and no read route trusts a stale
  flag. Logged-out readers cost nothing. No KV write was added per request.
- **Reset and verification links**: only their SHA-256 is stored in KV, they
  are single-use, and each is bound to the account AND to the email it was
  sent to (`storeEmailToken` / `readEmailToken`). A reset link also carries a
  fingerprint of the password (`users.password_gen`, moved only by a reset or
  the account page's change), so any password change kills every outstanding
  link — but the login upgrade, the nightly wrap and the pepper rollout, which
  rewrite the HASH without changing the password, no longer do. A verification
  link verifies only the address it was sent to. Once used it stays as a
  `used` marker, so a second visit (the person's click after a mail scanner's)
  reports success, but only while that same address is still the account's
  and verified; it never verifies anything again. `/api/forgot-password` does
  its lookup, KV write and email after answering (`ctx.waitUntil`), so members
  and strangers get the same reply in the same time. Before the binding, a member could request a link to their own inbox, switch
  the account to a stranger's address and click it. Discord sign-in trusts
  verified emails, so that was a route into account takeover. Links are built
  from `canonicalOrigin(env)`, never from the request's Host.
- **Changing the email needs the current password** (Discord-only accounts
  have none to give). The OLD address is told, with the new one masked
  (`sendSecurityNotice` / `maskEmail`). A password change or reset is also
  emailed. Notices are best-effort and never fail the change.
- **Discord link mode** requires the browser finishing the flow to be signed
  in as the account that started it. Otherwise a link started by one account
  could attach somebody else's Discord to it. Login mode is not yet bound to
  the browser (see the note on `OAUTH_STATE_TTL` about the phone hand-off);
  binding it with a cookie is a known follow-up, and needs a decision first:
  a return that lands in a different browser than the one that started
  (Discord's app handing back to the phone's default browser) would fail.
  Starting the flow is rate-limited per IP (30 an hour, D1), because each
  start is an anonymous KV write. The callback refuses an over-long `state`,
  turns any failure talking to Discord into a `/login?error=` message, and
  will not attach a Discord to an email-matched account that already has a
  different one.
- **`crossSiteWrite()` refuses any non-GET `/api/` request** whose `Origin`
  is another site or whose `Sec-Fetch-Site` is `cross-site`. This is a second
  lock behind the `SameSite=Lax` cookie. A request with neither header (curl)
  carries no victim's cookie and passes.
- **Every admin GET is gated once, at the top of `app.fetch`**, by
  `adminSession()` (D1's `is_admin`, and not banned). Two admin GETs once
  forgot their own check, and `/api/admin/new-users` served every new
  member's email to anyone. Demoting an admin revokes their sessions; a
  promotion takes effect on the next request.
- **Signup cannot race two accounts onto one name or email.** The UNIQUE
  indexes (`username_key`, and `idx_users_email` on `lower(email)`, created
  lazily by `ensureUsernameKey()` if missing — it fails harmlessly if live
  data already holds a duplicate) catch the second of two racing requests,
  and the route turns that into the same 409 the pre-check gives.
- **The login hint `botc_li` is not a credential.** It is readable by page
  JavaScript on purpose and only decides whether a page bothers to ask
  `/api/me`; nothing on the server trusts it. See "Caching" (4).
- **Security headers**: `withSecurityHeaders()` (in the default export) adds
  HSTS, `X-Frame-Options: SAMEORIGIN`, `nosniff`, a referrer policy and a
  permissions policy to every Worker response, plus a CSP on HTML
  (`base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action
  'self'`). A route's own stricter CSP wins. The `/*` block in `_headers`
  carries the same set for static files, so keep the two in step. A full
  script-src CSP is not set: inline scripts and remote art would need an
  audit first.
- **Owner-only data stays the owner's**: `/api/page` strips `editors` for
  anyone but the owner, and `_draftNote` for anyone who cannot edit.
  `/api/page-revision` filters both (`PRIVATE_DATA_KEYS`). A suggestion has
  those fields pinned from the stored page and is cleaned by the type's
  sanitizers, both when sent and when approved (`pinSuggestedFields`).
- **A character's `team` must be one of the seven** (`CHARACTER_TEAMS`) and
  is normalised on save. It used to be stored as posted, and it is printed in
  many places.
- A soft-deleted page cannot be resaved back to life (only an admin's
  restore does that). An "anyone can edit" guest cannot change the name. Write
  errors show a fixed message unless thrown with `public: true`
  (`publicError`).

**Known and deliberately left:** signup still says when an email is already
registered (rate-limited to 5 an hour per connection), because the
alternative is a confusing silent failure. Emails are not encrypted at rest:
losing that key would make every password reset impossible. Image-slot
squatting (`uploadSlotDenied` on a page that does not exist yet) is still
open. Two-factor login is not built yet.

## Changing a username, and deleting an account

- **`POST /api/account/username`**: once every `RENAME_EVERY_DAYS` (30),
  stamped in a lazily ALTERed `users.username_changed_at`; same rules as
  signup (`usernameProblem()`). The old handle gets a `redirects` row
  (`entity_type 'user'`, `from_slug` its `usernameKey`, `to_slug` the
  account id): `/u/{old}` 302s to the new name, and `usernameTaken()` treats
  the name as parked (`parkedFor()`) for everyone but that account.
  `creator_alias:` rows naming the old handle are rewritten, and a legacy
  mark linked by username (`LEGACY_ACCOUNTS`) is claimed into
  `creator_marks` first. Everything else is keyed on the account id;
  `sanitizeEditors()` resolves a stored `{id, username}` pair by id only.
- **`POST /api/account/delete {password | confirm, keepPages}`**: the
  account page's confirmation `<dialog>` (password, or the typed username
  for a Discord-only account). Admins are refused. `accountBackup()` writes
  one JSON file to R2 under `account-backups/` first (never served, never
  expired), and a failed backup deletes nothing. It holds the user row minus
  the password hash, every page it owned, its comments, mark and favorites,
  and the comments and history of wiki pages about to go. Not DMs: admins
  only read reported conversations. Then every page loses its owner; without
  `keepPages`, characters/scripts/collections are soft-deleted, wiki pages
  removed, and comments `removed` (replies `hidden`). Favorites, saved
  scripts (`script_library`, in the backup), Fancy Scripts designs, mark, blocks and alias rows go, the handle stays parked, `activity_log.user_id`
  is nulled (a foreign key D1 enforces), and the users row is deleted. Ids
  are AUTOINCREMENT, so none is reused.
- **Restoring**: Dashboard -> Content -> "Deleted accounts".
  `GET /api/admin/account-backups[?key=]` lists the files or shows one;
  `POST /api/admin/restore-account {key, type?, slug?, username?}` writes
  pages back through `upsertBackupRow()` (shared with the nightly restore),
  owned by `username` or nobody. A slug live again is skipped. Restoring
  everything brings the comments back; a wiki page brings its own.

## Rate limiting (and why the counters are not in KV)

`rateLimited()` in worker.js is the whole limiter: one counter per
bucket-and-identity, keyed on the account for anything only a logged-in user
can do and on the IP for signup/login/reset, where there is no account yet.
`WRITE_LIMITS` + `writeLimited()` are the content-save half; admins are exempt.

**The counters live in D1 (`rate_limits`), not in KV, and moving them back
would take the site down.** Each one costs a write per action, and the KV free
tier allows **1,000 writes a day** — three members running Bloodstar imports
reached 68% of that in a single day. Past the cap `put` throws, and the throw
is not contained to the limiter: `createSession` writes to the same namespace,
so an exhausted KV quota meant **nobody could log in** until 00:00 UTC. D1
allows 100,000 row writes a day, and a member's save already writes three or
four rows before it reaches the limiter. KV writes are now roughly two per
login.

Two rules in the upsert are load-bearing:

- **An expired window is restarted in place**, not deleted and re-inserted.
- **An expiry is never pushed forward** by a request arriving inside the window
  it already has, or "200 an hour" would silently become "200, then nothing
  until an hour after you stop trying".

It is one statement, so SQLite settles the read-modify-write; the KV version
was two operations against an eventually consistent store and could overshoot.
Rows are pruned by the nightly cron, which is housekeeping only — the upsert
ignores an expired row regardless.

A card thumbnail (`thumb/`) or a resized banner (`media/`) is posted by the
browser right after the image it copies, so it draws on its own allowance
(`uploadCopy`, `uploadLimitKind()`) rather than the `upload` one an import's
art is counted against.

**Everything here fails soft.** If the counter cannot be reached the action
goes through unlimited: a limiter that stops limiting for a few minutes is a
far smaller problem than every upload on the wiki returning a 500. `getSession`
is the same shape (no cookie, no KV read at all — a logged-out reader costs
nothing). **`createSession` is the one that cannot be**: a token that was never
stored is not a session, and handing one out sets a cookie the next click finds
nothing behind. It returns `null` instead, and all six callers answer with a
503 (or `loginErrorRedirect`) saying which half succeeded — the account was
made, or the password was saved — because "signup failed" would send someone
to create an account that already exists.

**Cloudflare's own `ratelimit` binding does not fit this.** Its `period` must
be *either 10 or 60 seconds* and every limit here is hour-scale; reshaping
"200 saves an hour" into a per-minute rate either blocks the bulk imports that
are the legitimate burst, or raises the real ceiling to 12,000 an hour. Its
counters are also per-Cloudflare-location. Don't swap it in.

## Assigning an owner (and what comes with it)

`POST /api/admin/assign-owner` and the dashboard's `assign-owner` bulk action
both go through **`waterfallOwner()`** in worker.js: assigning a **script or a
collection** also hands over the character pages on it. Handing somebody a set
and not its pages hands them the half that is not the work, and the wiki was
seeded with whole collections whose characters all arrived unowned.

- **It claims the unowned pages and the ADMIN-owned ones, and nothing else.**
  The second half is what makes it useful rather than theoretical: most of this
  wiki arrived by bulk import and the import account owns it, so an
  unowned-only rule moved nothing at all on the sets people actually hand over
  — the 50 Festival of Lanterns characters were every one of them owned by
  `admin`. An admin's ownership of a character is almost always that artifact,
  and an admin can take it back with the same click. `adminUserIds()` is the
  lookup, shared with the roster scan's per-request cache; if it fails the
  claim falls back to unowned-only, which is the safe half.
- **A page owned by an ordinary member is never touched.** A collection can
  list anybody's characters (`include[]` takes any slug on the wiki), so a rule
  that reassigned every member would let one admin action move a stranger's
  pages to another account. Those are counted and reported
  (`charactersHeld`) instead, and moving them on purpose is still one filter
  and a bulk action away.
- **Clearing an owner never cascades**: it would orphan every character of the
  set, and the reason to clear one is almost always that the parent was
  assigned wrongly.
- **The set's custom wiki pages (`/p/`) come along on the same terms** —
  unowned or admin-owned, never a member's — counted as `wikiPages`. They have
  to: the set's sharing choice reaches only pages its owner owns
  (`wikiPageAccess()`), so a new owner without them could not edit the set's
  own rules page.
- The roster comes from `rosterCharacterSlugs()`: a script says outright which
  characters it holds (an `off-` slug is an official character and has no page
  here), a collection goes through `resolveCollectionMembers()` rather than a
  second copy of the membership rule. Deleted pages are skipped, drafts are
  not — a draft still belongs to the set. Capped at `OWNER_WATERFALL_MAX`
  (1000) and re-runnable, since it only ever looks for unowned pages.
- **The slug chunks are sized against D1's 100-bound-parameter cap, which is
  shared with the new owner and every admin id** (`D1_MAX_BINDS`, `extraBinds`).
  D1 ERRORS above that cap rather than degrading, and both statements bind the
  chunk *plus* those, so a flat chunk of 100 was 102 variables: every full
  chunk threw, the loop's catch swallowed it, and The Potato Patch's 152
  characters assigned the 52 in the short second chunk and reported success.
  Anything else here that chunks an `IN (...)` binds nothing beside the chunk
  and uses a flat 90.
- Both responses carry `characters`, `charactersHeld` and `charactersFailed`,
  and the dashboard prints them ("+112 character pages, 3 left with their
  owners"). The count is the only way to see it happened — and `failed` exists
  because the silent catch above is what hid that bug for as long as it lived:
  a chunk that cannot be written is now counted, logged and reported instead of
  reading as a clean success.

## Frontend conventions

- Pages fetch `characters.json` etc. and render client-side; `/c/` pages are
  the exception (SSR). Keep `esc()`-style HTML escaping for any user data.
- Clean URLs everywhere: internal links have no `.html` (Workers assets serve
  `/tags` for `tags.html` and redirect the `.html` form).
- Shared topbar markup is copied per page (no template system). If you change
  it, change it on **all** pages — use `scripts.html` as the canonical
  example. Behavior belongs in `site.js`, not inline.
- Teams: `townsfolk, outsider, minion, demon, traveller, fabled, loric, other` —
  always in that order. **`other` is the wiki's own type** for characters of a
  homebrew type: drawn in the wiki purple (`--other`, `.other` on the team
  labels, `{{other|…}}`), it may carry `typeName` (Advanced Options; dropped on
  save for any other team), shown in its own `/c/` info box, on its card on a
  collection page, and as its team's heading and count on `/s/` and
  `/collection/` when every Other character there shares it (a mix reads
  "Other"; `groupLabel()` in render-page.js). It rides the card feed for that, and `buildSchema()` exports it as `loric` because the official
  app knows only seven — or as the official team its owner picked in Advanced
  Options (`exportTeam`, kept only on an Other character and only when not Loric;
  `Render.exportTeamOf()`). A team no list knows is drawn with Other. There is **no** single source of truth: the list is re-declared
  by hand as a `TEAMS` array or `TEAM_LABEL` map in `sao.js` (`TEAM_ORDER`),
  `render-page.js`, `card-filters.js`, `char-filters.js`, `search-core.js`,
  `render.js`, `site.js`, `token-tool.js`, and inline in `all-characters/index/author/profile/
  script/publish-script/script-view.html`, plus the `<select id="team">` in
  `create.html`/`edit.html`/`grimforge.html`, `TEAM_ALIAS` in `worker/bloodstar.js` and `TEAMS` in `assets/importer.js`
  and `TEAM_COLORS` in `dashboard.html`, plus `TEAM_COLOR` in `render.js` (the
  one solid colour per team, for the `theme-color` on a `/c/` page — see "The
  character link unfurl"). **Adding a team means editing every one of them.** `GOOD`/`GOOD_TEAMS` maps hold only `townsfolk`+`outsider`
  (drives the blue `.good` class) — Traveller/Fabled/Loric are in neither.
  `[[TOKEN]]` in howToRun/callout text renders as a reminder pill.
- SAO sort lives in `assets/sao.js` (`SAO_PREFIXES` / `sortRosterSAO`), the
  single source of truth used by script.html, publish-script.html, and rendered
  into steven-approved-order.html. **`SAO_PREFIXES` is the SORT order and
  `SAO_SCAN` is the matching order** — the list is written the way the order
  reads ("Each night" above "Each night*"), and matched longest-prefix-first,
  because every "Each night*, …" ability also starts with "Each night" and the
  scan would otherwise rank the asterisked ones as plain "Each night" and
  interleave the two groups. Two prefixes can both match one ability only when
  one is a prefix of the other, so longest-first is always the most specific
  match and the list above can be reordered freely.
- **Never leave a bare colour in CSS or a `style=""`.** Write it, then run
  `node migration/theme-vars.mjs`, which turns it into a variable the dark
  theme can answer (see "Dark mode"). A colour that must not follow the
  theme takes a `/*keep*/` mark. A bare one is right in light mode and
  usually unreadable in dark, and a test fails on it.
- Grid/list `<img>` tags get `loading="lazy" decoding="async"`.
- **Interface text is short and plain.** A hint, a toast, a tooltip or a
  panel intro says what the control does in one or two short sentences and
  stops. No em or en dashes anywhere a reader sees them (a full stop, a comma
  or a colon instead), no explaining why the site is built the way it is, no
  "polished", "the works", "in one go" or the like. The owner asked for this
  in so many words on the Script Builder and Fancy Scripts, and it holds for
  every tool. `python3 migration/ui-strings.py <file>` lists the strings that
  break it; the page `<title>` separator ("Page — BOTC HomeBrew Wiki") is the
  one dash left, because forty pages share it.
- **Interface marks are SVG, never emoji.** An emoji is painted by the
  reader's font in that font's colours and takes no theme at all; both icon
  sets below draw in `currentColor`, so an icon is the colour of the text
  around it on every background the wiki has.
  - **`.ico ico-{name}` in styles.css** is the site-wide set: an empty
    `<span class="ico ico-download" aria-hidden="true"></span>`, painted as a
    mask like the Curata wreath. It needs no script, so it is what markup
    outside the Script Builder uses, the Worker's renderers included.
  - **`assets/ui-icons.js`** is the Script Builder's set (it has marks the CSS
    set lacks: menu, save, plus, up, down, clipboard and more). Static markup
    writes `<i class="sbi-i" data-icon="download"></i>` and
    `UIIcons.paint()` fills it; generated markup asks
    `UIIcons.svg('download')`. It is loaded by `script.html` and
    `publish-script.html`, and `night-order-editor.js` asks for its up/down
    arrows through `window.UIIcons ? … : '&#…;'`, so a page without it keeps
    the old glyph rather than a hole.
  This is about the furniture only. The creator symbols in `creators.js` and
  the credit marks inside character names are content (gotcha 7), and the
  plain text dingbats elsewhere (`&#10003;` on a save, `&#10007;` on a
  failure) are glyphs in the site's own ink, not emoji.
- **Never rewrite page markup on every keystroke in a text box.** Chrome
  ends the box's undo step whenever script replaces nodes in the document
  (`textContent`, `innerHTML`, even with the same text), so Ctrl+Z undid
  one letter at a time in the character editors' Ability and Name boxes,
  Grimoire Forge, the Custom CSS box and the collection editor. A live
  counter or label updates its TEXT NODE's `.data` (a character-data
  change does not end the undo step); anything bigger is redrawn when the
  typing pauses (Grimoire Forge, the collection's match list, the CSS
  warnings), flushed on blur. Attribute and class changes are harmless.
- **Every string a user typed needs a wrap rule.** A bare URL is one
  unbreakable token, and the default `overflow-wrap: normal` will not break it
  — so it runs past its panel, past the viewport, and widens the whole
  DOCUMENT. That last part is why it never looks like a wrapping bug: the
  phone zooms out to fit, the top bar shrinks to a third of the screen, and
  the fixed page background stops covering what you can see. Two blocks near
  the end of styles.css hold every selector that needs it (one for names, one
  for prose); a new field that prints author text goes in one of them. Use
  `anywhere`, not `break-word` — several are flex/grid items and only
  `anywhere` shrinks their min-content width so the container stops being
  stretched.
- **A script or collection tile's banner is `header || logo`, then the
  fallback.** That order matches what the `/s/` and `/collection/` pages
  themselves fall back through, and it is hand-copied into all of these:
  `scripts.html`, `index.html` (twice — scripts strip and collections grid),
  `all-collections.html`, `profile.html` (twice) and `assets/search-page.js`
  (`scriptTile` / `collectionTile`). Change one, change them all. The tiles used to read `header` only, so every page with a logo and no
  header — which is every Bloodstar import — drew the text banner on its card
  while its own page showed the logo. **The feed has to send `logo` for any of
  that to work**: profile.html read `sc.header || sc.logo` correctly for a year
  while `/api/user`'s card builder never put `logo` on the wire, so the second
  half could never fire. Pin cards on the creator page fall back the same way.

## Site search (the top-bar box and `/search`)

One engine, two faces. **`assets/search-core.js`** does all the matching and
ranking; `site.js` draws the top-bar preview and `assets/search-page.js`
draws `/search`. Neither has a matching rule of its own, so the preview and
the results page can never disagree.

**It runs in the browser.** A search is a local index lookup, a millisecond
or two a keystroke with 2,400 characters, so there is no typing delay and no
request per keystroke. The data is four requests, made the first time the box
is focused, hovered or touched (and preloaded in `search.html`'s head):

- `characters.json?fields=grid`, `scripts.json?fields=browse`,
  `collections.json?fields=browse` — the browse pages' own feeds, so they are
  often already cached, and a repeat visit is a 304.
- **`GET /api/search-index`** (`buildSearchIndex()` in worker.js): the
  creators list (`buildCreatorsList()`, the same builder `/api/creators` now
  uses), every account **that is not suspended** (handle, display name and
  picture only — the owner chose every account, not only the ones that have
  published), published wiki pages whose script or collection is published,
  published news, and `dates` — when each published script and collection
  was created (unix seconds), since the browse feeds carry only `v`, the last
  save. Pages and accounts carry their own `created` (a page its `updated`
  too); an account's is the "Member since" its profile already shows.
  ETag + 304 like the feeds, versioned on
  `SEARCH_DEPS` and on a half-hour bucket, because a new account or avatar
  bumps no content version. Bump `SEARCH_INDEX_V` if its shape changes.
  `data.js` shares it per page like the feeds.

`search-core.js` itself is only fetched by `site.js` on first use
(`BotcData.script`), so a page nobody searches on pays nothing.
Only the character feed is required: if one of the other three fails, the
index is still built and searched but marked `partial` and **not kept**, so
the next use (a focus on the box, the next search on /search) fetches the
missing parts again. Any lookup table keyed by text a person typed (words,
creator or set names) is `Object.create(null)` or a `Map`: on a plain object
"constructor" found Object's own and the search dropped the word.

**The index is built in slices** (`createIndexAsync`, used by `load()`): the
same `_init` / `_addRange` / `_finish` steps `createIndex` runs in one go, in
the same order, ~8 ms at a time with a yield between (`scheduler.yield()` or
a macrotask). The first slice runs at once, so a small index is ready without
a wait. Order is what keeps it identical: the
golden rankings (`migration/tests/search-ranking.golden.json`, made by the
one-pass engine before the split) are compared against both builds in
`feeds-summary.test.mjs` — change
the ranking on purpose and regenerate it with
`node migration/tests/search-corpus.mjs`.

**On /search, typing runs one search per animation frame** (`runSoon()`):
keystrokes that arrive while the last one is drawing fold into the next
frame. Enter, Back and the top-bar hand-off run at once. A tab of one kind
draws `LIST_STEP` (60) tiles and a "Show N more" button that appends the
next batch (the Users tab is every account); the Characters tab keeps
viewport.js's batches and the All tab its few per kind. Collection rosters
(for tile counts and icons) are worked out while the page is idle
(`warmMembers()`), not on the keystroke that first shows the tile.

**Matching.** Both sides are folded the same way (`fold()`): lower case,
NFKD with the combining marks dropped, the letters with no decomposition
named outright (ø æ ß þ ł …), apostrophes deleted. Then, per query word:
exact word 1, start of a word 0.8+, inside a word 0.45+ (3+ letters, or any
non-Latin script), times the field's weight (name 10, set/tags/creator 4,
ability 2). Every word must match somewhere except the small words in
`STOP`. Whole-name bonuses put an exact name first ("the Drunk" counts as
"drunk"). Things that are easy to break:

- **Typos are only tried for a word that is nowhere on the wiki**, whole or
  as the start of a word, and only in the short fields (names, sets, tags,
  credits). "poison" is a real word here, so it never also means "prison";
  "poisn" is not, so it finds the Poison tag. Three letters or fewer are
  never guessed at.
- **Short fields are a vocabulary; long ones are scanned.** Abilities and
  descriptions are kept as folded text and searched directly. Putting their
  50,000 words in the vocabulary doubled the index build for nothing.
- **Run-together names** ("tirfar", "fallofrome") are extra vocabulary words
  that only match whole or from the start (`runTogether`), or "imp" would
  find Grim Peeker.
- A creator with an account and that account are one result in the mixed
  list (`mixed`), and each stays in its own tab.
- Curata has no word on the page, so Curata rows carry a hidden `curata`
  field and the word finds them.
- **A minus word leaves results out** (`poison -drunk`, or `-"grim peeker"`
  for a phrase). `parseQuery()` splits them off; `leftOut()` drops any item
  with that word as a whole word or the start of one in ANY field, ability
  included. Deliberately stricter than matching: no typos and no
  middle-of-a-word, because leaving something out by a guess hides things
  nobody asked to hide. Only a minus at the start of a word counts, so
  `tir-far` stays one search. Minus words are not highlighted, and a query of
  nothing but minus words lists everything else A–Z (the /search page then
  drops "Best match"). The /search page says so under its box.

**`/search?q=&type=`** keeps the query and tab in the URL (typing replaces
the history entry, changing tab adds one). The Characters tab mounts the All
Characters filter from `assets/char-filters.js` (the same module
all-characters.html uses), with "Best match" as the default sort, "All
together" as the default group, and Partial pages shown, as everywhere
else: somebody searching for a page by name must find it. On `/search` the
top-bar box hands its query to the page (`window.SearchPage.set`) instead of
reloading it. Enter never searches while an input method is composing.

**Every other tab has a filter box too** (`TAB_FILTERS` in search-page.js,
one row per kind): an **Author** chip list where the kind has authors
(scripts, collections, wiki pages; include, then exclude, then off, like the
Creator chips, with a search box over every author of that kind on the wiki
rather than only the current results), yes/no chips (Curata only,
Teensyville, Has an account, Has published) and a **Sort** of Best match,
Newest / Oldest first, Recently updated, Name A–Z / Z–A, and Most characters
or Most pages where those mean something. With nothing typed, "Best match" is
not offered and the list is A–Z. `createIndex()` in search-core.js stamps every item
with `created` / `updated` (0 when unknown, sorted last) from the feeds' `v`
and the index's dates. Each tab keeps its own choices while the page is
open; the box is built once per tab and only its counts change as you type,
so the author search keeps its focus. It carries its own **Filters** button
(`#sp-filter-toggle`) because a `.filter-bar` is hidden under 640px until
opened: without one the box simply did not exist on a phone.

## Caching (and why the site is fast on a phone)

Four cache layers reduce repeat work while keeping changes visible.

**1. Static files.** `node migration/build-assets.mjs` writes content-hashed
CSS/JS under `.build/public/assets/immutable/` and rewrites HTML and preload
links to those URLs. `_headers` serves them immutable for a year; unversioned
fallback files still revalidate. CSS-relative font/image URLs are rebased.
`worker/asset-manifest.js` gives SSR and lazy loaders the same filenames.
The generated `BUILD_ID` includes assets, Worker code, root HTML and the
official data the Worker reads at runtime (`assets/roles.json`,
`night-order.json`, `official-jinxes.json`), and automatically rolls SSR keys
after deploys. It is also in the jinx-index, sitemap, creators, search-index,
`/api/home` and anonymous `/api/user` edge keys, so a deploy never keeps
serving a body the previous code built.

**Commit both generated files:** `worker/asset-manifest.js` and
`migration/asset-archive.json`. The archive retains compressed bytes for
previous hashes so open tabs can fetch their old lazy dependencies after a
later deploy. Do not prune published hashes or overwrite their contents.
Wrangler runs `node migration/build-assets.mjs --check`; stale or missing
artifacts stop deployment. Only the explicit public inputs (assets, root
HTML/data files and legacy `characters/` redirect stubs) enter the build.
Worker source, tests, archives, git metadata and docs are excluded.

**The hashed copies are minified; the plain ones never are.**
`migration/minify.mjs` (no dependencies — the deploy has no npm install)
removes comments and whitespace and nothing else: no renaming, and the inside
of a string, template, regex or `url()` is never touched, because site.js's
text overrides match wording that comes out of string literals. styles.css
goes from ~197 KB to ~120 KB (brotli ~39 KB to ~19 KB); all the JS from
~895 KB to ~478 KB. Rules worth keeping:
- **The plain `/assets/x.js` stays the source.** /text-editor's scanner
  (text-scan.js) fetches those to list the site's wording, and they are what
  a missing manifest entry falls back to.
- **JS keeps every line break ASI could depend on**, and a `/` it cannot
  classify for certain (after `}`, `++`, `of`…) makes it give up on that file,
  which then ships as written. The build re-tokenizes every minified file and
  compiles it with `vm.Script`; a mismatch FAILS the build rather than the
  site. CSS it cannot read exactly (an unterminated string) ships as written
  too. header-redesign.css did until 2026-10: a `*/` inside a code example
  in its opening comment ended the comment early, and the apostrophe that
  followed was a broken string to the browser too, which dropped the file's
  first rule — the bar itself — so on a desktop the top bar wrapped onto two
  rows for as long as that comment was there. **Never write `/* … */` inside
  a CSS comment**; the examples there use `//` now.
- The test suite checks every real asset against Node's own copy of acorn:
  the minified program must have the identical syntax tree.
- Hashes are of the minified bytes, so changing the minifier re-hashes
  everything; `--check` then fails until the build is re-run and committed,
  exactly as for a source edit.

**`window.BOTC_ASSETS` carries only the runtime lookups** — the names passed
as literals to `BotcData.asset/script/style` anywhere in assets/, the pages or
the Worker (`RUNTIME_ASSETS` in the manifest; the SSR shell prints the same).
Everything loaded by `<script src>`/`<link href>` is rewritten into the HTML
and needs no entry. A lazy load whose name is built at runtime is not found by
the scan and loads from its plain, revalidating address: still works, just not
immutable — so pass a literal.

Matching `_headers` rules **combine**. An immutable block must detach the
old Cache-Control header with `! Cache-Control`. The static and SSR preload
headers point to versioned CSS and the self-hosted fonts. Early Hints still
requires the zone toggle; it is not enabled by this code change.

**2. Public data.** `assets/data.js` shares one in-flight request and one
parsed object per public feed URL in each document. Failed loads retry;
private `?drafts=` requests are never shared. Browse pages and top-bar search
use the same URLs. `/api/home` sends counts, compact collection/script tiles,
eight recent characters and one featured character rather than every
character. The featured lede is flattened by the shared wiki formatter on the
server. The homepage itself is server-rendered from that snapshot (see "The
homepage (SSR)" below); `/api/home` stays for the static fallback and anything
else that reads it. News cards come from the same cache as
`/api/news?limit=3&format=cards`, rendered with the NewsRender card helper.
Public news lists use news-scoped version keys, limit/format/deploy-specific
ETags, coalesced builds and the internal edge cache. Authorized draft lists
remain uncached. Failed news reads are never stored as empty lists. A public
news list selects **pinned articles first, then the limit**, so a pinned
article older than the newest three still reaches the homepage. Both
`/api/home` and public news check conditional requests before building bodies.
Random tile selection stays per visit (an inline picker on the server-rendered
page) and the daily featured snapshot is keyed by UTC day. `?fields=grid` now omits lede/quote prose;
script/collection `?fields=browse` omits editor/export payloads. The character
`card` feed and full feeds retain export fields. All Characters loads both
the card feed and export code only when its Collection JSON box is used.

**Pages that only count characters get counts, not the feed.**
`GET /api/tag-counts` → `{tags: {"Information": 512, …}}` (one per
title-cased tag occurrence, published, Partial included — /tags' own rule)
and `GET /api/collection-tiles` → `{collections: [{id, slug, displayName,
author, tagline, header, logo, curata, v, count, icons: [{art, v}]}]}` (only
collections with members; `resolveCollectionMembers` over the grid in feed
order; one icon per team first) are derived from the cached grid/browse
bodies (`SUMMARIES` / `cachedSummary()` in worker.js): isolate memo, edge
copy keyed on the version, `FEED_CACHE_CONTROL` + ETag/304 like the feeds.
About 1 KB and 18 KB against the grid's 1.1 MB. Bump `SUMMARY_FORMAT_V` if
either shape changes. `GET /api/did-you-mean?path=` (the 404 page) is
`no-store` and computed per call over the cached feed body. Public feeds
never carry `status`, even one some old import stored INSIDE the data blob
(44 published rows did); only `?drafts=1` stamps it (`FEED_FORMAT_V` 3).

**Grid trims deliberately not made** (measured on the live corpus,
2,710 rows, 188 KB gzip): dropping empty `appearsIn`/`creator`/`tags`
strings saves ~0.5 KB gzip and every grid consumer (now including
server-side renderers) would have to treat absence as empty; dropping
`curata` where `classification === 'curata'` ~0.4 KB; dropping an `art` that
equals `art/{slug}.png` ~12.5 KB (7%) but needs every card renderer to
rebuild it through one shared helper. `page` is the address and cannot be
derived in the browser. None was worth a second rule in every consumer yet.

Feeds send `private, max-age=0, must-revalidate` plus a version/format ETag.
`private` prevents Cloudflare from replacing the Worker's ETag with its own.
Matching ETags return 304 without rebuilding. Internal version-keyed copies
remain in `caches.default` for a week, with parsed/in-flight reuse in each
isolate. Overlapping misses share one build in an isolate; separate isolates
can still build concurrently. `FEED_FORMAT_V` must move if a later deployment
changes an existing feed's serialized shape or semantics (4: script and
collection rows carry their PK `slug` when the blob has none, and a row whose
JSON cannot be parsed is skipped and logged instead of failing every feed).

`settings.cache_versions` stores per-type dependency counters beside the
legacy `content_version`. One SQL statement updates both. Character feeds
depend on character and collection edits; script/collection browse feeds on
their own type; SSR keys include the content types whose links/rosters they
render. A news edit leaves character feeds and script pages warm. Unknown or
mixed bulk writes invalidate everything. A manual SQL bump of the legacy
counter also forces a full reset. Version reads share a **five-second memo**;
saves clear it in their isolate, while other isolates can take up to five
seconds to observe a change. A failed version read cannot reuse a stale
version-zero public cache, and failed feed queries never retry without their
visibility filters. No new database migration is required.

**A degraded answer is never cached.** Wherever a read can fail soft (the
sitemap, the anonymous `/api/user` body, the creators list, the search index,
the per-isolate registries: the `[[Name]]` link map, the official roster and
its name/icon maps, `official-jinxes.json`, the Curata and include-collection
sets), the failure is served for that one request and **not memoised**: the
old `catch { cache = [] }` pinned an empty answer for a version, or for the
isolate's whole life. No fallback re-reads without the `published` (or
not-banned) filter. An SSR page rendered while one of its registries, its
roster (`charsBySlug` marks a short one `incomplete`) or the jinx index failed
gets an internal `X-Botc-Degraded` header, and `ssrRoute()` keeps it out of
the week-long shared cache. A character feed built without its collections
(Curata and "Appears in" lent by them) starts with a space (`DEGRADED_FEED`,
harmless to a JSON parser): it goes out with no ETag and into no cache, and
everything derived from it asks `isDegradedFeed()`. `ssrRoute()` also re-reads
the prefetched row before storing a page, so a save that lands mid-render is
never cached under the new version. Admin tools that write rows directly bump the
scopes they touched themselves (`ban-purge` bumps everything,
`concepts-to-pages` the characters, `official-cleanup` scripts and
collections; `clean-refs` is in `FEED_CHANGING_ACTIONS`).
**The SSR read path is two D1 round trips on a miss, at most.** The version
read has to come first — it is what makes an edit show on the next view — but
when it goes to D1 (the memo has lapsed), `ssrRoute()` starts the page's own
row read beside it (`prefetch`, an `onceAsync()` the build also awaits). On a
hit that row is unused: one indexed row, in parallel, only when D1 was being
asked anyway. Everything that depends on the row then goes out together
(`/c/`: "Appears in", official maps, jinx index, link map, collection sets;
`/s/` and `/collection/`: roster, official roles, wiki pages, link map; `/p/`:
parent, link map). Measured on the fixture with the live data and 50 ms per
D1 call, cold isolate, warm edge: `/c/` 5 → 1 round trips, `/s/` 10 → 2,
`/collection/` 8 → 2, `/p/` 9 → 2, `/news/` 7 → 1, `/api/boot` 3 → 1.
Three supporting rules:
- **The Curata and "Appears in" collection sets come from one shared read**
  (`publishedCollectionData()`), which is the public collections feed body
  (`cachedFeedBody(..., 'collections', 'full')`), so a new isolate in a warm
  colo reads no D1 for it. It relies on that feed carrying `curata`, `id`,
  `include`, `exclude` and `match`.
- **The `[[Name]]` link map is its own edge entry** (`char-links.json`,
  keyed like the jinx index), built from three columns (`loadCharLinks()`),
  never by parsing the 3 MB card feed — and only fetched when the text being
  rendered contains `[[` (`wantsCharLinks()`; on `/c/` that includes the
  rule text of jinxes mirrored in from other pages). Registries are set with
  no `await` between them and the render.
- `findCollectionRow()` tries the PK and the exact kebab `id` in ONE query
  (a `json_valid` CASE guards against a row of broken JSON) before the loose
  scan; legacy collection URLs used to cost the PK twice plus a table read.

**A HEAD is answered as its GET without the body** (link checkers and some
unfurlers send one), and counts no view.

**`Server-Timing`** (`cache;desc="hit|miss"`, `d1;desc="N queries"`,
`app;dur=MS`) is on the SSR pages, the three feeds, `/api/home` and
`/api/boot` — read it in the browser's Network panel or with `curl -I`. The
count is per request (`timedEnv()` wraps `env.DB` for those routes), and the
header is added to the response only, never to a copy stored in
`caches.default`. In Workers, time advances only across I/O, so `dur` is
wall time spent waiting, not CPU.

**Not adopted: D1 read replication (`env.DB.withSession()`).** With
replication off it does nothing; with it on, a replica can lag the primary.
The version key is the danger: a version read from the primary and a row
read from a lagging replica would store OLD content under the NEW key for a
week, and an editor's next view could miss their own save. Doing it safely
needs the version and the row in one session, in sequence (giving up the
parallel prefetch), plus a bookmark cookie for read-your-writes. Revisit only
if D1 latency, not round-trip count, becomes the problem. Likewise the
session read (`getSession`) spells out KV's default `cacheTtl: 60` and does
not raise it: a longer TTL would keep a logged-out token answering on GETs
for longer in other colos.

Creator/profile caches retain their existing 30-minute cap for account
fields; authenticated `/api/user` responses remain private and uncached.

**The homepage (SSR).** `GET /` is in `run_worker_first` and answered by
`homePage()` in worker.js with `renderHomePage()` from `worker/home-page.js`.
The template is the BUILT `index.html`, read once per isolate through the
assets binding, so its head, top bar, browse cards and sidebar are written
once and every head change (versioned scripts, preloads) flows through. The
Worker fills each `<!--home:NAME-->…<!--/home:NAME-->` region (stats, the four
browse-card counts, collection and script tiles, Recently Added, Featured,
News and Articles cards) and un-hides `id="news-section" hidden` /
`id="articles-section" hidden` by that exact string when they have cards —
so the page arrives complete, and the stats line and the two sections no
longer shift the page when they fill in (that was the homepage's CLS).
Rules:

- **Everything comes from the existing builders**: `cachedHome()` (the
  `/api/home` snapshot, featuredPick included), `cachedNewsBody()` and
  `cachedArticleCards()`. Nothing is computed twice.
- **One shared copy**, edge-cached under `ssr.internal/?home=` keyed on the
  character, collection, script, news and wikipage versions, the UTC day and
  `SSR_RENDER_V` (so BUILD_ID). Cookies are never read: the card quick-action
  slots are empty spans card-actions.js fills, the account link and the
  announcement are site.js's. The browser gets an ETag + `private, max-age=0,
  must-revalidate` (a repeat visit is a 304) and a Link header that also
  preloads `parchment.webp`, which the first screen's largest element waits
  on. The homepage never counted page views and still does not.
- **Tiles are still random per visit.** The cached HTML carries a seeded
  default pick (for crawlers and no-JS) plus the whole pool in an inert
  `<template>` right after each grid, and a tiny inline `botcHomePick()` that
  re-picks 7 with the Curata weighting before first paint. It costs ~6 KB
  compressed for ~120 tiles; dropping it would make every visitor see the
  same tiles for a day.
- **A News or Articles failure is served but not cached; any other failure
  serves the static `index.html`**, whose `assets/home.js` fills the regions
  from `GET /api/home?format=panels` — the same server markup as JSON — so the
  homepage no longer loads render-page.js or classify.js at all. A template
  missing a region is such a failure: keep every marker pair when editing
  index.html. `HOME_PAGE_V` rolls the cached page if the regions change.

**3. Images.** Character icons, roster thumbnails, script/collection banners
and logos carry their row's `v` stamp. Versioned image URLs use immutable
browser/edge caching; bare URLs revalidate with ETags. **An art upload
touches its row** (`touchArtRow()` in worker.js, called by `/api/upload` and
`/api/bloodstar-art`): the bulk standardizer, the thumbnail backfill and a
Bloodstar re-import all replace the picture without saving the page, and
until this the wiki kept serving the OLD icon and thumbnail at the old `v`
for up to a year while only the export's bare URL saw the new file. The
slot names the identity (`-alt`/`-alt2`/`-token` stripped), so it is one
primary-key write; a legacy path that is not a slug is found by a JSON
scan, only on a miss. It moves `updated_at`, so a bulk run reorders the
account page's and dashboard's "recent edits" lists once. **It also moves
the stamp the edit-conflict check compares** (`editConflict()`: the editors
post the `updated_at` they loaded as `baseUpdatedAt`, and a save whose base
no longer matches the row is refused with a 409 rather than overwriting
somebody else's work). The editors upload the art and THEN save, so every
save that came with a new icon was refused as somebody else's edit. So
`/api/upload` takes `baseUpdatedAt` too — checked through `artRowStamp()`
BEFORE the bytes land, since a stale tab's icon must not overwrite the live
one either — and answers with the row's new `updatedAt`, which `edit.html`'s
`apiUpload()` adopts as the base for the save that follows (`mass-upload.html`
re-reads the page instead). A client that sends no stamp (Icon Forge, the standardizer, the
thumbnail backfill, Bloodstar) is left alone, exactly as the save handlers
leave one. Script, collection and wiki page saves answer with `updatedAt` too,
which the editors keep as the base for the next save in the same tab, and
`/api/wiki-page` makes the same check. Canonical row addresses
and versions override old roster JSON. Remote image URLs and exported script
JSON retain their original URLs.

Character cards use 192px `thumb/{file}.webp`. Missing or blank thumbnails
(under 512 bytes) fall back to the original; versioned thumbnail fallbacks
keep their existing one-hour limit. Writing original art retires its thumb,
and the browser uploader regenerates it. The homepage featured image loads
lazily below the fold; secondary gallery images load on approach or interaction, respecting Save-Data.
An official character has no `thumb/` twin: `thumbSrc()` draws the bundled
painted WebP (`assets/fancyscripts/icons/{id}.webp`, ~13 KB, immutable, one
per roles.json id) for an `off-` row instead of the app's ~24 KB CDN copy,
so a card never leaves this origin for an icon.

**The display copy.** What draws ONE icon large — the `/c/` emblem (every
version but the printable token) and the homepage's Featured card — loads
`media/full/art/{file}.webp`: the same picture at its own size (capped at
`MEDIA_FULL_MAX`, 1024) as WebP q85, ~35 KB against the PNG's ~174 KB
(measured on 40 live icons). `artVersions()` carries it as `display` beside
`src`/`url`; `PageRender.displaySrc()` is the Featured card's. **The PNG in
`art/` stays exactly as it was and stays what everything that LEAVES reads**
— `buildSchema()`, the official script tool, the Token Tool, `og:image`.
It is a `media/` variant like the banner sizes (`mediaParts()` in worker.js,
slot `full`, art/ only, no `-token`, no GIF): same permission as the art, the
original's ETag on it, served only while that matches, deleted with the
thumbnail when the art is rewritten (`dropThumbFor`). The editors only hand
art-thumb.js the picture, so it reads the ETag with **`HEAD
/assets/art/{file}`** (an R2 head, no body). Until a copy exists the original
stands in **for an hour at a versioned URL, edge copy included** — not the
banners' revalidate-every-time, because until the backfill runs that is
every character page. The emblem carries `width`/`height` 591 (CSS fixes
the aspect ratio anyway), `decoding="async"`, and `fetchpriority="high"` on
the version on screen only.

Local script/collection banners and logos use 320/640/1280px WebP `srcset`
variants under `media/{width}/{source-path}.webp`. The publishing forms generate
them before saving the row. Variant uploads inherit the source image's
permissions and must present its current ETag. The Worker only serves a
variant whose recorded source ETag still matches. Replacing an original
retires all three sizes; an absent/stale variant falls back to the original
with revalidation and **no immutable edge copy**, so backfill takes effect on
the next visit. Remote images and GIFs keep their existing source behavior.

**A copy is never enlarged, and a srcset only claims true widths.** Each
slot holds the source at min(slot, source width); the Worker refuses an
upload wider than that (`imageDims()` reads the header) and stamps every
stored image's width on it (`customMetadata.w`). The copies used to be
scaled UP to the slot — a 400px logo became a 77 KB "1280" file against a
24 KB original. Because a `w` descriptor that lies lays a width:auto logo
out at the wrong size, a script/collection row carries **`imageW`**
(`{path: px}` for its own header/logo): measured from the stored original
on every save (`stampPageImageWidths`, a client's value is discarded) and
when a variant is uploaded (`stampMediaWidth`, which does not move
`updated_at`). `PageRender.responsiveAttrs(root, path, v, sizes, imageW)`
then lists the slots narrower than the source and one at its true width;
with no `imageW` it lists the three slots as before (copies made by the old
code really are those widths). Tiles do not pass it: their picture is
object-fit inside a fixed box, where a descriptor cannot move anything.
**Tiles use `PageRender.TILE_SIZES`** (`(max-width: 640px) 210px, 320px`),
deliberately below a phone tile's ~320 CSS px so a 3x phone takes the 640
copy rather than the 1280 one (measured on live phone pages: homepage tile
banners 1.18 MB → 0.45 MB, /scripts 3.76 → 1.50 MB, /all-collections 4.05 →
1.61 MB, with today's copies).

**After deploying any of this, run the backfill:** Dashboard → Maintenance
→ Card thumbnails → **Scan**, then **Make them**. The scan lists, per item,
what is missing: a character's thumbnail and/or display copy (missing, or
made from an older original), and every banner whose sizes are missing,
stale, made before the no-enlarging rule (no `w` on them), or whose page has
no `imageW` yet. It runs in the admin's browser because the Worker has no
image encoder — about 2,100 icons, expect it to take a while and leave the
tab open; it is re-runnable. Until then every page keeps working on the
original-image fallbacks.

**4. Public SSR.** `/c/`, `/s/`, `/collection/`, `/news/` and `/p/` share
published HTML for both anonymous and signed-in readers. Only a cookie-free
GET build marked `X-Botc-View` can be cached; redirects, failures, drafts,
private-parent fallback renders and personalized responses are not stored.
Hits still count views and strip the internal marker. Browser HTML remains
`no-store`. `/api/page-viewer` separately checks the current account and page
permissions before returning edit controls, the incomplete-page notice, or
the draft wiki-page links and new-page button. Those two go to the owner and
to the parent's approved editors (see the wiki-page waterfall under "Approved
editing"); nobody else receives them, and a reader who cannot edit gets
nothing. `SSR_RENDER_V` includes generated `BUILD_ID`.

**Every SSR script is `defer`**, `data.js` in the head included
(`pageShell()`): none blocks parsing, they still run in the listed order, and
all run before DOMContentLoaded. The inline bootstrap only sets globals and
nothing in a rendered body calls a script global while parsing — keep it so.
Static pages keep `data.js` parser-blocking in their head (their inline
scripts use `BotcData` at once), so `_headers` announces it in the Link
preload instead. Both Link lists (`PAGE_LINK_HEADER` and the `/` + `/:page`
lines) also carry the bold condensed face, `parchment.webp` and the phone's
`bg-m.webp` (media-gated): those are only referenced inside styles.css, so
without a hint they wait for it. Keep the two lists in step; add nothing more.

**The announcement bar paints before the first frame** on a repeat visit:
the last copy (`botc_announce`, localStorage, three days) is put in place by
`earlyAnnouncement()` in data.js (from a `requestAnimationFrame`, which runs
just before a paint) and, on SSR pages where data.js is deferred, by the
same few lines inlined right after `<body>` (`EARLY_ANNOUNCEMENT`). site.js
then reconciles it with `/api/boot` — same message, the bar is swapped in
place; none, it goes. Change its markup in all three places.

**Prefetching (speculation rules).** Speed Brain only works for pages the CDN
caches, so site.js injects its own `<script type="speculationrules">`:
`prefetch` (never `prerender`, which would run page JS), eagerness `moderate`
(hover or touch), over an ALLOWLIST of same-origin reading addresses — `/c/`,
`/s/`, `/collection/`, `/p/`, `/news/`, `/u/`, `/author` and the static browse
pages. Editors, `/random`, `/api/` and account pages are simply never on it;
`target=_blank`, `rel=nofollow` and `data-no-prefetch` links are skipped.
Chrome uses the prefetched copy even though SSR HTML is `no-store` (checked:
`deliveryType` is `navigational-prefetch`). **Views:** `bumpView()` skips any
request marked `Sec-Purpose`/`Purpose: prefetch`, and a page that is actually
shown from a prefetch sends one beacon to `POST /api/view {type, slug}` —
no login, same bot filter and daily counter, published pages only,
rate-limited per connection, always 204.

**The login hint.** The session cookie is HttpOnly, so every page used to ask
`/api/me` — logged-out first visits included, and twice on `/c/` and
`/collection/`. `withLoginHint()` (default export) adds a JS-readable
`botc_li=1` beside every `botc_session` it sees set and clears it with it;
adds it to any `no-store`/`private` response for a request that carries a
session cookie but no hint (sessions from before it existed — never to a
response a shared cache could keep); and `/api/me` clears both when the
session behind them is gone. It is not a credential and nothing on the
server reads it. `BotcData.me()` (data.js) is the one shared answer:
no hint means no `/api/me` (it waits for `/api/boot`, which may hand a
legacy session its hint, and looks again). site.js sets `botcMePromise`
from it; favorites.js asks it. On a back/forward-cache restore (`pageshow`
with `persisted`) site.js repaints the account link if the hint changed,
and favorites.js/card-actions.js re-read the saved lists.

The character lists (`/all-characters`, `/team`, `/tag`, see the
architecture notes) are cached the same way but by `worker/list-pages.js`
itself: one cookie-free copy per normalised query (team id, lower-cased
tag), keyed on the character + collection (+ script, for All Characters'
Source chips) versions and `SSR_RENDER_V`; built from the published grid
feed only, no view counting, `no-store` to the browser. The server copy
drops the feed `<link rel=preload>`s: the cards are already there, so the
1 MB feed waits for idle instead of competing with the first screen.

Reading pages load `reader.js` instead of `render.js`. Comments and their CSS
load near the viewport, on a click or for a comment hash; the attachment
uploader loads on interaction. Failure buttons permit retries and explicit
buttons keep features reachable without IntersectionObserver.

The character's typed **"Appears in"** link is resolved during SSR using
the cached public collection/script feeds, with the same collection-first
alias matching as the browser. `APPEARS_IN_RESOLVED` skips two client feed
requests, including when there is intentionally no matching link. A failed
server lookup leaves the flag unset so `charpage.js` can retry. Derived
collection membership honours `exclude` even when a slug is in `include`.

Search warms its index on focus/touch, including the separate mobile field.
Once loaded it searches immediately, without a typing timer. Pending results
only paint for the current query while the search is still open; failed
character-feed requests can retry on the next interaction.

**Official icons are drawn from `assets/icons-sm/`** (see the repo map):
script rosters, the night order, script and `/c/` jinx boxes, related cards
and the `/jinxes` map. They used to load the 400px CDN file from
release.botc.app (another origin, cached ten minutes) to draw ~42 px.
`/jinxes` nodes also take the versioned 192px thumbnail for a wiki
character (they took the full art, unversioned: ~65 MB for one visit);
the jinx index rows carry `v` for it (cache key `&s=2`, `/api/jinxes` ETag
`-i2`). The static pages' inline CSS uses `parchment.webp` (10 KB, same
`cover` look) instead of `parchment.jpg` (64 KB). The top-bar skull and badge
WebPs were re-encoded at ~3x their drawn height (16 → 12 KB, 17 → 8 KB) in
place — the same picture, so a cached old copy looks identical; that is the
only reason an immutable file could be overwritten. The skull and the
wordmark (82×44 — too small to be sharp on a 3x screen, and there is no
larger source) are the wiki's logo now, served by the Worker and cached for
an hour: see "The wiki logo".

Everything under `/assets/` sends `Access-Control-Allow-Origin: *` — the
`_headers` blanket rule for committed files, and the Worker's image route
for uploads. The official script tool fetch()es character icons cross-origin
to embed them in its print preview and PNG/PDF sheet exports; without the
header, wiki-hosted characters print as generic placeholders while looking
fine on screen. Keep both halves in step.

Two things that are NOT done, deliberately: Cloudflare's **Workers Cache**
(`[cache] enabled = true` in wrangler.toml) would serve cached Worker
responses without invoking the Worker at all, but it also caches any
response with NO Cache-Control header for two hours by heuristic — one
per-user API route missing its `no-store` would leak across accounts, so it
needs a full audit first. (A first pass, 2026-10: every JSON route goes
through `jsonResponse()` = `no-store` or names its own; HTML pages are
`no-store` or `no-cache`. What sends NO Cache-Control today:
`redirectResponse()` — the login/OAuth 302s, which can carry `Set-Cookie`
— and the bare-text 404/400s from the image routes and the non-HTML branch
of `notFoundResponse()`. Those need explicit headers before Workers Cache
is switched on.) And `stale-while-revalidate` on CSS/JS was
rejected: the owner reviews edits on the live site, and a load that shows
new HTML with last deploy's script is worse than the revalidation costs.

Fonts: there is **no Google Fonts `@import`** any more (it put two more
origins in the render-blocking path of every page). The seven families are
self-hosted woff2 subsets in `assets/fonts/` with `unicode-range`, declared
in styles.css; the wiki's own faces have woff2 twins too. See
`assets/fonts/README.md`. Their filenames carry a content hash, because the
folder is immutable for a year; until 2026-10 a subset-labelling bug in
`migration/fetch-google-fonts.js` meant Oswald, EB Garamond, Libre Franklin
and the theme faces never drew basic-latin text at all (system fonts stood
in), so after any refresh check which font actually renders. **The site's
labels, chips and headings are Roboto, not Oswald** (the owner's choice: it is
what an Android phone drew while Oswald never loaded); Oswald is kept only as
the theme-kit preset. Flavour quotes and jinx text are Noto Serif italic
(again what Android drew). All Characters draws 48 cards initially, then
appends bounded batches when their section approaches the viewport. Filter
changes disconnect the old observer, including when results become empty.
The Show more buttons also work without IntersectionObserver; `.type-section`
keeps `content-visibility: auto`.

## Verifying changes

- `node --check` every `.js` file you touch, and extract+check inline
  `<script>` blocks after editing HTML.
- `node --test migration/tests/*.test.mjs` (Node 22.13+ or 24)
  checks real Worker routes with SQLite, scoped caching, draft/owner boundaries,
  responsive image replacement/permissions, viewport loading, comment retries,
  search races, export fields and immutable-build retention. It needs no service
  credentials; it does not measure a deployed browser's loading time.
  The fixture holds D1's own limits, which plain SQLite does not have: over
  100 bound values or a LIKE pattern over 50 bytes throws, and a test whose
  route swallowed one still fails at `finish()`. Use `instr()` for a long
  literal match.
- The Cloudflare dashboard, live site, and D1 are **not reachable from the
  sandbox** in some sessions — if `botchomebrew.wiki` is unreachable, ask the
  user to verify on the live site after deploy instead of guessing.
- D1 is SQLite, so local `sqlite3` is an accurate way to sanity-check SQL.
- Two node self-tests cover the pure halves of the two big tools and run in
  a second: `node migration/fancyscripts-test.mjs` (the Fancy Scripts
  engine) and `node migration/script-builder-test.mjs` (the Script Builder's
  shapes, fills, analysis, text formats and view normaliser). Run whichever
  you touched.
- The static pages can be driven headlessly without the Worker:
  `python3 -m http.server 8765` in the repo root serves them (`.html` has to
  be spelled out — there is no clean-URL rewrite — and `?fields=` on
  `characters.json` is ignored, so both feeds are the stale seed), and the
  sandbox's Chromium runs under Playwright
  (`PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers`). Routes to `/api/*` have
  to be stubbed; official icons come from release.botc.app and can be
  aborted. That is how the builder and Fancy Scripts were verified on a
  desktop and a 390px phone viewport.
- `node migration/qr-selftest.js` checks `assets/qr.js` end to end: it
  decodes the encoder's own output with a decoder written from the standard
  (format bits, mask, zig-zag, Reed-Solomon syndromes), so a bad table or a
  misplaced module fails loudly. Run it after touching that file — there is
  no scanner in the sandbox to notice otherwise.

## Gotchas (hard-won — do not repeat)

1. **Only `.build/public` is uploaded.** Keep the build's explicit public-input
   list; never copy the entire repo into it. Worker source, git metadata,
   migrations, archives and docs must stay out. `.assetsignore` remains for
   legacy tooling, but the build allowlist is the deployment boundary now.
2. **Don't scope `.home-panel` inside `.home-layout`** in styles.css — every
   list page uses the bare `.home-panel { max-width; margin auto }` rule.
3. **`run_worker_first` in wrangler.toml is the routing contract.** A new
   Worker route does nothing until its path pattern is added there.
4. **render.js runs in the Worker too** — no `document`/`window` access at
   module top level outside the existing `typeof` guards.
5. New-character URLs are live instantly (SSR), but changes to repo files
   (CSS/JS/HTML) need a deploy cycle after push (~30–60 s).
6. `/api/seed` refuses to run when the characters table is non-empty; it
   reads the repo's stale JSON backups. Nightly cron also dumps every table
   to R2 `backups/{date}/` (30-day retention) — that's the real backup.
   "Every" is read off `sqlite_master` (`backupTables()`), so a lazily created
   table is covered from its first night; one never created is empty, not
   failed.
   Each read and write is retried (`backupRetry`), and the read size adapts to
   the table's row width so a narrow, huge table (`page_views`) is a handful
   of parts rather than hundreds. The last run's result, with the reason for
   any failed table, is under Backups on the dashboard's Health tab, beside a
   "Back up now" button (POST `/api/backup`, which rewrites today's files and
   deletes parts a bigger earlier run left behind).
7. Some character names carry credit marks (`∇`, `♊︎`) in the D1 name field;
   token-tool.js strips them for tokens only. Don't "fix" the names.
8. **`resolveJinxTarget()` in render.js is the only place a jinx target is
   worked out.** Order is: an explicit `slug` written by the jinx picker, then
   an official character (icon from roles.json, link to the official wiki),
   then a character on this wiki (its own art, link to `/c/{slug}`), then the
   committed `assets/icons/{slugid}.png` with onerror hiding it. Official
   deliberately beats this wiki: 291 of the ~320 jinxes on the site name an
   official character, and a homebrew page sharing a name (there is more than
   one "Sculptor") must not steal their link. Don't rename icon files.
   Code that MATCHES a jinx without drawing it (the Worker's jinx index —
   mirroring and /jinxes — `findScriptJinxes`) asks
   `Render.jinxOfficialId()` for the same step; the index once skipped it, and
   a homebrew "Atheist*" with identity `atheist` collected every jinx written
   with the official Atheist.
   **Name clashes are settled by the SET.** 166 names on this wiki belong to
   more than one page — there are four Wardens and two Changelings — and
   matching a jinx on the bare name landed whichever page was registered
   first, so the Huli Jing's jinx with its own set's Changeling pointed at The
   Potato Patch's, art and all. Two pieces:

   - **`Render.jinxQualKeys()`** gives every character `name + set` keys on
     top of its identity and its name — one for each set it is filed under
     (its address's set segment, its `appearsIn`, any collection claiming it)
     — plus a `jsonId` that says more than its name and identity already do
     (`Sister_Circus_Music` for the page now called Worker). Registered in a
     **second pass**, only where nothing already claims the key, by
     `buildJinxIndex()` in worker.js, by `findScriptJinxes()` and by both
     character editors.
   - **`Render.jinxLookupKeys(j, host)`** is the order every consumer asks in:
     the id as written (an import's `changeling_the_bootleggers_anthology`),
     then the name qualified by each set the HOST page — the character whose
     jinx it is — is filed under, then the bare name. The host step is what
     catches the rest: an import's qualifier is the project's own name and
     does not always survive as the set name here
     (`mycologist_hblreleased` on a page filed under Homebrews by Luis), and
     plenty of rows carry nothing but a name. `renderCharacter()` sets the
     host for the length of a render (`curHost`, scoped like `curRoot`), so
     the `/c/` jinx box needs no argument.

   It is only ever a tie-break: a name one page answers to resolves exactly as
   it always did, and an explicit `slug` from the picker skips all of it. Two
   pages of the same name in the SAME set still fall to first-registered,
   which is all there is left to tell them apart by. On the live corpus this
   moves 7 of 680 rendered jinxes, every one of them onto the host's own set,
   and takes the jinx index from 32 resolved edges to 73 — those 41 are jinxes
   that named a wiki character by a qualified id, which used to resolve to
   nothing and so were missing from mirroring and from the `/jinxes` map
   entirely.
9. `run_worker_first` now includes `/news/*` but **not** `/news` — the index is
   the static `news.html` and must stay that way, or the Worker swallows it.
10. Announcements, news bodies, wiki pages and custom boxes all go through
   `WikiRender` (`NewsRender.inlineFormat()` forwards to it), which escapes
   first and whitelists hrefs (http/https/mailto/site-relative only) and image
   paths. Never switch any of them to `innerHTML` with raw text, and never add
   a mark that emits an attribute the writer controls.
   **Typed HTML is the one exception, and it is rebuilt, never copied**
   (`stashTags()`): a short list of inline tags (`HTML_TAGS`: b, i, u, s,
   sub, sup, span, br …), only `style` and `title` kept, the style cut down
   by `safeStyle()` to whitelisted properties with plain values (colour
   functions only, no negatives, sizes capped by `STYLE_CAP`), and every tag
   left open closed at the end of its line. Widening either list is a
   security change: add its escape attempt to the tests first. The MediaWiki
   marks (`'''bold'''`, `''italic''`, `[https://… label]`, `== Heading ==`)
   live beside it; all of them except the heading work in links mode too,
   and `plainText()` strips them.
   `site.js` loads `render-wiki.js` **before** `render-news.js` — the news
   renderer is a wrapper and formats nothing on its own.
11. Worker env vars (`DISCORD_CLIENT_ID`, `RESEND_API_KEY`, …) are set in the
   Cloudflare dashboard, NOT in the repo, and MUST be type "Secret" — Git
   deploys delete dashboard vars of type "Text" (that once silently broke
   Discord login). `keep_vars = true` would also fix it but Workers Builds
   rejects that key (build fails in 0s) — don't add it to wrangler.toml.
   `PASSWORD_PEPPER` is one of these too, and the one that must never be
   lost — see "Account security".
   **Never send `prompt=none` to Discord's authorize endpoint.** Discord
   documents it for one case only — a reader who has already authorized the
   app, who is sent straight back — and defines nothing else. A first-time
   reader, one who revoked access, and above all one who is *not logged in to
   Discord in that browser* all take an undefined path, because "show no UI"
   and "ask them to log in" cannot both be honoured; the sign-in page can sit
   spinning instead of erroring. It reads as a browser bug and is not one: the
   same person signed in to Discord in Chrome and not in Firefox gets a working
   sign-in in one and a hang in the other, with nothing different on our side.
   Omitting it costs a returning reader one click on Discord's Authorize
   screen, which is the right trade for the front door.
   **The Discord sign-in health check is `GET /api/admin/discord-check`** (a
   card on the dashboard's Health tab): it asks Discord whether the client
   id/secret pair is still good and prints the exact callback URL that has to
   be registered. Run it after touching either side; it is the only way to
   see this break without a reader hitting it.
11a. **The Discord `redirect_uri` is pinned to `CANONICAL_ORIGIN`
   (`https://botchomebrew.wiki`) and must never be built from the request
   again.** Cloudflare answers on every hostname pointed at the Worker — the
   apex, `www.`, workers.dev, any preview name — and the OAuth routes used to
   derive their `redirect_uri` from `url.origin`. Discord only accepts a
   `redirect_uri` that is registered on the application **character for
   character**, so a reader who arrived on `www.` got a bare
   "Invalid OAuth2 redirect_uri" screen and could not sign in at all, while
   the apex kept working — the login was broken for some people and fine for
   others, with nothing in the repo to show for it. Now `/api/auth/discord`
   redirects any other hostname to the canonical one before the flow starts,
   and both the authorize call and the token exchange take their URL from
   `discordRedirectUri(env)` — one function, so the two can never disagree
   (Discord compares them and rejects a mismatch). If the domain ever moves,
   set `SITE_ORIGIN` (or `DISCORD_REDIRECT_URI`) as a Secret **and** add the
   new callback URL in the Discord Developer Portal → OAuth2 → Redirects in
   the same sitting. Adding a hostname needs no code change and no second
   portal entry — that is the point.
12. **Usernames carry their own letters — fadas included — and identity is
   `users.username_key`, never `lower(username)`.** `@tir-far-thóinn` keeps its
   fada; the account code was once ASCII-only and turned it into
   `@tir-far-th-inn`. Three helpers in worker.js: `normUsername()` (NFC + trim,
   what gets STORED and displayed), `usernameKey()` (NFKC, `foldLatin()`,
   lower-case, then `LATIN_LOOKALIKES` — what gets COMPARED) and `foldLatin()` (NFD minus the combining
   marks, plus a small map for ø/æ/ß). `username_key` is a lazily-ALTERed
   UNIQUE column, backfilled in JS, and **every lookup goes through
   `selectUserByName()`** — do not write `lower(username)=lower(?)` again. D1's
   SQLite has no ICU, so `lower('Ó')` is `'Ó'`: comparing handles in SQL would
   make `Tir-far-thÓinn` and `tir-far-thóinn` two accounts with one name.
   Folding the accents *into* the key does three jobs at once — the case fold
   SQLite cannot do, "type it with or without the accent and you still find the
   account", and a block on registering the near-identical `@tir-far-thoinn`
   beside `@tir-far-thóinn`. `mixesScripts()` refuses a handle that mixes Latin
   with another alphabet (one Cyrillic `е` inside a Latin name is impersonation
   the key cannot fold away); a wholly Greek or wholly Han handle is fine, and
   `uniqueUsername()` applies the same rule to Discord display names. Latin
   lookalikes that are still Latin (fullwidth `ａ`, `ɑ`, the numerals `ⅰ`/`ⅼ`,
   small capitals) are folded into the key instead. **Changing what the key
   folds means bumping `USERNAME_KEY_V`**: `ensureUsernameKey()` then
   recomputes every stored key once. Two existing accounts that newly fold
   together keep their old keys (logged as a collision), and
   `selectUserByName()` matches the exact stored handle as well as the key,
   preferring it, so neither is locked out of logging in by name. Any new
   place that turns a typed name into a handle needs all of this, which is why
   it should call the existing helpers rather than roll its own.
   **The handle is not the name people know themselves by.** A Discord signup
   is handed `@scape` while the whole site calls them Cellscape (the Discord
   display name), so logging in with "the name I see everywhere" failed and
   read as a broken login. `findUserByLogin()` therefore tries username, then
   email, then `findUserByShownName()`: `display_name` and `discord_username`,
   folded through `usernameKey()`, and **only when exactly one account
   matches**. That order is the safety rule: a handle or an email always beats
   somebody else's display name, and a display name two people share matches
   nobody. Do not reorder it, and do not relax the uniqueness check.
13. **Writing to D1 directly bypasses `bumpContentVersion()` — bump
   `settings.content_version` yourself.** The JSON feeds and several in-isolate
   caches are keyed on that counter, so a row written straight to the database
   (dashboard, API, MCP) is served from a stale cache until it happens to
   expire, and the staleness does not look like caching. Importing a collection
   without bumping left it out of `collections.json`, so `linkAppearsIn()` in
   charpage.js found no match and every one of its characters showed "Appears
   in" as plain text instead of a link. Granting that collection Curata
   without bumping left `_curataCollCache` holding the pre-Curata list, so
   `applyCollectionCurata()` lent the status to none of its members while the
   collection itself already read as Curata. Both looked like bugs in the
   feature and were neither. One
   `INSERT INTO settings (key,value) VALUES ('content_version','1') ON CONFLICT
   (key) DO UPDATE SET value = CAST(CAST(settings.value AS INTEGER) + 1 AS TEXT)`
   after the write is the whole fix.
14. **`_headers` rules do not override each other — they COMBINE.** Every
   rule whose pattern matches is applied, and a header two rules both set is
   sent with the values joined by a comma. `/assets/*.png` (no-cache) and
   `/assets/icons/*` (immutable) both match an official icon, so for a year
   the icons went out as `no-cache, must-revalidate, public, max-age=31536000,
   immutable` and browsers, seeing `no-cache`, revalidated them on every page.
   A rule that means to REPLACE a header detaches it first with a
   `! Cache-Control` line. And `_headers` never applies to a response the
   Worker generated — those set their own.
15. **A block drawn out of DOM order breaks the browser's scroll
   anchoring, and it looks like the page jumping.** On a phone the `/c/`
   info card is shown first (`order: -1`) but comes AFTER the almanac
   parchment in the markup. Open the JSON box in the card and Chrome picks
   the parchment — first in DOM order, still on screen below the bar — as
   the node to hold still, then moves the page down by the box's whole
   height so the JSON you just opened scrolls off the top. The fix is
   `overflow-anchor: none` on the reordered blocks (`.char-parchment`,
   `.char-side`) inside the same media query as the `order` rule, so the
   card is the anchor and the bar stays under your thumb. Any future
   reordering by `order` / `grid-row` on a page with a collapsible box
   needs the same line, or the same report ("the JSON bar jumps the screen
   around") will come back.
16. **An official traveller's icon in `assets/roles.json` is its UNALIGNED
   one** (`…/barista.webp`), not the `_g.webp` good version the upstream data
   ships with. Every official traveller on a script page, in the jinx boxes and
   in the Token Tool used to show its blue good token. If roles.json is ever
   regenerated, strip `_g` from the traveller rows again (the CDN serves
   `{id}.webp`, `{id}_g.webp` and `{id}_e.webp` for every traveller).
17. **The default export of worker.js is a safety net around `app`.** An
   exception no route caught used to reach Cloudflare as a bare "Error 1101"
   screen with nothing in the log naming the address. `crashResponse()` now
   logs method + path + stack and answers with a self-contained retry page
   (or a JSON `error` for `/api/`). Route code goes in `app`, never in the
   wrapper. The test fixture's `request()` calls `app.fetch` so tests still
   see what a route throws; `safeRequest()` goes through the net.
18. **The Token Tool bolds setup text** — anything in `[square brackets]`,
   as the official tokens do — in `render_ability()` (gen.py). There is no
   Trade Gothic Bold in the toolkit, so it is a stroke in the text colour; the
   advance is unchanged, so the wrapping still measures right. Touching any
   `.py` there means bumping `assets/tokens/manifest.json`'s `v`, and a new
   one has to be listed in it. Ability text shrinks to `ABIL_FLOOR` (28); past
   that the character is named in a warning. `glyphs.py` draws the letters
   Trade Gothic lacks: Open Sans first (Cyrillic, Greek, Vietnamese), then the
   browser's fonts. Joined and right-to-left scripts are drawn but always
   warned about.
   Two more in `deco.py`: **one leaf per reminder up to 12.** The official
   art stops at six; `assets/tokens/leaf_gen/leaf-top7..12.png` continue its
   arc round the rim (`migration/make-leaf-tops.py` generates them from the
   official six-leaf file — copies of its outer leaves, rotated about the
   token's centre at the same ~8.6° spacing, alternating left then right) and
   are placed by the token's centre (`GEN_ANCHOR_X`), not by the leaves'
   extent, so an odd count does not slide sideways. 13+ draws 12; the old
   loose fallback fan bunched into a clump that poked out of the token. And
   `_true_circle()` trims `frame_bare.png` to an exact circle on load — the
   file has a flat patch on its left edge that printed as a nub on every
   token.
   The stock **first-night sprig** is redrawn on load too (`_stand_out()`):
   stronger colour and a 0.5px dark ink line, because its olive and orange
   vanished into the brown rim, and grown by `FN_GROW` (1.2) from the rim,
   with `FN_CENTER` moved to match, so it reaches as far in as the
   other-nights leaf. A custom first-night upload is fitted into that box but
   never recoloured or outlined.
   **"Everything" → Size** (`all_scale`, 50–150%, the first slider in both
   adjustment panels) resizes every piece ON a token at once, each where it
   stands; the background never changes. The icon, ability text (re-wrapped
   to the token), name and a reminder token's icon and text multiply their
   own Size sliders (`CONTENT_SCALE_KEYS` in web_render.py). The rim pieces
   are sized about the point where they meet the edge (`_rim_point()` in
   deco.py: night leaves and flower; the top leaves are pinned to the rim
   already), so they stay cut off by it at any size — the owner rejected a
   version that shrank everything as one picture and pulled the leaves off
   the rim. Content is clipped to the circle; at 100% nothing changes. The
   transform box (`metrics()` in token-tool.js) follows the same rules.
