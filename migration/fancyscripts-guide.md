# Fancy Scripts (/fancyscripts)

The details behind the short section in CLAUDE.md. Read the part you are about
to change.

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

## How the modules fit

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
  `data-fs-handle="<the same id>"` resizes it. select.js draws four corner
  grips round whatever is selected (`placeGrips()`, an overlay in the
  preview, since an `<img>` holds no children; rows and the ribbon get
  none), and a resize scales the element's one size field
  (`sizeModel()`: an element's scale, a sticker's width or type size, a
  back-cover word's size, a character's icon scale) by the pointer's
  distance from the element's centre over where it started. It reports deltas in sheet units (dx in % of
  width, dy in % of height — which is the same thing as em) and knows
  nothing about the model; select.js's `elementModel()` maps an id to its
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
- **The page itself** is a set of small modules round **`app.js`**, which only
  boots and wires them: `state.js` (the open design), `page.js` (layouts, page
  tabs, render, undo/redo, zoom), `cards.js` / `panels.js` / `controls.js` /
  `colorpicker.js` (the settings cards, the Elements / Characters / Back
  panels, the bound controls), `select.js` (selection and dragging),
  `picker.js` (the wiki script search), `projects.js` (loading, design files,
  the design saved with a page), `sync.js` (autosave and the account's copy),
  `uploads.js` (uploads too big for localStorage, kept in IndexedDB; the
  stored design is marked `slim` and never replaces a complete copy),
  `export.js` and `messages.js`. Wording in a new module is found by
  /text-editor through the imports.
  `window.FancyScripts` is a small console/harness
  handle (`options()`, `patch()`, `load()`, `page()`, `select()`,
  `render()`, `layouts()`, `workerActive()`).

## The element model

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

## The night order sheets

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
below `NIGHT_SPLIT_BELOW` (0.6, page.js) each night gets its own page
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

## The script sheet is always one page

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

## Page shape (`options.pageRatio`)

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
  `PAGE_EM` (U stays 16.56px), and page.js calls it at the top of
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

## A sheet fills its page, at both ends of the range (`FIT`)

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

## The night columns style (`columns.js`)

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

## One set of controls for the three script sheet styles

The owner asked for the controls to work the same in every style (2026-11).
So the Title, Layout, Colours, Fonts and Background cards are ONE set for
classic, app and columns, and every control shown does something in the
style on screen:

- **A look setting is stored per style.** `STYLE_LOOK` in script.js names
  where a style keeps a shared key when it is not the classic top-level one
  (`app.fontText` for the app's ability font, `cols.nameCase` for the night
  columns'); `lookPath(style, key)` answers it and `withLook(options, style)`
  lays a style's look over the options for a renderer. In page.js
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

## The app view (`appview.js`)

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
- **The layouts keep the classic shapes** select.js reads: a sheet page's
  sections carry `left`/`leftHeights`/`topPx`, a night page's columns carry
  units with `hEm`, so `reorderFront()` and `reorderNight()` need only know
  the app view is one column. `layout.style === 'app'` is how page.js picks the
  renderer and skips `fitTitle()`/`fitListPage()`.
- **The ribbon recolour is cached per colour now** (`sidebarTint.done`, four
  deep, newest request first), because a navy classic sheet and a red app
  night sheet can be in one design, and one slot had the two pages recolour
  over each other on every render. `appendRibbon()` in sheet.js draws the
  ribbon for every style (`side: 'right'` for the ribbon-style night and
  jinx pages; it wipes an adopted canvas's style first, because one colour
  can be a left strip and a right one in the same design); `ribbonReady()`
  lets an export wait for a page's colour, since the PDF renders pages the
  preview may never have shown, and export.js asks it for a ribbon-style page's
  colour too (`nightRibbonColor()`).
- The app night sheet had an opt-in "Footer lines and badge"; it went with
  the night sheets' footer and badge when the owner asked for both off.
  `appFooter` is a retired key like the others. The app view honours the
  "move every icon" sliders like every other style.
- The controls column is `min-width: 0`: a select with a long option ("The
  script's own background image") otherwise set its width on a phone and
  pushed the whole page sideways once a card holding one was open.

## Every gap between elements was halved (2026-11)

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

## A character in a top corner, and the skull on every style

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

## Bootlegger rules at the top, and the title moved left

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

## Saved with the script (`/api/fancy-design`)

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
- **A save names the version it was opened from** (`base`, the `savedAt`):
  409 `conflict` when another editor saved since, and `force: true` replaces it.
- Capped at `FANCY_DESIGN_MAX` (8 MB: uploads ride inside). Purging the page
  deletes the file, or a new page on the slug would open with it.
- **A saved design is shown to every reader, and its uploads end up inside
  CSS** (`@font-face … url()`). So the save keeps only `assets` and `fonts`
  values that are plain base64 `data:` URLs (`FANCY_DATA_URL`) under plain
  keys, and the page refuses anything else again when a design is loaded
  (`isDataUrl()` / `registerFont()` in state.js). The POST is answered inside
  the POST gate, after the suspended-account and wiki-lock checks; only the
  GET is dispatched early.

## Designs on the account (`/api/my-designs`)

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
- **The browser's side** (`cloud*` in sync.js). `botc_fancy_cloud` holds the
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

## Three ticks from the comparison with botc.letshare.fun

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

## The PDF keeps its text (`exportOpts.pdfMode`)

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

## The page frame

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

## The watermark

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

## The Bootlegger tick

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

## Art from the decoration pack (`decor/`)

`ART_CHOICES` in script.js lists ready-made art per element: the skull, the
section dividers, the classic sheet's foot garland (`garland`, new with
this), the app view's foot flowers (`appGarland`) and its night corner art.
`makeArtPicker()` in controls.js draws each list as a grid of pictures, in the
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

## Everything else worth knowing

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
  `sidebarContrast` ("Pattern strength", 0.75 by default, in every style) softens the damask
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
  hex box + recent swatches in colorpicker.js), because `<input type="color">` on
  Android Chrome is a grid of ~20 preset swatches with no free choice — the
  one surface the owner reviews from. The density sliders are never
  disabled — under auto-fit they display the solved density ("auto · 96%")
  and dragging one unticks auto-fit; a disabled slider just read as broken.
  Double-clicking a slider's label resets it, and every settings card ends
  in a "Reset this card" that puts back only the option paths that card
  bound (`beginCard()` / `endCard()` in controls.js collect them through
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
  full height) and `sidebar-shade.webp`, the parchment frame's shading as a
  black overlay whose alpha is 1 minus that column's normalized luminance.
  They were one baked composite at first, which pushed a hard left-to-right
  lightness ramp through the ribbon (measured 9 → 27 luminance): nearly
  invisible in navy, an obvious band in any other colour. So the shading is
  now the `sidebarShade` option, **0.35 by default** (0 is a solid, even strip); at
  1 it reproduces the old composite exactly, because drawing black at
  opacity IS the multiply that baked it. The overlay element is only created
  when the option is above 0. It was a 1.6 MB PNG until the default needed
  it; the WebP is 0.5 MB. The divider (`divider-taper.png`) is generated to the official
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
  trident isn't even red in that set). Jinxes are NOT in roles.json; they come
  from the site's own `assets/official-jinxes.json`, the list /jinxes and the
  script pages use. Jinx icons show beside the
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
  disagree with the page. The Script Builder's "Fancy Sheet" button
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
  unseen), `seedBackColor()` in page.js copies `sidebarColor` into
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
  - **Every html-to-image capture takes its options from `captureOpts()`**
    (export.js), which carries the two below.
  - `includeStyleProperties` is every property the browser lists except the
    `--variables` (`realProperties()`, util.js). The library copies them all
    onto every node, and the wiki's colour table was two thirds of them. Do
    not cut it to a list kept by hand: a list goes stale when a renderer uses
    one more property, and the picture is wrong with no error.
  - `includeQueryParams: true`. The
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
