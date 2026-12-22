/* The Grimoire's online rooms (/api/play/*). See wrangler.toml for why this is
   a Worker of its own, and migration/grimoire-online-guide.md for the whole.

     GET  /api/play/status              is it on, who are you, is there voice
     GET  /api/play/rooms               the open rooms
     POST /api/play/rooms               open a room {title, open}
     GET  /api/play/room/{code}         what a room is called, before joining
     POST /api/play/room/{code}/close   its host, or an admin
     GET  /api/play/room/{code}/ws      the WebSocket everything else goes over

   A room is a Durable Object (room.js); the list of rooms is one more
   (lobby.js). Neither can be reached except through here. */
import { Room } from './room.js';
import { Lobby, CODE_RE } from './lobby.js';
import { voiceReady } from './sfu.js';
import { clean } from './text.js';
export { Room, Lobby };

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' };
const reply = (data, status = 200) => Response.json(data, { status, headers: HEADERS });

// Who is asking and whether online play is on. No answer means no.
async function access(request, env) {
  const url = new URL('/api/play-access', request.url);
  const cookie = request.headers.get('Cookie');
  const res = await env.WIKI.fetch(new Request(url, { headers: cookie ? { Cookie: cookie } : {} }));
  if (!res.ok) throw new Error('access ' + res.status);
  const a = await res.json();
  return { mode: ['test', 'on'].includes(a.mode) ? a.mode : 'off', user: a.user && a.user.id ? a.user : null, banned: !!a.banned };
}
const mayHost = a => !!a.user && !a.banned && (a.mode === 'on' || (a.mode === 'test' && !!a.user.admin));

async function handle(request, env) {
  const url = new URL(request.url), path = url.pathname.replace(/^\/api\/play\/?/, '');
  const socket = (request.headers.get('Upgrade') || '').toLowerCase() === 'websocket';
  // Another site may not open a room or a socket with a member's cookie.
  if (request.method !== 'GET' || socket) {
    const origin = request.headers.get('Origin');
    if (origin !== url.origin) return reply({ error: 'Not allowed.' }, 403);
  }
  const lobby = () => env.LOBBY.get(env.LOBBY.idFromName('lobby'));
  const inside = (stub, p, body) => stub.fetch('https://room' + p, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });

  let a;
  try { a = await access(request, env); }
  catch (e) { console.error('[rooms] access', e && e.message); return reply({ error: 'Online play cannot be reached. Try again in a minute.' }, 503); }

  if (path === 'status') {
    const out = { ready: true, mode: a.mode, voice: voiceReady(env), canHost: mayHost(a), user: a.user ? { name: a.user.name } : null };
    if (a.user && a.user.admin) out.usage = await (await inside(lobby(), '/usage')).json();
    if (out.canHost) out.mine = (await (await inside(lobby(), '/mine?uid=' + Number(a.user.id))).json()).room;
    return reply(out);
  }
  if (a.mode === 'off') return reply({ error: 'Online play is switched off.' }, 403);
  if (a.banned) return reply({ error: 'This account is suspended.' }, 403);

  if (path === 'rooms' && request.method === 'GET') return reply(await (await inside(lobby(), '/list')).json());
  if (path === 'rooms' && request.method === 'POST') {
    if (!a.user) return reply({ error: 'Log in to open a room.' }, 401);
    if (!mayHost(a)) return reply({ error: 'Online play is still being tested. Only admins can open rooms.' }, 403);
    const body = await request.json().catch(() => ({}));
    const title = clean(body.title, 60) || 'Untitled game', open = body.open === true;
    const res = await inside(lobby(), '/reserve', { uid: a.user.id, host: a.user.name, title, open });
    const got = await res.json();
    if (!res.ok) return reply(got, res.status);
    const made = await inside(env.ROOMS.get(env.ROOMS.idFromName(got.code)), '/create', { code: got.code, uid: a.user.id, name: a.user.name, title, open });
    return reply(await made.json(), made.status);
  }
  const m = /^room\/([A-Za-z]{6})(\/ws|\/close)?$/.exec(path);
  if (!m) return reply({ error: 'Not found' }, 404);
  const code = m[1].toUpperCase();
  if (!CODE_RE.test(code)) return reply({ error: 'There is no room with that code.' }, 404);
  if (env.JOINS) {
    const { success } = await env.JOINS.limit({ key: request.headers.get('CF-Connecting-IP') || 'x' }).catch(() => ({ success: true }));
    if (!success) return reply({ error: 'Too many tries. Wait a minute.' }, 429);
  }
  const room = env.ROOMS.get(env.ROOMS.idFromName(code));
  if (m[2] === '/close') {
    if (request.method !== 'POST') return reply({ error: 'Not found' }, 404);
    if (!a.user) return reply({ error: 'Log in first.' }, 401);
    const res = await inside(room, '/close', { uid: a.user.id, admin: !!a.user.admin });
    return reply(await res.json(), res.status);
  }
  if (request.method !== 'GET') return reply({ error: 'Not found' }, 404);
  if (m[2] === '/ws') {
    if (!socket) return reply({ error: 'Expected a WebSocket.' }, 426);
    // Built here from the wiki's own answer: nothing the browser sent says who it is.
    return room.fetch(new Request('https://room/ws', { headers: { Upgrade: 'websocket', 'X-Play-User': a.user ? encodeURIComponent(JSON.stringify({ id: a.user.id, name: a.user.name })) : '' } }));
  }
  const res = await inside(room, '/peek');
  return reply(await res.json(), res.status);
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (e) {
      console.error('[rooms] unhandled', request.method, new URL(request.url).pathname.replace(/room\/[A-Za-z]+/, 'room/*'), (e && e.stack) || e);
      return reply({ error: 'Something went wrong. Try again.' }, 500);
    }
  }
};
