/* Fancy Scripts ("The Grimoire Press") — the engine.
 *
 * Turns official script-tool JSON into the data the renderers draw:
 * parsing, team grouping, sorting, typography, the night order and the
 * calibrated sheet geometry — plus the OPTION MODEL every page shares
 * (DEFAULT_OPTIONS and the DEFAULT_* groups), the presets, the font
 * registry and the element registry the drag layer works from. Ported from
 * the handoff's React + TypeScript app to plain ES modules — the wiki has no
 * build step and no framework.
 *
 * No DOM access anywhere in this file: it is data + string work, checkable
 * with `node --input-type=module --check` and unit-testable with plain node.
 * The official roster is handed in through setOfficialRoster() (roles.json,
 * assets/official-jinxes.json and assets/night-order.json), never
 * fetched here — same contract as official-roles.js.
 *
 * EVERY number in SHEET and NIGHT is calibration. SHEET was reverse-measured
 * from an official-style reference render ("Harold Holt's Revenge",
 * 1080×1440) as fractions of the sheet, then re-trued against the generator
 * family's own CSS (JohnForster/botc-fancy-script-generator). NIGHT was
 * measured the same way off the owner's reference night sheets ("Blending
 * In", 903×1225), and NIGHT_RIBBON off the second set ("Valley of Shadows",
 * 1414×2000). Vertical unit: 1 em = 1% of sheet height; horizontal
 * positions are % of sheet width. Change one value at a time and compare
 * against a known-good render — nothing in here is a guess, including the
 * ones that look like one.
 */

export const SHEET = {
  ratio: 4 / 3, // height / width — the trim is exactly 3:4
  // vertical grid
  contentTop: 9.36, // first row top
  contentBottom: 86.23, // content must end above this (garland starts 89.25)
  bottomNoGarland: 92.4, // …or, with the garland set to None, above the footnote
  rowPitch: 5.734,
  rowIcon: 4.9,
  sectionGap: 0.38, // halved from 0.763 (the owner asked for every gap between elements halved, 2026-11)
  rowTail: 0.75, // em under a row's last ability line (1.05 before the gaps were halved)
  rowIconPad: 0.175, // em under a row's icon (0.35 before)
  nameTop: 0.9, // name offset within a row
  abilityTop: 2.31, // ability first-line offset within a row (2.5 before the gaps were halved)
  abilityLine: 1.24, // ability line pitch
  nameSize: 1.318, // wrap-fidelity correction: reference names are 5.2% narrower
  abilitySize: 1.031, // wrap-fidelity correction: reference abilities are 3.6% wider
  jinxSize: 2.185,
  // horizontal grid
  col1IconX: 12.25,
  col2IconX: 51.45,
  textOffsetX: 7.167, // text left, relative to icon x (7.8 before the icon-to-text gap was halved)
  textWidth: 31.273, // 30.64 + what the icon gap gave up, so the column ends where it did
  // sidebar
  sidebarX: 0.967,
  sidebarY: 0.725,
  sidebarW: 7.788,
  sidebarH: 98.54,
  labelSize: 1.43, // 4mm at 210mm print width
  // the label shrinks to fit its band; this is as small as it may get.
  // A one-row TRAVELLERS band cannot hold the official size whatever we
  // do, but a label small enough to read as a smudge is worse than one
  // overhanging into the dead ribbon of the section gap. 2mm at print.
  labelSizeMin: 0.72,
  // header / footer
  titleCX: 56.07, // title text horizontal centre (between skull and right swirl)
  titleCY: 6.66,
  // header decor (skull + flourishes), positions measured from the reference trim
  skullX: 17.5, // % width
  skullY: 2.0, // em
  skullW: 15.5, // % width
  skullH: 7.8, // em
  flLX: 8.787,
  flLY: 5.32,
  flLW: 9.956,
  flLH: 3.204,
  flRX: 80.048,
  flRY: 5.32,
  flRW: 17.453,
  flRH: 3.295,
  footnoteCX: 53.21,
  footnoteTop: 95.03,
  footnoteLine: 1.15,
  // a page without the title band (page 2 of a long script, or the header
  // switched off) starts its first section here instead
  bareTop: 5.2,
};

/* ── how a sheet that does not fill its page is settled ─────────────────
   Unlike everything in SHEET, none of these is a measurement: they are the
   policy for the two ends of the range, where the auto fit on its own goes
   wrong.

   A SHORT script (a teensyville, a set of six) used to be dealt with by
   growing the type until it filled the page, half as big again at the cap.
   That reads as a poster rather than a script sheet, and it did not even
   fill the page: the icons are capped by the text gutter, so past about
   1.2 they stop keeping up with the names beside them and the rows go
   text-heavy. So growth stops at growMax, and what is left over is dealt
   out as SPACE — the rows and the gaps between sections stretch, up to
   spreadMax of their natural height — with whatever is still left after
   that split above and below the block, a little above centre.

   A LONG script gets the same treatment per page once its page count is
   settled, which is what stops the last sheet being a third-full
   straggler under a packed first one. */
export const FIT = {
  growMax: 1.25, // the most the auto fit may grow the reference pitch
  spreadMax: 1.7, // the most the rows and gaps may stretch to take up the rest
  topShare: 0.42, // of the space still left over, the share that goes above
  /* ...except on a night list, where that share is capped. A sheet is a
     framed page and a block sitting off its centre reads as laid out; a
     night list is a list under a heading, and a hand's breadth of nothing
     between "First Night" and Dusk reads as a fault. A first night can be
     four rows (Dusk, the two info steps, Dawn) on a script whose roster is
     fifty, so this is not a rare shape. */
  listTopMax: 1.6, // em
  /* The ribbon-style night sheet has no title over the list (the title is
     on the ribbon), so nothing reads as a gap above a short list and it is
     centred instead. And a short list may grow further than the script
     sheet: a first night of six steps at 1.3x filled its page only by
     leaving a hand's breadth between every row, and the rows floated. A
     night sheet is read at the table, often in poor light, so larger type
     is the better way to take up the room; the spacing does the rest.
     Bars stay their own height; only the space between them grows. */
  listGrowMax: 1.6,
  listSpreadMax: 2.2,
  // the jinx page: a few rows are set larger and kept together
  jinxGrowMax: 1.75,
  jinxSpreadMax: 1.15,
};

/* CSS pixel size of the rendered sheet (3:4, matching the reference trim
   595.57 × 794.05 pt) and the em unit in px. */
export const SHEET_W = 1242;
export const U = (SHEET_W * SHEET.ratio) / 100; // 16.56px, whatever the page shape
/* The page can be made longer (options.pageRatio, height / width), or a
   little shorter for US Letter. The em
   stays the same size, so a longer page has more em, PAGE_EM of them, and
   everything measured from the foot moves down with it (foot()). These are
   live bindings: setPageRatio() changes them for every importer, and
   app.js calls it before each layout. */
export let SHEET_H = Math.round(SHEET_W * SHEET.ratio); // 1656 at 3:4
export let PAGE_EM = 100;
/* [height / width, label, the PDF paper it fills (a PAGE_FORMATS key)].
   Letter is the one shape shorter than 3:4, and the shortest allowed. */
export const LETTER_RATIO = 11 / 8.5;
export const PAGE_SHAPES = [
  [4 / 3, '3:4 (official)'], [LETTER_RATIO, 'Letter (8.5 x 11 in)', 'letter'], [Math.SQRT2, 'A4', 'a4'], [1.5, '2:3'], [16 / 9, '9:16'], [2, '1:2'],
];
export function setPageRatio(r) {
  r = Math.min(2.2, Math.max(LETTER_RATIO, Number(r) || SHEET.ratio));
  SHEET_H = Math.round(SHEET_W * r);
  PAGE_EM = SHEET_H / U;
}
/* an em measured on the 3:4 page from its top, for something that sits at
   the page's foot: the same distance from the bottom on a longer page */
export const footEm = (em) => em + PAGE_EM - 100;
/* reference trim in PDF points, for the PDF page size */
export const TRIM_W_PT = 595.57;
export const TRIM_H_PT = 794.05;

/* PDF page formats the export can lay the sheet onto. 'trim' is the sheet's
   own 3:4; the paper sizes centre the sheet with equal margins (the sheet
   keeps its aspect — a 3:4 sheet on A4 leaves a little top/bottom room). */
export const PAGE_FORMATS = {
  trim: { label: 'Sheet size', w: TRIM_W_PT, h: TRIM_H_PT },
  a4: { label: 'A4', w: 595.28, h: 841.89 },
  letter: { label: 'Letter (8.5 x 11 in)', w: 612, h: 792 },
  a3: { label: 'A3', w: 841.89, h: 1190.55 },
};

/* ── the night order sheet ───────────────────────────────────────────────
   Calibrated from the owner's reference night sheets (see the header).
   Same units as SHEET: em = 1% of sheet height, x in % of sheet width. */
export const NIGHT = {
  titleX: 3.3, // "First Night" left edge
  titleCY: 6.9, // its vertical centre
  titleSize: 2.7, // em (Dumbledor)
  logoRight: 3.6, // % width from the right edge
  logoCY: 5.9,
  logoMaxH: 5.4, // em
  logoMaxW: 30, // % width
  listTop: 11.8, // first row top
  listBottom: 95.2, // rows must end above this
  iconX: 2.35, // % width
  iconSize: 3.55, // em
  textX: 8.05, // % width — name + reminder left edge
  textRight: 3.1, // % width from the right edge
  nameSize: 1.44, // em (Goudy bold)
  nameTop: 0.15, // within the row
  textTop: 1.62, // reminder first line top
  textSize: 1.04, // em (Trade Gothic)
  textLine: 1.2, // reminder line pitch (em)
  rowMin: 3.92, // one-line row pitch (name + one line + gap)
  rowGap: 0.95, // added under the last text line
  // the two-column layout (both nights on one page): each column is a
  // narrower copy of the single-column grid
  colGap: 2.4,
};

/* ── the app view ────────────────────────────────────────────────────────
   The official app's own script view, as a second style for the script
   sheet and the night sheets: one column, a red damask ribbon with the
   team names turned up it, and each character as icon, name, a coloured
   bar and the ability. Measured off the owner's screenshots of the app
   (the script view at 793×1133, the night views at 1024 wide) and scaled
   by WIDTH onto this sheet, so the ability column wraps where the app's
   does. Same units as SHEET: em = 1% of sheet height, x in % of width. */
export const APP_SHEET = {
  sidebarW: 7.6, // the ribbon, sheet edge to here
  labelCX: 3.72, // the turned team names' centre line
  labelSize: 2.13, // em, the app's serif capitals
  labelPad: 0.66, // em at each end: a short team grows to hold its name
  iconCX: 12.5,
  iconSize: 4.54, // em
  nameX: 15.36, // 16.39 before the icon-to-name gap was halved
  nameW: 13.87, // the name column, to just short of the bar (gap to the bar halved)
  nameSize: 1.84, // em (Trade Gothic Bold Condensed; the app sets 1.665, larger reads better on paper)
  nameLine: 1.02, // × nameSize, for a name that wraps
  barX: 29.7,
  barW: 0.378,
  textX: 30.93, // 31.78 before the bar-to-text gap was halved
  textRight: 93.02, // bounded by where ten of the app's abilities wrap
  textSize: 1.475, // em (Trade Gothic)
  textLine: 1.655, // em
  rowMin: 3.13, // em, a one-line row (3.55 before the space between icons was halved)
  rowPad: 0.235, // em under a taller block
  sectionGap: 0.57, // em between teams, halved from 1.14; the rule sits in the middle
  dividerX0: 2.5, // the rule starts on the ribbon…
  dividerX1: 95.5, // …and fades out here
  titleCY: 4.07,
  titleMaxH: 5.39,
  titleMaxW: 67,
  logoMaxH: 8.6, // em, a logo (the app's text title is smaller)
  titleSize: 4.6, // em, the text title when the script has no logo
  authorGap: 0.175, // em between the title and the author credit
  authorSize: 1.2,
  contentTop: 6.98, // first row top under the title
  bareTop: 3.2, // first row top on a page without the title
  contentBottom: 88.6, // the parchment's garland starts at 89.25
  bottomNoGarland: 92.6, // with the garland set to None: above the footnote
  footnoteCX: 53.21, // inside the garland's oval, where the classic sheet sets it
  footnoteTop: 95.0, // the paper sits 4% higher in the app view (elements.js)
  footnoteSize: 1.22,
  footnoteLine: 1.3,
  garlandW: 72, // an uploaded garland across the foot of the sheet
  cornerW: 24, // % of the width, a top corner's box (a character or the Bootlegger rules)
  garlandH: 9.5, // em
};

export const APP_NIGHT = {
  sidebarW: 8.2,
  iconCX: 13.09,
  iconSize: 4.69, // em
  nameRight: 32.13, // names are set flush right against the bar
  nameSize: 1.758, // em (Trade Gothic Bold Condensed)
  nameLine: 1.02,
  barX: 33.4,
  barW: 0.293,
  textX: 34.96,
  textRight: 93.6, // short of the parchment's burnt right edge
  textSize: 1.139, // em (Trade Gothic)
  textLine: 1.245, // em
  dotLine: 1.83, // em, a line carrying a reminder disc is taller
  dotSize: 1.48, // × the text size
  rowPitch: 4.834, // em: every step the same height, as in the app
  rowPad: 0.5,
  listTop: 2.12, // first row top
  titleTop: 2.4, // the optional page title (the app has none)
  titleSize: 2.6,
  logoGap: 1.2, // em between the last step and the script's logo
  logoMaxH: 8, // em (a trimmed logo; 5.4 drew it small)
  logoMaxW: 70,
  logoNameSize: 4.4,
  listBottom: 95.6, // the list (and the logo after it) ends above this
  decorRight: 1.4, // the corner art at the top right
  decorW: 17.6,
  decorMaxH: 8,
  colGap: 2.4,
};

/* The night columns style (columns.js): the owner's own Photoshop sheets
   (Axiom of Logic, No Greater Joy, Laissez Un Where?, Golden Dawn). A damask
   column down each edge carries the night order, first night on the left
   and other nights on the right, as a stack of icons under its label; the
   title and logo across the top; then each team under a heading with a rule
   running from it, its characters in a grid of icon + name + centred
   ability. Measured off the 1500x2100 files: x in % of width (px / 15),
   y in em (px / 21), sizes in em (px / 20). */
export const COLUMN_SHEET = {
  colW: 6.4, // each edge column, % of the width
  colRule: 0.45, // the black edge on its inner side, % of the width
  labelSize: 1.2, // FIRST NIGHT / OTHER NIGHTS, em
  labelGap: 0.4, // em between the label and the first icon
  nightMargin: 1.5, // em kept clear at the top and foot of a full column
  nightIcon: 4.1, // em, at most
  nightPitch: 4.4, // em between icon tops, at most (4.7 before the gaps were halved)
  // the header is one fixed, modest size on every script (the owner's call:
  // the same sheet every time beats the biggest title), and the grid gets
  // the room the PSDs gave it
  titleTop: 0.9,
  titleX0: 9, // the title's box when there is a logo beside it…
  titleX1: 60,
  logoX0: 62, // …and the logo's
  logoX1: 91,
  logoBottom: 10.6,
  titleSize: 6, // em, the title at most this big
  authorSize: 1.3,
  authorGap: 0.1, // em between the title's foot and the author line
  headerGap: 0.2, // em between the header's foot and the first heading
  paperZoom: 1.04, // the parchment, zoomed so its left frame and gold edge sit under the column
  paperBand: 1, // % of the width: the gold edge past the frame, also hidden
  contentTop: 11.6, // the first heading's top
  contentBottom: 95.6, // above the footnote
  contentX0: 7.6, // the grid, between the columns
  contentX1: 92.4,
  headX: 7.9, // a team heading's left edge
  headSize: 2.5,
  headBand: 2.85, // em, the heading and the room under it (the room halved)
  ruleH: 0.62, // the divider art's height at density 1 (the classic sheet's is 0.5)
  sectionGap: 0.4,
  rowGap: 0.55, // em under every grid row
  spreadEm: 4, // em at most added under a row or between teams when there is room
  topShare: 0.15, // of the room still left after that, the share above the first heading
  iconGap: 0.3, // % of the width between an icon and its text
  soloW: 66, // % of the width, a lone character's cell
  iconMaxShare: 0.3, // an icon is at most this share of its cell's width
  iconYield: 0.7, // ...and gives up width down to this share of itself for a long name
  // per grid width: icon, name, ability (em) — fewer columns, bigger type
  cell: { 3: [8.2, 2.0, 1.35], 2: [9.4, 2.2, 1.55], 1: [12.5, 3.0, 2.0] },
  abilityLine: 1.2, // × the ability size
  nameLine: 1.15,
  footnoteRight: 8, // % in from the right edge
  footnoteTop: 97.1,
  footnoteSize: 2.0,
  garlandW: 76, // % of the width, a garland picked for the foot
  garlandBottom: 86, // the rows' floor over an uploaded garland (its shape is unknown)
  ovalFootSize: 1.2, // the footnote in a garland's oval, as the classic sheet sets it
  ovalFootLine: 1.15,
  cornerW: 22, // % of the width, a top corner's box (a character or the Bootlegger rules)
};

/* how many characters across a team's grid is: the sheets put a lone
   Demon full width, two or four in pairs, everything else in threes */
export function columnsFor(n) {
  if (n <= 1) return 1;
  if (n === 2 || n === 4) return 2;
  return 3;
}

/* Which column each of a team's n characters goes in, as lists of their
   indexes. Five in three columns: 'across' fills row by row, so the
   columns hold [0 3] [1 4] [2]; 'down' fills column by column, the first
   columns one longer: [0 1] [2 3] [4]. The character order (sortMode: SAO
   and the rest) is the sequence; this is how it flows into the grid. */
export function columnLists(n, cols, order) {
  const lists = Array.from({ length: cols }, () => []);
  if (order === 'down') {
    for (let k = 0, i = 0; k < cols; k++) {
      const cnt = Math.floor(n / cols) + (k < n % cols ? 1 : 0);
      for (let j = 0; j < cnt; j++) lists[k].push(i++);
    }
  } else {
    for (let i = 0; i < n; i++) lists[i % cols].push(i);
  }
  return lists;
}

/* is this team's grid balanced (every column ending on one line)? A design
   saved when it was one switch for the whole sheet stored `true` */
export function balancedTeam(options, team) {
  const b = options && options.colBalance;
  return b === true || !!(b && typeof b === 'object' && b[team]);
}

/* a team's own size (icons, names and abilities together), 0.5 to 1.6;
   1 for a team with no slider set */
export function teamSize(options, team) {
  const v = Number(options && options.colTeamSize && options.colTeamSize[team]);
  return v > 0 ? Math.min(1.6, Math.max(0.5, v)) : 1;
}

/* the team heading inks on the owner's sheets */
export const COLUMN_HEAD_INK = {
  townsfolk: '#0064ac', outsider: '#0a3e64', minion: '#640a0a', demon: '#d00000',
  traveller: '#5a3e88', fabled: '#8a6d1f', loric: '#3d6b35',
};

/* The ribbon style, the default night sheet: measured off the owner's
   second set of reference sheets ("Valley of Shadows", 1414×2000, A4) and
   carried onto this 3:4 page as fractions of the width (x) and of the
   height (em). Each row is the icon, the name set RIGHT-aligned against a
   thin bar in the team's colour, and the reminder beside the bar, its
   second line indented; the bar, the name and the icon are all centred on
   the reminder. The title runs down a damask ribbon on the right edge and
   the script's logo sits at the foot of the page, bottom right, with the
   list wrapping short around it. */
export const NIGHT_RIBBON = {
  ribbonW: 6.0, // % width: the ribbon down the right edge (5.7% on A4)
  edgeW: 1.0, // % width: the torn paper edge laid over its left side
  titleTop: 7.2, // em: the first letter of the ribbon title
  titleSize: 2.55, // em (Dumbledor, upright)
  titleSpacing: -0.2, // em: upright letters advance a whole em without it
  titleMin: 1.1, // em: as small as a long title may shrink
  listTop: 3.2, // em: first row top
  listBottom: 97.2, // em: rows end above this
  iconX: 2.7, // % width: the icon's left edge
  iconSize: 3.75, // em
  /* the name column: it starts nameGap past the icon and is as wide as the
     longest name on the script's night sheets, between nameMin and nameMax
     (the reference's, which ends the names at 21.4% of the width); a name
     longer than that is set smaller. All four scale with the type. */
  nameGap: 0.8, // % width
  nameMin: 5, // % width
  nameMax: 14, // % width
  barGap: 1.1, // % width from the names' end to the bar
  barW: 0.3, // % width (never under 2px)
  textGap: 1.15, // % width from the bar to the reminder
  textRight: 1.5, // % width kept clear between the reminder and the ribbon
  hang: 2.6, // % width: the indent of a reminder's second and later lines
  nameSize: 1.62, // em (Goudy bold)
  textSize: 1.08, // em (Trade Gothic)
  textLine: 1.36, // em: reminder line pitch
  barMin: 3.1, // em: the bar beside a one-line reminder
  rowGap: 1.0, // em between one bar and the next
  logoRight: 1.4, // % width in from the ribbon's edge
  logoBottom: 1.6, // em up from the foot of the page
  logoMaxW: 24, // % width
  logoMaxH: 16, // em
  logoClear: 1.2, // % width / em the list keeps clear of the logo
  colGap: 2.6, // % width between two columns
  twoColScale: 0.72, // a column of two squeezes the icon-to-text run this much
};

/* The non-character steps of a night, in the wording the official printed
   night sheets use (Dusk and Dawn as the "Valley of Shadows" reference
   prints them). Positions come from
   assets/night-order.json's `meta` list when it is handed in; these are the
   fallbacks so the steps still appear without it. */
export const NIGHT_STEPS = {
  dusk: {
    id: 'dusk', name: 'Dusk', icon: 'dusk', firstNight: 0, otherNight: 0,
    text: 'Check that all eyes are closed. Some Travellers & Fabled act.',
  },
  minioninfo: {
    id: 'minioninfo', name: 'Minion Info', icon: 'minion', firstNight: 19, otherNight: null,
    text: 'If there are 7 or more players, wake all Minions: Show the *THIS IS THE DEMON* token. Point to the Demon. Show the *THESE ARE YOUR MINIONS* token. Point to the other Minions.',
  },
  demoninfo: {
    id: 'demoninfo', name: 'Demon Info', icon: 'demon', firstNight: 24, otherNight: null,
    text: 'If there are 7 or more players, wake the Demon: Show the *THESE ARE YOUR MINIONS* token. Point to all Minions. Show the *THESE CHARACTERS ARE NOT IN PLAY* token. Show 3 not-in-play good character tokens.',
  },
  dawn: {
    id: 'dawn', name: 'Dawn', icon: 'dawn', firstNight: 9999, otherNight: 9999,
    text: 'Wait a few seconds. Call for eyes open.',
  },
};

/* The sidebar ribbon art's own colour (measured off sidebar.png: hue 243.7°,
   sat 0.62, light 0.135). The recolour filter in sheet.js works in ratios
   against these, so the picker's default IS the art untouched. */
export const SIDEBAR_BASE = { hex: '#0f0d37', h: 243.7, s: 0.62, l: 0.135 };

/* ── fonts ───────────────────────────────────────────────────────────────
   Every text role picks a font by KEY; fontFamily() turns the key into the
   CSS stack. The first five are the sheet's own faces (registered by
   fancyscripts.html with font-display: block); the site's other faces and a
   few web-safe stacks follow. An uploaded font is 'upload:<family>' — the
   page registers it as an @font-face with a data: URL so the export can
   embed it (see app.js). */
export const FONTS = [
  ['unlovable', 'LHF Unlovable', '"LHF Unlovable", "Goudy Text MT", serif'],
  ['dumbledor', 'Dumbledor', '"Dumbledor", "Pirata One", serif'],
  ['goudy', 'Goudy Old Style', '"Goudy Old Style", "Goudy Bookletter 1911", Georgia, serif'],
  ['trade', 'Trade Gothic', '"Trade Gothic", "Archivo Narrow", sans-serif'],
  ['tradebold', 'Trade Gothic Bold Condensed', '"Trade Gothic Bold Condensed", "Trade Gothic", sans-serif'],
  ['dumbledor2', 'Dumbledor 2', '"Dumbledor2", "Dumbledor", serif'],
  ['optimus', 'Optimus Princeps', '"OptimusPrinceps", "Cinzel", serif'],
  ['optimusbold', 'Optimus Princeps Semibold', '"OptimusPrincepsSemiBold", "OptimusPrinceps", serif'],
  ['pirata', 'Pirata One', '"Pirata One", "Dumbledor", serif'],
  ['imfell', 'IM Fell English', '"IM Fell English", Georgia, serif'],
  ['grenze', 'Grenze Gotisch', '"Grenze Gotisch", "Dumbledor", serif'],
  ['cinzel', 'Cinzel', '"Cinzel", Georgia, serif'],
  ['garamond', 'EB Garamond', '"EB Garamond", Georgia, serif'],
  ['georgia', 'Georgia', 'Georgia, "Times New Roman", serif'],
  ['times', 'Times New Roman', '"Times New Roman", Times, serif'],
  ['arial', 'Arial / Helvetica', 'Arial, Helvetica, sans-serif'],
  ['mono', 'Typewriter', 'ui-monospace, "Courier New", monospace'],
];

const FONT_BY_KEY = new Map(FONTS.map((f) => [f[0], f]));

export function fontFamily(key) {
  const k = String(key || '');
  if (k.startsWith('upload:')) {
    const fam = k.slice(7).replace(/["\\]/g, '');
    return '"' + fam + '", "Goudy Old Style", serif';
  }
  const f = FONT_BY_KEY.get(k);
  return f ? f[2] : FONT_BY_KEY.get('goudy')[2];
}

export function fontLabel(key) {
  const k = String(key || '');
  if (k.startsWith('upload:')) return k.slice(7) + ' (uploaded)';
  const f = FONT_BY_KEY.get(k);
  return f ? f[1] : k;
}

/* ── the option model ───────────────────────────────────────────────────
   One nested object holds every choice on every page. Renderers read it,
   the controls write it, undo snapshots it, autosave and the design file
   serialise it. normalizeOptions() merges anything loaded over these
   defaults so a design saved by an older version still has every key. */

/* one movable element: offsets from its calibrated place (dx in % of
   sheet width, dy in em), a scale, a rotation, an opacity, hidden, and
   optionally its own art (an upload replaces the built-in image) */
export const EL_DEFAULT = { dx: 0, dy: 0, scale: 1, rot: 0, opacity: 1, hidden: false, src: '' };

/* every draggable, tunable element the pages draw, with the label the
   Elements panel shows. `page` says which preview it lives on; `kind`
   says which extra controls apply (image: art upload; text: colour/font).
   `only` ties an element to one style of its page ('classic' or 'app'),
   and `which` a night element to one night; a page may be several kinds
   ('front night') when an element is drawn on both. */
export const ELEMENTS = [
  { key: 'title', label: 'Title', page: 'front', kind: 'text', only: 'classic' },
  { key: 'author', label: 'Author credit', page: 'front', kind: 'text', only: 'classic' },
  { key: 'skull', label: 'Skull', page: 'front', kind: 'image' },
  { key: 'fll', label: 'Left flourish', page: 'front', kind: 'image', only: 'classic' },
  { key: 'flr', label: 'Right flourish', page: 'front', kind: 'image', only: 'classic' },
  { key: 'bootRules', label: 'Bootlegger rules', page: 'front', kind: 'block' },
  { key: 'topChar', label: 'Character at the top', page: 'front', kind: 'block' },
  { key: 'sidebar', label: 'Sidebar ribbon', page: 'front', kind: 'image', fixed: true, only: 'classic' },
  { key: 'labels', label: 'Team labels', page: 'front', kind: 'text', fixed: true, only: 'classic' },
  { key: 'appTitle', label: 'Title', page: 'front', kind: 'text', only: 'app' },
  { key: 'appAuthor', label: 'Author credit', page: 'front', kind: 'text', only: 'app' },
  { key: 'appSidebar', label: 'Ribbon', page: 'front night', kind: 'image', fixed: true, only: 'app' },
  { key: 'appLabels', label: 'Team names', page: 'front', kind: 'text', fixed: true, only: 'app' },
  { key: 'colTitle', label: 'Title', page: 'front', kind: 'text', only: 'columns' },
  { key: 'colAuthor', label: 'Author credit', page: 'front', kind: 'text', only: 'columns' },
  { key: 'colLogo', label: 'Logo', page: 'front', kind: 'image', only: 'columns' },
  { key: 'colNight', label: 'Night order columns', page: 'front', kind: 'block', fixed: true, only: 'columns' },
  { key: 'content', label: 'Character grid', page: 'front', kind: 'block' },
  { key: 'col1', label: 'Left column', page: 'front', kind: 'block', only: 'classic' },
  { key: 'col2', label: 'Right column', page: 'front', kind: 'block', only: 'classic' },
  { key: 'dividers', label: 'Section dividers', page: 'front', kind: 'image', fixed: true, only: 'classic' },
  { key: 'appDividers', label: 'Lines between teams', page: 'front', kind: 'block', fixed: true, only: 'app' },
  { key: 'footnote', label: 'Footnote', page: 'front', kind: 'text' },
  { key: 'garland', label: 'Garland at the foot', page: 'front', kind: 'image', only: 'classic' },
  { key: 'appGarland', label: 'Flowers at the foot', page: 'front', kind: 'image', only: 'app' },
  { key: 'colGarland', label: 'Garland at the foot', page: 'front', kind: 'image', only: 'columns' },
  { key: 'nightTitle', label: 'Night title', page: 'night', kind: 'text' },
  { key: 'nightLogo', label: 'Script logo', page: 'night', kind: 'image' },
  { key: 'nightList', label: 'Night list', page: 'night', kind: 'block' },
  { key: 'nightDecorFirst', label: 'Corner art', page: 'night', kind: 'image', only: 'app', which: 'first' },
  { key: 'nightDecorOther', label: 'Corner art', page: 'night', kind: 'image', only: 'app', which: 'other' },
  { key: 'jinxTitle', label: 'Jinx page title', page: 'jinx', kind: 'text' },
  { key: 'jinxLogo', label: 'Script logo', page: 'jinx', kind: 'image' },
  { key: 'jinxList', label: 'Jinx list', page: 'jinx', kind: 'block' },
  { key: 'backTable', label: 'Player count table', page: 'back', kind: 'block' },
];

/* what the night and jinx pages used to carry and no longer draw: the
   footer lines and the Community Created Content badge. normalizeOptions
   drops them from a design saved before, so a design file stays tidy. */
const RETIRED_LIST_KEYS = ['showFooter', 'footer1', 'footer2', 'showBadge', 'appFooter'];
const RETIRED_ELEMENTS = ['nightFooter', 'nightBadge', 'jinxFooter', 'jinxBadge', 'pageno'];

export const ELEMENT_BY_KEY = new Map(ELEMENTS.map((e) => [e.key, e]));

/* a page background: the built-in parchment, a plain colour, or an upload;
   plus the adjustments that are applied as a CSS filter, and a vignette */
export const DEFAULT_BG = {
  mode: 'parchment', // parchment | light | plain | custom
  color: '#ece2c8',
  src: '',
  brightness: 1,
  contrast: 1,
  saturate: 1,
  sepia: 0,
  hue: 0,
  vignette: 0,
  fit: 'cover', // custom uploads: cover | contain | stretch
};

/* the app view's own look (see APP_SHEET), shared by the script sheet and
   the night sheets when either is set to it. The colours are sampled off
   the same screenshots; the paper is the aged parchment, whose frame and
   garland stand in for the app's torn edge and its flowers. */
export const DEFAULT_APP = {
  sidebarMode: 'damask', // damask | flat | none
  sidebarColor: '#670818', // the app's red
  labelColor: '#dcc0a4',
  labelSpacing: 0.04, // em
  fontLabel: 'goudy',
  fontName: 'tradebold',
  fontText: 'trade',
  inkColor: '#271d17',
  titleColor: '#8b1a23',
  authorColor: '#5a4632',
  footnoteColor: '#8b786b',
  showBars: true,
  barWidth: 1,
  rowGap: 1, // the script sheet's space between characters (1 = the app's)
  textShift: 0, // % width: the bar and the ability moved toward the icons (negative) or away
  nightRowGap: 1, // the same two for the app view's night sheets
  nightTextShift: 0,
  showDividers: true,
  dividerStrength: 1,
  nameSpacing: 0, // em
  sidebarContrast: 0.75,
  fontFootnote: 'trade',
  showSkull: false,
  bg: { ...DEFAULT_BG, mode: 'parchment' },
};

/* the night columns style's own look: the owner's sheets set names, headings
   and labels in Optimus Princeps and the abilities centred in Helvetica, with
   black names. Everything else it shares with the classic sheet (its paper,
   its ribbon colour, its ink). */
export const DEFAULT_COLS = {
  fontTitle: 'unlovable',
  fontName: 'optimus',
  fontAbility: 'arial',
  fontLabel: 'optimus',
  fontAuthor: 'optimus',
  fontFootnote: 'optimus',
  nameCase: 'upper',
  nameSpacing: 0, // em
  labelSpacing: 0, // em, the team headings
  abilityAlign: 'center',
  labelColor: '#ffffff', // the night labels on the columns
  authorColor: '#222222',
  footnoteColor: '#222222',
  goodColor: '#222222',
  evilColor: '#222222',
  neutralColor: '#222222',
  teamColors: { townsfolk: '', outsider: '', minion: '', demon: '', traveller: '', fabled: '', loric: '' },
  sidebarWidth: 1,
  showSkull: false, // off on this style until asked for: its header is a tight band
  showFlourishes: false,
};

/* One set of controls edits whichever script sheet style is showing; each
   style keeps its own look. STYLE_LOOK names where a style stores a shared
   setting when it is not the top-level key (the classic sheet's). */
export const STYLE_LOOK = {
  classic: {},
  app: {
    sidebarMode: 'app.sidebarMode', sidebarColor: 'app.sidebarColor', sidebarContrast: 'app.sidebarContrast',
    labelColor: 'app.labelColor', labelSpacing: 'app.labelSpacing', nameSpacing: 'app.nameSpacing',
    fontLabel: 'app.fontLabel', fontName: 'app.fontName', fontAbility: 'app.fontText', fontFootnote: 'app.fontFootnote',
    inkColor: 'app.inkColor', titleColor: 'app.titleColor', authorColor: 'app.authorColor', footnoteColor: 'app.footnoteColor',
    showDividers: 'app.showDividers', dividerOpacity: 'app.dividerStrength', rowGap: 'app.rowGap', bg: 'app.bg',
    showSkull: 'app.showSkull',
  },
  columns: Object.fromEntries(Object.keys(DEFAULT_COLS).map((k) => [k, 'cols.' + k])),
};
/* the path a style keeps `key` at ('bg.mode', 'teamColors.demon' work too) */
export function lookPath(style, key) {
  const map = STYLE_LOOK[style] || {};
  const head = key.split('.')[0];
  return map[head] ? map[head] + key.slice(head.length) : key;
}
/* the classic options with a style's own look laid over them, so a renderer
   can read options.fontName and the rest whatever the style */
export function withLook(options, style) {
  const map = STYLE_LOOK[style] || {};
  const out = { ...options };
  for (const [k, path] of Object.entries(map)) {
    const v = path.split('.').reduce((o, p) => (o == null ? undefined : o[p]), options);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export const DEFAULT_NIGHT = {
  first: false, // the tick boxes — a night page exists only when it is ticked
  other: false,
  /* how the night sheets are laid out. 'ribbon' (the default): name beside
     a team-coloured bar, the title down a ribbon on the right, the logo
     bottom right (NIGHT_RIBBON). 'classic': the name over the reminder, the
     title top left and the logo top right (NIGHT). Both are night.js's.
     'app': the official app's view (APP_NIGHT, appview.js). */
  style: 'ribbon',
  appTitle: false, // app view: "First Night" at the top (the app has none)
  ribbon: true, // the ribbon down the right edge (ribbon style)
  ribbonColor: '', // '' follows the script sheet's ribbon
  hang: true, // indent a reminder's second and later lines (ribbon style)
  iconShiftX: 0, // every icon on the page, % of the width
  iconShiftY: 0, // every icon on the page, em
  combined: true, // both nights on ONE page, two columns (on by default)
  twoColumns: false, // one night split over two columns (long lists on one page)
  showMeta: true, // dusk / minion info / demon info / dawn
  showReminders: true,
  useScriptOrder: true, // follow _meta.firstNight / otherNight when the file has them
  numbered: false,
  titleFirst: 'First Night',
  titleOther: 'Other Nights',
  showLogo: true,
  showName: true, // the script's name at the top right when it has no logo
  iconSize: 1,
  nameSize: 1,
  textSize: 1,
  rowGap: 1,
  density: 1,
  fit: true,
  minFit: 0.68,
  goodColor: '', // '' inherits the sheet's colours
  evilColor: '',
  neutralColor: '',
  metaColor: '', // '' = the style's own (khaki on the ribbon style, ink on classic)
  textColor: '#2b2b2b',
  titleColor: '#1c1c1c',
  dotColor: '#1c1c1c', // the ':reminder:' dots (purple until the owner asked for black)
  fontTitle: 'dumbledor',
  fontName: 'goudy',
  fontText: 'trade',
  fontToken: 'tradebold',
  dotStyle: 'dot', // dot | token | none — how ':reminder:' is drawn
  tokenStyle: 'bold', // caps | bold | plain — how *YOU ARE* tokens are drawn
  iconShadow: 1,
  rowLines: false, // a hairline under every step
  zebra: false, // a faint band behind every other step
  stepIcons: { dusk: '', minion: '', demon: '', dawn: '' }, // uploads replacing the built-in step icons
  hideSteps: { dusk: false, minioninfo: false, demoninfo: false, dawn: false },
  order: { first: null, other: null }, // a hand-arranged sequence of ids (drag a row on the sheet)
  bg: { ...DEFAULT_BG, mode: 'light', vignette: 0.28 },
};

export const DEFAULT_JINX = {
  enabled: false,
  style: 'ribbon', // the night sheets' chrome: 'ribbon' | 'classic'
  ribbon: true,
  ribbonColor: '',
  iconShiftX: 0,
  iconShiftY: 0,
  title: '', // blank: named after what is on it (jinxPageTitle in night.js)
  showHouseRules: true,
  houseTitle: 'Bootlegger Rules',
  extraTeams: false, // Travellers, Fabled and Loric here instead of on the script sheet
  notes: '', // free text printed under the list
  notesTitle: 'Notes',
  iconSize: 1,
  nameSize: 1,
  textSize: 1,
  density: 1,
  fit: true,
  minFit: 0.68,
  showLogo: true,
  showName: true,
  titleColor: '#1c1c1c',
  textColor: '#2b2b2b',
  fontTitle: 'dumbledor',
  fontName: 'goudy',
  fontText: 'trade',
  bg: { ...DEFAULT_BG, mode: 'light', vignette: 0.28 },
};

export const DEFAULT_EXPORT = {
  pageSize: 'trim', // key of PAGE_FORMATS
  pdfMode: 'print', // print (sharp text, through the print window) | image (a picture per page, downloaded)
  marginColor: '#ffffff', // paper showing around the sheet on A4/Letter
  printScale: 3, // pixelRatio of the print exports (3 = 3726 px wide)
  shareScale: 1.5,
  jpegQuality: 0.92,
  duplex: false, // back cover straight after the sheet(s), for double-sided printing
  pages: { front: true, jinx: true, night: true, back: true }, // what the PDF carries
};

export const DEFAULT_OPTIONS = {
  pageRatio: 4 / 3, // every page's height / width (PAGE_SHAPES)
  sheetStyle: 'classic', // classic (the printed sheet) | app (the official app's view) | columns (night order down the sides)
  app: { ...DEFAULT_APP, bg: { ...DEFAULT_APP.bg } },
  cols: { ...DEFAULT_COLS, teamColors: { ...DEFAULT_COLS.teamColors } },
  rowGap: 1, // space between characters (1 = the style's own)
  sortMode: 'script', // 'script' (as in the JSON) | 'official' | 'sao' | 'alpha'
  columnLayout: 'even', // 'even' (both columns fill the section, official style)
  //                       | 'shared' (classic: col 2 staggered under the title)
  // where a team breaks between the columns: 'count' (the larger half on
  // the left) | 'balance' (the break that evens out the two columns' text,
  // which is how the printed edition sheets do it: Bad Moon Rising's six
  // long Townsfolk abilities sit beside seven short ones)
  columnSplit: 'count',
  // night columns style: how a team flows into its grid, and per team whether
  // its columns are spread to end on one line
  colOrder: 'across', // across (row by row) | down (column by column)
  colBalance: { townsfolk: false, outsider: false, minion: false, demon: false, traveller: false, fabled: false, loric: false },
  colTeamSize: { townsfolk: 1, outsider: 1, minion: 1, demon: 1, traveller: 1, fabled: 1, loric: 1 }, // night columns style: each team's size
  showJinxes: true,
  jinxIconSize: 1, // the partner icons beside a name
  jinxText: false, // each jinx's rule printed under the character that carries it
  colorKeywords: false, // good, evil and the team words in abilities take the team inks
  playerTable: false, // the setup table (5 to 15 players) on the back cover
  showFootnote: true,
  footnoteText: '', // blank = "*Not the first night"
  titleOverride: '',
  authorOverride: '',
  authorPrefix: 'by ',
  // colours
  titleColor: '#10102e',
  titleStyle: 'classic', // classic | flat | emboss | gradient
  titleColor2: '#3d3e88', // second stop for the gradient style
  titleShadowColor: '#ad9069',
  titleShadow: 1, // multiplier on the bronze offset duplicate (0 = none)
  goodColor: '#0d6c97',
  evilColor: '#731d1f',
  neutralColor: '#7a5230', // travellers + loric
  teamColors: { townsfolk: '', outsider: '', minion: '', demon: '', traveller: '', fabled: '#8a6d1f', loric: '' },
  teamLabels: { townsfolk: '', outsider: '', minion: '', demon: '', traveller: '', fabled: '', loric: '' },
  inkColor: '#222222',
  authorColor: '#5a4632',
  labelColor: '#eeeeee',
  footnoteColor: '#786254',
  sidebarColor: SIDEBAR_BASE.hex,
  sidebarMode: 'damask', // damask | flat | none
  // how much of the parchment frame's shading is laid over the ribbon.
  // 0 = a solid, even strip; 1 = the old baked-in blend, which puts a
  // strong left-to-right lightness ramp through it.
  sidebarShade: 0.35,
  // how strong the damask pattern reads: 1 is the art as drawn, lower lays
  // the ribbon's own colour over it (the printed sheets' pattern is soft)
  sidebarContrast: 0.75,
  // the ribbon's width, as a share of the reference's (the printed edition
  // sheets measure about 0.79). The paper's edge comes in with it.
  sidebarWidth: 1,
  // the gold torn edge between the ribbon and the paper, run the full
  // height of the sheet (the parchment's own fades out top and bottom)
  ribbonEdge: true,
  // fonts (keys into FONTS)
  fontTitle: 'unlovable',
  fontName: 'goudy',
  fontAbility: 'trade',
  fontLabel: 'dumbledor',
  fontAuthor: 'goudy',
  fontFootnote: 'goudy',
  // layout
  density: 1, // used when fitToContent is off
  fitToContent: true, // auto-scale the grid to fill the page
  iconSize: 1,
  textSize: 1,
  nameSize: 1,
  abilityLine: 1, // ability line-height multiplier
  nameSpacing: 0.02, // em
  labelSize: 1,
  labelSpacing: -0.15, // em (Chromium ignores line-height in upright vertical text)
  showLabels: true,
  labelStyle: 'ribbon', // ribbon | heading | both — where the team names go
  headingColor: '', // headings: '' = each team's own ink
  labelCounts: false, // "TOWNSFOLK · 13"
  showDividers: true,
  dividerOpacity: 1,
  columnWidth: 1, // multiplier on the text column width
  nameCase: 'normal', // normal | upper | smallcaps
  abilityAlign: 'left', // left | center | justify
  bracketStyle: 'plain', // how "[+2 Outsiders]" setup notes print: plain | italic | bold | muted
  iconShadow: 1,
  iconShiftX: 0, // every icon on the sheet, % of the width
  iconShiftY: 0, // every icon on the sheet, em
  iconEffect: 'none', // none | grayscale | sepia | engraved
  normalizeIcons: true,
  hideTeams: { townsfolk: false, outsider: false, minion: false, demon: false, traveller: false, fabled: false, loric: false },
  // header
  showHeader: true, // the whole title band (title/logo, author, skull, flourishes)
  showSkull: true,
  showFlourishes: true,
  hugDecor: true, // slide the skull and flourishes in to meet a short title
  titleLeft: false, // title and skull pushed over to the ribbon, for more room on the right
  bootRulesTop: false, // the script's Bootlegger rules top right, in the right flourish's place
  bootRulesIcon: 'bootlegger', // the icon beside them: bootlegger | djinn | none
  bootRulesFont: 'dumbledor2', // the token tool's character name face
  bootRulesColor: '', // '' = the sheet's ink
  topChar: '', // a character's id: drawn with its ability in a top corner instead of in its team
  topCharSide: 'right', // right | left
  // background
  bg: { ...DEFAULT_BG },
  // movable elements: key -> partial EL_DEFAULT
  el: {},
  // stickers: custom text/image elements on any page
  custom: [],
  // per-character overrides: id -> {hidden, name, ability, icon, team, color, iconScale, iconDX, iconDY}
  chars: {},
  /* the Bootlegger, the Fabled that says a script carries homebrew. A tick
     rather than a fixed rule, because it is the author's statement about
     their own script: loadJson() starts it at whether the file already has
     one, so a script that carries it keeps it and one that does not is not
     given it, and either way the tick is what settles it from then on.
     Applied at PARSE time by withBootlegger(), so the entry goes through
     the same door as every other character and picks up its name, ability
     and icon from the official roster. */
  bootlegger: false,
  proxyIcons: true, // route off-site images through a CORS proxy so export never taints
  useLogo: true, // render _meta.logo as the title when present
  showAuthor: true, // "by <author>" credit under the title
  night: { ...DEFAULT_NIGHT, bg: { ...DEFAULT_NIGHT.bg } },
  jinxPage: { ...DEFAULT_JINX, bg: { ...DEFAULT_JINX.bg } },
  exportOpts: { ...DEFAULT_EXPORT, pages: { ...DEFAULT_EXPORT.pages } },
  includeBackCover: true,
};

/* ── the back cover ─────────────────────────────────────────────────────
   Template constants measured from the owner's PSD ("Clockback", A4
   2480×3508): the pattern's base colour for the recolour ratios, and the
   title treatment — gold fill rgb(190,168,129), 3px outside black stroke,
   black drop shadow cast downward — scaled to the sheet's 1242px space. */
/* The lightness here is the template's dark green ×g, the pattern gain the
   CAL constants in back.js were divided by — so a picked back colour paints
   true to its swatch (the pattern's midtone IS the picked colour) and the
   default still reproduces the template exactly. See back.js. */
export const BACK_BASE = { hex: '#1d893c', h: 137.1, s: 0.652, l: 0.325 };

export const DEFAULT_BACK = {
  bgColor: BACK_BASE.hex,
  bgGradient: false, // two-colour background ramp along bgGradAngle
  bgColor2: '#11294a',
  bgGradAngle: 180,
  brightness: 1,
  saturation: 1,
  shading: 1, // 0 = flat pattern, 1 = the template's glow + vignette, 2 = stronger
  patScale: 1, // pattern tile size (1 = the template's own scale)
  patRot: 0, // pattern rotation, degrees
  // how deeply the pattern reads: 0 = flat colour, 1 = the template's own
  // depth, above that bolder. The template's modulation is a small
  // MULTIPLE of the picked lightness (±7%), so on a dark cover it comes out
  // to a couple of RGB steps and all but disappears — this is the way back.
  patStrength: 1,
  bgMode: 'pattern', // pattern | custom (an uploaded image) | plain
  tableColor: '#e2cd96', // the player count table's ink
  bgSrc: '',
  texts: [],  // seeded from the script title by seedBackTexts()
};

/* a fresh text element (a back-cover word or a front-page sticker) */
export function newTextElement(patch) {
  return Object.assign({
    type: 'text', text: 'New text', x: 50, y: 50, size: 120, font: 'goudy',
    fill: '#bea881', fillGrad: false, fill2: '#e8d9a0', gradAngle: 180,
    strokeW: 0, strokeColor: '#000000',
    shadowX: 0, shadowY: 2, shadowBlur: 4, shadowColor: '#000000',
    rotate: 0, spacing: 0, opacity: 1, align: 'center', lineHeight: 1,
    blend: 'normal', // normal | multiply
  }, patch || {});
}

/* a fresh image element (a sticker) */
export function newImageElement(patch) {
  return Object.assign({
    type: 'image', src: '', x: 50, y: 50, w: 24, rotate: 0, opacity: 1,
    shadow: 0, flip: false, layer: 'front', blend: 'normal', round: 0,
  }, patch || {});
}

/* the three layers a sticker can sit in, bottom to top. 'back' is on the
   paper, under the ribbon and everything else; 'mid' is over the ribbon
   and the page's art but under its words and icons; 'front' is over it
   all. Inside a layer, the order of options.custom decides. */
export const STICKER_LAYERS = [
  ['back', 'On the paper, behind everything'],
  ['mid', 'Over the ribbon, under the text'],
  ['front', 'In front of everything'],
];
export function stickerLayer(st) {
  const l = st && st.layer;
  if (l === 'back' || l === 'mid' || l === 'front') return l;
  return st && st.behind ? 'back' : 'front'; // the old on/off "behind" switch
}

const BACK_SMALL_WORDS = new Set(['of', 'the', 'a', 'an', 'and', 'in', 'on', 'to', 'at', '&', 'or']);

/* One element per word, stacked and staggered like the template (Axiom /
   of / Logic): connector words small and offset right, the rest large,
   sizes shrunk until the tallest word fits the width and the stack fits
   the page. Pure — the page hands the result to options.back.texts. */
export function seedBackTexts(title) {
  const words = String(title || '').trim().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) words.push('Untitled');
  const rows = words.map((w) => ({ text: w, small: BACK_SMALL_WORDS.has(w.toLowerCase()) }));
  // base sizes from the template: big ≈ 31–37% of width, small ≈ 22%
  let big = rows.length <= 3 ? 400 : rows.length <= 5 ? 330 : 260;
  // LHF Unlovable advances ≈ 0.43 em a letter, flourishes included — but a
  // capital is about twice that, so each capital after the first (which the
  // 0.43 was measured with) adds 0.4 em: GAME OF REVENGE in capitals ran
  // off both edges of the back cover
  const emOf = (w) => 0.43 * Math.max(2, w.length) + 0.4 * (w.slice(1).match(/[A-Z]/g) || []).length;
  const sizeOf = (r) => Math.min(
    r.small ? big * 0.58 : big,
    (1242 * 0.88) / emOf(r.text),
  );
  // overlapping stack like the template (pitch ≈ 0.62 of the glyph size)
  let total = rows.reduce((n, r) => n + sizeOf(r) * 0.62, 0);
  if (total > SHEET_H * 0.62) big *= (SHEET_H * 0.62) / total;
  const heights = rows.map((r) => sizeOf(r) * 0.62);
  total = heights.reduce((a, b) => a + b, 0);
  let y = 46 - ((total / SHEET_H) * 100) / 2;
  const stagger = [-2, 4, 2, -3, 3, -2, 2, 0];
  return rows.map((r, i) => {
    const h = (heights[i] / SHEET_H) * 100;
    y += h;
    return newTextElement({
      text: r.text,
      x: 50 + (r.small ? 5 : stagger[i % stagger.length]),
      y: y - h / 2,
      size: Math.round(sizeOf(r)),
      font: 'unlovable',
      fill: '#bea881',
      fillGrad: false,
      fill2: '#e8d9a0',
      gradAngle: 180,
      strokeW: 1.5,
      strokeColor: '#000000',
      shadowX: 0,
      shadowY: 2,
      shadowBlur: 5,
      shadowColor: '#000000',
      rotate: 0,
      spacing: 0,
    });
  });
}

export const TEAM_ORDER = [
  'townsfolk', 'outsider', 'minion', 'demon', 'traveller', 'fabled', 'loric'
];

/* Travellers, Fabled and Loric can be printed on the jinx page instead of
   the script sheet. Only while that page is on, or they would be on none. */
export const SIDE_TEAMS = ['traveller', 'fabled', 'loric'];
export function movedTeams(options) {
  const j = options.jinxPage || {};
  return j.enabled && j.extraTeams ? SIDE_TEAMS : [];
}
export function frontCharacters(script, options) {
  const moved = movedTeams(options);
  const top = topCharOf(script, options);
  return moved.length || top ? script.characters.filter((c) => !moved.includes(c.team) && c !== top) : script.characters;
}
// the character picked to sit in a top corner (hiding its element puts it back in its team)
function topCharOf(script, options) {
  if (!options.topChar || elGet(options, 'topChar').hidden) return null;
  return script.characters.find((c) => c.id === options.topChar) || null;
}
/* What the top corners of a script sheet carry, in every style: the picked
   character (icon, name, ability) on its side, and the Bootlegger rules top
   right, under the character's ability when it is on that side too. Each is
   null or {icon, name, team, color, ability, rules[]}. */
export function topCorners(script, options) {
  const out = { left: null, right: null };
  const c = topCharOf(script, options);
  if (c) out[options.topCharSide === 'left' ? 'left' : 'right'] = { icon: c.icon, name: c.name, team: c.team, color: c.color, ability: c.ability || '', rules: [] };
  const rules = options.bootRulesTop && !elGet(options, 'bootRules').hidden ? (script.meta.bootlegger || []) : [];
  if (rules.length) {
    if (out.right) out.right.rules = rules;
    else out.right = { icon: BOOT_ICONS[options.bootRulesIcon] || '', name: '', ability: '', rules };
  }
  return out;
}

export const TEAM_LABELS = {
  townsfolk: 'townsfolk',
  outsider: 'outsiders',
  minion: 'minions',
  demon: 'demons',
  traveller: 'travellers',
  fabled: 'fabled',
  loric: 'loric',
};

/* singular forms for one-character sections (the reference sheet prints
   "DEMON" beside a lone demon) */
export const TEAM_LABELS_SINGULAR = {
  townsfolk: 'townsfolk',
  outsider: 'outsider',
  minion: 'minion',
  demon: 'demon',
  traveller: 'traveller',
  fabled: 'fabled',
  loric: 'loric',
};

export const TEAM_NAMES = {
  townsfolk: 'Townsfolk', outsider: 'Outsider', minion: 'Minion', demon: 'Demon',
  traveller: 'Traveller', fabled: 'Fabled', loric: 'Loric',
};

/* typographic polish: curly quotes/apostrophes and en dashes, like the
   official typeset sheets */
export function smartTypography(s) {
  return String(s)
    .replace(/(\w)'(\w)/g, '$1’$2')
    .replace(/"([^"\n]*)"/g, '“$1”')
    .replace(/(^|[\s(“])'(?=\S)/g, '$1‘')
    .replace(/'/g, '’')
    .replace(/ - /g, ' – ');
}

/* team ink colors for names and for the engraved placeholder icons */
export const TEAM_INK = {
  townsfolk: '#0d6c97',
  outsider: '#0d6c97',
  minion: '#731d1f',
  demon: '#731d1f',
  traveller: '#7a5230',
  fabled: '#8a6d1f',
  loric: '#7a5230',
};

export const EVIL_TEAMS = ['minion', 'demon'];
export const NEUTRAL_TEAMS = ['traveller', 'fabled', 'loric'];

/* the ink a team's names are printed in: the per-team pick when set, else
   the good/evil/neutral colour the team falls under */
export function teamColor(options, team) {
  const tc = options.teamColors || {};
  if (tc[team]) return tc[team];
  if (EVIL_TEAMS.includes(team)) return options.evilColor;
  if (NEUTRAL_TEAMS.includes(team)) return options.neutralColor || '#7a5230';
  return options.goodColor;
}

/* Ability text split into runs for colouring: good, evil and the team
   words. `side` is 'good', 'evil' or '' (plain). Whole words only, so
   "Demonic" or "goodness" stay plain. */
const KEYWORD_RE = /\b(good|evil|Good|Evil|Townsfolk|Outsiders?|Minions?|Demons?)\b/g;
const GOOD_WORDS = /^(good|townsfolk|outsiders?)$/i;
export function keywordParts(text) {
  const s = String(text == null ? '' : text);
  const out = [];
  let last = 0, m;
  KEYWORD_RE.lastIndex = 0;
  while ((m = KEYWORD_RE.exec(s))) {
    if (m.index > last) out.push({ s: s.slice(last, m.index), side: '' });
    out.push({ s: m[0], side: GOOD_WORDS.test(m[0]) ? 'good' : 'evil' });
    last = m.index + m[0].length;
  }
  if (last < s.length || !out.length) out.push({ s: s.slice(last), side: '' });
  return out;
}

/* The jinx rules to print under the characters: each pair once, under the
   first character in the list that carries it. Map of character id to its
   jinxes ({id, name, icon, reason}), only those with a rule to print. */
export function jinxNotes(chars) {
  const seen = new Set();
  const out = new Map();
  for (const c of chars || []) {
    for (const j of c.jinxIcons || []) {
      if (!j || !String(j.reason || '').trim()) continue;
      const key = [c.id, j.id].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      if (!out.has(c.id)) out.set(c.id, []);
      out.get(c.id).push(j);
    }
  }
  return out;
}

/* The setup table on the back cover: Townsfolk, Outsiders, Minions and the
   Demon for 5 to 15 players, as the official rules give it. */
export const PLAYER_TABLE = {
  players: ['5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15+'],
  rows: [
    ['townsfolk', 'Townsfolk', [3, 3, 5, 5, 5, 7, 7, 7, 9, 9, 9]],
    ['outsider', 'Outsiders', [0, 1, 0, 1, 2, 0, 1, 2, 0, 1, 2]],
    ['minion', 'Minions', [1, 1, 1, 1, 1, 2, 2, 2, 3, 3, 3]],
    ['demon', 'Demons', [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
  ],
};

/* engraved, team-inked medallion for homebrew characters without art */
export function placeholderIconFor(team) {
  const ink = TEAM_INK[team] || '#6b7ba0';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">` +
    `<g fill="none" stroke="${ink}" opacity="0.88">` +
    `<circle cx="50" cy="50" r="41" stroke-width="2.6"/>` +
    `<circle cx="50" cy="50" r="35.5" stroke-width="1"/>` +
    `</g>` +
    `<path d="M50 11 l3.2 6 -3.2 6 -3.2 -6 z M50 89 l3.2 -6 -3.2 -6 -3.2 6 z M11 50 l6 3.2 6 -3.2 -6 -3.2 z M89 50 l-6 3.2 -6 -3.2 6 -3.2 z" fill="${ink}" opacity="0.65"/>` +
    `<text x="50" y="65.5" font-family="Georgia, 'Times New Roman', serif" font-style="italic" font-size="42" text-anchor="middle" fill="${ink}" opacity="0.92">?</text>` +
    `</svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

/* decorative fallback for icons that fail to load */
export const PLACEHOLDER_ICON =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="none" stroke="#6b7ba0" stroke-width="3" opacity="0.8"/><circle cx="50" cy="50" r="33" fill="none" stroke="#6b7ba0" stroke-width="1.4" opacity="0.6"/><text x="50" y="68" font-family="Georgia, 'Times New Roman', serif" font-style="italic" font-size="52" text-anchor="middle" fill="#6b7ba0">?</text></svg>`,
  );

/* the night sheet's own step icons: the official painted discs (the moon,
   the sun, the M and the D), bundled in art/. Bootlegger rules on the jinx
   page carry the official Bootlegger's own icon. */
/* The official decoration art in decor/ (see its README), offered as
   ready-made choices: an element's `src` is set to the path, exactly as an
   upload sets it to an asset id, so nothing downstream needs to know which
   it was. `ratio` is height over width, which lets a pick keep the size the
   built-in art was drawn at. NO_ART is a choice of nothing at all: the
   classic sheet's garland is painted into the parchment, and "None" is the
   only way to have a foot without one. */
const DECOR = '/assets/fancyscripts/decor/';
export const NO_ART = 'none';
const EDITIONS = [['trouble-brewing', 'Trouble Brewing', 'tb'], ['bad-moon-rising', 'Bad Moon Rising', 'bmr'],
  ['sects-and-violets', 'Sects & Violets', 'snv'], ['custom-script', 'Custom script', 'custom']];
const LOGO_SKULLS = [['trouble-brewing', 'Trouble Brewing', 'webp', 0.66], ['bad-moon-rising', 'Bad Moon Rising', 'webp', 0.61],
  ['sects-and-violets', 'Sects & Violets', 'webp', 0.65], ['travellers-and-fabled', 'Travellers & Fabled', 'webp', 0.69],
  ['the-tomb', 'The Tomb', 'webp', 0.67], ['garden-of-sin', 'Garden of Sin', 'webp', 0.65],
  ['greatest-show-on-earth', 'Greatest Show on Earth', 'webp', 1.09], ['midnight-house-of-the-damned', 'Midnight House of the Damned', 'webp', 1.25]];
const GARLAND_OVALS = {
  'trouble-brewing': [0.542, 0.359, 117 / 800], 'bad-moon-rising': [0.544, 0.333, 129 / 800],
  'sects-and-violets': [0.542, 0.465, 129 / 800], 'custom-script': [0.54, 0.376, 117 / 800],
};
/* Where a picked garland's oval is on the sheet, so the footnote sits in
   the middle of whatever is showing of it: the garland's width (% of the
   sheet), its size and nudge, and a height cap (the app view's). Answers
   x (% of width, before the garland's own nudge) and the oval's visible
   top and bottom in em, or null for an upload, whose oval is unknown. */
export function garlandOval(src, widthPct, scale, dyEm, maxHEm) {
  const c = artChoice(src);
  if (!c || !c.oval) return null;
  const [, top, ratio] = c.oval;
  let h = widthPct * scale / SHEET.ratio * ratio;
  if (maxHEm) h = Math.min(h, maxHEm * scale);
  const bottom = PAGE_EM + dyEm;
  // imgTop: the picture's own top edge (its leaf tips), em
  return { top: bottom - h * (1 - top), bottom: Math.min(bottom, PAGE_EM), imgTop: bottom - h };
}
/* How far down the rows may run above the garland, em. The painted garland
   and an upload keep the sheet's fixed bottom; a pack garland that has been
   shrunk or moved down gives the room it left (up to where no garland would
   stop them); no garland gives it all. */
export function contentFloor(src, hidden, fixedEm, noneEm, widthPct, scale, dyEm, maxHEm) {
  if (hidden || src === NO_ART) return footEm(noneEm);
  const ov = garlandOval(src, widthPct, scale, dyEm, maxHEm);
  if (!ov) return footEm(fixedEm);
  return Math.max(footEm(fixedEm), Math.min(footEm(noneEm), ov.imgTop - 0.6));
}
/* the footnote's top (em) for its lines to sit in the middle of the oval */
export function footInOval(oval, text, lineEm) {
  const n = text ? text.split('\n').length : 2;
  return (oval.top + oval.bottom) / 2 - n * lineEm / 2;
}
export function garlandShift(src) {
  const c = artChoice(src);
  return c ? (c.oval ? c.oval[0] * 100 : 54) : 50;
}
export const ART_CHOICES = {
  skull: [
    { label: 'Built in', src: '' },
    ...LOGO_SKULLS.map(([f, label, ext, ratio]) => ({ label, src: DECOR + 'skulls/cut-from-logos/skull-' + f + '.' + ext, ratio })),
    { label: 'Lamp', src: DECOR + 'skulls/botc-app/skull-custom.webp', ratio: 0.76 },
    { label: 'Crate', src: DECOR + 'skulls/botc-app/skull-homebrew.webp', ratio: 0.93 },
  ],
  dividers: [
    { label: 'Built in', src: '' },
    { label: 'Thin line', src: DECOR + 'botc-app/ornaments/line.webp', fit: 'fill', h: 0.25 },
    { label: 'Gold separator', src: DECOR + 'botc-app/ornaments/separator.webp', fit: 'contain', h: 0.75 },
    { label: 'Line break', src: DECOR + 'script-tool/line-break.webp', fit: 'contain', h: 0.75 },
  ],
  garland: [
    { label: 'Built in', src: '' },
    // oval: [centre across, top of the oval down, image height over width],
    // measured off each file, so the footnote can be centred in it
    ...EDITIONS.map(([d, label]) => ({ label, src: DECOR + 'botc-app/' + d + '/sheet-bottom.webp', oval: GARLAND_OVALS[d] })),
    { label: 'None', src: NO_ART },
  ],
  nightDecorFirst: [{ label: 'None', src: '' },
    ...EDITIONS.map(([d, label]) => ({ label, src: DECOR + 'botc-app/' + d + '/firstnight.webp' }))],
  nightDecorOther: [{ label: 'None', src: '' },
    ...EDITIONS.map(([d, label]) => ({ label, src: DECOR + 'botc-app/' + d + '/othernight.webp' }))],
};
// the app view's garland: the same list, built in (the parchment's own), a pack garland, or None
ART_CHOICES.appGarland = ART_CHOICES.garland;
// the night columns' paper has no garland of its own: none, or one from the pack
ART_CHOICES.colGarland = [{ label: 'None', src: '' }, ...ART_CHOICES.garland.filter((c) => c.oval)];
const CHOICE_BY_SRC = new Map(Object.values(ART_CHOICES).flat().filter((c) => c.src).map((c) => [c.src, c]));
export function artChoice(src) { return CHOICE_BY_SRC.get(src) || null; }

/* the rest of the pack, for "+ Decoration": added as image stickers */
const WEB = DECOR + 'website/';
export const DECOR_STICKERS = [
  { group: 'Skulls', items: ART_CHOICES.skull.filter((c) => c.src) },
  { group: 'Leaves and branches', items: [
    ['Leaf sprig', WEB + 'leaf-sprig-left.webp'], ['Small leaf sprig', WEB + 'leaf-sprig-right.webp'],
    ['Branch', WEB + 'tb-branch-c.png'], ['Leaf', WEB + 'tb-branch-d.png'], ['Tall branch', WEB + 'tb-branch-e-large.png'],
    ['Thin branch', WEB + 'tb-branch-f.png'], ['Grey branch', WEB + 'bmr-branch-grey-c.png'], ['Green branch', WEB + 'gos-branch-d.png'],
    ['Hanging branch', WEB + 'hanging-branch-with-drop.png'], ['Monstera leaf', WEB + 'bmr-monstera-leaf.webp'],
    ['Feather', WEB + 'tb-feather-d.png'], ['Faint leaves', WEB + 'faint-leaves-1.png'], ['Faint leaves 2', WEB + 'faint-leaves-2.png'],
    ['Laurels', WEB + 'laurels.png'], ['Sprig', DECOR + 'script-tool/leaves-01.webp'], ['Leafy branch', DECOR + 'script-tool/leaves-02.webp'],
  ].map(([label, src]) => ({ label, src })) },
  { group: 'Night leaves', items: EDITIONS.flatMap(([d, label]) => [
    { label: label + ', first night', src: DECOR + 'botc-app/' + d + '/firstnight.webp' },
    { label: label + ', other nights', src: DECOR + 'botc-app/' + d + '/othernight.webp' }]) },
  { group: 'Objects', items: [
    ['Raven on a skull', WEB + 'snv-raven-on-skull.png'], ['Books and candle', WEB + 'snv-books-and-candle.png'],
    ['Books and scrolls', WEB + 'books-and-scrolls.png'], ['Barrel', WEB + 'bmr-barrel.png'], ['Crystal', WEB + 'tgsoe-rock.png'],
    ['Clocktower', WEB + 'clocktower.png'], ['Beginner badge', WEB + 'badge-beginner-bottle.png'],
    ['Intermediate badge', WEB + 'badge-intermediate-bottle.png'],
  ].map(([label, src]) => ({ label, src })) },
  { group: 'Ornaments', items: [
    ['Butterfly', DECOR + 'botc-app/ornaments/butterfly.webp'], ['Clouds', DECOR + 'botc-app/ornaments/clouds.webp'],
    ['Banner', DECOR + 'botc-app/ornaments/shroud.webp'], ['Gold separator', DECOR + 'botc-app/ornaments/separator.webp'],
    ['Line break', DECOR + 'script-tool/line-break.webp'],
    ...EDITIONS.map(([d, label]) => [label + ' garland', DECOR + 'botc-app/' + d + '/sheet-bottom.webp']),
    ...EDITIONS.map(([d, label]) => [label + ' token', DECOR + 'botc-app/' + d + '/token.webp']),
  ].map(([label, src]) => ({ label, src })) },
];

const STEP_ART = '/assets/fancyscripts/art/';
export const STEP_ICONS = {
  dusk: STEP_ART + 'night-dusk.webp',
  dawn: STEP_ART + 'night-dawn.webp',
  minion: STEP_ART + 'night-minion.webp',
  demon: STEP_ART + 'night-demon.webp',
  bootlegger: '/assets/fancyscripts/icons/bootlegger.webp',
};
/* the icon beside the Bootlegger rules at the top of the script sheet */
export const BOOT_ICONS = {
  bootlegger: STEP_ICONS.bootlegger,
  djinn: '/assets/fancyscripts/icons/djinn.webp',
};

export function normalizeTeam(t) {
  const s = String(t || '').toLowerCase().trim().replace(/s$/, ''); // "minions" is a minion
  if (s === 'traveler' || s === 'traveller') return 'traveller';
  if (s === 'fabled') return 'fabled';
  if (s === 'loric') return 'loric';
  if (s === 'outsider') return 'outsider';
  if (s === 'minion') return 'minion';
  if (s === 'demon') return 'demon';
  return 'townsfolk';
}

/* same fold as render.js's slugId — lets a jinx that names a partner by its
   display name find the partner's entry */
function slugId(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/* Official icons: the tool bundles the REAL official painted icons
   (assets/fancyscripts/icons/{id}.webp — one per roles.json id). The wiki's
   own assets/icons/ set is deliberately NOT used here: those are flat
   recreations (fine at 20px in a jinx pill, wrong on a print sheet), and the
   reference sheets this layout was calibrated against use the real art. */
export function bundledIcon(id) {
  return '/assets/fancyscripts/icons/' + id + '.webp';
}

/* The wiki's character art has a 192px WebP twin beside it
   (thumb/{file}.webp beside art/{file}), and the Worker serves the original
   at that URL when no twin exists yet. The on-screen preview draws an icon
   at about a tenth of the sheet, which the twin covers, so the preview
   fetches ~8 KB a character instead of the 150-700 KB original; exports draw
   the originals (setHiresIcons in util.js). Anything that is not wiki art,
   the bundled official icons, an upload, a proxied off-site image, passes
   through untouched. */
const WIKI_ART_RE = /^((?:https?:\/\/(?:www\.)?botchomebrew\.wiki)?\/?assets\/)art\/([^/?#]+)(\?[^#]*)?$/i;
export function previewIcon(url) {
  const m = WIKI_ART_RE.exec(String(url || ''));
  return m ? m[1] + 'thumb/' + m[2] + '.webp' + (m[3] || '') : url;
}

/* Route off-site images through a resizing CORS proxy so the PNG/PDF capture
   is never tainted. The wiki's OWN art never goes through it: same-origin
   images cannot taint a canvas, and proxying them would break drafts (the
   proxy cannot see an unpublished page's art) for zero gain. Data URLs
   (uploads) never need it either. */
export function proxied(url, enabled, size) {
  url = String(url || '');
  if (/^\/\//.test(url)) url = 'https:' + url; // //host/x.png is another site too
  if (!enabled) return url;
  if (!/^https?:\/\//i.test(url)) return url; // relative or data: = safe
  if (/^https?:\/\/(www\.)?botchomebrew\.wiki\//i.test(url)) {
    return url.replace(/^https?:\/\/(www\.)?botchomebrew\.wiki/i, '');
  }
  const stripped = url.replace(/^https?:\/\//i, '');
  return 'https://images.weserv.nl/?url=' + encodeURIComponent(stripped) +
    '&w=' + (size || 256) + '&h=' + (size || 256) + '&fit=inside&output=png';
}
/* a logo or a background: drawn far larger than an icon, so asked for larger */
export const proxiedArt = (url, enabled) => proxied(url, enabled, 1600);

/* ── official roster ─────────────────────────────────────────────────────
   Handed in once by the page: roles.json rows, the site's
   official-jinxes.json ({jinxes: [{a, b, text}]}, each pair hung on its `a`
   side, as official-roles.js does) — roles.json itself carries no jinxes —
   and assets/night-order.json for the wake positions
   (roles.json carries the reminder TEXT but not the positions, exactly the
   split official-roles.js bridges for the rest of the wiki). */
let officialById = new Map();
let nightMeta = null; // [{id, firstNight, otherNight}] from night-order.json

function nameKey(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

export function setOfficialRoster(roles, officialJinxes, nightOrder) {
  officialById = new Map();
  const jinxes = new Map();
  for (const j of (officialJinxes && officialJinxes.jinxes) || []) {
    if (!jinxes.has(j.a)) jinxes.set(j.a, []);
    jinxes.get(j.a).push({ id: j.b, reason: j.text });
  }
  const nights = new Map();
  for (const r of (nightOrder && nightOrder.characters) || []) {
    if (r && r.name) nights.set(nameKey(r.name), r);
  }
  for (const r of roles || []) {
    const n = nights.get(nameKey(r.name)) || nights.get(nameKey(r.id)) || {};
    officialById.set(r.id, {
      id: r.id,
      name: r.name,
      team: normalizeTeam(r.team),
      ability: r.ability || '',
      jinxes: jinxes.get(r.id) || [],
      firstNight: Number(n.firstNight) || 0,
      otherNight: Number(n.otherNight) || 0,
      firstNightReminder: r.firstNightReminder || '',
      otherNightReminder: r.otherNightReminder || '',
      reminders: Array.isArray(r.reminders) ? r.reminders : [],
      setup: !!r.setup,
      edition: r.edition || '',
    });
  }
  nightMeta = (nightOrder && Array.isArray(nightOrder.meta)) ? nightOrder.meta : null;
}

function firstImage(img) {
  const ok = (s) => typeof s === 'string' && s.trim();
  if (Array.isArray(img)) return img.find(ok) || null;
  return ok(img) ? img : null;
}

const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };

/* parseScript(json, proxyIcons) →
     { meta: {name, author, logo, ...}, characters: [...], warnings: [...] }
   Accepts the official script-tool array: a _meta object, official ids as
   bare strings, and/or full custom character objects. Throws on anything
   that is not an array. Every character carries what every page needs: its
   night positions and reminders, its full jinx list (for the jinx page) and
   the partner icons for the ones also on this script. */
export const BOOTLEGGER_ID = 'bootlegger';

/* is there a Bootlegger on this script JSON already? */
export function hasBootlegger(json) {
  if (!Array.isArray(json)) return false;
  return json.some((e) => {
    const id = typeof e === 'string' ? e : (e && e.id);
    return String(id || '').toLowerCase().trim() === BOOTLEGGER_ID;
  });
}

/* the script JSON with the Bootlegger added or taken out. The raw file is
   never touched — this runs on the way into parseScript(), so unticking
   the box puts the script back exactly as it was loaded.

   It is filed under FABLED, which is where the official app and the
   official sheets print it. The wiki's roles.json has it under `loric`
   instead (the edition the release feed it came from puts it in), and
   going by that would print a LORIC band for one character. The team is
   the only thing settled here, and only when the entry does not name one
   itself: the name, the ability and the icon all still come from the
   roster, because the id is what parseScript() looks up.

   A file that already carries one is settled the same way rather than left
   alone, so the box cannot move the character from one band to another by
   being unticked and ticked again. */
export function withBootlegger(json, on) {
  if (!Array.isArray(json)) return json;
  const isBoot = (e) =>
    String((typeof e === 'string' ? e : (e && e.id)) || '').toLowerCase().trim() === BOOTLEGGER_ID;
  const has = hasBootlegger(json);
  if (!on) return has ? json.filter((e) => !isBoot(e)) : json;
  if (!has) return [...json, { id: BOOTLEGGER_ID, team: 'fabled' }];
  return json.map((e) => {
    if (!isBoot(e)) return e;
    if (typeof e === 'string') return { id: BOOTLEGGER_ID, team: 'fabled' };
    return e.team ? e : { ...e, team: 'fabled' };
  });
}

export function parseScript(json, proxyIcons) {
  const warnings = [];
  const unknown = []; // bare ids no official character answers to
  const meta = { name: 'Untitled Script', author: '' };
  if (!Array.isArray(json)) {
    throw new Error('Script JSON must be an array of character entries.');
  }

  /* pre-scan: every id and slugified name on the script, for jinx pairing.
     Wiki exports write a jinx partner as a page slug or a slugified name,
     so both are indexed. */
  const isMeta = (e) => String(e.id).toLowerCase().trim() === '_meta';
  const present = new Map(); // key -> raw entry object (or null for strings)
  const keysOf = (e) => {
    const ks = [];
    if (typeof e === 'string') ks.push(e.toLowerCase().trim());
    else if (e && typeof e === 'object' && e.id && !isMeta(e)) {
      ks.push(String(e.id).toLowerCase().trim());
      if (e.name) ks.push(slugId(e.name));
    }
    return ks;
  };
  for (const e of json) {
    for (const k of keysOf(e)) if (k && !present.has(k)) present.set(k, typeof e === 'string' ? null : e);
  }

  const characters = [];
  const seen = new Set();
  const ids = new Set();

  for (const raw of json) {
    if (typeof raw === 'object' && raw !== null && raw.id != null && isMeta(raw)) {
      if (typeof raw.name === 'string' && raw.name.trim()) meta.name = raw.name;
      meta.author = typeof raw.author === 'string' ? raw.author : '';
      meta.logo = firstImage(raw.logo) || undefined;
      meta.background = typeof raw.background === 'string' ? raw.background : undefined;
      meta.almanac = typeof raw.almanac === 'string' ? raw.almanac : undefined;
      meta.hideTitle = !!raw.hideTitle;
      meta.bootlegger = Array.isArray(raw.bootlegger)
        ? raw.bootlegger.map((s) => String(s || '').trim()).filter(Boolean) : [];
      meta.firstNight = Array.isArray(raw.firstNight)
        ? raw.firstNight.map((s) => String(s || '').toLowerCase().trim()).filter(Boolean) : null;
      meta.otherNight = Array.isArray(raw.otherNight)
        ? raw.otherNight.map((s) => String(s || '').toLowerCase().trim()).filter(Boolean) : null;
      continue;
    }

    const entry = typeof raw === 'string' ? { id: raw } : raw;
    if (!entry || !entry.id) {
      warnings.push('Skipped an entry with no id.');
      continue;
    }
    let id = String(entry.id).toLowerCase().trim();
    /* A bare id written with separators (fortune_teller, fortune-teller) is
       the official character, as the Script Builder reads it. Only for an
       entry that brings no name of its own: a homebrew id keeps its spelling. */
    if (!officialById.has(id) && !entry.name) {
      const plain = id.replace(/[^a-z0-9]/g, '');
      if (officialById.has(plain)) id = plain;
    }
    /* the Script Builder's credits Fabled is the export's signature, not a
       character — every importer on the wiki skips it, and so does the sheet */
    if (id === 'botchomebrewwiki') continue;
    const official = officialById.get(id);

    const team = normalizeTeam(entry.team || (official && official.team) || 'townsfolk');
    const name = String(entry.name || (official && official.name) || entry.id);
    const ability = String(entry.ability != null ? entry.ability : ((official && official.ability) || ''));
    // listed twice: drawn once
    const dupKey = id + '|' + team + '|' + name + '|' + ability;
    if (seen.has(dupKey)) { warnings.push('"' + name + '" is on the script twice. Shown once.'); continue; }
    seen.add(dupKey);
    // two different characters under one id (an export that wrote the bare
    // name as the id): each keeps its own row, night step and edits
    let uid = id;
    for (let n = 2; ids.has(uid); n++) uid = id + '-' + n;
    ids.add(uid);
    if (entry.team && !/^(townsfolk|outsider|minion|demon|travell?er|fabled|loric)s?$/i.test(String(entry.team).trim())) {
      warnings.push('"' + name + '" has an unknown team. Shown as Townsfolk.');
    }
    if (!official && typeof raw === 'string') {
      warnings.push('"' + raw + '" is not a known official character id. Shown as written.');
      unknown.push(raw);
    }

    // icon resolution: custom image > bundled official > engraved placeholder
    const customImg = firstImage(entry.image);
    let icon;
    if (customImg) icon = proxied(customImg, proxyIcons);
    else if (official) icon = bundledIcon(id);
    else icon = placeholderIconFor(team);

    // jinx partners that are also on this script
    const jinxes = entry.jinxes != null ? entry.jinxes : ((official && official.jinxes) || []);
    const jinxIcons = [];
    const jinxList = [];
    for (const j of (Array.isArray(jinxes) ? jinxes : [])) {
      if (!j || !j.id) continue;
      const pid = String(j.id).toLowerCase().trim();
      const reason = j.reason || j.text || '';
      const key = present.has(pid) ? pid : (present.has(slugId(pid)) ? slugId(pid) : null);
      if (key === null) {
        // a jinx with a character not on this script: kept for the jinx
        // page's "also jinxed with" option, never drawn beside the name
        const off = officialById.get(pid);
        jinxList.push({ id: pid, name: (off && off.name) || j.name || j.id, onScript: false,
          icon: off ? bundledIcon(pid) : placeholderIconFor('townsfolk'), team: (off && off.team) || 'townsfolk', reason });
        continue;
      }
      const pRaw = present.get(key);
      const partner = officialById.get(key);
      const pImg = firstImage(pRaw && pRaw.image);
      const pTeam = normalizeTeam((pRaw && pRaw.team) || (partner && partner.team) || 'townsfolk');
      const pIcon = pImg
        ? proxied(pImg, proxyIcons)
        : partner
          ? bundledIcon(key)
          : placeholderIconFor(pTeam);
      const pName = (pRaw && pRaw.name) || (partner && partner.name) || j.id;
      jinxIcons.push({ id: key, name: pName, icon: pIcon, reason });
      jinxList.push({ id: key, name: pName, icon: pIcon, team: pTeam, onScript: true, reason });
    }

    // night order: the entry's own numbers win; an official id falls back to
    // the official sheet. A 0 (or nothing) means the character does not wake.
    const firstNight = entry.firstNight != null ? num(entry.firstNight) : ((official && official.firstNight) || 0);
    const otherNight = entry.otherNight != null ? num(entry.otherNight) : ((official && official.otherNight) || 0);
    const firstNightReminder = entry.firstNightReminder != null
      ? String(entry.firstNightReminder) : ((official && official.firstNightReminder) || '');
    const otherNightReminder = entry.otherNightReminder != null
      ? String(entry.otherNightReminder) : ((official && official.otherNightReminder) || '');

    characters.push({
      id: uid, name, team, ability, icon, jinxIcons, jinxList,
      isOfficial: !!official,
      firstNight, otherNight, firstNightReminder, otherNightReminder,
      nightMore: (Array.isArray(entry.nightMore) ? entry.nightMore : [])
        .filter((m) => m && num(m.at) > 0)
        .map((m) => ({ night: m.night === 'first' ? 'first' : 'other', at: num(m.at), text: String(m.text || '') })),
      reminders: Array.isArray(entry.reminders) ? entry.reminders.map(String)
        : ((official && official.reminders) || []),
      setup: entry.setup != null ? !!entry.setup : !!(official && official.setup),
      rawIcon: customImg || '',
    });
  }

  return { meta, characters, warnings, unknown };
}

/* official-style ability category for the "Official style" sort */
function abilityCategory(ability) {
  const a = String(ability).trim();
  if (/^you start knowing/i.test(a)) return 0;
  if (/^each night\*/i.test(a)) return 1;
  if (/^each night/i.test(a)) return 2;
  if (/^each day/i.test(a) || /during the day/i.test(a)) return 3;
  if (/^once per game/i.test(a)) return 4;
  if (/^(if|when) /i.test(a)) return 5;
  return 6; // pure passive
}

export function officialSort(chars) {
  return [...chars].sort((a, b) => {
    const ca = abilityCategory(a.ability);
    const cb = abilityCategory(b.ability);
    if (ca !== cb) return ca - cb;
    if (a.ability.length !== b.ability.length) return a.ability.length - b.ability.length;
    if (a.name.length !== b.name.length) return a.name.length - b.name.length;
    return a.name.localeCompare(b.name);
  });
}

/* Steven Approved Order — the wiki's own sort (assets/sao.js), handed in by
   the page so this file stays dependency-free; without it 'sao' falls back
   to the official-style sort, which is the same idea with a shorter list */
let saoCompare = null;
export function setSaoCompare(fn) { saoCompare = typeof fn === 'function' ? fn : null; }

export function sortCharacters(chars, sortMode) {
  if (sortMode === 'official') return officialSort(chars);
  if (sortMode === 'sao') return saoCompare ? [...chars].sort(saoCompare) : officialSort(chars);
  if (sortMode === 'alpha') return [...chars].sort((a, b) => a.name.localeCompare(b.name));
  return chars;
}

export function groupByTeam(chars, sortMode) {
  const sorted = sortCharacters(chars, sortMode);
  return TEAM_ORDER.map((team) => ({
    team,
    characters: sorted.filter((c) => c.team === team),
  })).filter((g) => g.characters.length > 0);
}

/* split a team's characters into two balanced columns (left gets the extra) */
export function splitColumns(items) {
  const half = Math.ceil(items.length / 2);
  return [items.slice(0, half), items.slice(half)];
}

/* ── per-character overrides ────────────────────────────────────────────
   options.chars[id] = {hidden, name, ability, icon, team, color, iconScale,
   iconDX, iconDY, order, marks: [{id, note}]}. deriveScript() applies them to a parsed script
   and hands back a new one; the original parse is never touched, so
   clearing an override is a re-derive, not a re-parse. `resolveSrc` maps
   an 'asset:' reference to its data URL (the app's asset store). */
export function deriveScript(parsed, options, resolveSrc) {
  const ov = (options && options.chars) || {};
  const hideTeams = (options && options.hideTeams) || {};
  const res = (v) => (resolveSrc ? resolveSrc(v) : v);
  const iconOf = new Map();
  const out = [];
  for (const c of parsed.characters) {
    const o = ov[c.id] || {};
    if (o.hidden) continue;
    const team = o.team ? normalizeTeam(o.team) : c.team;
    if (hideTeams[team]) continue;
    const icon = o.icon ? res(o.icon) : (c.rawIcon ? c.icon : (c.isOfficial ? c.icon : placeholderIconFor(team)));
    const d = {
      ...c,
      team,
      icon,
      name: o.name != null && String(o.name).trim() ? String(o.name) : c.name,
      ability: o.ability != null && String(o.ability).trim() ? String(o.ability) : c.ability,
      color: o.color || '',
      iconScale: Number(o.iconScale) || 1,
      iconDX: Number(o.iconDX) || 0,
      iconDY: Number(o.iconDY) || 0,
      firstNight: o.firstNight != null && o.firstNight !== '' ? num(o.firstNight) : c.firstNight,
      otherNight: o.otherNight != null && o.otherNight !== '' ? num(o.otherNight) : c.otherNight,
      firstNightReminder: o.firstNightReminder != null && String(o.firstNightReminder).trim()
        ? String(o.firstNightReminder) : c.firstNightReminder,
      otherNightReminder: o.otherNightReminder != null && String(o.otherNightReminder).trim()
        ? String(o.otherNightReminder) : c.otherNightReminder,
      order: Number(o.order) || 0,
      marks: Array.isArray(o.marks) ? o.marks : [],
    };
    iconOf.set(c.id, { icon: d.icon, name: d.name, team: d.team });
    out.push(d);
  }
  // a partner's replaced art or name follows it into the jinx pills, and a
  // mark (another character's icon beside this one's name, with a note) is
  // drawn only while that character is on the sheet
  for (const d of out) {
    d.marks = d.marks.filter((m) => m && iconOf.has(m.id) && m.id !== d.id).map((m) => {
      const p = iconOf.get(m.id);
      return { id: m.id, name: p.name, icon: p.icon, note: String(m.note || '').trim() };
    });
    d.jinxIcons = d.jinxIcons.filter((j) => iconOf.has(j.id)).map((j) => {
      const p = iconOf.get(j.id);
      return { ...j, icon: p.icon, name: p.name };
    });
    d.jinxList = d.jinxList.map((j) => {
      const p = iconOf.get(j.id);
      return p ? { ...j, icon: p.icon, name: p.name, team: p.team, onScript: true }
        : { ...j, onScript: false };
    });
  }
  // hand-arranged order (the per-character `order` field) — stable sort so
  // untouched characters keep their file order
  if (out.some((d) => d.order)) {
    out.sort((a, b) => (a.order || 0) - (b.order || 0));
  }
  return { meta: parsed.meta, characters: out, warnings: parsed.warnings, unknown: parsed.unknown || [] };
}

/* ── the night order ─────────────────────────────────────────────────────
   nightLists(script, nightOpts) → {first: [...], other: [...]}
   Each item: {kind: 'char'|'step', id, name, team, icon, text, n}.

   Who acts is the character's own business: it is on a list because its
   firstNight / otherNight is above zero. The ORDER is the file's when it
   carries _meta.firstNight / _meta.otherNight sequences (the official
   app's format, which the wiki writes for an arranged script) and the
   option is on; otherwise the positions sort it, with the non-character
   steps slotted in front of the first character that acts after them —
   the same rule render-page.js uses to write those sequences. */
export function nightLists(script, night) {
  const opts = night || DEFAULT_NIGHT;
  const build = (which) => {
    const field = which === 'first' ? 'firstNight' : 'otherNight';
    const remField = field + 'Reminder';
    const items = [];
    for (const c of script.characters) {
      const n = num(c[field]);
      const row = { kind: 'char', id: c.id, name: c.name, team: c.team, icon: c.icon, color: c.color || '' };
      if (n > 0) items.push({ ...row, text: c[remField] || '', n });
      // acting again the same night: 'id#2', as the wiki's arrangement has it
      let k = 1;
      for (const m of c.nightMore || []) {
        if (m.night === which) items.push({ ...row, id: c.id + '#' + (++k), text: m.text, n: m.at });
      }
    }
    const steps = [];
    if (opts.showMeta !== false) {
      for (const s of Object.values(NIGHT_STEPS)) {
        if (opts.hideSteps && opts.hideSteps[s.id]) continue;
        const meta = (nightMeta || []).find((m) => m.id === s.id);
        const pos = meta && meta[field] != null ? num(meta[field]) : s[field];
        if (pos == null || !isFinite(pos)) continue;
        const custom = opts.stepIcons && opts.stepIcons[s.icon];
        steps.push({ kind: 'step', id: s.id, name: s.name, team: 'step', icon: custom || STEP_ICONS[s.icon],
          text: s.text, n: pos });
      }
    }
    // a sequence arranged by hand on the sheet beats the file's own
    const own = opts.order && Array.isArray(opts.order[which]) && opts.order[which].length ? opts.order[which] : null;
    const seq = own || (opts.useScriptOrder !== false ? (script.meta && script.meta[field]) : null);
    if (Array.isArray(seq) && seq.length) {
      const byId = new Map();
      for (const it of items) byId.set(it.id, it);
      for (const st of steps) byId.set(st.id, st);
      const out = [];
      const used = new Set();
      for (const listed of seq) {
        // the file lists a character again for its next action
        let id = listed;
        for (let k = 2; used.has(id); k++) id = listed + '#' + k;
        const it = byId.get(id);
        if (it) { out.push(it); used.add(id); }
      }
      // anything the sequence left out slots in by its number, after the
      // last listed item that acts before it
      const rest = [...items, ...steps].filter((it) => !used.has(it.id)).sort((a, b) => a.n - b.n);
      for (const it of rest) {
        let at = out.length;
        for (let i = out.length - 1; i >= 0; i--) {
          if (out[i].n <= it.n) { at = i + 1; break; }
          at = i;
        }
        out.splice(at, 0, it);
      }
      return out;
    }
    items.sort((a, b) => a.n - b.n || a.name.localeCompare(b.name));
    steps.sort((a, b) => a.n - b.n);
    const out = [];
    let si = 0;
    for (const it of items) {
      while (si < steps.length && steps[si].n <= it.n) out.push(steps[si++]);
      out.push(it);
    }
    while (si < steps.length) out.push(steps[si++]);
    return out;
  };
  return { first: build('first'), other: build('other') };
}

/* reminder text → parts: plain runs, *INFO TOKEN* names (the official
   texts mark them with asterisks) and ':reminder:' token placements.
   [{t:'text', s}, {t:'token', s}, {t:'dot'}]. Unpaired asterisks stay
   literal, so a homebrew reminder that says "Each night*" is untouched. */
export function reminderParts(text) {
  const src = String(text || '');
  const out = [];
  // ':Reminder:' too: homebrew authors capitalise it, and it printed as text
  const re = /:reminder:|\*([^*\n]{1,80}?)\*/gi;
  let last = 0, m;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push({ t: 'text', s: src.slice(last, m.index) });
    if (m[0].toLowerCase() === ':reminder:') out.push({ t: 'dot' });
    else out.push({ t: 'token', s: m[1] });
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push({ t: 'text', s: src.slice(last) });
  return out;
}

/* ── presets ────────────────────────────────────────────────────────────
   Each is a patch deep-merged over the current options (applyPreset in
   app.js), so a preset changes the look and leaves the layout, the
   uploads and the per-character work alone. */
export const PRESETS = [
  { key: 'classic', name: 'Classic Navy', patch: {
    sidebarColor: SIDEBAR_BASE.hex, titleColor: '#10102e', titleStyle: 'classic',
    goodColor: '#0d6c97', evilColor: '#731d1f', neutralColor: '#7a5230',
    bg: { mode: 'parchment', brightness: 1, contrast: 1, sepia: 0, hue: 0, saturate: 1, vignette: 0 },
    sidebarMode: 'damask', labelColor: '#eeeeee', inkColor: '#222222',
    back: { bgColor: BACK_BASE.hex, bgGradient: false },
  } },
  { key: 'crimson', name: 'Crimson', patch: {
    sidebarColor: '#4a0f14', titleColor: '#3a0a0d', titleStyle: 'emboss',
    goodColor: '#1f5f8b', evilColor: '#8a1b1f', neutralColor: '#6b4a2a',
    back: { bgColor: '#5a1218' },
  } },
  { key: 'forest', name: 'Forest', patch: {
    sidebarColor: '#0f3d22', titleColor: '#0d2e1b', titleStyle: 'emboss',
    goodColor: '#1b6f5c', evilColor: '#7a2a1c', neutralColor: '#6b5a2a',
    back: { bgColor: '#1d893c' },
  } },
  { key: 'midnight', name: 'Midnight', patch: {
    sidebarColor: '#07070f', titleColor: '#0a0a14', titleStyle: 'classic',
    goodColor: '#2b5d8c', evilColor: '#7a1c1c', neutralColor: '#4d4d4d',
    bg: { mode: 'parchment', brightness: 0.92, contrast: 1.05, sepia: 0.15, hue: 0, saturate: 0.9, vignette: 0.25 },
    back: { bgColor: '#0d1230' },
  } },
  { key: 'royal', name: 'Royal Purple', patch: {
    sidebarColor: '#3a0f4a', titleColor: '#2a0b36', titleStyle: 'emboss',
    goodColor: '#2a5a9c', evilColor: '#8a1a2e', neutralColor: '#6a4a8a',
    back: { bgColor: '#3d1150' },
  } },
  { key: 'gold', name: 'Antique Gold', patch: {
    sidebarColor: '#6e5216', titleColor: '#3f2f0b', titleStyle: 'emboss',
    goodColor: '#1f5f8b', evilColor: '#7a1c1c', neutralColor: '#6b4a2a',
    bg: { mode: 'parchment', brightness: 1.03, contrast: 1, sepia: 0.25, hue: 0, saturate: 1.05, vignette: 0.1 },
    back: { bgColor: '#7a5a14' },
  } },
  { key: 'slate', name: 'Slate & Copper', patch: {
    sidebarColor: '#2b3440', titleColor: '#1f262e', titleStyle: 'emboss',
    goodColor: '#2f6f8f', evilColor: '#a0431f', neutralColor: '#7a5230',
    back: { bgColor: '#2b3440' },
  } },
  { key: 'ink', name: 'Ink Saver (plain paper)', patch: {
    bg: { mode: 'plain', color: '#ffffff', vignette: 0 },
    sidebarMode: 'flat', sidebarColor: '#e9e4d8', labelColor: '#3a3a3a',
    titleStyle: 'flat', titleColor: '#111111', titleShadow: 0,
    goodColor: '#0d5c87', evilColor: '#8a1b1f', inkColor: '#111111',
    dividerOpacity: 0.7, iconShadow: 0,
    night: { bg: { mode: 'plain', color: '#ffffff', vignette: 0 } },
    jinxPage: { bg: { mode: 'plain', color: '#ffffff', vignette: 0 } },
    app: { bg: { mode: 'plain', color: '#ffffff', vignette: 0 }, sidebarMode: 'flat', sidebarColor: '#e9e4d8',
      labelColor: '#3a3a3a', inkColor: '#111111' },
  } },
];

/* which style a page is drawn in: the script sheet and the night sheets
   each have their own; the jinx page and the back cover have one. For the
   night sheets 'classic' means the printed family night.js draws, the
   ribbon style included: night.js reads night.style itself. */
export function pageStyle(options, kind) {
  if (kind === 'front') return options.sheetStyle === 'app' || options.sheetStyle === 'columns' ? options.sheetStyle : 'classic';
  if (kind === 'night') return options.night && options.night.style === 'app' ? 'app' : 'classic';
  return 'classic';
}

/* ── line breaking for the app view ─────────────────────────────────────
   The app view sets its own lines rather than leaving the wrap to the
   browser: the coloured bar beside a block has to be exactly as tall as
   the block, and a line carrying a reminder disc is taller than one that
   does not. Pure — `measure(text, font)` is handed in (canvas in the
   page, a stub in the self-test), so the layout pass and the render pass
   break a block the same way.

   `runs` is [{s, font, kind}] where kind is 'text' | 'token' | 'dot'; a
   dot is one atomic item `dotW` wide. Words never split. Returns
   [{items: [{s, font, kind, w}], w, dot}], one per line. */
export function breakRuns(runs, maxW, measure, opts) {
  const o = opts || {};
  const space = measure(' ', o.baseFont || (runs[0] && runs[0].font) || '');
  const dotW = o.dotW || 0;
  const lines = [];
  const newLine = (items) => ({
    items,
    w: items.reduce((n, it) => n + (it.lead || 0) + it.w, 0),
    dot: items.some((it) => it.kind === 'dot'),
  });
  let line = newLine([]);
  let pendingSpace = false;
  let chainStart = 0; // where the word being built began (runs with no space between glue)
  const push = (item) => {
    const last = line.items[line.items.length - 1];
    const atomic = (k) => k === 'dot' || k === 'icon';
    const glued = !pendingSpace && !!last && !atomic(item.kind) && !atomic(last.kind);
    const gap = !glued && pendingSpace && line.items.length ? space : 0;
    if (line.items.length && line.w + gap + item.w > maxW + 0.5) {
      if (!glued) {
        lines.push(line);
        line = newLine([]);
        chainStart = 0;
      } else if (chainStart > 0) {
        // "(or the RED HERRING)." — the bracket goes down with its word
        const carried = line.items.splice(chainStart);
        carried[0] = { ...carried[0], lead: 0 };
        lines.push(newLine(line.items));
        line = newLine(carried);
        chainStart = 0;
      }
      // a glued chain that is the whole line already just overflows
    } else if (gap) {
      // the space rides on the item as a leading gap, so a line never
      // starts with one
      item = { ...item, lead: gap };
    }
    if (!glued) chainStart = line.items.length;
    line.items.push(item);
    line.w += (item.lead || 0) + item.w;
    if (item.kind === 'dot') line.dot = true;
    pendingSpace = false;
  };
  for (const r of runs) {
    if (r.kind === 'dot' || r.kind === 'icon') {
      // atomic: a reminder disc, or a jinx partner's icon at the end
      push({ s: '', font: r.font, kind: r.kind, src: r.src, name: r.name, w: r.kind === 'dot' ? dotW : (r.w || 0) });
      continue;
    }
    for (const p of String(r.s).split(/(\s+)/)) {
      if (!p) continue;
      if (/^\s+$/.test(p)) { pendingSpace = true; continue; }
      // A word wider than the line (text with no spaces: Chinese, a long
      // link) is cut to the width, as the sheet's overflow-wrap does.
      let parts = [p];
      if (measure(p, r.font) > maxW + 0.5) {
        parts = [];
        let cur = '';
        for (const ch of Array.from(p)) {
          if (cur && measure(cur + ch, r.font) > maxW) { parts.push(cur); cur = ch; } else cur += ch;
        }
        if (cur) parts.push(cur);
      }
      parts.forEach((s, i) => {
        if (i) { lines.push(line); line = newLine([]); chainStart = 0; }
        push({ s, font: r.font, kind: r.kind || 'text', w: measure(s, r.font), ...(r.color ? { color: r.color } : {}), ...(r.style ? { style: r.style } : {}) });
      });
    }
  }
  if (line.items.length || !lines.length) lines.push(line);
  return lines;
}

/* A name in a fixed column: wrapped at its spaces, and shrunk only when a
   single word will not fit (the app cuts it off with "…"; the sheet never
   does). Returns {scale, lines: [string]}. `fontAt(scale)` gives the CSS
   font for a scale, so the measure sees the size it will be drawn at.
   `shrinkFirst` (a scale) lets a name that nearly fits on one line get
   that much smaller rather than wrap: the night sheets never wrap a
   "Scarlet Woman" in the app, however much the type has grown. */
export function fitNameLines(name, maxW, measure, fontAt, opts) {
  const o = opts || {};
  const maxLines = o.maxLines || 2;
  const minScale = o.minScale || 0.55;
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { scale: 1, lines: [''] };
  const one = words.join(' ');
  const oneW = measure(one, fontAt(1));
  if (oneW <= maxW) return { scale: 1, lines: [one] };
  if (o.shrinkFirst && maxW / oneW >= o.shrinkFirst) return { scale: maxW / oneW, lines: [one] };
  const wrap = (scale) => {
    const font = fontAt(scale);
    const lines = [];
    let cur = '';
    // a word too wide even at the smallest size (no spaces: Chinese, a link) is cut to fit
    const fitting = words.flatMap((w) => {
      if (measure(w, font) <= maxW + 0.5) return [w];
      const parts = [];
      let part = '';
      for (const ch of Array.from(w)) {
        if (part && measure(part + ch, font) > maxW) { parts.push(part); part = ch; } else part += ch;
      }
      return parts.concat(part);
    });
    for (const w of fitting) {
      const trial = cur ? cur + ' ' + w : w;
      if (cur && measure(trial, font) > maxW) { lines.push(cur); cur = w; } else cur = trial;
    }
    lines.push(cur);
    return lines;
  };
  let scale = 1;
  // the widest single word decides whether the type has to shrink at all
  const widest = Math.max(...words.map((w) => measure(w, fontAt(1))));
  if (widest > maxW) scale = Math.max(minScale, maxW / widest);
  let lines = wrap(scale);
  // too many lines: shrink until it takes maxLines, or the floor
  for (let k = 0; k < 12 && lines.length > maxLines && scale > minScale; k++) {
    scale = Math.max(minScale, scale * 0.94);
    lines = wrap(scale);
  }
  return { scale, lines };
}

/* ── option plumbing ────────────────────────────────────────────────────── */
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/* deep merge `patch` into a clone of `base`. Arrays and non-objects are
   replaced whole; objects recurse. Keys the base does not know are kept. */
export function deepMerge(base, patch) {
  const out = isObj(base) ? { ...base } : {};
  if (!isObj(patch)) return out;
  for (const k of Object.keys(patch)) {
    const v = patch[k];
    if (isObj(v) && isObj(out[k])) out[k] = deepMerge(out[k], v);
    else if (isObj(v)) out[k] = deepMerge({}, v);
    else if (Array.isArray(v)) out[k] = v.map((x) => (isObj(x) ? deepMerge({}, x) : x));
    else out[k] = v;
  }
  return out;
}

export function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

/* whatever was loaded (autosave, a design file, an older version's
   options), over the defaults — every key present, legacy keys folded */
export function normalizeOptions(o) {
  const src = isObj(o) ? o : {};
  const out = deepMerge(deepMerge({}, DEFAULT_OPTIONS), src);
  out.back = deepMerge(deepMerge({}, DEFAULT_BACK), isObj(src.back) ? src.back : {});
  // a design whose section is null (or a string) keeps that section's defaults
  const sections = (to, def) => {
    for (const k of Object.keys(def)) {
      if (!isObj(def[k])) continue;
      if (isObj(to[k])) sections(to[k], def[k]); else to[k] = deepMerge({}, def[k]);
    }
  };
  sections(out, DEFAULT_OPTIONS);
  // a hand-edited list may hold a null or a string: only elements are drawn
  out.back.texts = Array.isArray(out.back.texts) ? out.back.texts.filter(isObj) : [];
  out.custom = Array.isArray(out.custom) ? out.custom.filter(isObj) : [];
  for (const st of out.custom) { st.layer = stickerLayer(st); delete st.behind; }
  if (!isObj(out.el)) out.el = {};
  if (!isObj(out.chars)) out.chars = {};
  // the first version's header sliders → element offsets
  const legacy = [['titleDX', 'title', 'dx'], ['titleDY', 'title', 'dy'], ['titleSize', 'title', 'scale'], ['skullDX', 'skull', 'dx'],
    ['skullDY', 'skull', 'dy'], ['skullScale', 'skull', 'scale'], ['flourishScale', 'fll', 'scale'],
    ['flourishScale', 'flr', 'scale'], ['flourishDY', 'fll', 'dy'], ['flourishDY', 'flr', 'dy']];
  for (const [k, el, f] of legacy) {
    if (src[k] != null && Number(src[k]) !== (f === 'scale' ? 1 : 0)) {
      out.el[el] = { ...(out.el[el] || {}), [f]: Number(src[k]) };
    }
    delete out[k];
  }
  if (src.flourishSpread) {
    out.el.fll = { ...(out.el.fll || {}), dx: (out.el.fll && out.el.fll.dx || 0) - Number(src.flourishSpread) };
    out.el.flr = { ...(out.el.flr || {}), dx: (out.el.flr && out.el.flr.dx || 0) + Number(src.flourishSpread) };
    delete out.flourishSpread;
  }
  for (const k of RETIRED_LIST_KEYS) { delete out.night[k]; delete out.jinxPage[k]; }
  for (const k of RETIRED_ELEMENTS) delete out.el[k];
  // the script sheet is always one page now: its multi-sheet settings went
  for (const k of ['paginate', 'minFit', 'repeatHeader', 'showPageNumbers']) delete out[k];
  // a design saved before Pattern strength existed was drawn at full strength
  if (src.sidebarShade != null && src.sidebarContrast == null) out.sidebarContrast = 1;
  if (src.sidebarShade != null && !(isObj(src.app) && src.app.sidebarContrast != null)) out.app.sidebarContrast = 1;
  // 'Jinxes' was the stored default before the title named itself
  if (out.jinxPage.title === 'Jinxes') out.jinxPage.title = '';
  // the old purple default, saved into designs, follows the new black one
  if (out.night.dotColor === '#62489b') out.night.dotColor = DEFAULT_NIGHT.dotColor;
  delete out.iconFrame; // the circle behind every icon, taken out at the owner's request
  if (src.includeBackCover != null) out.exportOpts.pages.back = !!src.includeBackCover;
  out.includeBackCover = out.exportOpts.pages.back;
  return out;
}

/* a value by its dotted path ('night.style'), undefined where it runs out */
export function pathIn(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/* The uploads an options object points at: 'asset:…' pictures and
   'upload:…' fonts, each once. */
export function uploadRefs(options) {
  const out = new Set();
  JSON.stringify(options, (k, v) => {
    if (typeof v === 'string' && (v.startsWith('asset:') || (v.startsWith('upload:') && /font/i.test(k)))) out.add(v);
    return v;
  });
  return [...out];
}

/* every upload taken out, the setting that used it back at its default: what
   a new script starts from, so it never wears the last one's title art */
export function dropUploads(options) {
  const walk = (o, fresh) => {
    for (const k of Object.keys(o)) {
      const v = o[k], d = isObj(fresh) || Array.isArray(fresh) ? fresh[k] : undefined;
      if (v && typeof v === 'object') walk(v, d);
      else if (typeof v === 'string' && (v.startsWith('asset:') || (v.startsWith('upload:') && /font/i.test(k)))) {
        o[k] = typeof d === 'string' ? d : '';
        if (k === 'src' && o.mode === 'custom') o.mode = (fresh && fresh.mode) || DEFAULT_BG.mode;
        if (k === 'bgSrc' && o.bgMode === 'custom') o.bgMode = DEFAULT_BACK.bgMode;
      }
    }
  };
  walk(options, normalizeOptions({}));
}

/* the effective transform of one element */
export function elGet(options, key) {
  const o = (options.el && options.el[key]) || {};
  return {
    dx: Number(o.dx) || 0,
    dy: Number(o.dy) || 0,
    scale: o.scale != null && isFinite(Number(o.scale)) ? Number(o.scale) : 1,
    rot: Number(o.rot) || 0,
    opacity: o.opacity != null && isFinite(Number(o.opacity)) ? Number(o.opacity) : 1,
    hidden: !!o.hidden,
    src: o.src || '',
  };
}

export function elSet(options, key, patch) {
  if (!options.el) options.el = {};
  options.el[key] = { ...(options.el[key] || {}), ...patch };
  return options.el[key];
}

/* which pages a design produces, in export order. `counts` says how many
   pages each part laid out to ({front, jinx, first, other, both} — a long
   script continues onto a second sheet, a long night onto a second page). */
export function pageList(options, counts) {
  const c = counts || {};
  const pages = [];
  const nFront = Math.max(1, c.front || 1);
  for (let i = 0; i < nFront; i++) {
    pages.push({ kind: 'front', index: i, of: nFront, label: nFront > 1 ? 'Sheet ' + (i + 1) : 'Script Sheet' });
  }
  const ni = options.night || DEFAULT_NIGHT;
  const nightPages = (which, label) => {
    const n = Math.max(1, c[which] || 1);
    for (let i = 0; i < n; i++) {
      pages.push({ kind: 'night', which, index: i, of: n, label: label + (n > 1 ? ' ' + (i + 1) : '') });
    }
  };
  // c.split: the two nights were too long to share a page (app.js)
  if (ni.combined && ni.first && ni.other && !c.split) {
    nightPages('both', 'Night Order');
  } else {
    if (ni.first || c.split) nightPages('first', ni.titleFirst || 'First Night');
    if (ni.other || c.split) nightPages('other', ni.titleOther || 'Other Nights');
  }
  // a jinx page with nothing on it (counts.jinx === 0) is no page at all
  if (options.jinxPage && options.jinxPage.enabled && c.jinx !== 0) {
    const n = Math.max(1, c.jinx || 1);
    for (let i = 0; i < n; i++) {
      pages.push({ kind: 'jinx', index: i, of: n, label: (options.jinxPage.title || c.jinxTitle || 'Jinxes') + (n > 1 ? ' ' + (i + 1) : '') });
    }
  }
  if (options.exportOpts && options.exportOpts.pages && options.exportOpts.pages.back) {
    pages.push({ kind: 'back', index: 0, of: 1, label: 'Back Cover' });
  }
  return pages;
}

export function pageKey(p) {
  if (!p) return '';
  if (p.kind === 'front') return 'front:' + p.index;
  if (p.kind === 'night') return 'night:' + p.which + (p.index ? ':' + p.index : '');
  if (p.kind === 'jinx') return 'jinx' + (p.index ? ':' + p.index : '');
  return p.kind;
}

/* does a sticker belong on this page? `page` on a sticker is 'all', a
   page kind ('front', 'night', 'jinx', 'back') or an exact pageKey */
export function stickerOnPage(st, p) {
  const where = st.page || 'front';
  if (where === 'all') return true;
  if (where === p.kind) return true;
  return where === pageKey(p);
}
