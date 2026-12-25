# The Grimoire (/grimoire)

The details behind the short section in CLAUDE.md. Read the part you are about
to change.

A virtual grimoire: seats in a circle, characters, reminders, deaths, vote
tokens, nominations, the night sheet. For playing in person or running a
text game. **No multiplayer**: no server, no live session, no Worker route.
A rebuild of Town Square (clocktower.live, bra1n/townsquare, GPL-3.0, Vue 2,
unmaintained) in plain JS on the wiki's look; the owner asked for it
(2026-12) and for the rules to stay exactly Town Square's.

- **`assets/grimoire-logic.js` is the rules, ported and GPL-3.0**
  (`assets/grimoire-LICENSE.txt`; its header credits Town Square). Counts per
  player count, random dealing, Travellers outside the count, alive / votes,
  majority (half the living, or half of everyone for an exile), the
  dead -> vote spent -> alive walk, night numbering among characters in play,
  which reminders are on offer, the night sheet, reading a script JSON. No
  DOM. `migration/tests/grimoire.test.mjs` runs the ORIGINAL
  `players.js` and `game.json` (unmodified, in
  `migration/tests/fixtures/townsquare/`) beside the port and compares.
  **A rule changes only with the owner's say-so**, and is then listed under
  DIFFERENCES in that file's header. New features go in grimoire.js, on top.
- **The data is the wiki's, never Town Square's** (its roster stopped in
  2023): `OfficialRoles.buildOfficialRoles` plus reminders and `setup` from
  roles.json, the card feed for wiki characters (a wiki script's own rows only,
  `loadScriptChars()`; the whole feed for a collection or a builder script), `PageRender.nightItems`
  for night positions (so a script's arranged `nightOrder` and the info
  steps are the script page's; `rankNights()` turns the list into the
  numbers the rules compare) and `PageRender.scriptJinxes` for jinxes in
  play (`jinxEdits` honoured).
- **`assets/grimoire.js`** is the page: state, drawing, windows. A role's id
  is the wiki identity (`off-imp` for an official one, `x-{id}` for a
  character only an uploaded JSON has, or one made for a single script).
  Scripts: the official editions; any published wiki script or collection
  (`?s={slug}`, `?c={id}`: the "Open in Grimoire" link beside "Fancy Sheet"
  on `/s/` and `/collection/` pages, printed by render-page.js); the Script
  Builder's open script (`?from=builder`) and My Scripts; an uploaded script
  JSON (its `_meta` night order is followed, the wiki's credits entry is
  skipped). Changing script keeps the players; a character the new script
  lacks leaves its seat.
- **A builder script is read through `BotcData.toolSession()`** (its key is
  the account's when somebody is signed in; plain `botc_script` is only a
  guest's), with its reworded abilities (`abilities`), its script-only
  characters (`ownChars`) and its export logo and background
  (`builderScript()`). **The game keeps its own copy** (`script.chars`,
  `script.meta`): the builder moves on to another script, and a game under
  way must not lose its characters on the next reload. Signed in, My Scripts
  in the picker also asks the account (`loadMine()`), for a device that has
  never opened the builder; nothing here ever writes to it.
- The search over wiki scripts and collections is tool-shell.js's
  (`wikiPages()`, `findPages()`), the same one the builder and the Token
  Tool use.
- **The game is kept in the browser** (localStorage `botc_grimoire`, role
  ids only, rebuilt against the script on load). Nothing is on the account.
  The same object is the **game file** (menu: "Save the game to a file",
  "Open a game file") and what **undo** keeps (`gameData()`; `changed()`
  pushes the previous one, 100 steps; Ctrl/Cmd+Z, Ctrl+Shift+Z / Ctrl+Y and
  two buttons beside the view button). A new script or an opened file
  empties the undo list (`forget()`): a character of another script cannot
  come back.
- **The page never scrolls** (on a screen at least 460px tall): `html`,
  `body` are locked to `100dvh` with `overscroll-behavior: none`, the table
  fills what the top bar leaves, so a swipe on a phone cannot push the board
  off the top or pull the page down to reload. The Town Square credit is at
  the bottom of the menu window instead of under the table.
- **Menus are grouped rows with icons** (`menuItem()`, `menuGroups()`, the
  `MI` line icons): each group is one joined box, what cannot be put back by
  hand is red (`gm-danger`). A seat's menu opens on its character's token,
  name and state (`.gm-who`). A vote shows one pip per vote the majority
  needs (`.gm-pips`). On a phone the top is ONE bar: view, undo, redo, the
  three sheets, the menu (`.gm-tabs-r` is the bar; the corner buttons sit on
  it). The centre panel, when busy, draws over the seats.
- **Every change moves** (the owner's ask, 2026-12). Nothing is drawn with
  `innerHTML` any more: `morph()` walks the new markup beside the old and
  changes only what differs, matching elements by `data-key` (seats `s{k}`,
  reminders `r{k}`, the centre `c-{mode}`, the hands `h-*`) and the rest by
  position. Every seat and reminder carries a key `k` of its own (`keyed()`,
  saved with the game), so a seat that moves keeps its element and its
  `left`/`top` transition glides it (shuffle, swap, move, add, remove,
  resize of the circle); a new element plays its CSS entrance once; a keyed
  element that goes fades out (`leave()`). One-off movements are the Web
  Animations API (`fx()`), which a later redraw cannot cut short:
  `arrive()` (seats dealt in round the circle, a reminder dropped on, the
  centre panel, the hands) and `react()` (a token's face turned over when
  its character changes or the view switches, staggered round the table;
  the shroud falling on a death; a glow on a revival; the panel flaring
  gold when a vote reaches the majority). The hands are their own layer
  (`#gm-hands`, `drawHands()`) and turn the short way round
  (`handDeg`). A phase change puts the phase's name over the table for a
  moment with the painted dusk or dawn (`phaseCard()`). Windows rise in
  and sink out; one drawn again with the same title is morphed in place.
  `prefers-reduced-motion` switches all of it off (`moving()`, and the CSS
  block at the end of the movement section). Rules worth keeping: a
  redraw never moves an existing board element in the DOM (that would cut
  its glide short; z-index does the stacking, reminders carry their own);
  `syncAttrs()` leaves a placed icon's style alone (see `FIT`); a picture
  that fails is remembered (`FAILED`) so a redraw does not ask again.
- **Showing a player**: "Show {character}" in a seat's menu and "Show" in
  the Bluffs tray (the three bluffs, large, under "These characters are not
  in play") turn the tokens over as they appear.
- **A timer for the day's talk** (menu: "Timer", 1 to 10 minutes): bottom
  left, a tap pauses it, the cross stops it, it rings gold at zero. Not part
  of the game: not saved, not undone (`startClock()`).
- **A note on a player** (`p.note`, up to `NOTE_MAX` 400 characters, seat
  menu: "Write a note"): the Storyteller's own, saved with the game, shown
  at the top of that seat's menu and as a small pencil mark on the token,
  never in the Town Square. "Copy the Grimoire as text" includes it.
- **Show a message** (seat menu, the main menu, key M; `openCard()` /
  `showCard()`): words (the phrases in `PHRASES`, a number, or typed) and up
  to three characters, shown large on a dark card to hold up to one player.
  Nothing of it is saved. Not offered in the Town Square.
- **Keys** (`KEYS`, listed by `?` and by "Keyboard shortcuts" in the menu on
  a device with a mouse): C, F, O the three sheets, B bluffs, V the view, M
  a message, T timer, A add seat. Ignored while typing, while a window is
  open, with a modifier and on key repeat; B and M do nothing in the Town
  Square.
- **The view is not a step of the game**: switching Grimoire / Town Square
  makes no undo step, and undo or redo keep the view showing (`snap()`), so
  an undo in front of the players cannot uncover the Grimoire.
- **A player may nominate themself**: after "Nominate", a tap on the same
  seat nominates it (Cancel in the centre, or Escape, backs out). Swap and
  Move still cancel on the same seat.
- **On a wide screen with a mouse a seat's menu opens beside its seat**
  (`beside()`, 901px and up, `pointer: fine`), on the side with more room,
  with no veil, so the table stays in view. Anywhere else it is the
  centred window.
- **A browser that will not keep the game** (`save()` failing) says so once
  and the menu's "Save the game to a file" row says it too.
- **"Hide the wiki bar"** (menu; `setFocus()`, `body.gm-focus`, kept per
  browser in localStorage `botc_grimoire_focus`): the top bar is put away
  and the table takes its room; the same row brings it back.
- **Test tables**: `migration/tests/fixtures/grimoire/*.json` are game files
  (empty, five, eight with a Baron and Drunk, twelve with repeats, fifteen
  with long names and stacked reminders, Travellers, a custom script with an
  unfinished character). `node migration/tests/browser/grimoire-journeys.mjs`
  opens each on a desktop and a phone screen (needs Playwright and a local
  server; not part of `node --test`) and checks overlaps, that the Town
  Square holds nothing private, the keys, a note, a message and a
  self-nomination. Run it after touching grimoire.js.
- **Dragging a token onto another seat moves the player there** (mouse:
  after a few pixels; touch: after a 380 ms press, so a swipe still
  scrolls). Not while a choice or a vote is going on. It is `moveSeat()`,
  the same as "Move to a seat".
- **Help, never rules** (`assets/grimoire-help.js`, the wiki's own, no DOM,
  tested in grimoire.test.mjs; the owner's call, 2026-12: the tool suggests,
  the Storyteller decides, the manual way stays). `setup()` reads the
  `[+2 Outsiders]` brackets of the picked setup characters and gives the
  counts to aim for: the worksheet under the character picker
  (`worksheetHTML()`); a setup character with no count (Drunk) reads "Your
  call"; Assign is never blocked by it. `hint()` is what a character would
  learn, shown at the top of its seat's menu in the Grimoire view only
  (`hintHTML()`): Empath and Chef so far, with a note when a Recluse or Spy
  may register otherwise or the reader is drunk or poisoned. Nothing here
  goes in grimoire-logic.js.
- **About a character** (`openAbout()`): ability, what to do on the first
  and other nights, reminders, its jinxes on this script (marked "In play"
  in the Grimoire view only) and a link to its wiki page. Opened from a
  seat's menu ("About …", Back returns to the menu) and from a name on the
  character sheet, which used to leave for the wiki.
- **"Suggest" in the Bluffs tray** fills the empty slots (`H.bluffs()`):
  good characters of the script nobody holds, at most one Outsider. One
  undo step; a slot already chosen is kept.
- **Pass the phone round** (menu; `startPass()`, `pass`): each player in
  turn presses "I am {name}", sees their own character and ability, and
  hides it for the next. For a table with one phone and no tokens. The view
  switches to the Town Square first and stays there. A character that does
  not know what it is (`UNAWARE`: Drunk, Lunatic, Marionette) is shown as
  the character the Storyteller picks before the round starts. Nothing of
  it is saved.
- **End the game** (menu; `openReveal()`): Good wins / Evil wins, then
  every seat with its character and the bluffs, with "Copy as text". It
  changes nothing in the game.
  "Reveal one by one" (`startCeremony()`, `cer`, `CER_ORDERS`: round the
  table, evil last, Demon last) shows every seat face down; Next turns the
  next one over, large, and a tap on any seat turns that one. Not saved.
- **A vote's clock** (`sweep`, `sweepTick()`): Start counts three, then the
  hand goes round; Pause / Resume, and it pauses when the tab is hidden. The
  speed (2 s, 1 s, half a second a seat; `SPEEDS`, localStorage
  `botc_grimoire_speed`) is the small line under the count before Start.
  `sweeping()` is "the hand is moving", false during the count.
- **Locks at setup** (`locking`, `reroll()`, the wiki's own, not in
  grimoire-logic.js): with Lock on, a tap locks a character; "Shuffle the
  rest" keeps the locked ones and draws the others again to the counts for
  that many players, Townsfolk giving up room first when a team has more
  locked than its count.
- **The game log** (`S.log`, `{d, n, t}`, up to `LOG_MAX` 300; menu: "Game
  log", with "Copy as text"): public facts only (deaths, revivals, last
  votes used, closed votes), grouped by phase. Every death goes through
  `setStatus()`: a player who dies while marked is recorded as the
  execution (`S.exec`), which the Undertaker's hint reads. Closed votes are
  stamped with the day and both seat keys, so the centre says when a player
  has already nominated, or been nominated, today (`today()`; exiles apart).
  It only says so; nothing is blocked.
- **Go back to** (menu, once a phase has ended): `stamp()` keeps the table
  as it stood at the end of each phase (`stamps`, up to 40, localStorage
  `botc_grimoire_stamps`, without the script). Picking one is one undo
  step. A new script, an opened file or "Clear all" empties the list.
- **Fortune Teller hint**: who reads as the Demon, the Demon and whoever
  holds a "Red herring" reminder, with a Recluse noted.
- **Cause of death** (`p.cause`, a character; seat menu of a dead player:
  "Cause of death", `openCause()`): when an ability killed a player, that
  character's icon is drawn as a small reminder on top of the shroud
  (`.gm-cause`), Grimoire view only, and named in the seat's menu and in
  "Copy the Grimoire as text". Only the Storyteller sets it; a revival
  clears it. "Causes of death: shown / hidden" in the menu (once one is
  set; localStorage `botc_grimoire_causes` `0` hides them).
- **Effect lines** (`drawLinks()`, the `#gm-links` SVG under the tokens):
  a thin line from the seat holding a character to each seat holding one
  of its reminders. Off unless asked for (the owner's condition: clean):
  pointing at a seat shows that seat's, "Show effect lines" in the menu
  shows all (localStorage `botc_grimoire_links`). Never in the Town Square
  or during a vote; it takes no clicks. Each
  line is the colour of the character that made it (`linkHue()`, a hue per
  place on the script). The menu row cycles on hover, always, off
  (`links`, `linksOff`; localStorage `botc_grimoire_links` `1` / `0`).
- **A character's steps** (`H.picks(role)`): a seat's menu offers each as
  "Pick 1 player: Poisoned until dusk"; the next taps on seats place that
  reminder (`giveStep()`, `pending.kind 'give'`), with the step's line to
  read shown in the centre. From the character's own `grimPick`, a list of
  up to three `{n: 1..3, reminder, until?: 'dusk'|'dawn', prompt?}` (the
  "On the Grimoire" box in Advanced Options, `assets/grim-editor.js`,
  mounted by both character editors; `Render.grimPickValue()` owns the
  shape, reads one bare step as a list of one, and `/api/character` runs
  it), or for official characters the short `PICKS` list in
  grimoire-help.js, offered only while the character has that reminder. It
  rides the card feed. **A reminder with an end** carries `until` and
  `at` (`phaseNo()` when placed); as a phase begins, `H.ending()` lists the
  ones whose time is up and "Ending now" OFFERS to take them off
  (Grimoire view only). Nothing is removed without the tap: the plan's
  full interpreter was not built, by the help-only rule.
- **A script's own look** (`grimoire` on a script's data, publish-script's
  "On the Grimoire" panel, cleaned in the script save; the grimoire reads
  it as `script.look`): `color` (the table, ahead of every other source in
  `paintField()`), `accent` (the table's gold: `--gm-hi`, `--gm-line`,
  `--gm-plateline`, lifted to at least 68% lightness so it reads), `paper`
  (`sea`/`rose`/`ash`/`moss`, a pale tint multiplied over the tokens'
  paper), `bg: true` (the page's `theme.background` picture on the table,
  decoded first and always under a dark veil), and `dusk` / `dawn` (40
  characters, shown under the phase's name by `phaseCard()`). Typed values
  only, never CSS. Nautical and Western in the editor only fill the boxes.
  "Plain table" in the grimoire's menu switches a script's look off on
  that device (localStorage `botc_grimoire_plain`). Sound was not built:
  the wiki has no audio uploads.
- **A claim** (`p.claim`, seat menu: "Record a claim"): what a player says
  they are, shown at the top of their seat's menu and in "Copy the Grimoire
  as text", never in the Town Square.
- **The night sheets**: the button beside the cross switches short and full
  (`ACT.growsheet`); the step now due shows its instruction even in the
  short sheet; N ticks it off.
- **Dragging a reminder onto another seat moves it to that player** (the
  same drag: mouse after a few pixels, touch after a 380 ms press). A tap
  still takes a reminder off.
- **The night sheet follows the night**: the first row not ticked off that
  a character in play wakes for is marked (`nightStep()`), its seats glow
  on the table (`.wake`), and pointing at any row lights its seats
  (`.lit`).
- **The pulsing glow never repaints** (`.wake`, `.marked`, `.nominee`,
  choosing): it runs for as long as the table waits, so it is a still
  `box-shadow` on the token and a brighter one on its `::after`, and only the
  `::after`'s opacity is animated. A state switches it on with `--halo: ''`,
  its colour is `--glow`, its speed `--beat`; `--halo: none` stops it.
- **Look**: three earlier looks were rejected; this one follows a study of
  botc.app the owner supplied (2026-12) and he asked for it to be followed
  completely. Three surfaces: the field, which is the Fancy Scripts back
  cover's damask (`assets/grimoire/damask-v1.webp`, a tile that joins
  itself, repeated at 1250px so the pattern reads small, blended over
  `--gm-field`, with the edges shaded by an inset shadow, `--gm-edge`) in the
  colour of the script being played (`paintField()`: the script's `theme.bgColor`, else the
  main colour of its logo (`logoHue()`), else `accent` or `panel`, an
  official edition's own colour, else the wiki's purple; near-black,
  near-white and grey are passed over (`real()`); only
  the hue is taken, the field is always dark; the owner's ask), warm
  paper for what carries information (tokens, the sheets), near-black for
  windows that come and go (`--gm-temp`). What stays on the table is the
  tokens' paper (`--gm-parch`, the owner found white off) edged in bronze:
  name plates, the phase bar, the corner buttons, the rows of the menu and
  the script list, and the side tabs (gold when open) are all compact boxes
  with one thin bronze line round the outside and slightly rounded corners
  (the owner's call, 2026-12, to save room; ribbons with cut ends and an
  inner line were tried before); the sheets are the same paper with a bronze
  edge and open below the corner buttons. A dead player's token is greyed
  and darkened under its shroud; an unused vote is a paper dot on the shroud. Nothing is black: the owner asked
  for dark purple wherever black was (`--gm-black` is `#1c0d2e`; plates,
  windows, the shroud and shadows all use it). Seat 1 is at twelve
  o'clock, clockwise. **Right edge**: tabs Characters / First Night / Other
  Nights; a press opens the short index, a second the full sheet, a third
  closes (`sheet`, `drawPaper()`); night sheets are a checklist between Dusk
  and Dawn. **Left edge**: Bluffs and Fabled trays. On a phone (640px and
  under) the tabs leave the sides so the seats can spread to the edges: the
  three sheets are a joined strip in the top bar between the view strip and
  the menu, Fabled and Bluffs sit in the bottom-left corner, and the centre
  (logo, name, flourish, counts, the line-art logo) is drawn smaller. The centre's
  counts are one number per team in the team's colour with a thin rule
  between them (Travellers only when there are any). Top left is the view
  (Grimoire / Town Square, which draws blank tokens and nothing private) joined
  with undo and redo in one strip flush in the corner, top right the menu, bottom right the phase (`S.day` + `S.isNight`:
  Setup, First Night, First Day, Night 2…) and the alive count. **The centre
  is the current event** (`centreHTML()`): the setup prompt, a choice in
  progress, a vote ("Execution" or, for a Traveller, "Exile", "Majority is N
  votes", Start sends the clock hand round a seat a second, Mark, Close), or
  when idle the script's own logo (`logo`, else `header`), with the
  script's name under it unless the owner ticked "Hide the script name" (`hideTitle`) or the logo says it (`logoSaysName()`: a text
  reader, tesseract.js in `assets/grimoire/ocr/`, loaded on first need with
  its engine and data from cdn.jsdelivr.net, looks for a word of the name;
  failing that a logo 1.4 times wider than tall counts as lettering; kept
  in localStorage `botc_grimoire_logos`; 43 of the wiki's 51 readable
  logos right, the misses all a name shown twice), or just
  the script's name over the line-art logo (a logo that will not load falls
  back the same way). The clock hands are artwork the owner
  supplied (2026-12), cut out and shaded gold: `hand-long-v1.webp` and
  `hand-short-v1.webp` (`HANDS` holds each one's pivot and shape). In a
  vote the short hand points at the nominee and the long one at the
  nominator, then goes round once Start is pressed. The sheets' divider is
  `divider-v1.webp`. **Click map**: nameplate renames,
  the middle of a disc opens that seat's menu (only what applies now), the
  top of a disc is the shroud, the dashed circle towards the centre (shown only by the
  seat the pointer is on; touch uses the seat menu) adds a
  reminder; every one of them is also in the seat menu, for touch and
  keyboard. Pickers are dark windows: 64px tokens, a halo in the team's
  colour on a selected one, counts per team down the left, tabs and a search
  box (`openPicker()`). Type: Dumbledor2 for short titles and buttons, IM
  Fell English for prompts, Trade Gothic 16/21 for rules text. The
  owner picked three things from the plan's mock-ups (2026-12), which are
  the grimoire's own exception to the wiki's square, flat rule: buttons
  (`.gm-btn`) are shaded top to bottom with 12px corners, steel by default,
  gold for the main action, purple for a second one; name plates are a dark
  see-through box with pale lettering and a thin gold line; a seat's token
  has one thin dark line and two shadows (a pale paper rim was tried and
  taken off: it did not match the token's own outline). He turned down the
  lighter table with a glow in the middle: the field stays as it is.
  Escape closes the newest thing; reduced motion switches at once.
  Page-local CSS in grimoire.html (`gm-*`); the same in both themes, so every
  colour is a `--gm-*` value marked `/*keep*/`. **The token art is the Token
  Tool's own**, in 300px copies under `assets/grimoire/` (frame, first-night
  and other-night leaves, one top-leaf picture per reminder count up to six,
  the setup flower, the reminder token), each a full-token layer made by
  calling deco.py's own placing functions on an empty canvas. `tokenHTML()`
  stacks them and curves the name along the bottom on the shared `#gm-arc`
  SVG path. The files are cached for a year: a changed picture takes a new
  `-v2` name. The rest of the art is from the Fancy Scripts decoration pack
  (the owner's ask, 2026-12), in small copies under
  `assets/grimoire/`: the painted Dusk, Dawn, Minion and Demon icons on the
  night sheets, the shroud banner on a dead player, the sheets' divider, a
  garland closing the character sheet, the flourishes under the script's
  name, the edition skulls in the centre for the three official editions
  (`EDITION_LOGO`), the Good, Evil and custom-note reminders' icons (`rem-good-v1.webp`,
  `rem-evil-v2.webp`, `rem-note-v1.webp`: two gloves, the evil one turned
  thumb down, and a quill, the
  owner's files), the night markers the wake-order numbers sit in
  (`night-marker-v1.webp`, the owner's file; blue number first night, red
  the others), and on the field faint clouds (gone at night). Leaves, books and a
  candle on the field were tried and taken out (the owner's call): do not
  put them back without asking. **The wiki's logo is line art**
  (`logo-lines-v1.webp`, traced from `assets/logo/hero.webp`), drawn large
  and faint behind the centre of the table whenever no script or edition
  picture is shown there. Nothing of Town Square's own artwork or fonts is
  used. Seats are placed on an ellipse, spaced evenly along its edge rather
  than by equal angles (`seatAngles()`), and shrunk until none touches its
  neighbour (`measure()`); reminders run from a token towards the middle and stop at the
  centre block, short of another seat's reminders and clear of the
  wake-order numbers. A run too short there first tries other angles still
  facing the middle (`clearRun(true)`), then straight up or down (`plan()`),
  then side by side or at another angle, then free spots picked one at a
  time nearest the token (`scatter()`), and only then overlaps. What counts
  as in the way is measured from the page: each piece of the centre (logo,
  name, flourish, counts) is its own box (`centreParts()`, so the corners
  beside the counts are usable), and each name plate its drawn width
  (`plateW`); a change in either lays the reminders out again.
  Every question is an in-page window (`ask()`, `sure()`), never
  `prompt()`/`confirm()`.
- Not built yet: playing your own drafts, an image of the Town Square,
  games kept on the account.
