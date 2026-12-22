# The Script Builder (/script)

The details behind the short section in CLAUDE.md. Read the part you are about
to change.

`script.html` is markup; `assets/script-builder.js` is the controller,
`assets/script-builder-view.js` the view settings and
`assets/script-builder-tools.js` the pure rules (shape, fills, analysis,
text). Read the controller's header before touching a click path — the rules
there are the reason adding a character costs well under a millisecond
instead of the two to three seconds it used to.

What shapes it:

- **On a wide screen the document does not scroll.** The shell (`.sbx-*` in
  tools.css) is a flex column on `<body>` with `overflow: hidden`; the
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
- **A saved script can move on without this tab** (another tab, another
  device, a delete). `seenVer` notes every version this tab opened or wrote,
  by content. A stored version that is none of them is somebody else's work:
  an unchanged tab takes it (`takeNewer()`), a changed one becomes "(copy)".
  A script deleted elsewhere is saved again only once it is changed.
- **A snapshot knows which script it is of** (`openKey`). `retag()` gives a
  new `libId` to that script's steps only: on the step before an import,
  undoing it wrote the old script over the new one.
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

## My Scripts on the account (`/api/my-scripts`)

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
- **A delete names the version too** (`{id, base}`): a script saved again on
  another device since is kept, and comes back as `keptScripts`. The older
  copy is always written BEFORE the row it is a copy of is replaced.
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
  (`MY_SCRIPT_IMAGES_MAX`). `freeLibraryImages()` deletes the ones nothing
  names any more (scripts, designs, pages and their history) when a script is
  deleted and when the limit is reached; a read that fails deletes nothing.

- **The roster is drawn as the character SHEET** by default, not as cards:
  one parchment per team, two columns of rows, the name opening the line and
  the ability running on from it. Two columns comes from a **container
  query** on `#sb-script`, not a media query — the panel's width is the
  reader's to set, so only the main column's own width can answer "is there
  room for two". The container is `#sb-script` and never `.sbx-scroll`: size
  containment re-anchors `position: fixed` descendants, and the night-order
  drag lifts its row with exactly that.

## The view (`View`)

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
`.sbx` block in tools.css reads them. **A new setting is one schema row
plus the CSS that reads it.**

## Shape, Random and Fill

`meta.shape` is how many of each team the script is aiming for (`SBTools`:
Standard 13/4/4/4, with Travellers, Teensyville, Big, none, or any numbers);
the default is stored as nothing, exactly as `exportIds` is. The counts strip
is a button for it (on a phone the only one) and shows `have/want` per team (green at the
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

## The icons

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

## Analyse

`SBTools.analyse(chars, ctx)` reads the roster and the controller draws it:
who acts on which night, information / misinformation / kills / protection
by tag, setup-changers and Outsider modifiers, tags and creators, warnings (no Demon, no Minion,
duplicate names, unfinished pages, no icon, nothing learns anything…) and
**the characters jinxed with someone on the script but not on it**, each with
an Add button. The jinx suggestions need the registries `start()` sets:
`setWikiChars(jinxCharIndex(allChars).byKey)` and the official name/icon maps
from roles.json — without them a jinx typed as a name resolves to nothing.
The tab is lazy like the night and jinx tabs (`analyseDirty`).

## The panel: picks, keyboard, all shown, team tools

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
- **The Grimoire takes the open script** (`doGrimoire()`, the tab beside
  Fancy Scripts and More on a phone): `/grimoire?from=builder` reads
  `botc_script` and its meta under the same account key and keeps a copy with
  the game. It hands nothing back. Its look (`meta.grimoire`, set on
  publish-script) rides share links like the rest of `SHARE_KEYS`.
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

## Peek, notes, copy as text, loading from the wiki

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
- **From this wiki**: the Import tab's search (`ToolShell.wikiPicker()` in
  tool-shell.js, shared with the Token Tool) lists the published scripts and
  collections, and a pick loads `/api/page-json`, the same export the page's
  Download JSON button saves, through the ordinary importer. Into an empty
  builder it asks nothing.

## Arrange, columns, export options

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

## The credits Fabled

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
