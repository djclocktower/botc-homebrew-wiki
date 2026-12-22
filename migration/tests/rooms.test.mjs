/* The rooms Worker (rooms/): who gets what, who may do what, who hears whom.
   The Durable Object runs here on a small stand-in for its storage and
   sockets; grimoire-rooms.mjs (tests/browser) runs it for real. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room, hears } from '../../rooms/room.js';
import { Lobby, CODE_RE, newCode } from '../../rooms/lobby.js';
import worker from '../../rooms/index.js';

function context() {
  const store = new Map(), sockets = [];
  let alarm = null, ready = Promise.resolve();
  return {
    store, sockets, ready: () => ready,
    blockConcurrencyWhile(fn) { ready = fn(); }, waitUntil() {},
    getWebSockets: () => sockets.filter(s => !s.closed), acceptWebSocket(s) { sockets.push(s); }, setWebSocketAutoResponse() {},
    storage: {
      async get(k) { return Array.isArray(k) ? new Map(k.filter(x => store.has(x)).map(x => [x, structuredClone(store.get(x))])) : structuredClone(store.get(k)); },
      async put(k, v) { for (const [a, b] of typeof k === 'string' ? [[k, v]] : Object.entries(k)) store.set(a, structuredClone(b)); },
      async getAlarm() { return alarm; }, async setAlarm(t) { alarm = t; }, async deleteAlarm() { alarm = null; }, async deleteAll() { store.clear(); }
    }
  };
}
async function table(env = {}) {
  const lobbyCtx = context(), lobby = new Lobby(lobbyCtx, env); await lobbyCtx.ready();
  const stub = o => ({ fetch: (url, init) => o.fetch(new Request(url, init)) });
  const ctx = context(), full = { ...env, LOBBY: { idFromName: x => x, get: () => stub(lobby) } };
  const room = new Room(ctx, full); await ctx.ready();
  const { code } = await (await lobby.fetch(new Request('https://l/reserve', { method: 'POST', body: JSON.stringify({ uid: 1, host: 'Storm', title: 'T', open: false }) }))).json();
  const made = await (await room.fetch(new Request('https://r/create', { method: 'POST', body: JSON.stringify({ code, uid: 1, name: 'Storm', title: 'T', open: false }) }))).json();
  // A browser: what it was sent, and how it speaks.
  async function sit(hello = {}, uid = 0) {
    let att = { id: '', uid, uname: uid ? 'user' + uid : '' };
    const ws = { got: [], closed: 0, send(t) { this.got.push(JSON.parse(t)); }, close(c) { this.closed = c || 1; }, serializeAttachment(a) { att = structuredClone(a); }, deserializeAttachment: () => structuredClone(att) };
    ctx.acceptWebSocket(ws);
    const say = m => room.webSocketMessage(ws, JSON.stringify(m));
    await say({ t: 'hello', ...hello });
    const last = t => ws.got.filter(m => m.t === t).pop();
    return { ws, say, last, id: () => ws.deserializeAttachment().id, all: () => JSON.stringify(ws.got), leave: async () => { ws.closed = 1; await room.webSocketClose(ws); } };
  }
  const host = await sit({ token: made.token }, 1);
  const pub = (n, extra) => ({ t: 'state', pub: JSON.stringify({ players: Array.from({ length: n }, (_, i) => ({ k: i + 1, name: 'S' + (i + 1) })), ...extra }) });
  return { room, ctx, lobby, code, made, host, sit, pub, lobbyCall: async (p, b) => (await lobby.fetch(new Request('https://l' + p, b ? { method: 'POST', body: JSON.stringify(b) } : undefined))).json() };
}

test('a character reaches the seat that holds it and nobody else', async () => {
  const { host, sit, pub } = await table();
  await host.say(pub(3));
  const ana = await sit({ name: 'Ana' }), bob = await sit({ name: 'Bob' }), eve = await sit({ name: 'Eve' });
  await ana.say({ t: 'sit', k: 1 }); await bob.say({ t: 'sit', k: 2 });
  await host.say({ t: 'cards', cards: { 1: 'role-one', 2: 'role-two', 3: 'role-three', 99: 'role-none' } });
  assert.equal(ana.last('card').card.role, 'role-one');
  assert.equal(bob.last('card').card.role, 'role-two');
  assert.ok(!/role-(two|three|none)/.test(ana.all()));
  assert.ok(!/role-/.test(eve.all()), 'somebody watching is told nothing');
  // A seat now comes with a secret: it is asked for, not taken.
  await eve.say({ t: 'sit', k: 3 });
  assert.equal(eve.last('people').me.seat, 0);
  assert.deepEqual([host.last('ask').kind, host.last('ask').k], ['sit', 3]);
  // Moved off a seat, the card goes; what is taken off the table takes its card along.
  await host.say({ t: 'seat', list: [[bob.id(), 0]] });
  assert.equal(bob.last('card').card, null);
  await host.say(pub(2)); await host.say(pub(3)); await host.say({ t: 'seat', list: [[eve.id(), 3]] });
  assert.ok(!/role-/.test(eve.all()));
});

test('a player cannot do what only the Storyteller may', async () => {
  const { room, host, sit, pub } = await table();
  await host.say(pub(3));
  const ana = await sit({ name: 'Ana' }), bob = await sit({ name: 'Bob' });
  await ana.say({ t: 'sit', k: 1 });
  const before = JSON.stringify([room.pub, room.cards, room.room, room.script]);
  for (const m of [pub(1), { t: 'script', data: 'x' }, { t: 'log', data: 'x' }, { t: 'cards', cards: { 1: 'x' } }, { t: 'seat', list: [[bob.id(), 1]] }, { t: 'kick', id: bob.id() }, { t: 'room', hush: true, locked: true },
    { t: 'with', id: bob.id() }, { t: 'mute', id: '*', on: true }, { t: 'reveal', data: {} }, { t: 'end' }, { t: 'constructor' }, { t: '__proto__' }]) await ana.say(m);
  assert.equal(JSON.stringify([room.pub, room.cards, room.room, room.script]), before);
  assert.ok(room.people[bob.id()] && !room.people[bob.id()].muted);
  await bob.say({ t: 'sit', k: 1 });
  assert.equal(bob.last('people').me.seat, 0, 'nor sit where somebody sits');
});

test('a vote carries the seat the voter really holds', async () => {
  const { host, sit, pub } = await table();
  await host.say(pub(3));
  const ana = await sit({ name: 'Ana' }), eve = await sit({ name: 'Eve' });
  await ana.say({ t: 'sit', k: 2 });
  await ana.say({ t: 'vote', k: 1, up: true, n: '1.a' });
  await eve.say({ t: 'vote', k: 1, up: true, n: '1.a' });
  assert.deepEqual(host.ws.got.filter(m => m.t === 'vote'), [{ t: 'vote', k: 2, up: true, n: '1.a' }]);
});

test('a note is between two people', async () => {
  const { host, sit } = await table();
  const ana = await sit({ name: 'Ana' }), bob = await sit({ name: 'Bob' });
  await ana.say({ t: 'note', text: 'psst', to: bob.id(), roles: ['off-imp'] });
  await host.say({ t: 'note', to: ana.id(), text: 'zqreply', roles: ['off-imp', 7, null] });
  assert.ok(!/psst|zqreply/.test(bob.all()));
  assert.equal(host.last('note').e.text, 'zqreply');
  assert.deepEqual(ana.last('note').e.roles, ['off-imp']);
  assert.equal(ana.ws.got.find(m => m.t === 'note').e.roles, undefined, 'a player cannot attach characters');
  // Back later: their own thread, and only that.
  assert.equal((await sit({ name: 'New' })).last('welcome').notes.length, 0);
});

test('a token is the way back; without it one is somebody new', async () => {
  const { host, sit, pub, room, ctx } = await table();
  await host.say(pub(2));
  const ana = await sit({ name: 'Ana' }), key = ana.last('welcome').token;
  await ana.say({ t: 'sit', k: 1 });
  assert.ok(key.length >= 32);
  assert.ok(!JSON.stringify([...ctx.store]).includes(key), 'only its hash is stored');
  await ana.leave();
  assert.equal(host.last('people').people.find(p => p.name === 'Ana').on, false);
  const back = await sit({ token: key });
  assert.equal(back.last('people').me.seat, 1);
  const second = await sit({ token: key });
  assert.equal(back.ws.closed, 4002, 'one browser at a time');
  assert.equal(second.id(), ana.id());
  assert.notEqual((await sit({ token: 'guess', name: 'Ana' })).id(), ana.id());
  // A member is known on another device; the Storyteller's own account joins as a player.
  const m1 = await sit({}, 7), m2 = await sit({}, 7), own = await sit({}, 1);
  assert.equal(m1.id(), m2.id());
  assert.equal(own.last('welcome').host, false);
  assert.equal(Object.values(room.people).filter(p => p.host).length, 1);
});

test('locked, listed, removed: who is let in', async () => {
  const { host, sit, room } = await table();
  const ann = await sit({}, 5);
  await host.say({ t: 'kick', id: ann.id() });
  assert.equal(ann.ws.closed, 4003);
  assert.match((await sit({}, 5)).last('refused').why, /removed you/);
  await host.say({ t: 'room', open: true });
  assert.match((await sit({ name: 'Guest' })).last('refused').why, /^Log in/);
  await host.say({ t: 'room', open: false, locked: true });
  assert.match((await sit({ name: 'Guest' })).last('refused').why, /locked/);
  await host.say({ t: 'room', locked: false });
  for (let i = 0; Object.keys(room.people).length < 30; i++) await sit({ name: 'P' + i });
  assert.match((await sit({ name: 'More' })).last('refused').why, /full/);
});

test('a flood is cut off, junk is ignored', async () => {
  const { sit, room } = await table();
  const eve = await sit({ name: 'Eve' });
  await room.webSocketMessage(eve.ws, 'not json'); await room.webSocketMessage(eve.ws, '[]'); await room.webSocketMessage(eve.ws, 'null');
  await room.webSocketMessage(eve.ws, JSON.stringify({ t: 'note', text: 'x'.repeat(30000) }));
  assert.match(eve.last('say').text, /too much/);
  for (let i = 0; i < 100 && !eve.ws.closed; i++) await eve.say({ t: 'hand', up: !!(i % 2) });
  assert.equal(eve.ws.closed, 4008);
});

test('who hears whom', () => {
  const st = { id: 's', host: true }, a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' }, day = {}, night = { hush: true }, alone = { hush: true, with: 'a' };
  const who = (room, list = [st, a, b, c]) => list.map(x => list.filter(y => hears(x, y, room)).map(y => y.id).join('')).join(' ');
  assert.equal(who(day), 'abc sbc sac sab');
  assert.equal(who(night), 'abc s s s');
  assert.equal(who(alone), 'a s  ');
  a.talk = b.talk = 'x';
  assert.equal(who(day), 'c b a s', 'a private talk is out of the table\u2019s hearing, and the table out of its');
  a.muted = true;
  assert.equal(who(day), 'c b  s');
});

test('a voice is asked for only where allowed, and cut at Cloudflare when it stops being', async t => {
  const calls = [];
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  let n = 0, mid = 0;
  globalThis.fetch = async (url, init) => {
    const path = String(url).split('/apps/app')[1], data = init.body ? JSON.parse(init.body) : null;
    calls.push([init.method, path, data]);
    assert.equal(init.headers.Authorization, 'Bearer secret');
    if (path === '/sessions/new') return Response.json({ sessionId: 'S' + ++n });
    if (path.endsWith('/tracks/new') && data.sessionDescription) return Response.json({ sessionDescription: { type: 'answer', sdp: 'A' }, tracks: data.tracks });
    if (path.endsWith('/tracks/new')) return Response.json({ requiresImmediateRenegotiation: true, sessionDescription: { type: 'offer', sdp: 'O' }, tracks: data.tracks.map(x => ({ ...x, mid: String(mid++) })) });
    return Response.json({});
  };
  const { room, host, sit, pub, lobbyCall } = await table({ REALTIME_APP_ID: 'app', REALTIME_APP_SECRET: 'secret', VOICE_GB_MONTH: '1' });
  await host.say(pub(3));
  const ana = await sit({ name: 'Ana' }), bob = await sit({ name: 'Bob' });
  for (const p of [host, ana, bob]) { await p.say({ t: 'v', op: 'join', q: 1, sdp: 'offer', mid: '0' }); await p.say({ t: 'v', op: 'ready', q: 2 }); }
  assert.ok(!ana.all().includes('secret') && !/"S\d"/.test(ana.all()), 'no secret and no session id reaches a browser');
  await ana.say({ t: 'v', op: 'pull', q: 3, of: [host.id(), bob.id(), ana.id(), 'nobody'] });
  assert.equal(ana.last('v').got.length, 2);
  // Night falls: Bob is taken out of Ana's ears by the server itself.
  await host.say({ t: 'room', hush: true });
  const cut = calls.filter(c => c[1].endsWith('/tracks/close'));
  assert.equal(cut.length, 1);
  assert.deepEqual(cut[0][2], { tracks: [{ mid: ana.last('v').got.find(g => g[1] === bob.id())[0] }], force: true });
  await ana.say({ t: 'v', op: 'pull', q: 4, of: [bob.id()] });
  assert.deepEqual(ana.last('v').got, [], 'and asking again is refused');
  // The month's allowance: counted, and it stops voice.
  await lobbyCall('/heard', { gb: 2 });
  await bob.say({ t: 'v', op: 'ice', q: 5 });
  assert.match(bob.last('v').bad, /allowance/);
  Object.values(room.voice).forEach(v => v.pulls.forEach(x => { x.at -= 3600000; }));
  await room.tally();
  assert.deepEqual(room.voice, {});
  assert.ok(bob.last('voice-off'));
});

test('a room ends: by its host, or by itself once empty', async () => {
  const { room, ctx, host, sit, lobbyCall } = await table();
  const ana = await sit({ name: 'Ana' });
  await room.alarm();
  assert.ok(room.room, 'not while somebody is there');
  await ana.leave(); await host.leave();
  await room.alarm();
  assert.ok(room.room, 'nor at once');
  for (const p of Object.values(room.people)) p.left -= 3 * 3600000;
  room.room.made -= 3 * 3600000;
  await room.alarm();
  assert.equal(room.room, null); assert.equal(ctx.store.size, 0);
  assert.equal((await lobbyCall('/mine?uid=1')).room, null);
});

test('the lobby: one room each, and only open rooms with their host there are listed', async () => {
  const { host, lobbyCall, code } = await table();
  assert.match(code, CODE_RE); for (let i = 0; i < 50; i++) assert.match(newCode(), CODE_RE);
  assert.deepEqual(await lobbyCall('/reserve', { uid: 1, host: 'Storm', title: 'Again', open: true }), { had: true, code });
  assert.equal((await lobbyCall('/list')).rooms.length, 0);
  await host.say({ t: 'room', open: true }); await new Promise(r => setTimeout(r, 5));
  const { rooms } = await lobbyCall('/list');
  assert.deepEqual(rooms.map(r => [r.code, r.title, r.host, r.people]), [[code, 'T', 'Storm', 1]]);
  assert.ok(!('uid' in rooms[0]));
  await host.leave(); await new Promise(r => setTimeout(r, 5));
  assert.equal((await lobbyCall('/list')).rooms.length, 0);
});

test('the front door', async () => {
  let who = { mode: 'off', user: null };
  const asked = [], made = [];
  const env = {
    WIKI: { fetch: async r => { asked.push(r.headers.get('Cookie')); return Response.json(who); } },
    LOBBY: { idFromName: x => x, get: () => ({ fetch: async url => { const p = new URL(url).pathname; return Response.json(p === '/reserve' ? { code: 'BCDFGH' } : p === '/usage' ? { gb: 0 } : { room: null, rooms: [] }); } }) },
    ROOMS: { idFromName: x => x, get: () => ({ fetch: async (r, i) => { made.push(r instanceof Request ? r.headers.get('X-Play-User') : String(r)); return Response.json({ ok: true }); } }) }
  };
  const go = (path, init = {}) => worker.fetch(new Request('https://wiki.test/api/play/' + path, { ...init, headers: { Origin: 'https://wiki.test', ...init.headers } }), env);
  const post = { method: 'POST', body: '{}' };
  assert.equal((await (await go('status')).json()).canHost, false);
  assert.equal((await go('rooms')).status, 403, 'off means off');
  who = { mode: 'test', user: { id: 2, name: 'M', admin: false } };
  assert.equal((await go('rooms', post)).status, 403, 'testing: admins only');
  who = { mode: 'test', user: { id: 1, name: 'A', admin: true } };
  assert.equal((await go('rooms', post)).status, 200);
  assert.equal((await go('rooms', { ...post, headers: { Origin: 'https://evil.test' } })).status, 403);
  who = { mode: 'on', user: null };
  assert.equal((await go('rooms', post)).status, 401);
  assert.equal((await go('room/BCDFGH/ws', { headers: { Upgrade: 'websocket', Origin: 'https://evil.test' } })).status, 403, 'nor a socket from another site');
  await go('room/bcdfgh/ws', { headers: { Upgrade: 'websocket', 'X-Play-User': encodeURIComponent('{"id":1}'), Cookie: 'c=1' } });
  assert.equal(made.pop(), '', 'who one is comes from the wiki, never from the browser');
  assert.equal(asked.pop(), 'c=1');
  assert.equal((await go('room/AAAAAA')).status, 404);
  who = { mode: 'on', banned: true, user: { id: 3, name: 'B' } };
  assert.equal((await go('rooms')).status, 403);
  env.WIKI.fetch = async () => new Response('', { status: 500 });
  assert.equal((await go('rooms')).status, 503, 'when it cannot ask, it lets nobody in');
});
