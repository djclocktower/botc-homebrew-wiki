// A whole online game in the Grimoire, in real browsers: a Storyteller on a
// desktop, players on phones, the rooms Worker under Cloudflare's runtime and
// real audio. By hand, not part of `node --test`; it starts all it needs:
//
//   npm install --prefix /somewhere wrangler
//   NODE_PATH=/somewhere/node_modules:$(npm root -g) node migration/tests/browser/grimoire-rooms.mjs [folder for screenshots]
//
// What it is really for: every message a player's browser receives is kept,
// and none may hold what only the Storyteller knows. Exits 1 on any failure.
import { createRequire } from 'node:module';
import { rooms, wranglerPath } from './rooms-stack.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { console.log('playwright is not installed: skipped'); process.exit(0); }
if (!wranglerPath()) { console.log('wrangler is not on NODE_PATH: skipped'); process.exit(0); }
const shots = process.argv[2] || '';

let failed = 0;
function check(name, ok, detail) { console.log((ok ? 'pass  ' : 'FAIL  ') + name + (ok || detail === undefined ? '' : '  (' + JSON.stringify(detail) + ')')); if (!ok) failed++; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) { const end = Date.now() + ms; let v; do { try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(120); } while (Date.now() < end); return v; }

// Seven seats: a Drunk who thinks they are the Chef, a public Traveller, and secrets of every kind.
const seat = (k, name, role, extra = {}) => ({ k, name, pronouns: '', note: '', role, claim: '', reminders: [], isDead: false, isVoteless: false, ...extra });
const GAME = {
  v: 1, script: { kind: 'edition', id: 'tb', name: 'Trouble Brewing' },
  players: [seat(1, 'Ana', 'off-drunk', { note: 'ZQNOTE', claim: 'off-mayor', reminders: [{ k: 20, role: 'custom', name: 'ZQREMINDER' }] }), seat(2, 'Bob', 'off-imp', { reminders: [{ k: 21, role: 'off-poisoner', name: 'Poisoned' }] }),
    seat(3, 'Cy', 'off-empath'), seat(4, 'Dee', 'off-poisoner'), seat(5, 'Eli', 'off-monk'), seat(6, 'Flo', 'off-soldier'), seat(7, 'Gus', 'off-beggar')],
  bluffs: ['off-saint', 'off-virgin', 'off-slayer'], fabled: [], isPublic: false, isNight: false, day: 1, numbers: true, nomination: null, votes: [], marked: -1, history: [], log: [], exec: null
};
// What no player may ever be sent, in any message, before the end of the game.
const SECRET = /ZQNOTE|ZQREMINDER|Poisoned|off-drunk|off-imp|off-poisoner|off-monk|off-saint|off-virgin|off-mayor/;

const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const net = await rooms(browser);
const base = net.base;
async function person(name, { cookie, phone = true, seed } = {}) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 860 }, hasTouch: phone, deviceScaleFactor: shots ? 2 : 1, permissions: ['microphone', 'clipboard-read', 'clipboard-write'] });
  if (cookie) await ctx.addCookies([{ name: 'play_u', value: cookie, url: base }]);
  ctx.setDefaultTimeout(7000);
  const page = await ctx.newPage(), got = [], errors = [];
  page.on('websocket', ws => ws.on('framereceived', f => got.push(String(f.payload))));
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => {
    const Real = window.RTCPeerConnection; window.pcs = [];
    window.RTCPeerConnection = function (c) { const p = new Real(c); window.pcs.push(p); return p; };
    window.RTCPeerConnection.prototype = Real.prototype;
  });
  if (seed) await page.addInitScript(g => { if (!sessionStorage.seeded) { localStorage.setItem('botc_grimoire', g); sessionStorage.seeded = 1; } }, JSON.stringify(seed));
  return { name, ctx, page, got, errors, act: (a, extra = '') => page.locator(`[data-act="${a}"]${extra}`).first().click(), text: sel => page.locator(sel).first().innerText(),
    shot: async n => shots ? (await sleep(600), page.screenshot({ path: `${shots}/${n}.png` })) : null };
}
const ready = p => p.page.waitForSelector('#gm-app:not([hidden])');
const live = p => p.page.locator('#gm-live').innerText();
const token = (p, i) => p.page.locator(`#gm-board .gm-seat[data-i="${i}"] > .gm-token`);
async function joinRoom(p, code) {
  await p.page.goto(`${base}/grimoire?room=${code}`); await ready(p);
  await p.page.fill('form[data-live="join"] input[name="name"]', p.name);
  await p.page.click('form[data-live="join"] button[type="submit"]');
  await p.page.waitForSelector('#gm-live .l-keys');
}
/* Who this browser hears right now: names whose sound is still arriving. */
async function hears(p) {
  const read = () => p.page.evaluate(async () => {
    const out = {};
    for (const pc of window.pcs) if (pc.connectionState === 'connected') for (const r of await pc.getStats().then(s => [...s.values()])) if (r.type === 'inbound-rtp' && r.kind === 'audio') out[r.id + pcs.indexOf(pc)] = r.packetsReceived;
    return out;
  });
  const a = await read(); await sleep(900); const b = await read();
  return Object.keys(b).filter(k => b[k] - (a[k] || 0) > 10).length;
}

try {
  /* ── opening a room ── */
  const st = await person('Storyteller', { cookie: '1:Storm', phone: false, seed: GAME });
  await st.page.goto(base + '/grimoire'); await ready(st); await sleep(700);
  await st.act('more'); await st.act('l-lobby');
  await st.page.fill('form[data-live="make"] input[name="title"]', 'Friday game');
  await st.shot('1-lobby');
  await st.page.click('form[data-live="make"] button[type="submit"]');
  const code = await until(async () => (await st.text('.l-code b')).trim());
  check('a member opens a room and is shown its code', /^[A-Z]{6}$/.test(code), code);

  const ana = await person('Ana'), bob = await person('Bob'), cy = await person('Cy', { cookie: '3:Cyrus' }), gus = await person('Gus');
  const players = [ana, bob, cy, gus];
  await Promise.all(players.map(p => joinRoom(p, code)));
  check('four players join, guests among them', await until(async () => (await st.page.locator('.l-people li').count()) === 5));
  await st.shot('2-room');
  check('the host has the players\u2019 names', /Ana/.test(await st.text('.l-people')) && /Cy/.test(await st.text('.l-people')));

  /* ── seats ── */
  await st.act('l-seatall');
  check('Seat everyone puts each at the seat with their name', await until(async () => (await st.page.locator('#gm-board .gm-seat.l-on').count()) === 4));
  check('it made no new seats for them', (await st.page.locator('#gm-board .gm-seat').count()) === 7);
  await st.act('close');
  check('a player sees the table and their own seat', await until(async () => (await ana.page.locator('#gm-board .gm-seat').count()) === 7 && (await ana.page.locator('#gm-board .gm-seat.l-me').count()) === 1));
  check('the traveller is public', await until(async () => /Beggar/i.test(await bob.page.locator('#gm-board .gm-seat[data-i="6"]').innerHTML())));

  /* ── characters ── */
  await st.act('l-people'); await st.act('l-sendall');
  await st.page.waitForSelector('.gm-passprep');
  check('a Drunk is asked about first', /Drunk/.test(await st.text('.gm-passprep')));
  await st.act('p-as'); await st.page.locator('[data-act="setrole"][data-id="off-chef"]').click();
  await st.act('p-go');
  await until(() => ana.page.locator('[data-act="l-card"]').count());
  await ana.act('l-card'); await ana.shot('3-card-hidden'); await ana.act('l-peek');
  check('the Drunk is told they are the Chef', /Chef/i.test(await ana.text('.gm-passname')));
  await ana.shot('4-card'); await ana.act('close');
  await bob.act('l-card'); await bob.act('l-peek');
  check('the Imp is told so', /Imp/.test(await bob.text('.gm-passname')));
  await bob.act('close');
  // The script itself names every character on it; and Bob is told his own.
  const leaks = p => p.got.filter(m => {
    let d; try { d = JSON.parse(m); } catch { return false; }
    if (d.t === 'script') return false;
    delete d.script;
    if (p === bob) delete d.card;
    return SECRET.test(JSON.stringify(d));
  });
  check('nobody was sent anybody else\u2019s character, a note, a reminder or a bluff', players.every(p => !leaks(p).length), players.map(p => leaks(p).map(m => m.slice(0, 160))));

  /* ── a vote ── */
  await cy.act('l-aim'); await token(cy, 1).click();
  await until(() => st.page.locator('.l-ask').count());
  check('a nomination reaches the Storyteller', /Cy nominates Bob/.test(await st.text('.l-ask')), await live(st));
  await st.shot('5-ask');
  await st.act('l-yes');
  for (const p of [ana, bob, cy]) await p.page.waitForSelector('[data-act="l-vote"]');
  await ana.shot('6-vote');
  await Promise.all([ana, bob, cy].map(p => p.act('l-vote')));
  check('three votes are counted on the Storyteller\u2019s table', await until(async () => /3 votes/.test(await st.text('.gm-big'))), await st.text('.gm-centre'));
  check('and on every player\u2019s', await until(async () => /3 votes/.test(await gus.text('.gm-big'))));
  await ana.act('l-vote');
  check('a hand can go down again', await until(async () => /2 votes/.test(await st.text('.gm-big'))));
  await st.act('startvote');
  // The hand starts with Cy, after the nominee: a second later Cy's vote is settled.
  await sleep(1700);
  check('a vote the clock hand has passed is settled', (await cy.page.locator('[data-act="l-vote"]').count()) === 0 && /counted/.test(await cy.text('.gm-centre.busy')), await cy.text('.gm-centre.busy'));
  await st.act('block'); await st.act('finish');
  check('the vote closes everywhere', await until(async () => (await ana.page.locator('.gm-centre.busy').count()) === 0));

  /* ── notes ── */
  await ana.act('l-notes'); await ana.page.fill('.gm-askl textarea', 'Am I <b>poisoned</b>?'); await ana.page.click('form[data-live="note"] button');
  await until(() => st.page.locator('[data-act="l-notes"] .l-n').count());
  await st.act('l-notes'); await st.act('l-thread', ':has-text("Ana")');
  check('a note arrives, as text', (await st.text('.l-notes')).includes('Am I <b>poisoned</b>?'));
  await st.page.fill('.gm-askl textarea', 'Not telling'); await st.page.click('form[data-live="note"] button');
  check('the answer comes back', await until(async () => /Not telling/.test(await ana.text('.l-notes'))));
  await ana.shot('7-notes');
  await ana.act('close'); await st.act('close');
  check('nobody else saw either', ![bob, cy, gus].some(p => p.got.some(m => /poisoned\/?|Not telling/.test(m) && /note/.test(m))));

  /* ── voice ── */
  const all = [st, ...players];
  for (const p of all) await p.act('l-voice');
  const joined = await until(async () => (await Promise.all(all.map(p => p.page.locator('[data-act="l-mic"]').count()))).every(Boolean), 25000);
  check('five people join voice', joined, await Promise.all(all.map(live)));
  check('each hears the other four', await until(async () => (await Promise.all(all.map(hears))).every(n => n === 4), 20000), await Promise.all(all.map(hears)));
  check('whoever speaks is marked', await until(() => ana.page.locator('.gm-seat.l-loud').count(), 6000));
  await ana.shot('8-voice'); await st.shot('9-voice-host');

  // A private talk by day.
  await token(ana, 1).click(); await ana.act('l-talk');
  await bob.page.waitForSelector('.l-ask'); await bob.act('l-yes');
  check('two in a private talk hear only each other', await until(async () => String(await Promise.all([ana, bob, cy, gus].map(hears))) === '1,1,2,2'), await Promise.all([ana, bob, cy, gus].map(hears)));
  await ana.shot('10-talk');
  await ana.act('l-untalk');
  check('leaving it brings them back', await until(async () => (await hears(ana)) === 4 && (await hears(bob)) === 4));

  // Night: quiet, and deaths kept back.
  await st.act('phase');
  check('at night players hear only the Storyteller', await until(async () => String(await Promise.all(all.map(hears))) === '4,1,1,1,1'), await Promise.all(all.map(hears)));
  await ana.shot('11-night');
  await st.page.locator('#gm-board .gm-seat[data-i="2"] .gm-shroud').click();
  await sleep(600);
  check('a death in the night is not shown', (await gus.page.locator('.gm-seat.dead').count()) === 0 && (await st.page.locator('.gm-seat.dead').count()) === 1);
  check('nor written in the log they are sent', !gus.got.some(m => /Cy died/.test(m)));
  await token(st, 1).click(); await st.act('l-with');
  check('the Storyteller speaks with one player alone', await until(async () => String(await Promise.all(all.map(hears))) === '1,0,1,0,0'), await Promise.all(all.map(hears)));
  check('only that player is told', /alone with the Storyteller/.test(await live(bob)) && !/alone/.test(await live(ana)) && !players.filter(p => p !== bob).some(p => p.got.some(m => /"with":"[^"]/.test(m))));
  await st.act('l-without');
  await st.act('phase');
  check('at dawn the death shows', await until(async () => (await gus.page.locator('.gm-seat.dead').count()) === 1));
  check('and everyone hears everyone', await until(async () => (await Promise.all(all.map(hears))).every(n => n === 4), 15000), await Promise.all(all.map(hears)));
  await token(st, 1).click(); await st.act('l-mute');
  check('a muted player is heard by nobody', await until(async () => String(await Promise.all(all.map(hears))) === '3,3,4,3,3'), await Promise.all(all.map(hears)));
  await token(st, 1).click(); await st.act('l-mute');

  /* ── lost signal, a reload, a stranger ── */
  net.drop();
  check('after a lost line everyone is back by themselves', await until(async () => (await Promise.all(all.map(p => p.page.locator('#gm-live .l-keys').count()))).every(Boolean) && (await st.page.locator('.gm-seat.l-on').count()) === 4, 15000));
  await ana.page.reload(); await ready(ana);
  check('a reload keeps the seat and the character', await until(async () => (await ana.page.locator('.gm-seat.l-me').count()) === 1 && (await ana.page.locator('[data-act="l-card"]').count()) === 1));
  await st.page.reload(); await ready(st);
  check('a reload of the Storyteller\u2019s page carries on', await until(async () => (await st.page.locator('.gm-seat.l-on').count()) === 4 && (await st.page.locator('.gm-seat.dead').count()) === 1));
  check('and changed nothing for the players', (await gus.page.locator('.gm-seat.dead').count()) === 1 && (await gus.page.locator('.gm-seat').count()) === 7);
  const own = await ana.page.evaluate(() => localStorage.getItem('botc_grimoire'));
  check('a player\u2019s own saved game is not touched', own === null, own && own.slice(0, 60));

  const late = await person('Late'); await joinRoom(late, code);
  await token(late, 3).click(); await late.act('l-sit');
  await until(() => st.page.locator('.l-ask').count());
  check('once characters are out a seat is asked for', /Late asks for the seat Dee/.test(await st.text('.l-ask')) && !late.got.some(m => /"t":"card","card":\{/.test(m)), await live(st));
  await st.act('l-no');
  await st.act('l-people'); await st.page.locator('.l-people li:has-text("Late") [data-act="l-kick"]').click(); await st.act('yes');
  check('a player can be removed', await until(async () => /removed you/.test(await late.text('.gm-win'))));
  await st.page.locator('[data-live="locked"]').check();
  const shut = await person('Shut'); await shut.page.goto(`${base}/grimoire?room=${code}`); await ready(shut);
  await shut.page.fill('form[data-live="join"] input[name="name"]', 'Shut'); await shut.page.click('form[data-live="join"] button[type="submit"]');
  check('a locked room lets nobody in', await until(async () => /locked/.test(await shut.text('.gm-win'))));
  await st.act('close');

  /* ── a player cannot reach the game ── */
  const poke = await gus.page.evaluate(() => {
    const before = document.getElementById('gm-board').innerHTML;
    for (const act of ['view', 'undo', 'phase', 'm-dead', 'x-clear', 'more', 'add', 'deal']) { const b = document.createElement('button'); b.dataset.act = act; document.getElementById('gm-app').append(b); b.click(); b.remove(); }
    for (const key of ['v', 'a', 'b', 'm', 't']) document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    return { modal: document.querySelector('#gm-modal h2')?.textContent, same: before === document.getElementById('gm-board').innerHTML, pub: document.body.classList.contains('gm-public') };
  });
  check('a player\u2019s buttons and keys change nothing', poke.same && poke.pub && poke.modal === 'Grimoire', poke);
  await gus.shot('12-player-menu'); await gus.act('close');
  await token(gus, 0).click(); await gus.act('l-guess'); await gus.page.locator('[data-act="l-guessed"][data-id="off-imp"]').click();
  check('a player\u2019s guess shows on their own table only', await until(async () => /Imp/.test(await gus.page.locator('#gm-board .gm-seat[data-i="0"]').innerHTML())) && !/Imp/.test(await ana.page.locator('#gm-board').innerHTML()));

  check('still no secret in anything a player was sent', [...players, late, shut].every(p => !leaks(p).length), players.map(p => leaks(p).map(m => m.slice(0, 200))));

  /* ── the end ── */
  await st.act('more'); await st.act('x-end'); await st.act('x-reveal', '[data-id="Evil"]'); await st.act('l-reveal');
  check('the end is shown to all, with every character', await until(async () => /Evil wins/.test(await gus.text('.gm-win')) && /Drunk/.test(await gus.text('.gm-reveal')) && /Saint/.test(await gus.text('.gm-win'))));
  await gus.shot('13-reveal');
  await st.act('close'); await st.act('l-people'); await st.act('l-end'); await st.act('yes');
  check('closing the room tells the players', await until(async () => /closed the room/.test(await gus.text('.gm-win'))));
  check('and leaves the Storyteller the game', await until(async () => (await st.page.locator('#gm-live').isHidden()) && (await st.page.locator('.gm-seat').count()) === 7));
  const again = await person('Again'); await again.page.goto(`${base}/grimoire?room=${code}`); await ready(again);
  check('an old link says the room is gone', await until(async () => /no room with that code/.test(await again.text('.gm-win'))));

  /* ── a homebrew script from somebody who means harm ── */
  const bad = '<img src=x onerror="window.pwned=1">';
  const script = [{ id: '_meta', name: 'Homebrew ' + bad, author: bad }, ...['Zed', 'Yan', 'Xia', 'Wim', 'Vic'].map(n => ({ id: n.toLowerCase(), name: n, team: 'townsfolk', ability: 'Each night ' + bad, page: 'javascript:window.pwned=2', image: 'javascript:window.pwned=3', firstNight: 5, firstNightReminder: bad, reminders: [bad] }))];
  const mae = await person('Mae', { cookie: '2:Mae', phone: false, seed: { ...GAME, script: { kind: 'custom', name: 'x', json: script }, bluffs: [], players: [1, 2, 3, 4, 5].map(k => seat(k, 'S' + k + bad, 'x-zed')) } });
  await mae.page.goto(base + '/grimoire?lobby=1'); await ready(mae);
  await mae.page.fill('form[data-live="make"] input[name="title"]', bad); await mae.page.check('form[data-live="make"] input[name="open"]'); await mae.page.click('form[data-live="make"] button[type="submit"]');
  const code2 = await until(async () => (await mae.text('.l-code b')).trim());
  const kit = await person('Kit', { cookie: '4:Kit' }), asked = [];
  kit.page.on('request', r => asked.push(r.url()));
  await kit.page.goto(base + '/grimoire?lobby=1'); await ready(kit);
  check('an open room is on the list', await until(async () => (await kit.text('#l-rooms')).includes('Homebrew')), code2);
  await kit.shot('14-list');
  await kit.page.locator('#l-rooms a').first().click(); await ready(kit);
  await kit.page.click('form[data-live="join"] button[type="submit"]'); await kit.page.waitForSelector('#gm-live .l-keys');
  await until(async () => (await kit.page.locator('.gm-seat').count()) === 5);
  await kit.page.locator('.gm-tab[data-id="chars"]').click(); await kit.page.locator('#gm-paper [data-act="about"]').first().click();
  check('a player sees homebrew characters without fetching the wiki\u2019s list', /Zed/.test(await kit.text('.gm-win')) && !asked.some(u => /characters\.json/.test(u)));
  const links = await kit.page.locator('.gm-win a').evaluateAll(l => l.map(a => a.getAttribute('href')));
  check('what a script says is shown, never run', !links.some(h => /script:/i.test(h)) && !(await kit.page.evaluate(() => window.pwned)) && !(await mae.page.evaluate(() => window.pwned)), links);

  for (const p of [st, ...players, late, shut, again, mae, kit]) check(p.name + ': nothing threw', !p.errors.length, p.errors.slice(0, 3));
} catch (e) { check('the journey finished', false, String(e && e.stack || e).slice(0, 900)); }
if (failed) console.log(net.log.join('').split('\n').filter(l => /rror/.test(l) && !/Explorer/.test(l)).slice(-12).join('\n'));
net.close();
await browser.close();
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
