/* Fancy Scripts — the settings cards that are built once. */

import {
  PAGE_SHAPES, SHEET, PRESETS, normalizeOptions, seedBackTexts, deepMerge, elGet, elSet, TEAM_ORDER, TEAM_NAMES,
  balancedTeam, pageStyle, lookPath, PAGE_FORMATS,
} from './script.js';
import { options, $, set, parsed, derived, addAsset, setPath, selectedId } from './state.js';
import { toast } from './messages.js';
import {
  reparse, requestRender, styleChanged, commit, afterOptionsReplaced, bindLook, styleGroup, lookDefault, ALL_STYLES,
  lookValue, lookStyle,
} from './page.js';
import { saveDesign, loadFile } from './projects.js';
import { openCloudDesign, cloudDelete, cloudDirty, cloudPush, paintCloud } from './sync.js';
import {
  pct, makeToggle, bindPath, makeSelect, syncControls, makeHint, makeLabel, makeRow, makeButton, makeUpload,
  buildFontSelects, beginCard, makeText, bindings, makeArtPicker, makeColor, makeFont, cardPaths, makeSlider,
  fmtNum, endCard, useFontFile, signed, fmtEm, fmtDeg,
} from './controls.js';
import { buildCharPanel, buildElementPanel } from './panels.js';
import { IOS } from './export.js';
import { hslToHex } from './util.js';

/* while auto-fit is on, the density slider tracks the density it solved
   for — so the thumb is honest, and dragging it takes over from there */
let densityBinding = null;
let nightDensityBinding = null;
let jinxDensityBinding = null;
export function showSolvedDensity(node, p) {
  const solved = Number(node.dataset.fsDensity);
  if (!solved) return;
  const show = (bnd, on) => {
    if (!bnd || !on) return;
    const input = bnd.el.querySelector('input');
    const val = bnd.el.querySelector('.fs-slider-val');
    input.value = solved;
    val.textContent = 'auto · ' + pct(solved);
  };
  if (p.kind === 'front') show(densityBinding, options.fitToContent);
  if (p.kind === 'night') show(nightDensityBinding, options.night.fit !== false);
  if (p.kind === 'jinx') show(jinxDensityBinding, options.jinxPage.fit !== false);
}

/* ── the fixed cards ─────────────────────────────────────────────────── */
/* under the script picker, where it is seen first: the Bootlegger changes
   the roster, so the script is read again (as the icon proxy toggle does) */
export function buildScriptOpts() {
  const box = $('fs-script-opts');
  makeToggle(box, 'Bootlegger', bindPath('bootlegger'), {
    onChange: () => { reparse(); buildCharPanel(); requestRender(); },
  });
}

export function buildPagesCard() {
  const box = $('fs-pages-box');
  const styles = [['classic', 'Printed sheet'], ['app', 'App view'], ['columns', 'Night columns']];
  makeSelect(box, 'Script sheet style', styles, bindPath('sheetStyle'), { onChange: styleChanged });
  makeSelect(box, 'Night sheet style', [['ribbon', 'Ribbon'], ['classic', 'Printed sheet'], ['app', 'App view']],
    bindPath('night.style'), { onChange: styleChanged });
  // each tick decides whether its night is printed; sharing a page is only
  // a layout, offered while both are
  makeToggle(box, 'First Night sheet', bindPath('night.first'), { onChange: () => syncControls() });
  makeToggle(box, 'Other Nights sheet', bindPath('night.other'), { onChange: () => syncControls() });
  makeToggle(box, 'Both nights on one page (two columns)', bindPath('night.combined'), {
    disabled: () => !(options.night.first && options.night.other),
  });
  makeToggle(box, 'Jinxes & bootlegger rules page', bindPath('jinxPage.enabled'));
  const jinxEmpty = makeHint(box, 'This script has no jinxes or Bootlegger rules.');
  jinxEmpty.id = 'fs-jinx-empty';
  jinxEmpty.hidden = true;
  makeToggle(box, 'Back cover', { get: () => options.exportOpts.pages.back, set: (v) => { options.exportOpts.pages.back = v; options.includeBackCover = v; } });
  makeSelect(box, 'Page shape', PAGE_SHAPES.map(([, label], i) => [String(i), label]), {
    get: () => {
      const r = Number(options.pageRatio) || SHEET.ratio;
      let best = 0;
      PAGE_SHAPES.forEach(([v], i) => { if (Math.abs(v - r) < Math.abs(PAGE_SHAPES[best][0] - r)) best = i; });
      return String(best);
    },
    set: (v) => {
      const shape = PAGE_SHAPES[Number(v)];
      options.pageRatio = shape[0];
      // a shape that is a paper size fills that paper in the PDF
      if (shape[2]) { options.exportOpts.pageSize = shape[2]; syncControls(); }
    },
  });

  makeLabel(box, 'Look');
  const row = makeRow(box, 'fs-row-between');
  const sel = document.createElement('select');
  sel.className = 'fs-select';
  sel.setAttribute('aria-label', 'Look');
  for (const p of PRESETS) {
    const o = document.createElement('option');
    o.value = p.key; o.textContent = p.name;
    sel.append(o);
  }
  row.append(sel);
  makeButton(row, 'Apply', () => applyPreset(sel.value));
  makeButton(row, 'Shuffle', shuffleColors);

  makeLabel(box, 'Design');
  const r2 = makeRow(box);
  makeButton(r2, 'Save design file', saveDesign);
  makeUpload(r2, 'Load design file', '.json,application/json', (_, file) => loadFile(file));
  makeButton(r2, 'Reset everything', () => {
    if (!confirm('Reset every setting for this script?')) return;
    set({ options: normalizeOptions({}) });
    options.back.texts = seedBackTexts(parsed.meta.name);
    set({ backColorSeeded: false });
    commit();
    afterOptionsReplaced();
    buildFontSelects();
  });
  const wrap = document.createElement('div');
  wrap.id = 'fs-cloud';
  wrap.hidden = true;
  box.append(wrap);
  makeLabel(wrap, 'My designs');
  const mine = makeRow(wrap);
  mine.style.flexWrap = 'nowrap';
  const pick = document.createElement('select');
  pick.className = 'fs-select';
  pick.id = 'fs-cloud-sel';
  pick.style.flex = '1';
  pick.style.minWidth = '0';
  pick.setAttribute('aria-label', 'My designs');
  pick.addEventListener('change', () => { if (pick.value) openCloudDesign(pick.value, false); });
  mine.append(pick);
  makeButton(mine, 'Delete', cloudDelete).id = 'fs-cloud-del';
  makeHint(box, 'Autosaved in this browser.').id = 'fs-save-hint';
  const keep = makeButton(makeRow(box), 'Save to my designs', () => { cloudDirty(); cloudPush(); });
  keep.id = 'fs-cloud-save';
  keep.hidden = true;
  paintCloud();
}

/* a random colour family: one hue for the ribbon, title and back cover,
   with the good/evil inks nudged to sit well beside it */
function shuffleColors() {
  const h = Math.floor(Math.random() * 360);
  const s2 = 0.45 + Math.random() * 0.35;
  options.sidebarColor = hslToHex(h, s2, 0.13 + Math.random() * 0.12);
  options.titleColor = hslToHex(h, Math.min(0.8, s2 + 0.1), 0.1 + Math.random() * 0.08);
  options.titleStyle = 'emboss';
  options.back.bgColor = hslToHex((h + (Math.random() < 0.5 ? 0 : 180)) % 360, s2, 0.22 + Math.random() * 0.12);
  set({ backColorSeeded: true });
  commit();
  afterOptionsReplaced();
  toast('New colours. Undo to go back');
}

function applyPreset(key) {
  const p = PRESETS.find((x) => x.key === key);
  if (!p) return;
  set({ options: normalizeOptions(deepMerge(options, p.patch)) });
  if (p.patch.back && p.patch.back.bgColor) set({ backColorSeeded: true });
  commit();
  afterOptionsReplaced();
  toast(p.name + ' applied');
}

export function buildTitleCard() {
  const box = $('fs-title-box');
  beginCard();
  const title = bindPath('titleOverride');
  makeText(box, 'Title (blank = the script’s own)', {
    get: title.get,
    set: (v) => { const was = coverTitle(); title.set(v); followCoverTitle(was); },
  });
  // shown while the back cover carries other words than the title
  const cn = makeHint(box, '');
  cn.id = 'fs-cover-note';
  cn.hidden = true;
  cn.append(document.createTextNode(''), ' ');
  const cb = document.createElement('button');
  cb.type = 'button';
  cb.className = 'fs-linkish';
  cb.textContent = 'Update it';
  cb.addEventListener('click', () => { restackCover(); commit(); });
  cn.append(cb);
  bindings.add({ refresh: paintCoverNote, el: cn });
  makeText(box, 'Author (blank = the script’s own)', bindPath('authorOverride'));
  makeText(box, 'Credit prefix (“by ”)', bindPath('authorPrefix'));
  makeToggle(box, 'Show the title band (title, author, skull, flourishes)', bindPath('showHeader'));
  makeToggle(box, 'Use the script’s logo image as the title', bindPath('useLogo'));
  makeToggle(box, 'Author credit under the title', bindPath('showAuthor'));
  makeToggle(box, 'Skull', bindLook('showSkull'));
  makeToggle(box, 'Flourishes', bindLook('showFlourishes'));
  makeArtPicker(box, 'Skull art', 'skull');
  makeColor(makeRow(box, 'fs-colors'), 'Title colour', bindLook('titleColor'));
  makeFont(box, 'Title font', bindLook('fontTitle'));
  const tc = styleGroup(box, 'front', 'classic');
  makeToggle(tc, 'Slide the skull and flourishes in to meet a short title', bindPath('hugDecor'));
  makeToggle(tc, 'Move the title and skull to the left', bindPath('titleLeft'));
  // a top corner: any character with its ability, and the Bootlegger rules
  makeSelect(box, 'Character at the top', () => [['', 'None'],
    ...(derived ? derived.characters : []).map((c) => [c.id, c.name])], bindPath('topChar'), { dynamic: true });
  makeSelect(box, 'Its corner', [['right', 'Top right'], ['left', 'Top left']], bindPath('topCharSide'));
  if (cardPaths) cardPaths.add('el.topChar');
  makeSlider(box, 'Character size', 0.5, 2, 0.05, pct,
    { get: () => elGet(options, 'topChar').scale, set: (v) => elSet(options, 'topChar', { scale: v }) }, { reset: 1 });
  makeToggle(box, 'Bootlegger rules in the top right', bindPath('bootRulesTop'));
  makeSelect(box, 'Icon beside the rules', [['bootlegger', 'Bootlegger'], ['djinn', 'Djinn'], ['none', 'No icon']],
    bindPath('bootRulesIcon'));
  if (cardPaths) cardPaths.add('el.bootRules');
  makeSlider(box, 'Rules size', 0.5, 2, 0.05, pct,
    { get: () => elGet(options, 'bootRules').scale, set: (v) => elSet(options, 'bootRules', { scale: v }) }, { reset: 1 });
  makeFont(box, 'Rules font', bindPath('bootRulesFont'));
  makeColor(makeRow(box, 'fs-colors'), 'Rules colour', bindPath('bootRulesColor'));
  makeArtPicker(tc, 'Section dividers', 'dividers');
  makeArtPicker(tc, 'Garland at the foot', 'garland');
  makeSelect(tc, 'Title style', [['classic', 'Classic (indigo emboss)'], ['emboss', 'Emboss from the title colour'],
    ['gradient', 'Two-colour gradient'], ['flat', 'Flat colour']], bindPath('titleStyle'));
  const colors = makeRow(tc, 'fs-colors');
  makeColor(colors, 'Gradient 2nd', bindPath('titleColor2'));
  makeColor(colors, 'Bronze offset', bindPath('titleShadowColor'));
  makeSlider(tc, 'Offset shadow strength', 0, 3, 0.05, fmtNum(2), bindPath('titleShadow'), { reset: 1 });
  makeArtPicker(styleGroup(box, 'front', 'app'), 'Garland at the foot', 'appGarland');
  makeArtPicker(styleGroup(box, 'front', 'columns'), 'Garland at the foot', 'colGarland');
  makeText(box, 'Footnote text (blank = “*Not the first night”)', bindPath('footnoteText'));
  endCard(box);
}

export function buildLayoutCard() {
  const box = $('fs-layout-box');
  beginCard();
  makeSelect(box, 'Character order', [['script', 'As in the script'], ['official', 'Official style'],
    ['sao', 'Steven Approved Order'], ['alpha', 'Alphabetical']], bindPath('sortMode'));
  makeSelect(styleGroup(box, 'front', 'classic'), 'Columns', [['even', 'Two, even (official)'], ['shared', 'Two, classic (col 2 under the title)'], ['single', 'One wide column']],
    bindPath('columnLayout'));
  makeSelect(styleGroup(box, 'front', 'classic'), 'Split each team', [['count', 'Half and half'], ['balance', 'Balance by text length']],
    bindPath('columnSplit'));
  const appG = styleGroup(box, 'front', 'app');
  makeSlider(appG, 'Move the ability toward the icons', -10, 6, 0.1, signed(1, '%'), bindPath('app.textShift'), { reset: 0 });
  makeToggle(appG, 'Coloured bar beside the ability', bindPath('app.showBars'));
  makeSlider(appG, 'Bar width', 0.5, 3, 0.05, pct, bindPath('app.barWidth'), { reset: 1 });
  const colG = styleGroup(box, 'front', 'columns');
  makeSelect(colG, 'Reading order', [['across', 'Across, row by row'], ['down', 'Down, column by column']], bindPath('colOrder'))
    .el.title = 'How each team flows into its columns. Character order (SAO and the rest) follows it.';
  if (cardPaths) cardPaths.add('colBalance'); // so "Reset this card" puts the ticks back too
  makeLabel(colG, 'Balance the columns');
  makeHint(colG, 'Every column of a ticked team ends on the same line.');
  const balRow = makeRow(colG, 'fs-colors');
  for (const team of TEAM_ORDER) {
    makeToggle(balRow, TEAM_NAMES[team], {
      get: () => balancedTeam(options, team),
      set: (on) => {
        // a design saved with one switch for the whole sheet stored `true`
        const was = options.colBalance;
        const map = {};
        for (const t of TEAM_ORDER) map[t] = was === true || !!(was && was[t]);
        map[team] = on;
        options.colBalance = map;
      },
    });
  }
  makeLabel(colG, 'Team sizes');
  for (const team of TEAM_ORDER) {
    makeSlider(colG, TEAM_NAMES[team], 0.5, 1.6, 0.01, pct, bindPath('colTeamSize.' + team), { reset: 1 });
  }
  makeToggle(box, 'Auto-fit text to fill the page', bindPath('fitToContent'), { onChange: () => syncControls() });
  makeToggle(box, 'Jinx icons beside names', bindPath('showJinxes'));
  makeToggle(box, 'Jinx rules under the characters', bindPath('jinxText'));
  makeToggle(box, 'Colour good and evil words', bindPath('colorKeywords'));
  makeToggle(box, '“*Not the first night” footnote', bindPath('showFootnote'));
  makeToggle(box, 'Team labels', bindPath('showLabels'));
  const lc = styleGroup(box, 'front', 'classic');
  makeSelect(lc, 'Team labels as', [['ribbon', 'Ribbon labels (official)'], ['heading', 'Headings over each team'], ['both', 'Both']], bindPath('labelStyle'));
  // where the team labels sit (the same offsets as the Elements card)
  if (cardPaths) cardPaths.add('el.labels');
  const lab = (k) => ({ get: () => elGet(options, 'labels')[k], set: (v) => elSet(options, 'labels', { [k]: v }) });
  makeSlider(lc, 'Move team labels left / right', -3, 3, 0.05, signed(2, '%'), lab('dx'), { reset: 0 });
  makeSlider(lc, 'Move team labels up / down', -5, 5, 0.05, signed(2), lab('dy'), { reset: 0 });
  makeToggle(box, 'Character counts in the team labels', bindPath('labelCounts'));
  makeToggle(box, 'Section dividers', bindLook('showDividers'));
  makeToggle(box, 'Even out icon sizes (ink normalisation)', bindPath('normalizeIcons'));
  makeToggle(box, 'Route off-site icons through a proxy (safer export)', bindPath('proxyIcons'), { onChange: () => reparse() });
  densityBinding = makeSlider(box, 'Text density', 0.5, 1.5, 0.01, pct, bindPath('density'), {
    // touching the density slider IS choosing manual density — a disabled
    // slider just read as broken, so auto-fit unticks itself instead
    onInput: () => { if (options.fitToContent) { options.fitToContent = false; syncControls(); } },
    reset: 1,
  });
  makeSlider(box, 'Space between characters', 0.5, 3, 0.05, pct, bindLook('rowGap'), { reset: 1 });
  makeSlider(box, 'Icon size', 0.6, 1.6, 0.01, pct, bindPath('iconSize'), { reset: 1 });
  makeSlider(box, 'Move every icon left / right', -5, 5, 0.05, signed(2, '%'), bindPath('iconShiftX'), { reset: 0 });
  makeSlider(box, 'Move every icon up / down', -3, 3, 0.05, signed(2), bindPath('iconShiftY'), { reset: 0 });
  makeSlider(box, 'Text size', 0.7, 1.4, 0.01, pct, bindPath('textSize'), { reset: 1 });
  makeSlider(box, 'Name size', 0.6, 1.5, 0.01, pct, bindPath('nameSize'), { reset: 1 });
  makeSlider(box, 'Jinx icon size', 0.5, 2, 0.01, pct, bindPath('jinxIconSize'), { reset: 1 });
  makeSlider(box, 'Ability line spacing', 0.8, 1.5, 0.01, pct, bindPath('abilityLine'), { reset: 1 });
  makeSlider(box, 'Name letter spacing', -0.05, 0.2, 0.005, fmtEm, bindLook('nameSpacing'), { reset: lookDefault('nameSpacing') });
  makeSlider(styleGroup(box, 'front', 'classic'), 'Column text width', 0.7, 1.15, 0.01, pct, bindPath('columnWidth'), { reset: 1 });
  makeSlider(box, 'Team label size', 0.5, 1.6, 0.01, pct, bindPath('labelSize'), { reset: 1 });
  makeSlider(box, 'Team label spacing', -0.3, 0.3, 0.01, fmtEm, bindLook('labelSpacing'), { reset: lookDefault('labelSpacing') });
  makeSlider(box, 'Divider strength', 0, 1.5, 0.01, pct, bindLook('dividerOpacity'), { reset: 1 });
  makeSlider(box, 'Icon shadow', 0, 2, 0.05, fmtNum(2), bindPath('iconShadow'), { reset: 1 });
  makeSelect(box, 'Icon effect', [['none', 'None'], ['vivid', 'Vivid'], ['sepia', 'Sepia'], ['grayscale', 'Grayscale'],
    ['engraved', 'Engraved (ink)']], bindPath('iconEffect'));
  makeSelect(box, 'Name style', [['normal', 'As written'], ['smallcaps', 'Small caps'], ['upper', 'CAPITALS']], bindLook('nameCase'));
  makeSelect(styleGroup(box, 'front', ['classic', 'columns']), 'Ability alignment', [['left', 'Left'], ['center', 'Centred'], ['justify', 'Justified']],
    bindLook('abilityAlign'));
  makeSelect(box, 'Setup notes [+2 Outsiders]', [['plain', 'Plain'], ['italic', 'Italic'], ['bold', 'Bold'], ['muted', 'Muted']], bindPath('bracketStyle'));
  makeLabel(box, 'Hide a whole team');
  const hide = makeRow(box, 'fs-colors');
  for (const t of TEAM_ORDER) makeToggle(hide, TEAM_NAMES[t], bindPath('hideTeams.' + t));
  makeLabel(box, 'Team labels (blank = the official wording)');
  for (const t of TEAM_ORDER) makeText(box, TEAM_NAMES[t], bindPath('teamLabels.' + t));
  endCard(box);
}

export function buildColorsCard() {
  const box = $('fs-colors-box');
  beginCard();
  const main = makeRow(box, 'fs-colors');
  makeColor(main, 'Good names', bindLook('goodColor'));
  makeColor(main, 'Evil names', bindLook('evilColor'));
  makeColor(main, 'Travellers / Loric', bindLook('neutralColor'));
  const fg = styleGroup(box, 'front', ALL_STYLES);
  const cc = makeRow(fg, 'fs-colors');
  makeColor(cc, 'Ability text', bindLook('inkColor'));
  makeColor(cc, 'Author', bindLook('authorColor'));
  makeColor(cc, 'Ribbon labels', bindLook('labelColor'));
  makeColor(cc, 'Footnote', bindLook('footnoteColor'));
  makeColor(makeRow(styleGroup(box, 'front', ['classic', 'columns']), 'fs-colors'), 'Team headings', bindPath('headingColor'),
    { clearable: true, fallback: () => (pageStyle(options, 'front') === 'columns' ? '#0064ac' : options.goodColor) });
  makeLabel(box, 'Per team (× = follow good/evil)');
  const teams = makeRow(box, 'fs-colors');
  for (const t of TEAM_ORDER) {
    makeColor(teams, TEAM_NAMES[t], bindLook('teamColors.' + t),
      { clearable: true, fallback: () => lookValue(t === 'minion' || t === 'demon' ? 'evilColor' : t === 'townsfolk' || t === 'outsider' ? 'goodColor' : 'neutralColor') });
  }
  const rb = styleGroup(box, 'front', ALL_STYLES);
  makeLabel(rb, 'Sidebar ribbon');
  makeSelect(rb, 'Ribbon', [['damask', 'Damask art (tinted)'], ['flat', 'Flat colour'], ['none', 'No ribbon']], bindLook('sidebarMode'));
  const sb = makeRow(rb, 'fs-colors');
  makeColor(sb, 'Ribbon colour', bindLook('sidebarColor'));
  makeSlider(styleGroup(rb, 'front', 'classic'), 'Ribbon shading', 0, 1, 0.01, pct, bindPath('sidebarShade'), { reset: 0.35 });
  makeSlider(rb, 'Pattern strength', 0, 1, 0.01, pct, bindLook('sidebarContrast'), { reset: 0.75 });
  makeSlider(styleGroup(rb, 'front', ['classic', 'columns']), 'Ribbon width', 0.6, 1.4, 0.01, pct, bindLook('sidebarWidth'), { reset: 1 });
  makeToggle(styleGroup(rb, 'front', 'classic'), 'Gold edge beside the ribbon', bindPath('ribbonEdge'));
  // the app view's ribbon art is an element of its own
  const ribbonKey = () => (pageStyle(options, 'front') === 'app' ? 'appSidebar' : 'sidebar');
  const up = makeRow(rb);
  makeUpload(up, 'Upload ribbon art', 'image/*', (url) => { elSet(options, ribbonKey(), { src: addAsset(url) }); commit(); });
  makeButton(up, 'Built-in art', () => { elSet(options, ribbonKey(), { src: '' }); commit(); });
  endCard(box);
}

export function buildFontsCard() {
  const box = $('fs-fonts-box');
  beginCard();
  const fc = styleGroup(box, 'front', ALL_STYLES);
  makeFont(fc, 'Character names', bindLook('fontName'));
  makeFont(fc, 'Ability text', bindLook('fontAbility'));
  makeFont(fc, 'Team labels', bindLook('fontLabel'));
  makeFont(fc, 'Author credit', bindLook('fontAuthor'));
  makeFont(fc, 'Footnote', bindLook('fontFootnote'));
  makeLabel(box, 'Your own font');
  const row = makeRow(box);
  makeUpload(row, 'Upload a font (.ttf / .otf / .woff2)', '.ttf,.otf,.woff,.woff2,font/*', (url, file) => {
    useFontFile(file, url);
  });
  endCard(box);
}

function bgControls(box, path, page) {
  // `path` may be 'look': the script sheet's paper, per style
  const look = path === 'look';
  const at = (sub) => (look ? lookPath(lookStyle(), 'bg.' + sub) : path + '.' + sub);
  const bind = (sub) => (look ? bindLook('bg.' + sub) : bindPath(path + '.' + sub));
  makeSelect(box, 'Background', page === 'front'
    ? [['parchment', 'Aged parchment (with garland)'], ['light', 'Light parchment'], ['plain', 'Plain colour'], ['custom', 'Your own image'], ['script', 'The script’s own background image']]
    : [['parchment', 'Aged parchment'], ['light', 'Light parchment'], ['plain', 'Plain colour'], ['custom', 'Your own image'], ['script', 'The script’s own background image']],
  bind('mode'));
  const row = makeRow(box, 'fs-colors');
  makeColor(row, 'Paper colour', bind('color'));
  const up = makeRow(box);
  makeUpload(up, 'Upload background', 'image/*', (url) => { setPath(at('src'), addAsset(url)); setPath(at('mode'), 'custom'); commit(); syncControls(); });
  makeSelect(box, 'Fit', [['cover', 'Fill the page'], ['contain', 'Fit inside'], ['stretch', 'Stretch']], bind('fit'));
  makeSlider(box, 'Brightness', 0.5, 1.5, 0.01, pct, bind('brightness'), { reset: 1 });
  makeSlider(box, 'Contrast', 0.5, 1.6, 0.01, pct, bind('contrast'), { reset: 1 });
  makeSlider(box, 'Saturation', 0, 2, 0.01, pct, bind('saturate'), { reset: 1 });
  makeSlider(box, 'Sepia', 0, 1, 0.01, pct, bind('sepia'), { reset: 0 });
  makeSlider(box, 'Hue shift', -180, 180, 1, fmtDeg, bind('hue'), { reset: 0 });
  makeSlider(box, 'Vignette', 0, 1, 0.01, pct, bind('vignette'), { reset: 0 });
}

export function buildBgCard() {
  beginCard();
  bgControls($('fs-bg-box'), 'look', 'front');
  endCard($('fs-bg-box'));
}

export function buildNightCard() {
  const box = $('fs-night-box');
  beginCard();
  makeText(box, 'First night title', bindPath('night.titleFirst'));
  makeText(box, 'Other nights title', bindPath('night.titleOther'));
  const nr = styleGroup(box, 'night', 'classic');
  makeToggle(nr, 'Ribbon down the right edge (ribbon style)', bindPath('night.ribbon'));
  makeToggle(nr, 'Indent the second line of a reminder (ribbon style)', bindPath('night.hang'));
  makeToggle(box, 'Split one night over two columns', bindPath('night.twoColumns'));
  makeToggle(box, 'Dusk, Minion Info, Demon Info and Dawn', bindPath('night.showMeta'));
  const stepRow = makeRow(box, 'fs-colors');
  for (const [k, label] of [['dusk', 'Hide Dusk'], ['minioninfo', 'Hide Minion Info'], ['demoninfo', 'Hide Demon Info'], ['dawn', 'Hide Dawn']]) {
    makeToggle(stepRow, label, bindPath('night.hideSteps.' + k));
  }
  const nc = styleGroup(box, 'night', 'classic');
  makeToggle(nc, 'Hairline under every step', bindPath('night.rowLines'));
  makeToggle(nc, 'Faint band behind every other step', bindPath('night.zebra'));
  const na = styleGroup(box, 'night', 'app');
  makeToggle(na, 'Page title (First Night, Other Nights)', bindPath('night.appTitle'));
  makeToggle(box, 'Reminder text under each name', bindPath('night.showReminders'));
  makeToggle(box, 'Follow the script’s own night order when the file has one', bindPath('night.useScriptOrder'));
  const ord = makeRow(box);
  makeButton(ord, 'Reset the night order', () => { options.night.order = { first: null, other: null }; commit(); toast('Night order reset'); });
  makeHint(box, 'Drag a step on the sheet to reorder it.');
  makeToggle(box, 'Number the steps', bindPath('night.numbered'));
  makeToggle(box, 'Script logo', bindPath('night.showLogo'));
  makeToggle(box, 'Script name when there is no logo', bindPath('night.showName'));
  makeToggle(box, 'Auto-fit the list to the page', bindPath('night.fit'), { onChange: () => syncControls() });
  nightDensityBinding = makeSlider(box, 'List density', 0.5, 1.5, 0.01, pct, bindPath('night.density'), {
    onInput: () => { if (options.night.fit !== false) { options.night.fit = false; syncControls(); } }, reset: 1,
  });
  makeSlider(box, 'Smallest auto-fit before a second page', 0.4, 1, 0.01, pct, bindPath('night.minFit'), { reset: 0.68 });
  makeSlider(box, 'Icon size', 0.6, 1.6, 0.01, pct, bindPath('night.iconSize'), { reset: 1 });
  makeSlider(box, 'Name size', 0.6, 1.5, 0.01, pct, bindPath('night.nameSize'), { reset: 1 });
  makeSlider(box, 'Reminder text size', 0.7, 1.4, 0.01, pct, bindPath('night.textSize'), { reset: 1 });
  makeSlider(box, 'Space between steps', 0, 2.5, 0.05, fmtNum(2), bindPath('night.rowGap'), { reset: 1 });
  makeSlider(box, 'Icon shadow', 0, 2, 0.05, fmtNum(2), bindPath('night.iconShadow'), { reset: 1 });
  makeSlider(box, 'Move every icon left / right', -5, 5, 0.05, signed(2, '%'), bindPath('night.iconShiftX'), { reset: 0 });
  makeSlider(box, 'Move every icon up / down', -3, 3, 0.05, signed(2), bindPath('night.iconShiftY'), { reset: 0 });
  makeSelect(box, 'Reminder token mark', [['dot', 'Dot'], ['token', 'Little token with the icon'], ['none', 'None']], bindPath('night.dotStyle'));
  makeSelect(box, 'Info tokens (YOU ARE)', [['caps', 'Bold condensed caps'], ['bold', 'Bold'], ['plain', 'Plain']], bindPath('night.tokenStyle'));
  makeLabel(box, 'Colours (× = follow the sheet)');
  const colors = makeRow(box, 'fs-colors');
  makeColor(colors, 'Good names', bindPath('night.goodColor'), { clearable: true, fallback: () => options.goodColor });
  makeColor(colors, 'Evil names', bindPath('night.evilColor'), { clearable: true, fallback: () => options.evilColor });
  makeColor(colors, 'Travellers / Fabled', bindPath('night.neutralColor'), { clearable: true, fallback: () => options.neutralColor });
  makeColor(colors, 'Dusk / Info / Dawn', bindPath('night.metaColor'), { clearable: true, fallback: () => (options.night.style === 'classic' ? '#1c1c1c' : '#8a7b58') });
  makeColor(colors, 'Reminder text', bindPath('night.textColor'));
  makeColor(colors, 'Page title', bindPath('night.titleColor'));
  const nrc = makeRow(styleGroup(box, 'night', 'classic'), 'fs-colors');
  makeColor(nrc, 'Reminder dots', bindPath('night.dotColor'));
  makeColor(nrc, 'Ribbon', bindPath('night.ribbonColor'), { clearable: true, fallback: () => options.sidebarColor });
  makeLabel(box, 'Fonts');
  const nfo = styleGroup(box, 'night', 'classic');
  makeFont(nfo, 'Page title', bindPath('night.fontTitle'));
  makeFont(nfo, 'Names', bindPath('night.fontName'));
  makeFont(nfo, 'Reminder text', bindPath('night.fontText'));
  makeFont(box, 'Info tokens', bindPath('night.fontToken'));
  makeLabel(box, 'Step icons (upload your own)');
  const steps = makeRow(box);
  for (const [k, label] of [['dusk', 'Dusk'], ['minion', 'Minion Info'], ['demon', 'Demon Info'], ['dawn', 'Dawn']]) {
    makeUpload(steps, label, 'image/*', (url) => { options.night.stepIcons[k] = addAsset(url); commit(); });
  }
  makeButton(steps, 'Built-in icons', () => { options.night.stepIcons = { dusk: '', minion: '', demon: '', dawn: '' }; commit(); });
  const nb = styleGroup(box, 'night', 'classic');
  makeLabel(nb, 'Background');
  bgControls(nb, 'night.bg', 'list');
  makeHint(styleGroup(box, 'night', 'app'), 'Ribbon, fonts and paper: App view card.');
  endCard(box);
}

/* the app view's own look, for whichever pages use it */
export function buildAppCard() {
  const box = $('fs-app-box');
  beginCard();
  makeLabel(box, 'Night sheet rows');
  makeSlider(box, 'Space between steps', 0.5, 3, 0.05, pct, bindPath('app.nightRowGap'), { reset: 1 });
  makeSlider(box, 'Move the reminder toward the icons', -10, 6, 0.1, signed(1, '%'), bindPath('app.nightTextShift'), { reset: 0 });
  makeSelect(box, 'Ribbon', [['damask', 'Damask art (tinted)'], ['flat', 'Flat colour'], ['none', 'No ribbon']], bindPath('app.sidebarMode'));
  const rc = makeRow(box, 'fs-colors');
  makeColor(rc, 'Ribbon colour', bindPath('app.sidebarColor'));
  makeColor(rc, 'Team names', bindPath('app.labelColor'));
  const up = makeRow(box);
  makeUpload(up, 'Upload ribbon art', 'image/*', (url) => { elSet(options, 'appSidebar', { src: addAsset(url) }); commit(); });
  makeButton(up, 'Built-in art', () => { elSet(options, 'appSidebar', { src: '' }); commit(); });
  makeLabel(box, 'Colours');
  const cc = makeRow(box, 'fs-colors');
  makeColor(cc, 'Ability text', bindPath('app.inkColor'));
  makeColor(cc, 'Title', bindPath('app.titleColor'));
  makeColor(cc, 'Author', bindPath('app.authorColor'));
  makeColor(cc, 'Footnote', bindPath('app.footnoteColor'));
  makeLabel(box, 'Fonts');
  makeFont(box, 'Names', bindPath('app.fontName'));
  makeFont(box, 'Ability and reminder text', bindPath('app.fontText'));
  makeFont(box, 'Team names', bindPath('app.fontLabel'));
  makeSlider(box, 'Team name spacing', -0.1, 0.3, 0.01, fmtEm, bindPath('app.labelSpacing'), { reset: 0.04 });
  makeLabel(box, 'Bars');
  makeToggle(box, 'Coloured bar beside the reminder', bindPath('app.showBars'));
  makeSlider(box, 'Bar width', 0.5, 3, 0.05, pct, bindPath('app.barWidth'), { reset: 1 });
  makeArtPicker(box, 'Corner art, first night', 'nightDecorFirst');
  makeArtPicker(box, 'Corner art, other nights', 'nightDecorOther');
  makeLabel(box, 'Your own art');
  const art = makeRow(box);
  for (const [key, label] of [['nightDecorFirst', 'Corner, first night'], ['nightDecorOther', 'Corner, other nights']]) {
    makeUpload(art, label, 'image/*', (url) => { elSet(options, key, { src: addAsset(url) }); commit(); buildElementPanel(); });
  }
  makeButton(art, 'Remove them', () => {
    for (const key of ['nightDecorFirst', 'nightDecorOther']) elSet(options, key, { src: '' });
    commit();
  });
  makeLabel(box, 'Paper');
  bgControls(box, 'app.bg', 'front');
  endCard(box);
}

export function buildJinxCard() {
  const box = $('fs-jinx-box');
  beginCard();
  makeSelect(box, 'Page style', [['ribbon', 'Ribbon (like the night sheets)'], ['classic', 'Classic (title at the top)']], bindPath('jinxPage.style'));
  makeText(box, 'Page title (blank = automatic)', bindPath('jinxPage.title'));
  makeToggle(box, 'Ribbon down the right edge (ribbon style)', bindPath('jinxPage.ribbon'));
  makeToggle(box, 'Bootlegger rules from the script (_meta.bootlegger)', bindPath('jinxPage.showHouseRules'));
  makeToggle(box, 'Travellers, Fabled and Loric on this page', bindPath('jinxPage.extraTeams'));
  makeText(box, 'Bootlegger rules heading', bindPath('jinxPage.houseTitle'));
  makeText(box, 'Notes heading', bindPath('jinxPage.notesTitle'));
  makeText(box, 'Notes, printed under the jinxes (blank line = new paragraph)', bindPath('jinxPage.notes'), { multiline: true, rows: 4 });
  makeToggle(box, 'Script logo', bindPath('jinxPage.showLogo'));
  makeToggle(box, 'Script name when there is no logo', bindPath('jinxPage.showName'));
  makeToggle(box, 'Auto-fit the list to the page', bindPath('jinxPage.fit'), { onChange: () => syncControls() });
  jinxDensityBinding = makeSlider(box, 'List density', 0.5, 1.5, 0.01, pct, bindPath('jinxPage.density'), {
    onInput: () => { if (options.jinxPage.fit !== false) { options.jinxPage.fit = false; syncControls(); } }, reset: 1,
  });
  makeSlider(box, 'Icon size', 0.6, 1.6, 0.01, pct, bindPath('jinxPage.iconSize'), { reset: 1 });
  makeSlider(box, 'Name size', 0.6, 1.5, 0.01, pct, bindPath('jinxPage.nameSize'), { reset: 1 });
  makeSlider(box, 'Text size', 0.7, 1.4, 0.01, pct, bindPath('jinxPage.textSize'), { reset: 1 });
  makeSlider(box, 'Move every icon left / right', -5, 5, 0.05, signed(2, '%'), bindPath('jinxPage.iconShiftX'), { reset: 0 });
  makeSlider(box, 'Move every icon up / down', -3, 3, 0.05, signed(2), bindPath('jinxPage.iconShiftY'), { reset: 0 });
  const colors = makeRow(box, 'fs-colors');
  makeColor(colors, 'Text', bindPath('jinxPage.textColor'));
  makeColor(colors, 'Page title', bindPath('jinxPage.titleColor'));
  makeColor(colors, 'Ribbon', bindPath('jinxPage.ribbonColor'), { clearable: true, fallback: () => options.sidebarColor });
  makeFont(box, 'Page title font', bindPath('jinxPage.fontTitle'));
  makeFont(box, 'Names', bindPath('jinxPage.fontName'));
  makeFont(box, 'Text', bindPath('jinxPage.fontText'));
  makeLabel(box, 'Background');
  bgControls(box, 'jinxPage.bg', 'list');
  endCard(box);
}

export function buildExportCard() {
  const box = $('fs-export-box');
  beginCard();
  makeSelect(box, 'PDF', [['print', 'Sharp text, through the print window'], ['image', 'Pictures, downloads straight away']],
    bindPath('exportOpts.pdfMode'));
  const paper = bindPath('exportOpts.pageSize');
  makeSelect(box, 'PDF page size', Object.entries(PAGE_FORMATS).map(([k, v]) => [k, v.label]), {
    get: paper.get,
    set: (v) => {
      paper.set(v);
      // a paper takes the page shape that fills it, or the sheet is centred with paper showing round it
      const f = PAGE_FORMATS[v], shape = v !== 'trim' && f && PAGE_SHAPES.find(([r]) => Math.abs(r - f.h / f.w) < 0.005);
      if (shape) { options.pageRatio = shape[0]; syncControls(); }
    },
  });
  const row = makeRow(box, 'fs-colors');
  makeColor(row, 'Paper around the sheet', bindPath('exportOpts.marginColor'));
  makeSelect(box, 'Print resolution', [['2', '2× (2484 px wide)'], ['3', '3× (3726 px wide, print)'], ['4', '4× (4968 px, large files)']],
    { get: () => String(options.exportOpts.printScale), set: (v) => { options.exportOpts.printScale = Number(v); } });
  makeSelect(box, 'Share image size', [['1', '1× (1242 px)'], ['1.5', '1.5× (1863 px)'], ['2', '2× (2484 px)']],
    { get: () => String(options.exportOpts.shareScale), set: (v) => { options.exportOpts.shareScale = Number(v); } });
  makeSlider(box, 'JPEG quality', 0.6, 1, 0.01, pct, bindPath('exportOpts.jpegQuality'), { reset: 0.92 });
  if (IOS) makeHint(box, 'On iPhone and iPad the print resolution is capped at 2.8×. Safari returns a blank image above that.');
  makeLabel(box, 'Pages in the PDF');
  makeToggle(box, 'Script sheet(s)', bindPath('exportOpts.pages.front'));
  makeToggle(box, 'Night order sheets', bindPath('exportOpts.pages.night'));
  makeToggle(box, 'Jinx page', bindPath('exportOpts.pages.jinx'));
  makeToggle(box, 'Back cover right after the script sheet (double-sided printing)', bindPath('exportOpts.duplex'));
  makeHint(box, '').id = 'fs-pdf-list';
  endCard(box);
}

/* ── the back cover's title words ──
   They are seeded from the title once, then belong to the cover. A cover
   nobody has arranged follows a retitle; one that was arranged is left
   alone, and the Title card says the two sides differ. */
function coverTitle() {
  return (options.titleOverride || '').trim() || (parsed && parsed.meta && parsed.meta.name) || 'Untitled';
}
const coverWords = (texts) => (texts || []).map((t) => String(t.text || '')).join(' ');
function coverUntouched(title) {
  const seed = seedBackTexts(title), now = options.back.texts || [];
  return seed.length === now.length && seed.every((s, i) =>
    ['text', 'x', 'y', 'size', 'rotate'].every((k) => s[k] === now[i][k]));
}
export function restackCover() {
  // a re-stack keeps the words' look
  const keep = {};
  const first = (options.back.texts || [])[0];
  if (first) for (const k of ['font', 'fill', 'fillGrad', 'fill2', 'gradAngle', 'strokeW', 'strokeColor', 'shadowX', 'shadowY', 'shadowBlur', 'shadowColor']) if (first[k] != null) keep[k] = first[k];
  options.back.texts = seedBackTexts(coverTitle()).map((t) => Object.assign(t, keep));
  if (selectedId.startsWith('back:')) set({ selectedId: '' });
  paintCoverNote();
}
function followCoverTitle(was) {
  if (coverTitle() !== was && coverUntouched(was)) restackCover();
  paintCoverNote();
}
export function paintCoverNote() {
  const el = $('fs-cover-note');
  if (!el || !parsed) return;
  const words = coverWords(options.back.texts);
  const differs = !!(options.exportOpts.pages.back && words && words !== coverWords(seedBackTexts(coverTitle())));
  el.hidden = !differs;
  const text = differs ? 'The back cover says “' + words + '”.' : '';
  // a text node's data: replacing nodes would end the title box's undo step
  if (el.firstChild.data !== text) el.firstChild.data = text;
  setBarTitle();
}
export function setBarTitle() {
  const bt = $('fs-bar-title');
  if (!bt) return;
  const text = parsed ? coverTitle() : 'Fancy Scripts';
  if (!bt.firstChild) bt.append(document.createTextNode(text));
  else if (bt.firstChild.data !== text) bt.firstChild.data = text;
}
