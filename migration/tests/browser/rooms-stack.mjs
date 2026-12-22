/* What an online Grimoire room needs, on this machine: the rooms Worker under
   Cloudflare's own runtime (`wrangler dev`), a wiki that only says who is
   asking, the site's files, all behind one address, and a stand-in for
   Cloudflare's voice service: a browser page that really forwards audio and
   answers the same calls.

   The user is a cookie, play_u=ID:NAME (ID 1 is an admin); none is a guest. */
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const listen = (server, port = 0) => new Promise(ok => server.listen(port, '127.0.0.1', () => ok(server.address().port)));
const body = req => new Promise(ok => { const b = []; req.on('data', c => b.push(c)); req.on('end', () => ok(Buffer.concat(b))); });

export function wranglerPath() {
  try { return join(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js'); } catch { return ''; }
}

/* The voice service: sessions are RTCPeerConnections in a page. */
async function standInSfu(browser) {
  const page = await (await browser.newContext()).newPage();
  await page.goto('about:blank');
  await page.evaluate(() => {
    const all = window.sessions = {};
    const gathered = pc => new Promise(ok => { if (pc.iceGatheringState === 'complete') ok(); pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && ok()); setTimeout(ok, 1500); });
    window.sfu = async (method, path, data) => {
      const [, id, what, verb] = path.split('/').slice(1).concat('', '', '');
      if (id === 'new') { const k = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''); all[k] = { pc: new RTCPeerConnection({ bundlePolicy: 'max-bundle' }), tracks: {}, closed: 0 }; return { sessionId: k }; }
      const s = all[id];
      if (!s) return { errorCode: 'session_error', status: 410 };
      if (what === 'tracks' && verb === 'new') {
        if (data.sessionDescription) {
          await s.pc.setRemoteDescription(data.sessionDescription);
          for (const t of data.tracks) {
            const track = s.tracks[t.trackName] = s.pc.getTransceivers().find(x => x.mid === t.mid).receiver.track;
            // Chromium only passes a received voice on while something plays it.
            const a = new Audio(); a.muted = true; a.srcObject = new MediaStream([track]); a.play(); (window.kept = window.kept || []).push(a);
          }
          await s.pc.setLocalDescription(await s.pc.createAnswer()); await gathered(s.pc);
          return { sessionDescription: { type: 'answer', sdp: s.pc.localDescription.sdp }, tracks: data.tracks, requiresImmediateRenegotiation: false };
        }
        const made = data.tracks.map(t => {
          const src = all[t.sessionId] && all[t.sessionId].tracks[t.trackName];
          return { t, tr: src ? s.pc.addTransceiver(src, { direction: 'sendonly' }) : null };
        });
        if (!made.some(m => m.tr)) return { requiresImmediateRenegotiation: false, tracks: data.tracks.map(t => ({ ...t, errorCode: 'empty_track_error' })) };
        await s.pc.setLocalDescription(await s.pc.createOffer()); await gathered(s.pc);
        return { requiresImmediateRenegotiation: true, sessionDescription: { type: 'offer', sdp: s.pc.localDescription.sdp }, tracks: made.map(m => m.tr ? { ...m.t, mid: m.tr.mid } : { ...m.t, errorCode: 'empty_track_error' }) };
      }
      if (what === 'renegotiate') { await s.pc.setRemoteDescription(data.sessionDescription); return {}; }
      if (what === 'tracks' && verb === 'close') {
        for (const t of data.tracks) { const tr = s.pc.getTransceivers().find(x => x.mid === t.mid); if (tr) { await tr.sender.replaceTrack(null); s.closed++; } }
        return { tracks: data.tracks };
      }
      return { errorCode: 'unknown', status: 404 };
    };
  });
  const calls = [];
  const server = createServer(async (req, res) => {
    const raw = await body(req), path = req.url.replace(/^\/v1\/apps\/app1/, '');
    calls.push([req.method, path.replace(/[0-9a-f]{32}/g, '*')]);
    let out;
    if (req.headers.authorization !== 'Bearer s3cret') out = { errorCode: 'auth', status: 401 };
    else out = await page.evaluate(([m, p, d]) => window.sfu(m, p, d), [req.method, path, raw.length ? JSON.parse(raw) : null]).catch(e => ({ errorCode: 'crash', status: 500, errorDescription: String(e) }));
    res.writeHead(out.status || 200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out));
  });
  return { port: await listen(server), calls, page, close: () => server.close() };
}

export async function rooms(browser, { mode = 'on', voice = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rooms-')), sfu = voice ? await standInSfu(browser) : null;
  mkdirSync(join(dir, 'wiki'));
  writeFileSync(join(dir, 'wiki/index.js'), `export default { fetch(r) { const m = /play_u=(\\d+):(\\w+)/.exec(r.headers.get('Cookie') || '');
    return Response.json({ mode: ${JSON.stringify(mode)}, user: m ? { id: +m[1], name: m[2], admin: m[1] === '1' } : null }); } }`);
  writeFileSync(join(dir, 'wiki/wrangler.toml'), 'name = "botc-homebrew-wiki"\nmain = "index.js"\ncompatibility_date = "2026-06-15"\n');
  const free = createServer(), inner = await listen(free);
  await new Promise(ok => free.close(ok));
  const args = ['dev', '-c', join(ROOT, 'rooms/wrangler.toml'), '-c', join(dir, 'wiki/wrangler.toml'), '--port', String(inner), '--ip', '127.0.0.1', '--persist-to', join(dir, 'state')];
  if (sfu) args.push('--var', 'REALTIME_APP_ID:app1', '--var', 'REALTIME_APP_SECRET:s3cret', '--var', `REALTIME_BASE:http://127.0.0.1:${sfu.port}/v1`);
  const log = [], child = spawn(process.execPath, [wranglerPath(), ...args], { cwd: dir, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, detached: true });
  for (const s of [child.stdout, child.stderr]) s.on('data', d => log.push(String(d)));

  // The site and the rooms at one address, as the route makes them on the wiki.
  let base = '';
  const inward = req => ({ ...req.headers, host: '127.0.0.1:' + inner, ...(req.headers.origin ? { origin: req.headers.origin === base ? 'http://botchomebrew.wiki' : req.headers.origin } : {}) });
  const site = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/play/')) {
      const up = request({ host: '127.0.0.1', port: inner, method: req.method, path: req.url, headers: inward(req) }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      up.on('error', () => { res.writeHead(502); res.end(); });
      return req.pipe(up);
    }
    if (url.pathname.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    const file = normalize(decodeURIComponent(url.pathname)).replace(/^\/+/, '') || 'index.html';
    try {
      const name = extname(file) ? file : file + '.html', data = await readFile(join(ROOT, name));
      res.writeHead(200, { 'Content-Type': TYPES[extname(name)] || 'application/octet-stream' }); res.end(data);
    } catch { res.writeHead(404); res.end(); }
  });
  const lines = new Set();
  site.on('upgrade', (req, sock, head) => {
    const up = connect(inner, '127.0.0.1', () => {
      up.write(`GET ${req.url} HTTP/1.1\r\n` + Object.entries(inward(req)).map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n'); up.write(head);
      up.pipe(sock); sock.pipe(up);
    });
    lines.add(sock);
    for (const s of [up, sock]) s.on('error', () => { up.destroy(); sock.destroy(); }), s.on('close', () => { lines.delete(sock); up.destroy(); sock.destroy(); });
  });
  base = 'http://localhost:' + await listen(site);
  for (let i = 0; ; i++) {
    const ok = await fetch(base + '/api/play/status').then(r => r.ok, () => false);
    if (ok) break;
    if (i > 80) throw new Error('the rooms Worker did not start:\n' + log.join(''));
    await new Promise(r => setTimeout(r, 400));
  }
  return {
    base, sfu, log,
    // Every open line drops, as when a phone loses its signal.
    drop() { for (const s of lines) s.destroy(); },
    close() { try { process.kill(-child.pid); } catch { /* gone */ } site.close(); site.closeAllConnections(); if (sfu) sfu.close(); setTimeout(() => rmSync(dir, { recursive: true, force: true }), 300); }
  };
}
