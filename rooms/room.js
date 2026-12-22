/* One room: a Durable Object that passes the game between the Storyteller and
   the players, and decides who gets what.

   THE GAME ITSELF IS NOT HERE. The Storyteller's browser holds the Grimoire
   and sends four things: `pub`, what anyone at the table may see; `log`, what
   has happened in public; the script; and `cards`, one private character per
   seat. This object stores exactly those, gives the first three to everybody, and a card only to whoever
   sits in that seat. Reminders, bluffs, notes and other people's characters
   are never sent to it, so they cannot leak from it.

   Players send requests (a vote, a nomination, a seat). A vote or a nomination
   goes on to the Storyteller's browser, stamped here with the seat the sender
   really holds, and nothing changes on the table until that browser says so.

   A person is known by a secret token kept in their browser; only its hash is
   stored. Losing the connection keeps the seat. */
import { sfu, voiceReady, iceServers } from './sfu.js';
import { clean } from './text.js';

export const PEOPLE_MAX = 30;
const PUB_MAX = 200000, SCRIPT_MAX = 700000, SMALL = 20000;
const NOTES_MAX = 60, NOTE_LEN = 500;
const IDLE = 2 * 3600000, LIFE = 16 * 3600000, VOICE_GRACE = 45000, TALLY = 600000;
const KBPS = 40;                  // what one voice costs one listener, counted high

const token = n => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]));
async function hash(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('');
}
const reply = (data, status = 200) => Response.json(data, { status });
const seatNo = v => (Number.isInteger(v) && v > 0 && v < 1e6 ? v : 0);

/* Does a hear b? The whole of who may listen to whom; every pull of a voice
   is checked against it, and one that stops being allowed is cut.
   - Muted by the Storyteller: nobody hears you.
   - Quiet (nights): players hear the Storyteller and never each other. While
     the Storyteller is with one player, those two hear each other and nobody
     else hears either.
   - Otherwise: the people in the same talk as you ('' is the whole table). */
export function hears(a, b, room) {
  if (a.id === b.id || b.muted) return false;
  if (room.hush) {
    if (!a.host && !b.host) return false;
    const other = a.host ? b : a;
    return !room.with || room.with === other.id;
  }
  return (a.talk || '') === (b.talk || '');
}

export class Room {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.queue = new Map();        // person -> their voice requests, one at a time
    this.pace = new Map();         // socket -> how fast it is talking
    ctx.blockConcurrencyWhile(async () => {
      const got = await ctx.storage.get(['room', 'people', 'pub', 'log', 'script', 'cards', 'notes', 'voice']);
      this.room = got.get('room') || null;
      this.people = got.get('people') || {};
      this.pub = got.get('pub') || '';
      this.log = got.get('log') || '';
      this.script = got.get('script') || '';
      this.cards = got.get('cards') || {};
      this.notes = got.get('notes') || {};
      this.voice = got.get('voice') || {};   // person -> {no, session, track, ready, ears, pulls}
    });
    if (typeof WebSocketRequestResponsePair !== 'undefined') ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  keep(...names) {
    const out = {};
    for (const n of names) out[n] = this[n];
    return this.ctx.storage.put(out);
  }
  // The alarm rings at the soonest thing anyone asked for.
  async wake(ms) {
    const at = Date.now() + ms, now = await this.ctx.storage.getAlarm();
    if (!now || now > at || now < Date.now()) await this.ctx.storage.setAlarm(at);
  }
  tell(path, body) {
    return this.env.LOBBY.get(this.env.LOBBY.idFromName('lobby')).fetch('https://lobby' + path, body ? { method: 'POST', body: JSON.stringify(body) } : undefined)
      .then(r => r.json()).catch(e => { console.error('[room] lobby', path, e && e.message); return null; });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/create') return this.create(await request.json());
    if (!this.room) return reply({ error: 'There is no room with that code. It may have closed.' }, 404);
    if (url.pathname === '/peek') {
      const host = this.host();
      return reply({ code: this.room.code, title: this.room.title, open: this.room.open, locked: !!this.room.locked,
        host: host ? host.name : '', people: Object.values(this.people).filter(p => p.on).length });
    }
    if (url.pathname === '/close') {
      const { uid, admin } = await request.json();
      if (!admin && uid !== this.room.uid) return reply({ error: 'Only the Storyteller can close this room.' }, 403);
      await this.end('The room was closed.');
      return reply({ ok: true });
    }
    if (url.pathname === '/ws') {
      let user = null;
      try { user = JSON.parse(decodeURIComponent(request.headers.get('X-Play-User') || '')); } catch { /* a guest */ }
      if (this.ctx.getWebSockets().length > PEOPLE_MAX * 3) return reply({ error: 'This room is full.' }, 503);
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment({ id: '', uid: user ? Number(user.id) : 0, uname: user ? clean(user.name, 40) : '' });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    return reply({ error: 'Not found' }, 404);
  }
  async create({ code, uid, name, title, open }) {
    // The same member asking again: their room, with a fresh key to it.
    if (this.room) {
      if (this.room.uid !== uid) return reply({ error: 'That code is taken. Try again.' }, 409);
      const h = this.host(), secret = token(24);
      h.key = await hash(secret);
      await this.keep('people');
      return reply({ code, token: secret, had: true, title: this.room.title });
    }
    const secret = token(24), id = token(6);
    this.room = { code, uid, title, open, locked: false, hush: false, with: '', made: Date.now(), out: [] };
    this.people = { [id]: { id, key: await hash(secret), name: clean(name, 30) || 'Storyteller', uid, host: true, seat: 0, on: false } };
    await this.keep('room', 'people');
    await this.wake(IDLE);
    return reply({ code, token: secret, title });
  }
  host() { return Object.values(this.people).find(p => p.host) || null; }

  /* ── sockets ── */
  sockets(id) {
    return this.ctx.getWebSockets().filter(ws => { const a = ws.deserializeAttachment(); return a && a.id && (!id || a.id === id); });
  }
  send(id, msg) {
    const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
    for (const ws of this.sockets(id)) { try { ws.send(text); } catch { /* closing */ } }
  }
  all(msg, but) {
    const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
    for (const ws of this.sockets()) if (ws.deserializeAttachment().id !== but) { try { ws.send(text); } catch { /* closing */ } }
  }
  // Everyone's own view of who is here. A talk is seen by all by day; what the
  // Storyteller is doing in the quiet is seen by the two it concerns.
  seen(p) {
    const r = this.room, me = p.id;
    return {
      t: 'people',
      room: { code: r.code, title: r.title, open: r.open, locked: !!r.locked, hush: !!r.hush, dealt: Object.keys(this.cards).length > 0, voice: voiceReady(this.env) },
      me: { id: me, host: !!p.host, seat: p.seat || 0, with: r.hush && (p.host || r.with === me) ? r.with : '', ears: this.ears(p) },
      people: Object.values(this.people).map(q => {
        const v = this.voice[q.id];
        const out = { id: q.id, name: q.name, seat: q.seat || 0, on: !!q.on, host: !!q.host, hand: !!q.hand,
          mic: v && v.ready ? (!v.track ? 'listen' : q.quiet ? 'quiet' : 'on') : '', muted: !!q.muted, talk: r.hush ? '' : q.talk || '' };
        if (p.host) { out.guest = !q.uid; out.sent = !!this.cards[q.seat]; }
        return out;
      })
    };
  }
  show() {
    for (const ws of this.sockets()) {
      const p = this.people[ws.deserializeAttachment().id];
      if (p) try { ws.send(JSON.stringify(this.seen(p))); } catch { /* closing */ }
    }
  }
  // After anything that changes who is here, where they sit or who hears whom.
  async settle(...names) {
    await this.keep('people', ...names);
    // Cut first, so "only Ana hears you" is true by the time it is shown; but
    // a slow Cloudflare does not hold the table up.
    await Promise.race([this.cut(), new Promise(r => setTimeout(r, 1500))]);
    if (!this.room) return;
    this.show();
    this.listing();
  }
  listing() {
    let pub = {};
    try { pub = JSON.parse(this.pub || '{}'); } catch { /* none yet */ }
    const seats = Array.isArray(pub.players) ? pub.players.length : 0, on = Object.values(this.people).filter(p => p.on);
    const taken = Object.values(this.people).filter(p => p.seat).length;
    const now = JSON.stringify({ code: this.room.code, title: this.room.title, open: !!this.room.open && !this.room.locked, here: on.some(p => p.host), people: on.length,
      seats, free: Math.max(0, seats - taken), script: clean(pub.script, 60), phase: clean(pub.phase, 20) });
    if (now === this.told) return;
    this.told = now;
    this.ctx.waitUntil(this.tell('/update', JSON.parse(now)));
  }

  async webSocketMessage(ws, raw) {
    const at = ws.deserializeAttachment() || {};
    if (typeof raw !== 'string') return;
    // A steady 20 messages a second with room for a burst; past that, out.
    const now = Date.now(), p0 = this.pace.get(ws) || { n: 80, t: now };
    p0.n = Math.min(80, p0.n + (now - p0.t) / 50) - 1; p0.t = now; this.pace.set(ws, p0);
    if (p0.n < 0) return ws.close(4008, 'Too many messages');
    if (!this.room) return ws.close(4004, 'This room has closed');
    const me = at.id ? this.people[at.id] : null;
    if (raw.length > (me && me.host ? SCRIPT_MAX + 1000 : SMALL)) return this.no(ws, 'That is too much to send.');
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    if (!at.id) return m.t === 'hello' ? this.hello(ws, at, m) : undefined;
    if (!me) return ws.close(4003, 'You are not in this room');
    const own = me.host && Object.hasOwn(HOST, m.t) ? HOST[m.t] : Object.hasOwn(ANY, m.t) ? ANY[m.t] : null;
    if (own) await own.call(this, me, m, ws);
  }
  no(ws, text) { try { ws.send(JSON.stringify({ t: 'say', text })); } catch { /* closing */ } }

  async hello(ws, at, m) {
    const key = typeof m.token === 'string' && m.token ? await hash(m.token.slice(0, 100)) : '';
    let me = key ? Object.values(this.people).find(p => p.key === key) : null, secret = '';
    if (!me) {
      const say = (code, why) => { try { ws.send(JSON.stringify({ t: 'refused', why })); ws.close(code, 'refused'); } catch { /* gone */ } };
      // A key that opened a different seat, or none: a new person.
      if (at.uid && this.room.out.includes(at.uid)) return say(4003, 'The Storyteller removed you from this room.');
      if (this.room.locked) return say(4003, 'This room is locked. Ask the Storyteller to unlock it.');
      if (this.room.open && !at.uid) return say(4001, 'Log in to join a room from the lobby.');
      // The same member on another device keeps their place.
      me = at.uid ? Object.values(this.people).find(p => p.uid === at.uid && !p.host) : null;
      const name = clean(m.name, 30) || at.uname;
      if (!me) {
        if (!name) return say(4001, 'Type a name to join.');
        const here = Object.values(this.people);
        if (here.length >= PEOPLE_MAX) {
          const gone = here.filter(p => !p.on && !p.host && !p.seat).sort((a, b) => (a.left || 0) - (b.left || 0))[0];
          if (!gone) return say(4003, 'This room is full.');
          this.forget(gone.id);
        }
        const id = token(6);
        me = this.people[id] = { id, name, uid: at.uid, host: false, seat: 0, on: false };
      }
      secret = token(24);
      me.key = await hash(secret);
    }
    // One browser at a time: the older one is told, and does not come back.
    for (const old of this.sockets(me.id)) if (old !== ws) { try { old.close(4002, 'Opened somewhere else'); } catch { /* gone */ } }
    ws.serializeAttachment({ ...at, id: me.id });
    me.on = true; delete me.left;
    ws.send(JSON.stringify({ t: 'welcome', token: secret, now: Date.now(), id: me.id, host: !!me.host, pub: this.pub, log: this.log, script: this.script,
      ...(me.host ? { cards: this.cards } : { card: this.cards[me.seat] || null }), notes: me.host ? this.notes : this.notes[me.id] || [] }));
    await this.settle();
    await this.wake(IDLE);
  }
  async webSocketClose(ws) { await this.dropped(ws); }
  async webSocketError(ws) { await this.dropped(ws); }
  async dropped(ws) {
    this.pace.delete(ws);
    const at = ws.deserializeAttachment(), p = at && at.id && this.people[at.id];
    if (!p || !this.room || this.sockets(p.id).some(o => o !== ws)) return;
    p.on = false; p.left = Date.now(); p.hand = false;
    await this.settle();
    // A dropped line keeps its voice a little while: it is usually back in a second.
    if (this.voice[p.id]) await this.wake(VOICE_GRACE + 1000);
    await this.wake(IDLE);
  }
  forget(id) { delete this.people[id]; delete this.notes[id]; if (this.room.with === id) this.room.with = ''; }

  async alarm() {
    if (!this.room) return;
    const now = Date.now(), people = Object.values(this.people);
    for (const id of Object.keys(this.voice)) { const p = this.people[id]; if (!p || (!p.on && now - (p.left || 0) > VOICE_GRACE)) await this.hangUp(id); }
    await this.tally();
    const here = people.some(p => p.on), last = Math.max(this.room.made, ...people.map(p => p.left || 0));
    if ((!here && now - last > IDLE) || now - this.room.made > LIFE) return this.end('The room closed.');
    await this.ctx.storage.setAlarm(now + (Object.keys(this.voice).length ? TALLY : IDLE / 2));
    if (people.some(p => this.voice[p.id] && !p.on)) await this.wake(VOICE_GRACE);
  }
  async end(why) {
    const code = this.room.code;
    for (const id of Object.keys(this.voice)) await this.hangUp(id);
    await this.tally();
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(JSON.stringify({ t: 'closed', why })); ws.close(4004, 'closed'); } catch { /* gone */ } }
    this.room = null; this.people = {}; this.pub = ''; this.log = ''; this.script = ''; this.cards = {}; this.notes = {}; this.voice = {};
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await this.tell('/gone', { code });
  }

  /* ── voice ──
     Every request is one person's, and runs after their last one: a WebRTC
     connection can only settle one change at a time. */
  ears(p) {
    if (!this.voice[p.id] || !this.voice[p.id].ready) return [];
    return Object.values(this.people).filter(q => this.voice[q.id] && this.voice[q.id].ready && this.voice[q.id].track && hears(p, q, this.room)).map(q => [q.id, this.voice[q.id].no]);
  }
  // Cut every pull that is no longer allowed, at Cloudflare's end.
  async cut() {
    const jobs = [];
    for (const [id, v] of Object.entries(this.voice)) {
      const p = this.people[id], gone = [];
      v.pulls = (v.pulls || []).filter(x => {
        const q = this.people[x.of], w = this.voice[x.of];
        if (p && q && w && w.no === x.no && hears(p, q, this.room)) return true;
        gone.push(x); this.owe(x);
        return false;
      });
      if (gone.length && v.ears) {
        const mids = gone.map(x => x.mid), api = sfu(this.env), session = v.ears;
        // Tried twice; then that browser is told to start listening afresh.
        jobs.push(api.close(session, mids).catch(() => api.close(session, mids)).catch(e => {
          console.error('[room] cut', e && e.message);
          this.send(id, { t: 'v-fresh' });
        }));
      }
    }
    if (jobs.length) { await this.keep('voice', 'room'); await Promise.all(jobs); }
  }
  owe(x) { this.room.owed = (this.room.owed || 0) + (Date.now() - x.at) / 1000 * KBPS / 8 / 1e6; }
  async tally() {
    for (const v of Object.values(this.voice)) for (const x of v.pulls || []) { this.owe(x); x.at = Date.now(); }
    if (!this.room.owed) return;
    const gb = this.room.owed; this.room.owed = 0;
    await this.keep('voice', 'room');
    const u = await this.tell('/heard', { gb });
    if (u && u.full && Object.keys(this.voice).length) {
      for (const id of Object.keys(this.voice)) await this.hangUp(id);
      this.all({ t: 'voice-off', why: 'Voice has used up this month\u2019s allowance.' });
      this.show();
    }
  }
  async hangUp(id) {
    const v = this.voice[id];
    if (!v) return;
    for (const x of v.pulls || []) this.owe(x);
    delete this.voice[id];
    await this.keep('voice', 'room');
    if (v.ears && (v.pulls || []).length) await sfu(this.env).close(v.ears, v.pulls.map(x => x.mid)).catch(() => {});
    if (this.room) await this.cut();
  }
  voiceTurn(me, m) {
    const before = this.queue.get(me.id) || Promise.resolve();
    const turn = before.then(async () => {
      let out;
      try { out = await this.voiceDo(me, m); }
      catch (e) { console.error('[room] voice', m.op, e && e.message); out = { bad: 'Voice could not connect.' }; }
      this.send(me.id, { t: 'v', q: m.q, ...out });
    });
    this.queue.set(me.id, turn);
    return turn;
  }
  async voiceDo(me, m) {
    if (!voiceReady(this.env)) return { bad: 'Voice is not set up.' };
    const api = sfu(this.env);
    if (m.op === 'ice') {
      const u = await this.tell('/usage');
      if (u && u.full) return { bad: 'Voice has used up this month\u2019s allowance.' };
      return { ice: await iceServers(this.env) };
    }
    if (m.op === 'listen') {                   // no microphone, or none wanted
      await this.hangUp(me.id);
      this.voice[me.id] = { no: ++this.room.voices || (this.room.voices = 1), session: '', track: '', ready: true, ears: '', pulls: [] };
      await this.settle('voice', 'room');
      await this.wake(TALLY);
      return { ok: true };
    }
    if (m.op === 'join') {
      if (typeof m.sdp !== 'string' || typeof m.mid !== 'string') return { bad: 'Voice could not connect.' };
      await this.hangUp(me.id);
      const session = await api.session(), track = token(12), sdp = await api.publish(session, m.sdp, m.mid.slice(0, 16), track);
      if (!this.people[me.id]) return { bad: 'You left.' };
      this.voice[me.id] = { no: ++this.room.voices || (this.room.voices = 1), session, track, ready: false, ears: '', pulls: [] };
      await this.keep('voice', 'room');
      await this.wake(TALLY);
      return { sdp };
    }
    const v = this.voice[me.id];
    if (!v) return { bad: 'Join voice first.' };
    if (m.op === 'ready') { v.ready = true; await this.settle('voice'); return { ok: true }; }
    if (m.op === 'fresh') {                    // the browser started its listening connection again
      for (const x of v.pulls) this.owe(x);
      const old = v.ears, mids = v.pulls.map(x => x.mid);
      v.pulls = []; v.ears = '';
      await this.keep('voice');
      if (old && mids.length) await api.close(old, mids).catch(() => {});
      return { ok: true };
    }
    if (m.op === 'pull') {
      const allowed = () => new Map(this.ears(me).map(([id, no]) => [id, no]));
      const may = allowed(), had = new Set(v.pulls.map(x => x.of));
      const want = [...new Set(Array.isArray(m.of) ? m.of : [])].filter(id => may.has(id) && !had.has(id)).slice(0, PEOPLE_MAX);
      if (!want.length) return { got: [] };
      if (!v.ears) { v.ears = await api.session(); await this.keep('voice'); }
      const list = want.map(id => ({ id, no: this.voice[id].no, session: this.voice[id].session, track: this.voice[id].track }));
      const res = await api.pull(v.ears, list);
      const got = [], late = [];
      for (const t of res.tracks) {
        const src = list.find(x => x.session === t.session && x.track === t.track);
        if (!src || t.bad) continue;
        const x = { mid: t.mid, of: src.id, no: src.no, at: Date.now() };
        v.pulls.push(x);
        got.push([t.mid, src.id, src.no]);
        // Asked for while allowed, and no longer: cut it before it is heard.
        if (allowed().get(src.id) !== src.no) late.push(x);
      }
      await this.keep('voice');
      if (late.length) await this.cut();
      return { sdp: res.sdp, got };
    }
    if (m.op === 'answer') {
      if (!v.ears || typeof m.sdp !== 'string') return { bad: 'Voice could not connect.' };
      await api.answer(v.ears, m.sdp);
      return { ok: true };
    }
    return { bad: 'Voice could not connect.' };
  }

  /* ── seats ── */
  seats() {
    try { return new Set(JSON.parse(this.pub || '{}').players.map(p => p.k)); } catch { return new Set(); }
  }
  sit(p, k) {
    if (p.seat === k) return;
    p.seat = k;
    this.send(p.id, { t: 'card', card: this.cards[k] || null });
  }
}

/* What anyone in the room may ask. `me` is who the socket belongs to. */
const ANY = {
  async sit(me, m, ws) {
    if (me.host) return;
    const k = seatNo(m.k);
    if (!k) { this.sit(me, 0); return this.settle(); }
    if (!this.seats().has(k)) return;
    if (Object.values(this.people).some(p => p.seat === k)) return this.no(ws, 'Somebody is in that seat.');
    // Characters are out: the seat comes with a secret, so the Storyteller decides.
    if (Object.keys(this.cards).length) {
      const h = this.host();
      this.send(h.id, { t: 'ask', kind: 'sit', from: me.id, k });
      return this.no(ws, h.on ? 'The Storyteller was asked for that seat.' : 'The Storyteller is away.');
    }
    this.sit(me, k);
    await this.settle();
  },
  async name(me, m) {
    const name = clean(m.name, 30);
    if (name) { me.name = name; await this.settle(); }
  },
  async hand(me, m) { me.hand = !!m.up; await this.settle(); },
  async quiet(me, m) { me.quiet = !!m.on; await this.settle(); },
  vote(me, m) {
    if (me.seat) this.send(this.host().id, { t: 'vote', k: me.seat, up: !!m.up, n: String(m.n || '').slice(0, 60) });
  },
  nominate(me, m, ws) {
    const k = seatNo(m.k), h = this.host();
    if (!me.seat) return this.no(ws, 'Take a seat first.');
    if (!this.seats().has(k)) return;
    if (!h.on) return this.no(ws, 'The Storyteller is away.');
    this.send(h.id, { t: 'ask', kind: 'nominate', from: me.id, a: me.seat, b: k });
    this.no(ws, 'The Storyteller was told.');
  },
  // A note between one player and the Storyteller. Nobody else is sent it.
  async note(me, m, ws) {
    const text = String(m.text || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, NOTE_LEN);
    const roles = me.host && Array.isArray(m.roles) ? m.roles.filter(r => typeof r === 'string' && r).map(r => r.slice(0, 120)).slice(0, 3) : [];
    const to = me.host ? this.people[m.to] : me;
    if (!to || to.host || (!text && !roles.length)) return;
    const e = { st: !!me.host, text, at: Date.now(), ...(roles.length ? { roles } : {}) };
    const list = this.notes[to.id] = (this.notes[to.id] || []).concat(e).slice(-NOTES_MAX);
    await this.ctx.storage.put('notes', this.notes);
    this.send(to.id, { t: 'note', of: to.id, e });
    this.send(this.host().id, { t: 'note', of: to.id, e });
    return list;
  },
  /* Private talks. Asking somebody is an invitation they answer; the
     Storyteller may step into any talk, as at a table. */
  async talk(me, m, ws) {
    if (this.room.hush) return this.no(ws, 'It is quiet now. Talk again in the morning.');
    if (!m.to) { me.talk = ''; this.lonely(); return this.settle(); }
    const to = this.people[m.to];
    if (!to || to === me || !to.on) return;
    if (me.host) { this.join(me, to); return this.settle(); }
    this.send(to.id, { t: 'ask', kind: 'talk', from: me.id });
    (to.asked = (to.asked || []).filter(id => id !== me.id)).push(me.id);
    to.asked = to.asked.slice(-10);
    this.no(ws, to.name + ' was asked.');
  },
  async answer(me, m) {
    const from = this.people[m.to];
    if (!from || !(me.asked || []).includes(from.id)) return;
    me.asked = me.asked.filter(id => id !== from.id);
    if (!m.yes) return this.send(from.id, { t: 'say', text: me.name + ' cannot talk now.' });
    if (this.room.hush || !from.on) return;
    this.join(from, me);
    await this.settle();
  },
  async leave(me, m, ws) {
    if (me.host) return;
    await this.hangUp(me.id);
    this.forget(me.id);
    this.lonely();
    ws.close(4000, 'left');
    await this.settle('notes', 'room');
  },
  v(me, m) { return this.voiceTurn(me, m); },
  async 'v-leave'(me) { await this.hangUp(me.id); await this.settle(); }
};
// Whoever asked comes to where the other one is.
Room.prototype.join = function (from, to) {
  if (!to.talk) to.talk = token(4);
  from.talk = to.talk;
  this.lonely();
};
// A talk of one is over.
Room.prototype.lonely = function () {
  const n = {};
  for (const p of Object.values(this.people)) if (p.talk) n[p.talk] = (n[p.talk] || 0) + 1;
  for (const p of Object.values(this.people)) if (p.talk && n[p.talk] < 2) p.talk = '';
};

/* What only the Storyteller may do. */
const HOST = {
  async state(me, m, ws) {
    if (typeof m.pub !== 'string' || m.pub.length > PUB_MAX) return this.no(ws, 'The game is too big to share.');
    let pub;
    try { pub = JSON.parse(m.pub); } catch { return; }
    if (!pub || !Array.isArray(pub.players) || pub.players.length > 20 || !pub.players.every(p => p && seatNo(p.k))) return;
    this.pub = m.pub;
    this.all({ t: 'state', pub: m.pub }, me.id);
    // A seat taken off the table leaves nobody in it, and its secret goes too.
    const seats = new Set(pub.players.map(p => p.k));
    let moved = false;
    for (const p of Object.values(this.people)) if (p.seat && !seats.has(p.seat)) { this.sit(p, 0); moved = true; }
    for (const k of Object.keys(this.cards)) if (!seats.has(Number(k))) { delete this.cards[k]; moved = true; }
    await this.ctx.storage.put('pub', this.pub);
    if (moved) await this.settle('cards'); else this.listing();
  },
  async log(me, m, ws) {
    if (typeof m.data !== 'string' || m.data.length > PUB_MAX) return;
    this.log = m.data;
    await this.ctx.storage.put('log', this.log);
    this.all({ t: 'log', data: m.data }, me.id);
  },
  async script(me, m, ws) {
    if (typeof m.data !== 'string' || m.data.length > SCRIPT_MAX) return this.no(ws, 'This script is too big to share.');
    if (m.data === this.script) return;
    this.script = m.data;
    await this.ctx.storage.put('script', this.script);
    this.all({ t: 'script', data: m.data }, me.id);
  },
  // {seat: role id}: what each seat is told it is. Everything it held before goes.
  async cards(me, m) {
    const seats = this.seats(), next = {};
    for (const [k, role] of Object.entries(m.cards && typeof m.cards === 'object' ? m.cards : {})) {
      if (seats.has(Number(k)) && typeof role === 'string' && role && role.length <= 120) next[k] = { role };
    }
    const was = this.cards;
    this.cards = next;
    for (const p of Object.values(this.people)) {
      if (p.seat && JSON.stringify(was[p.seat] || null) !== JSON.stringify(next[p.seat] || null)) this.send(p.id, { t: 'card', card: next[p.seat] || null });
    }
    await this.settle('cards');
  },
  async seat(me, m) {
    const list = Array.isArray(m.list) ? m.list.slice(0, PEOPLE_MAX) : [], seats = this.seats();
    for (const x of list) {
      const p = Array.isArray(x) && this.people[x[0]], k = Array.isArray(x) ? seatNo(x[1]) : 0;
      if (!p || p.host || (k && !seats.has(k))) continue;
      const there = k && Object.values(this.people).find(q => q.seat === k && q !== p);
      if (there) this.sit(there, 0);
      this.sit(p, k);
    }
    await this.settle();
  },
  async kick(me, m) {
    const p = this.people[m.id];
    if (!p || p.host) return;
    if (p.uid) this.room.out = this.room.out.concat(p.uid).slice(-60);
    await this.hangUp(p.id);
    for (const ws of this.sockets(p.id)) { try { ws.send(JSON.stringify({ t: 'refused', why: 'The Storyteller removed you from this room.' })); ws.close(4003, 'removed'); } catch { /* gone */ } }
    this.forget(p.id);
    this.lonely();
    await this.settle('room', 'notes');
  },
  async room(me, m) {
    const r = this.room;
    if ('locked' in m) r.locked = !!m.locked;
    if ('open' in m) r.open = !!m.open;
    if ('title' in m) r.title = clean(m.title, 60) || r.title;
    if ('hush' in m) {
      r.hush = !!m.hush; r.with = '';
      // Night breaks up every talk; nobody wakes up still in one.
      if (r.hush) for (const p of Object.values(this.people)) p.talk = '';
    }
    await this.settle('room');
  },
  // In the quiet: speak with one player alone, or (no id) to everyone again.
  async with(me, m) {
    const p = m.id ? this.people[m.id] : null;
    if (!this.room.hush || (m.id && (!p || p.host))) return;
    this.room.with = p ? p.id : '';
    await this.settle('room');
  },
  async mute(me, m) {
    for (const p of Object.values(this.people)) if (!p.host && (m.id === '*' || p.id === m.id)) p.muted = !!m.on;
    await this.settle();
  },
  async lower(me, m) { for (const p of Object.values(this.people)) if (!m.id || m.id === p.id) p.hand = false; await this.settle(); },
  reveal(me, m) {
    const data = JSON.stringify(m.data || {});
    if (data.length < SMALL) this.all({ t: 'reveal', data: JSON.parse(data) }, me.id);
  },
  async end() { await this.end('The Storyteller closed the room.'); }
};
