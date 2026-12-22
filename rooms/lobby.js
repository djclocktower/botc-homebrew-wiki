/* The lobby: one object that knows which rooms exist. It hands out codes, keeps
   a member to one room, lists the open ones and adds up the month's voice. */
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';   // no vowels, so no words
const DAY = 86400000;
const PER_HOUR = 12;

export function newCode() {
  const out = [];
  while (out.length < 6) {
    for (const b of crypto.getRandomValues(new Uint8Array(12))) if (b < 240 && out.length < 6) out.push(LETTERS[b % 20]);
  }
  return out.join('');
}
export const CODE_RE = /^[BCDFGHJKLMNPQRSTVWXZ]{6}$/;
const month = () => new Date().toISOString().slice(0, 7);
const reply = (data, status = 200) => Response.json(data, { status });

export class Lobby {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.made = new Map();          // uid -> times a room was made, this hour
    ctx.blockConcurrencyWhile(async () => { this.rooms = (await ctx.storage.get('rooms')) || {}; });
  }
  async keep() { await this.ctx.storage.put('rooms', this.rooms); }
  ofHost(uid) { return Object.values(this.rooms).find(r => r.uid === uid) || null; }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/list') {
      const now = Date.now();
      return reply({ rooms: Object.values(this.rooms).filter(r => r.open && r.here && now - r.at < DAY)
        .sort((a, b) => b.made - a.made).slice(0, 60)
        .map(({ code, title, script, host, people, seats, free, phase }) => ({ code, title, script, host, people, seats, free, phase })) });
    }
    if (url.pathname === '/mine') {
      const r = this.ofHost(Number(url.searchParams.get('uid')));
      return reply({ room: r ? { code: r.code, title: r.title } : null });
    }
    if (url.pathname === '/usage') return reply(await this.usage());
    if (request.method !== 'POST') return reply({ error: 'Not found' }, 404);
    const body = await request.json();
    if (url.pathname === '/reserve') return this.reserve(body);
    if (url.pathname === '/update') {
      const r = this.rooms[body.code];
      if (!r) return reply({ ok: false });
      for (const k of ['title', 'script', 'open', 'here', 'people', 'seats', 'free', 'phase']) if (k in body) r[k] = body[k];
      r.at = Date.now();
      await this.keep();
      return reply({ ok: true });
    }
    if (url.pathname === '/gone') {
      delete this.rooms[body.code];
      await this.keep();
      return reply({ ok: true });
    }
    if (url.pathname === '/heard') {
      const key = 'gb:' + month();
      await this.ctx.storage.put(key, ((await this.ctx.storage.get(key)) || 0) + Math.max(0, Number(body.gb) || 0));
      return reply(await this.usage());
    }
    return reply({ error: 'Not found' }, 404);
  }
  async reserve({ uid, host, title, open }) {
    const now = Date.now();
    const had = this.ofHost(uid);
    if (had) return reply({ had: true, code: had.code });
    const lately = (this.made.get(uid) || []).filter(t => now - t < 3600000);
    if (lately.length >= PER_HOUR) return reply({ error: 'You have opened a lot of rooms. Try again in an hour.' }, 429);
    lately.push(now); this.made.set(uid, lately);
    for (const r of Object.values(this.rooms)) if (now - r.at > 3 * DAY) delete this.rooms[r.code];
    let code = newCode();
    while (this.rooms[code]) code = newCode();
    this.rooms[code] = { code, uid, host, title, open: !!open, script: '', people: 0, seats: 0, free: 0, phase: '', here: false, made: now, at: now };
    await this.keep();
    return reply({ code });
  }
  async usage() {
    const cap = Number(this.env.VOICE_GB_MONTH) || 900;
    const gb = (await this.ctx.storage.get('gb:' + month())) || 0;
    return { gb: Math.round(gb * 100) / 100, cap, full: gb >= cap };
  }
}
