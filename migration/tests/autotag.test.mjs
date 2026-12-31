import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fixture } from './worker-fixture.mjs';
import { OFFICIAL_ROSTER } from '../../worker/official-tags.js';
import { OFFICIAL_ROWS, SUGGESTABLE, splitTags, parseTags, pickExamples, cueTags, exampleTags, buildMessages, applyChecks, heldUp, backedUp } from '../../worker/autotag.js';

const require = createRequire(import.meta.url);
const HAND = require('../../assets/official-tags.js');

const post = (id, body) => ({
  method: 'POST',
  headers: { Cookie: 'botc_session=user-' + id, 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

test('autotag: only listed tags survive, Joke never does', () => {
  assert.deepEqual(parseTags('sure {"tags":["poison","Made Up","Joke","Death","Poison"]}'), ['Poison', 'Death']);
  assert.deepEqual(parseTags('I would say "Information" and "Neighbor".'), ['Information', 'Neighbor']);
  assert.deepEqual(parseTags(''), []);
});

test('autotag: wording cues, sure and hinted', () => {
  const c = cueTags({ name: 'Legionary', team: 'townsfolk', ability: 'Each night, you learn how many evil players are sat clockwise to the next Legionary. Once per game, you may visit the Storyteller. [+0 to +2 Legionary]' });
  for (const t of ['Information', 'Once Per Game', 'Consult', 'Setup']) assert.ok(c.sure.includes(t), t);
  assert.ok(c.sure.includes('Duplication'));
  assert.ok(c.hint.some(h => h.tag === 'Neighbor' && /clockwise/i.test(h.words)));
  // An escalating demon is Multi-Kill, so its "choose a player: they die" is no longer sure Single-Kill.
  const d = cueTags({ team: 'demon', ability: 'Each night*, choose a player: they die. Once 3 players die this way, choose 2 players: they die.' });
  assert.ok(!d.sure.includes('Single-Kill'));
  assert.ok(cueTags({ team: 'demon', ability: 'Each night*, choose a player: they die.' }).sure.includes('Single-Kill'));
  // Any team, and a once-per-game kill counts; "might die" never does.
  assert.ok(cueTags({ team: 'townsfolk', ability: 'Once per game, choose a player: they die.' }).sure.includes('Single-Kill'));
  assert.ok(!cueTags({ team: 'demon', ability: 'Each night*, a player might die.' }).sure.includes('Single-Kill'));
  // The owner's rulings: "false" is always False Info, a win on a set day is Timer, someone else learning is Ping.
  assert.ok(cueTags({ ability: 'You learn 2 players, 1 is false.' }).sure.includes('False Info'));
  assert.ok(cueTags({ ability: 'If you are alive, evil wins after day 4.' }).sure.includes('Timer'));
  assert.ok(!cueTags({ ability: 'On night 3, choose a player.' }).sure.includes('Timer'));
  assert.ok(cueTags({ ability: 'Each day, you may privately learn a statement.' }).sure.includes('Information'));
  assert.ok(cueTags({ ability: 'You start by choosing 2 characters: you know how many are in play.' }).sure.includes('Information'));
  assert.ok(cueTags({ ability: 'Twice per game, choose 2 players: they swap characters.' }).sure.includes('Character Change'));
  assert.ok(cueTags({ ability: 'Each night, your neighbour gets reversed info.' }).sure.includes('Reverse'));
  const p = cueTags({ ability: 'Each night, choose a player: they learn the Perfumer is in play.' });
  assert.ok(!p.sure.includes('Information') && p.hint.some(h => h.tag === 'Ping'));
  // "even if you die" keeps working after death; it is not an on-death trigger.
  const e = cueTags({ ability: 'Your neighbour is drunk, even if you die.' });
  assert.ok(e.sure.includes('Even If Dead') && !e.sure.includes('On Death'));
  assert.ok(!cueTags({ ability: 'You lose your ability.' }).sure.includes('Win/Loss Condition'));
});

test('autotag: examples are similar tagged pages, never the page itself', () => {
  const rows = [
    { slug: 'me', name: 'Me', ability: 'Each night, choose a player: they are poisoned.', tags: 'Poison' },
    { slug: 'a', name: 'A', ability: 'Each night, choose a player: they are poisoned tonight.', tags: 'Poison' },
    { slug: 'b', name: 'B', ability: 'You start knowing a number.', tags: 'Information' },
    { slug: 'c', name: 'C', ability: 'Each night, poisoned players die.', tags: '' }
  ];
  assert.deepEqual(pickExamples(rows[0], rows).filter(r => !r.official).map(r => r.slug), ['a']);
});

test('autotag: up to 3 official characters join the examples, with their hand-made tags', () => {
  const me = { name: 'Abbot', team: 'townsfolk', ability: 'Each night*, choose a player (not yourself): they are safe from the Demon tonight.' };
  const ex = pickExamples(me, []);
  assert.ok(ex.length > 0 && ex.length <= 3 && ex.every(r => r.official));
  const monk = ex.find(r => r.id === 'monk');
  assert.deepEqual(exampleTags(monk), splitTags(HAND.monk));
  // A page named like an official character never gets that character as its own example.
  assert.ok(!pickExamples({ name: 'Monk', ability: me.ability }, []).some(r => r.id === 'monk'));
  assert.match(buildMessages(me, ex)[1].content, /Monk \(townsfolk, official\)/);
});

test('autotag: examples are shown with the sure cues their taggers missed', () => {
  assert.deepEqual(exampleTags({ ability: 'Each night*, choose a player: they die. [+1 Outsider]', tags: 'Single-Kill' }).sort(),
    ['Death', 'Outsider Modification', 'Setup', 'Single-Kill']);
});

test('autotag: "you think you are" is Think, "you become the Imp" is Character Change, becoming an alignment is not', () => {
  assert.ok(cueTags({ ability: 'You do not know you are the Drunk. You think you are a Townsfolk character, but you are not.' }).sure.includes('Think'));
  assert.ok(cueTags({ ability: 'If there are 5 or more players alive & the Demon dies, you become the Demon.' }).sure.includes('Character Change'));
  assert.ok(!cueTags({ ability: 'Each night, you become the alignment of an alive neighbor.' }).sure.includes('Character Change'));
});

test('autotag: /api/suggest-tags needs a login and an ability, and answers from the model', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(1,'user-1','')").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1' });
  f.insert('characters', 'pois', { slug: 'pois', name: 'Pois', team: 'minion', art: 'art/x.png', ability: 'Each night, choose a player: they are poisoned.', tags: 'Poison' });
  f.db.prepare("UPDATE characters SET tags='Poison' WHERE slug='pois'").run();

  assert.equal((await f.request('/api/suggest-tags', { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await f.request('/api/suggest-tags', post(1, { name: 'X' }))).status, 400);
  // No binding yet: says so rather than failing blank, unless the wording alone settles something.
  let r = await f.request('/api/suggest-tags', post(1, { name: 'X', ability: 'Each night, choose a player.' }));
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /not switched on/);
  r = await f.request('/api/suggest-tags', post(1, { name: 'X', ability: 'Each night, choose a player: they are poisoned.' }));
  assert.deepEqual((await r.json()).tags, ['Poison']);

  let seen = null;
  f.env.AI = { async run(model, input) { seen = input; return { response: '{"tags":["Protection","Nonsense"]}' }; } };
  r = await f.request('/api/suggest-tags', post(1, { name: 'X', team: 'minion', ability: 'Each night, choose a player: they are poisoned.' }));
  assert.equal(r.status, 200);
  // The sure cue is kept even though the model left it out.
  assert.deepEqual((await r.json()).tags, ['Poison', 'Protection']);
  assert.match(seen.messages[1].content, /Pois \(minion\)/);
  assert.match(seen.messages[1].content, /Already certain from its wording \(do not repeat\): Poison/);
  // Thinking is off and the answer short: that is most of the wait.
  assert.deepEqual(seen.chat_template_kwargs, { enable_thinking: false });
  assert.equal(seen.max_tokens, 300);
  assert.equal(seen.temperature, 0, "the same character gets the same answer every press");

  // quick: the wording rules alone, without asking the model.
  seen = null;
  r = await f.request('/api/suggest-tags', post(1, { quick: true, name: 'X', ability: 'Each night, choose a player: they are poisoned.' }));
  assert.deepEqual((await r.json()).tags, ['Poison']);
  assert.equal(seen, null);
});

test('Magic is not read off "the Storyteller may" alone', () => {
  const hints = c => cueTags(c).hint.map(h => h.tag);
  assert.ok(!hints({ team: 'townsfolk', ability: 'Once per game, at night, the storyteller may prompt a good player making a bad choice to choose differently.' }).includes('Magic'));
  assert.ok(hints({ team: 'townsfolk', ability: 'The Storyteller can break the game rules.' }).includes('Magic'));
});

test('choosing and then learning is Information; someone else learning is not', () => {
  const sure = c => cueTags(c).sure;
  assert.ok(sure({ team: 'minion', ability: 'You start by choosing 3 characters & learning which are in play. Each night, choose 1: you poison them & might register as they would.' }).includes('Information'));
  assert.ok(sure({ team: 'townsfolk', ability: 'Each night, choose a player: learn their alignment.' }).includes('Information'));
  assert.ok(!sure({ team: 'minion', ability: 'Once per game, at night, choose a Minion: they lose their ability & learn you.' }).includes('Information'));
});

test('autotag: a Chinese-edition page has its official tags added, and is not an official example', () => {
  const page = { slug: 'stargazer', name: 'Stargazer', team: 'townsfolk', tags: '',
    ability: 'Lanterns glow beside whoever sits by the river.' };
  const ex = pickExamples({ slug: 'me', name: 'Me', ability: 'Lanterns glow by the river.' }, [page]).find(r => r.slug === 'stargazer');
  assert.ok(ex && !ex.official, 'an untagged page still serves, through its official tags');
  assert.ok(exampleTags(ex).includes('Neighbor'));
});

test('autotag: the official characters teach it exactly their hand-made tags', () => {
  const roles = require('../../assets/roles.json');
  // Both files are per character: a new one in roles.json needs its tags and
  // `node migration/make-official-tags.mjs --roster`.
  const teams = new Set(OFFICIAL_ROSTER.map(r => r.team));
  assert.deepEqual(OFFICIAL_ROSTER.map(r => [r.id, r.name, r.team, r.ability]),
    roles.filter(r => teams.has(r.team)).sort((a, b) => a.id < b.id ? -1 : 1).map(r => [r.id, r.name, r.team, r.ability]));
  assert.deepEqual(OFFICIAL_ROSTER.filter(r => !HAND[r.id]).map(r => r.id), []);
  let right = 0, wrong = [], refused = 0;
  for (const r of OFFICIAL_ROWS) {
    const hand = splitTags(HAND[r.id]);
    assert.deepEqual(hand.filter(t => !SUGGESTABLE.includes(t)), [], r.id);
    assert.deepEqual(exampleTags(r), hand, r.id);
    for (const t of cueTags(r).sure) hand.includes(t) ? right++ : wrong.push(r.id + ': ' + t);
    refused += hand.length - heldUp(r, hand).length;
  }
  // Not exact, so a tag can be changed by hand without breaking this.
  const total = OFFICIAL_ROWS.reduce((n, r) => n + splitTags(r.tags).length, 0);
  assert.ok(right / total > 0.75, 'the wording rules find ' + right + ' of ' + total);
  assert.ok(wrong.length <= 8, 'sure rules that disagree with the hand-made tags: ' + wrong.join('; '));
  assert.ok(refused <= 5, refused + ' hand-made tags the model would not be allowed to give');
});

test('autotag: wording taken from the official characters', () => {
  const sure = (a, t, team) => cueTags({ ability: a, team }).sure.includes(t);
  const hint = (a, t) => cueTags({ ability: a }).hint.some(h => h.tag === t);
  assert.ok(sure('Once per game, during the day, publicly choose a player: if they are a Minion, they die.', 'Day Deaths'));
  assert.ok(sure('The 1st time you nominate, if the nominee is evil, they die.', 'Day Deaths'));
  assert.ok(sure('You might die at any time.', 'Day Deaths'));
  assert.ok(!sure('Each day, publicly choose a player. Tonight, they die.', 'Day Deaths'));
  assert.ok(!sure('Once per game, publicly choose a player: they die tonight.', 'Day Deaths'));
  assert.ok(!sure('Each night*, choose a player: they die.', 'Day Deaths'));
  assert.ok(sure('Your neighbors are safe from the Demon.', 'Protection'));
  assert.ok(sure('If both your neighbors are good, you can\u2019t die.', 'Protection'));
  assert.ok(!sure("Players you ask might die. You can't die any other way.", 'Protection'));
  assert.ok(sure('Each night, choose a player: the Demon, if chosen, learns who you are.', 'Ping'));
  assert.ok(sure('Once per game, choose a player: they learn you are the Herald.', 'Ping'));
  assert.ok(!sure('You learn you are the Herald.', 'Ping'));
  assert.ok(sure('The Demon has a not-in-play Minion ability.', 'Ability Gain'));
  assert.ok(!sure('Chosen Minions have no ability.', 'Ability Gain'));
  assert.ok(sure('On your 1st night, choose a player: you become their alignment.', 'Alignment Change'));
  assert.ok(sure('Once per game, privately ask the Storyteller a yes/no question.', 'Binary Info'));
  assert.ok(sure('Each night*, choose a neighbor: they die.', 'Single-Kill', 'demon'));
  // One a night, then three: Multi-Kill, as the Po is.
  assert.ok(!sure('Each night*, choose a player: they die. If your last choice was no-one, choose 3 players tonight.', 'Single-Kill', 'demon'));
  assert.ok(hint('Each night*, choose a player: they die. If your last choice was no-one, choose 3 players tonight.', 'Multi-Kill'));
  // Not the game's outcome, not what this player learns, not a public act of theirs.
  assert.ok(!sure('Visit the Storyteller for some advice to help your team win.', 'Win/Loss Condition'));
  assert.ok(!sure('Learn which alignment the Storyteller believes is winning.', 'Win/Loss Condition'));
  assert.ok(!sure('When you learn that you died, publicly choose a player.', 'Information'));
  assert.ok(!sure('The Storyteller will publicly admit a mistake.', 'Public') && sure('The Storyteller will publicly admit a mistake.', 'Loud'));
});

test('autotag: the eval can run on the official characters, none shown its own answer', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'user-1','',1)").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: true });
  f.env.AI = { async run(model, input) {
    const [shown, asked] = input.messages[1].content.split('Now this one:\nCharacter: ');
    assert.ok(!shown.includes('Character: ' + asked.split(' (')[0] + ' ('));
    return { response: '{"tags":[]}' };
  } };
  const d = await (await f.request('/api/admin/autotag-eval', post(1, { n: 10, official: true }))).json();
  assert.equal(d.n, 10);
  assert.ok(d.official && d.precision > 80);
  for (const r of d.results) { assert.equal(r.error, ''); assert.deepEqual(r.gold, splitTags(HAND[r.slug.slice(4)])); }
});

test('autotag: the eval compares the same pages with and without thinking', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'user-1','',1)").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: true });
  for (const s of ['a', 'b', 'c']) {
    f.insert('characters', s, { slug: s, name: s.toUpperCase(), team: 'townsfolk', art: 'art/x.png', ability: 'Each night*, choose a player: they are safe from the Demon.', tags: 'Quiet' });
    f.db.prepare("UPDATE characters SET tags='Quiet' WHERE slug=?").run(s);
  }
  const asked = [];
  f.env.AI = { async run(model, input) {
    asked.push(input.chat_template_kwargs.enable_thinking);
    return { response: input.chat_template_kwargs.enable_thinking ? '{"tags":["Quiet"]}' : '{"tags":["Magic"]}' };
  } };
  const r = await f.request('/api/admin/autotag-eval', post(1, { n: 3, compare: true }));
  const d = await r.json();
  assert.equal(d.n, 3);
  assert.deepEqual(d.runs.map(x => x.model), ['phrases', '@cf/google/gemma-4-26b-a4b-it', '@cf/google/gemma-4-26b-a4b-it:think']);
  assert.deepEqual(d.runs.map(x => x.recall), [0, 0, 100]);
  assert.deepEqual(asked.sort(), [false, false, false, true, true, true]);
  assert.ok(d.results.every(x => x.got.length === 3));
});

test('autotag: the eval compares the model in use with a typed one', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'user-1','',1)").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: true });
  f.insert('characters', 'a', { slug: 'a', name: 'A', team: 'townsfolk', art: 'art/x.png', ability: 'Each night*, choose a player: they are safe from the Demon.', tags: 'Protection' });
  f.db.prepare("UPDATE characters SET tags='Protection' WHERE slug='a'").run();
  const asked = [];
  f.env.AI = { async run(model) { asked.push(model); return { response: '{"tags":["Protection"]}' }; } };
  const r = await f.request('/api/admin/autotag-eval', post(1, { n: 1, compare: true, model: '@cf/meta/other' }));
  const d = await r.json();
  assert.deepEqual(d.runs.map(x => x.model), ['phrases', '@cf/google/gemma-4-26b-a4b-it', '@cf/meta/other']);
  assert.deepEqual(asked, ['@cf/google/gemma-4-26b-a4b-it', '@cf/meta/other']);
});

test('autotag: an ability with nothing to choose, wake for or learn is Passive', () => {
  assert.ok(cueTags({ ability: 'If you die, 1 alive neighbor might die tonight.' }).sure.includes('Passive'));
  assert.ok(!cueTags({ ability: 'Players who are mad that they want to live or die (you start by choosing which) might be executed.' }).sure.includes('Passive'));
  assert.ok(!cueTags({ ability: 'Each night, choose a player: they are poisoned.' }).sure.includes('Passive'));
});

test('autotag: a page checked by hand is the first example, with exactly its checked tags', () => {
  const rows = [
    { slug: 'a', name: 'A', team: 'townsfolk', ability: 'Each night, choose a player: they are safe from the Demon.', tags: 'Protection, Death' },
    { slug: 'b', name: 'B', team: 'townsfolk', ability: 'Each night, choose a player: they are safe from the Demon tonight.', tags: 'Protection' }
  ];
  const checked = applyChecks(rows, new Map([['a', ['Protection', 'Safe']]]));
  assert.equal(checked[0].tags, 'Protection, Safe');
  assert.ok(checked[0].checked && !checked[1].checked);
  const ex = pickExamples({ slug: 'me', name: 'Me', ability: 'Each night, choose a player: they are safe.' }, checked);
  assert.equal(ex[0].slug, 'a');
  assert.deepEqual(exampleTags(ex[0]), ['Protection', 'Safe']);
  assert.ok(buildMessages({ name: 'Me', team: 'townsfolk', ability: 'x' }, ex)[1].content.includes('(townsfolk, checked)'));
});

test('autotag: check tags by hand, then score against the answers', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'user-1','',1)").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: true });
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(2,'user-2','',0)").run();
  f.state.sessions.set('sess:user-2', { userId: 2, username: 'user-2', isAdmin: false });
  f.insert('characters', 'a', { slug: 'a', name: 'A', team: 'townsfolk', art: 'art/x.png', ability: 'Each night*, choose a player: they are safe from the Demon.', tags: 'Protection, Death' });
  f.db.prepare("UPDATE characters SET tags='Protection, Death' WHERE slug='a'").run();
  f.env.AI = { async run() { return { response: '{"tags":["Protection","Poison"]}' }; } };
  assert.equal((await f.request('/api/admin/tag-check', post(2, { action: 'next' }))).status, 403);
  const next = await (await f.request('/api/admin/tag-check', post(1, { action: 'next' }))).json();
  assert.equal(next.slug, 'a');
  assert.deepEqual(next.stored, ['Protection', 'Death']);
  assert.ok(next.suggested.includes('Poison'));
  const saved = await (await f.request('/api/admin/tag-check', post(1, { action: 'save', slug: 'a', tags: ['protection', 'Safe', 'Made Up'], stored: next.stored, suggested: next.suggested }))).json();
  assert.equal(saved.checked, 1);
  assert.deepEqual(JSON.parse(f.db.prepare("SELECT tags FROM tag_checks WHERE slug='a'").get().tags), ['Protection', 'Safe']);
  assert.equal(f.db.prepare("SELECT tags FROM characters WHERE slug='a'").get().tags, 'Protection, Death', 'the page is not touched');
  assert.ok((await (await f.request('/api/admin/tag-check', post(1, { action: 'next' }))).json()).done);
  const d = await (await f.request('/api/admin/autotag-eval', post(1, { n: 5, checked: true }))).json();
  assert.deepEqual(d.results[0].gold, ['Protection', 'Safe']);
  const got = d.results[0].got;
  assert.ok(got.includes('Poison'));
  assert.equal(d.precision, Math.round(100 * got.filter(x => ['Protection', 'Safe'].includes(x)).length / got.length));
  assert.deepEqual(d.oldTags, { precision: 50, recall: 50 });
  const undone = await (await f.request('/api/admin/tag-check', post(1, { action: 'undo', slug: 'a' }))).json();
  assert.equal(undone.checked, 0);
});

test('autotag: Win/Loss Condition is a keyword, but losing an ability is not', () => {
  const wl = a => cueTags({ ability: a }).sure.includes('Win/Loss Condition');
  assert.ok(wl('If you are executed, evil wins.'));
  assert.ok(wl('All Actors jointly reverse the victory conditions.'));
  assert.ok(wl('If you nominate & execute a player, ending the game, the Demon becomes your alignment.'));
  assert.ok(wl('You join the losing team.'));
  assert.ok(!wl('If just 3 players live, you lose this ability.'));
  assert.ok(!wl('Dead players who vote with you do not lose their vote tokens.'));
});

test('autotag: the keywords the owner approved', () => {
  const has = (a, t) => cueTags({ ability: a }).sure.includes(t);
  assert.ok(has('Each day, you may publicly make a wish.', 'Magic'));
  assert.ok(!has('give out as many vats of sake as you wish', 'Magic'));
  assert.ok(has("You think you're a Townsfolk.", 'Think'));
  assert.ok(has('1 Townsfolk thinks they are an Outsider.', 'Think'));
  assert.ok(!has('learn the player the Storyteller thinks is the best kill', 'Think'));
  assert.ok(has('learn the player the Storyteller thinks is the best kill', 'Subjective Info'));
  assert.ok(has('the Storyteller believes evil is winning', 'Subjective Info'));
  assert.ok(has('Dead evil players might rise.', 'Resurrection'));
  assert.ok(has("Each night*, today's executee is raised.", 'Resurrection'));
  assert.ok(!has('Players who raise their hand at night turn evil.', 'Resurrection'));
  assert.ok(has('Each night, become the alignment of the player you nominated.', 'Alignment Change'));
  assert.ok(has('Each night*, choose 2 players: they die.', 'Multi-Kill'));
  assert.ok(has('Each night, you may choose a player: all players learn their character.', 'Loud'));
  assert.ok(has('You have an unlisted Minion ability.', 'Nonconformist'));
  assert.ok(has('Setup modifications might happen at any time.', 'Setup'));
  assert.ok(has('If a majority of players agree, they are executed.', 'Votes'));
  assert.ok(has('When you learn that you died, publicly choose a player.', 'On Death'));
  assert.ok(has('Each night, choose a player to protect.', 'Protection'));
  assert.ok(!has('They are safe from evil until dusk.', 'Protection'));
  assert.ok(has('If you die at night, learn 1 evil player.', 'Demonsbane'));
  assert.ok(!has('Outsiders are drunk, even if you die at night.', 'Demonsbane'));
  assert.ok(has('If you die today or tonight, a player becomes a Lab Rat.', 'Character Change'));
  assert.ok(!has('You become a good player.', 'Character Change'));
  assert.ok(has('If you are executed, a good player learns this.', 'Ping'));
});

test('autotag: the second round of keywords the owner approved', () => {
  const has = (a, t, team) => cueTags({ ability: a, team }).sure.includes(t);
  assert.ok(has('Each night, you learn. [+0 to +2 Legionary]', 'Duplication'));
  assert.ok(!has('Each night, you learn. [+0 to +2 Outsiders]', 'Duplication'));
  assert.ok(has('Choose a player: if executed, they don\'t die.', 'Execution Survival'));
  assert.ok(has('Players may not speak to each other.', 'Social'));
  assert.ok(has('If everyone sings it together, they are sober.', 'Social'));
  assert.ok(!has('Choose a single player.', 'Social'));
  assert.ok(has('Choose a player: if they are evil, choose another player: both die.', 'Multi-Kill'));
  assert.ok(has('Each night, choose a player: you learn their alignment.', 'Binary Info'));
  assert.ok(has('If the Demon dies, a Minion becomes the Demon.', 'Safety Net'));
  assert.ok(has('Executions fail if only evil voted.', 'Execution Failure'));
  assert.ok(has('If they nominate another player tomorrow, that player dies at dusk.', 'Day Deaths'));
  assert.ok(!has('You cannot die at dusk.', 'Day Deaths'));
  assert.ok(has('If your neighbors die, they register as alive.', 'Death Modification'));
  assert.ok(has('Visit the Storyteller to learn a cryptic hint.', 'Subjective Info'));
  assert.ok(has('If they guess correctly, they learn you are the Rockstar.', 'Confirmation'));
  assert.ok(has('You think you are a Townsfolk.', 'Hidden', 'outsider'));
  assert.ok(!has('You think you are a Townsfolk.', 'Hidden', 'minion'));
  assert.ok(has('When you die, they may declare a new rule.', 'Nonconformist'));
  assert.ok(has('Minions know an Official is in play.', 'Ping'));
  assert.ok(has('The Demon learns who you are.', 'Ping'));
  assert.ok(!has('All players learn their character.', 'Ping'));
});

test('autotag: a save after Suggest tags records what was kept, removed and added', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'user-1','',1)").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: true });
  const r = await f.request('/api/character', post(1, { slug: 'zed', name: 'Zed', team: 'townsfolk', ability: 'Each night, learn a number.',
    tags: 'Information, Neighbor', status: 'draft',
    _tagSuggest: { suggested: ['Information', 'Poison', 'Made Up'], before: [] } }));
  assert.equal(r.status, 200);
  const data = JSON.parse(f.db.prepare("SELECT data FROM characters WHERE slug='zed'").get().data);
  assert.equal(data._tagSuggest, undefined, 'never stored on the page');
  const d = await (await f.request('/api/admin/tag-check', post(1, { action: 'feedback' }))).json();
  assert.equal(d.saves, 1);
  assert.deepEqual(d.perTag.Information, { offered: 1, kept: 1, removed: 0, addedByHand: 0 });
  assert.deepEqual(d.perTag.Poison, { offered: 1, kept: 0, removed: 1, addedByHand: 0 });
  assert.equal(d.perTag.Neighbor.addedByHand, 1);
  assert.equal(d.perTag['Made Up'], undefined);
});

test('autotag: past the daily AI ceiling the button gives the wording rules alone', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'user-1','',1)").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: true });
  f.insert('characters', 'a', { slug: 'a', name: 'A', team: 'townsfolk', art: 'art/x.png', ability: 'Each night, choose a player: they are poisoned.', tags: 'Poison' });
  f.db.prepare("UPDATE characters SET tags='Poison' WHERE slug='a'").run();
  let asked = 0;
  f.env.AI = { async run() { asked++; return { response: '{"tags":["Poison"]}' }; } };
  const ask = () => f.request('/api/suggest-tags', post(1, { name: 'X', team: 'townsfolk', ability: 'You start knowing 1 drunk player.' })).then(r => r.json());
  const first = await ask();
  assert.ok(first.tags.includes('Poison') && !first.capped && asked === 1);
  // The first call was charged from its usage (none given here: the most it could have cost).
  const key = 'ai:spend:' + new Date().toISOString().slice(0, 10);
  const charged = f.db.prepare('SELECT n FROM rate_limits WHERE key = ?').get(key).n;
  assert.ok(charged > 0 && charged < 2000, 'a Gemma call is a fraction of a cent: ' + charged + ' millionths');
  f.db.prepare('UPDATE rate_limits SET n = 25000000 WHERE key = ?').run(key);
  const second = await ask();
  assert.ok(second.capped && asked === 1, 'no AI call past the ceiling');
  assert.ok(second.tags.includes('Drunkenness') && !second.tags.includes('Poison'));
  const ev = await f.request('/api/admin/autotag-eval', post(1, { n: 5 }));
  assert.equal(ev.status, 429, 'a run that does not fit is refused up front');
  assert.equal((await f.request('/api/admin/autotag-eval', post(1, { n: 5, model: 'phrases' }))).status, 200, 'the wording rules cost nothing');
});

test('autotag: each AI call is charged its real token cost', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash,is_admin) VALUES(1,'user-1','',0)").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1', isAdmin: false });
  f.env.AI = { async run() { return { response: '{"tags":["Poison"]}', usage: { prompt_tokens: 1000, completion_tokens: 100 } }; } };
  await f.request('/api/suggest-tags', post(1, { name: 'X', team: 'townsfolk', ability: 'Each night, choose a player.' }));
  const key = 'ai:spend:' + new Date().toISOString().slice(0, 10);
  // Gemma: 1,000 x $0.10/M + 100 x $0.30/M = $0.00013
  assert.equal(f.db.prepare('SELECT n FROM rate_limits WHERE key = ?').get(key).n, 130);
});

test('autotag: the model is shown the ability and nothing of the almanac', () => {
  const m = buildMessages({ name: 'Scout', team: 'townsfolk', ability: 'Each day, you may publicly choose a player.',
    lede: 'A lede', summaryBullets: ['If the Scout is drunk or poisoned but is sober & healthy later...'] }, []);
  assert.ok(!/sober|A lede|About it/i.test(m[1].content));
});

test('autotag: the model cannot give a tag about a word the ability never says', () => {
  const kept = (ability, tags) => heldUp({ ability }, tags);
  // Real answers writers had to untick.
  assert.deepEqual(kept('Once per day, at the end of a vote, you may add or remove 1 vote.', ['Votes', 'Once Per Game']), ['Votes']);
  assert.deepEqual(kept('Twice per game, at night, choose a player: they die.', ['Once Per Game', 'Single-Kill']), ['Single-Kill']);
  assert.deepEqual(kept('Each night, choose a player: until dusk, if they are nominated, they are drunk.', ['Information', 'Death', 'Drunkenness']), ['Drunkenness']);
  assert.deepEqual(kept('On the final day, all evil characters secretly become good.', ['Timer', 'Win/Loss Condition', 'Alignment Change']), ['Alignment Change']);
  // Said another way still counts, and so does a tag that needs no word.
  assert.deepEqual(kept('On your 1st day, make a vow to the Storyteller.', ['Once Per Game', 'Consult']), ['Once Per Game', 'Consult']);
  assert.deepEqual(kept('Each night, choose a player: they have a Hangover.', ['Drunkenness']), ['Drunkenness']);
  // Another language is not held to English words.
  assert.deepEqual(kept('Mỗi đêm*, chọn 1 người: họ chết.', ['Death', 'Single-Kill']), ['Death', 'Single-Kill']);
});

test('autotag: the held-up tags never reach the editor, the wording rules still do', async t => {
  const f = await fixture();
  t.after(() => f.finish());
  f.db.prepare("INSERT INTO users(id,username,password_hash) VALUES(1,'user-1','')").run();
  f.state.sessions.set('sess:user-1', { userId: 1, username: 'user-1' });
  f.env.AI = { async run() { return { response: '{"tags":["Once Per Game","Quiet","Death"]}' }; } };
  const r = await f.request('/api/suggest-tags', post(1, { name: 'X', team: 'minion', ability: 'Each night, choose a player: they are poisoned.' }));
  assert.deepEqual((await r.json()).tags, ['Poison', 'Quiet']);
});

test('autotag: wording fixes from what writers removed and added', () => {
  const sure = (a, t) => cueTags({ ability: a }).sure.includes(t);
  const hint = (a, t) => cueTags({ ability: a }).hint.some(h => h.tag === t);
  // Once per day is not once per game, and a quoted ability is not this one's.
  assert.ok(sure('You may publicly guess a player (once).', 'Once Per Game'));
  assert.ok(sure('"Once per game, choose a player."', 'Once Per Game'));
  assert.ok(!sure('Publicly ask, and you might receive (once per day).', 'Once Per Game'));
  assert.ok(!sure('Players may make a public statement (once each per day).', 'Once Per Game'));
  assert.ok(!sure('At least once per game, players might learn advice.', 'Once Per Game'));
  assert.ok(!sure('Townsfolk abilities that start with "Once per game" are sober.', 'Once Per Game'));
  // Losing something that is not the game.
  for (const a of ['If they choose you with their ability, they lose it until dawn.', 'If dead, they lose all their vote tokens.',
    'You lose your current ability.', 'A good player loses their powers.', 'They only die if they lose roshambo.']) assert.ok(!sure(a, 'Win/Loss Condition'), a);
  for (const a of ['Your team loses.', 'You join the losing team.', 'If executed, evil wins.', 'Their team might lose tonight.']) assert.ok(sure(a, 'Win/Loss Condition'), a);
  // An evil player added in the brackets, but not one swapped in for a Minion.
  assert.ok(sure('Choose a player: they die. [+1 evil Warlock]', 'Extra Evil'));
  assert.ok(!sure('You start knowing them. [-1 Minion, +1 Evil Townsfolk]', 'Extra Evil'));
  assert.ok(hint("If your neighbor is evil, you can't die.", 'Execution Survival'));
  assert.ok(!hint("You can't die at night.", 'Execution Survival'));
  assert.ok(hint("The 1st time the Demon dies, they don't.", 'Safety Net'));
});

test('autotag: a long ability does not outrank a close one, and "is killed" finds "dies"', () => {
  const close = { slug: 'close', name: 'Close', team: 'minion', tags: 'Death', ability: 'If a neighbor is killed at night, the Harbinger moves a lantern.' };
  const long = { slug: 'long', name: 'Long', team: 'minion', tags: 'Death', ability: 'Each night, choose a lantern, a banner, a drum & a neighbor. ' +
    'Whoever the Harbinger visits at night moves seats, gains a new character, forgets their old one, and may trade tokens, votes, whispers, bluffs and stories with the town until the next dusk.' };
  const ex = pickExamples({ name: 'Me', team: 'minion', ability: 'If a neighbour dies at night, the Harbinger moves a lantern.' }, [long, close]);
  assert.deepEqual(ex.filter(r => !r.official).map(r => r.slug), ['close', 'long']);
  assert.ok(ex.length <= 12);
});

test('autotag: "even if dead" is Death too, as on the official characters, but not a kill', () => {
  const sure = a => cueTags({ ability: a }).sure;
  for (const a of ["Your team loses at dusk, even if you're dead.", 'They lose it until dawn, even if dead.',
    'You register as a Demon, even if drunk, poisoned or dead.']) {
    assert.ok(sure(a).includes('Death'), a);
    assert.deepEqual(heldUp({ ability: a }, ['Death', 'On Death', 'Single-Kill', 'Social']), ['Death', 'Social'], a);
  }
  // A curly apostrophe reads the same as a straight one in every rule.
  assert.deepEqual(cueTags({ ability: 'You think you\u2019re the Imp. You can\u2019t die.' }), { sure: cueTags({ ability: "You think you're the Imp. You can't die." }).sure, hint: cueTags({ ability: "You think you're the Imp. You can't die." }).hint });
});

test('autotag: a few tags need a hint or two examples behind them', () => {
  const row = (i, tags) => ({ slug: 'r' + i, name: 'R' + i, team: 'townsfolk', ability: 'Lantern.', tags, checked: true });
  const ex = n => Array.from({ length: 12 }, (_, i) => row(i, i < n ? 'Binary Info' : 'Social'));
  const c = { name: 'X', ability: 'Each night, choose a player: you learn who.' };
  assert.deepEqual(backedUp(c, ['Binary Info', 'Magic'], ex(1)), ['Magic']);
  assert.deepEqual(backedUp(c, ['Binary Info', 'Magic'], ex(2)), ['Binary Info', 'Magic']);
  assert.deepEqual(backedUp({ name: 'X', ability: 'You are told yes or no.' }, ['Binary Info'], ex(0)), ['Binary Info']);
  // Too few examples to mean anything.
  assert.deepEqual(backedUp(c, ['Binary Info'], ex(0).slice(0, 5)), ['Binary Info']);
});

test('autotag: hints that were nearly always right are sure, ones that misled are gone', () => {
  const sure = (a, t, name) => cueTags({ name, ability: a }).sure.includes(t);
  const hint = (a, t) => cueTags({ ability: a }).hint.some(h => h.tag === t);
  assert.ok(sure('Each night, learn if either neighbour is evil.', 'Binary Info'));
  assert.ok(sure('Choose a player: they die. [+1 Mizacor]', 'Duplication', 'Mizacor'));
  assert.ok(sure('When all other Wolfboys are dead, you wake.', 'Duplication', 'Wolfboy'));
  assert.ok(!sure('2 Outsiders are evil. [+1 or +2 Outsiders, -1 Folie]', 'Duplication', 'Folie'));
  assert.ok(!hint('Guess their character: if correct, they are drunk.', 'True Info'));
  assert.ok(hint('Each day, learn a true statement.', 'True Info'));
  assert.ok(!hint('They register as the opposite alignment.', 'Reverse'));
  assert.ok(!hint('If an evil player was nominated today, they die.', 'Day Deaths'));
  assert.ok(hint('That many players die during the day.', 'Day Deaths'));
  assert.ok(!hint('If a player is about to die, visit the Storyteller.', 'On Death'));
  assert.ok(hint('Whoever wins, loses & whoever loses, wins.', 'Nonconformist'));
  assert.ok(!hint('Play roshambo: whoever loses dies.', 'Nonconformist'));
  assert.ok(!sure('Declare a character: your team wins if only they live.', 'Passive'));
});
