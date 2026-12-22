// Browser journeys for /grimoire. Not part of `node --test`: it needs a
// browser. Run it by hand against a local copy of the site:
//
//   python3 -m http.server 8765        (in the repo root)
//   node migration/tests/browser/grimoire-journeys.mjs [http://localhost:8765]
//
// It opens each saved table in migration/tests/fixtures/grimoire on a desktop
// and a phone screen and checks the things a unit test cannot: nothing throws,
// no two tokens overlap, the Town Square shows nothing private, undo does not
// turn the Town Square back into the Grimoire, and the keys do what the list
// of shortcuts says. Exits 1 on any failure. Playwright is a development
// tool only; without it the script says so and exits 0.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.log('playwright is not installed: skipped'); process.exit(0); }

const base = (process.argv[2] || 'http://localhost:8765').replace(/\/$/, '');
const dir = new URL('../fixtures/grimoire/', import.meta.url);
const fixtures = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => [f.replace('.json', ''), readFileSync(new URL(f, dir), 'utf8')]);
const SCREENS = [['desktop', { width: 1363, height: 936 }], ['phone', { width: 390, height: 844 }]];
// Words only the Storyteller may see on the fifteen-seat table.
const SECRETS = ['Fortune Teller', 'Poisoned', 'Red herring', 'Claims Mayor', 'Scarlet Woman'];

let failed = 0;
const results = [];
function check(name, ok, detail) {
  results.push((ok ? 'pass  ' : 'FAIL  ') + name + (ok || !detail ? '' : '  (' + detail + ')'));
  if (!ok) failed++;
}

const browser = await chromium.launch();
async function open(screen, game) {
  const ctx = await browser.newContext({ viewport: screen, hasTouch: screen.width < 600 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  if (game) await page.addInitScript((g) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('botc_grimoire', g); sessionStorage.setItem('seeded', '1'); } }, game);
  await page.goto(base + '/grimoire.html');
  await page.waitForSelector('#gm-app:not([hidden])');
  await page.waitForTimeout(900);
  return { ctx, page, errors };
}
const overlaps = (page) => page.evaluate(() => {
  const r = [...document.querySelectorAll('#gm-board .gm-seat > .gm-token')].map((el) => el.getBoundingClientRect());
  let n = 0;
  for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
    const d = Math.hypot(r[i].x + r[i].width / 2 - r[j].x - r[j].width / 2, r[i].y + r[i].height / 2 - r[j].y - r[j].height / 2);
    if (d < (r[i].width + r[j].width) / 2 - 1) n++;
  }
  return n;
});

for (const [sname, screen] of SCREENS) {
  for (const [name, game] of fixtures) {
    const { ctx, page, errors } = await open(screen, game);
    const seats = await page.locator('#gm-board .gm-seat').count();
    check(`${sname} ${name}: opens with its ${JSON.parse(game).players.length} seats`, seats === JSON.parse(game).players.length, seats + ' seats');
    check(`${sname} ${name}: no token overlaps another`, (await overlaps(page)) === 0);
    check(`${sname} ${name}: nothing threw`, !errors.length, errors[0]);
    await ctx.close();
  }
}

// The Town Square shows nothing private, and undo keeps it the Town Square.
for (const [sname, screen] of SCREENS) {
  const game = fixtures.find(([n]) => n === 'fifteen-names')[1];
  const { ctx, page, errors } = await open(screen, game);
  const grim = await page.locator('#gm-app').innerHTML();
  check(`${sname} view: the Grimoire shows the private words (the test can see them)`, SECRETS.every((s) => grim.includes(s)));
  await page.click('#gm-view');
  await page.waitForTimeout(700);
  const town = await page.evaluate(() => document.getElementById('gm-app').outerHTML + document.body.className);
  const leaked = SECRETS.filter((s) => town.includes(s));
  check(`${sname} view: the Town Square holds none of them`, !leaked.length, leaked.join(', '));
  check(`${sname} view: switching the view made no undo step`, await page.locator('#gm-undo').isDisabled());
  // A change made in the Town Square, undone there, stays there.
  await page.locator('#gm-board .gm-seat .gm-shroud').first().click();
  await page.waitForTimeout(300);
  await page.click('#gm-undo');
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => document.getElementById('gm-app').outerHTML);
  check(`${sname} view: undo in the Town Square does not show the Grimoire`, document_public(after) && !SECRETS.some((s) => after.includes(s)));
  check(`${sname} view: nothing threw`, !errors.length, errors[0]);
  await ctx.close();
}
// The note mark and the reminders are drawn for the Storyteller only.
function document_public(html) { return !/gm-b-note|gm-rem /.test(html); }

// Keys, a note, a message and a self-nomination, on the desktop screen.
{
  const game = fixtures.find(([n]) => n === 'eight-setup')[1];
  const { ctx, page, errors } = await open(SCREENS[0][1], game);
  await page.keyboard.press('o');
  await page.waitForTimeout(400);
  check('keys: O opens Other Nights', await page.evaluate(() => document.getElementById('gm-paper').classList.contains('open') && /Dusk/.test(document.getElementById('gm-paper').textContent)));
  await page.keyboard.press('Escape');
  await page.keyboard.press('?');
  await page.waitForSelector('.gm-keys');
  check('keys: ? lists the shortcuts', true);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // A note: written, shown on the seat, kept by a reload. Typing a shortcut letter in it does nothing else.
  await page.locator('#gm-board .gm-seat > .gm-token').first().click();
  await page.click('[data-act="m-note"]');
  await page.fill('.gm-askl textarea', 'covf bvt');
  await page.locator('.gm-askl textarea').press('v');
  await page.click('.gm-askl button[type="submit"]');
  await page.waitForTimeout(400);
  check('note: typing in it did not switch the view', !(await page.evaluate(() => document.body.classList.contains('gm-public'))));
  check('note: the seat is marked', (await page.locator('#gm-board .gm-b-note').count()) === 1);
  await page.reload();
  await page.waitForSelector('#gm-app:not([hidden])');
  await page.waitForTimeout(700);
  check('note: kept by a reload', (await page.locator('#gm-board .gm-b-note').count()) === 1);

  // A message.
  await page.keyboard.press('m');
  await page.click('.gm-chip.gm-num[data-k="2"]');
  await page.click('[data-act="c-show"]');
  await page.waitForSelector('.gm-cardsay');
  check('message: the card shows what was chosen', (await page.locator('.gm-cardsay').textContent()) === '2');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // A player nominates themself.
  await page.locator('#gm-board .gm-seat > .gm-token').nth(3).click();
  await page.click('[data-act="m-nominate"]');
  await page.waitForTimeout(300);
  await page.locator('#gm-board .gm-seat > .gm-token').nth(3).click();
  await page.waitForTimeout(500);
  const nom = await page.evaluate(() => JSON.parse(localStorage.getItem('botc_grimoire')).nomination);
  check('nominate: a player can nominate themself', JSON.stringify(nom) === '[3,3]', JSON.stringify(nom));
  check('journeys: nothing threw', !errors.length, errors[0]);
  await ctx.close();
}

await browser.close();
console.log(results.join('\n'));
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
