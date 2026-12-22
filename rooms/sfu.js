/* Cloudflare Realtime's SFU, the few calls voice needs. Audio goes from each
   browser to Cloudflare and back out to the listeners this Worker allows, so
   players never see each other's addresses. The app secret stays here.
   https://developers.cloudflare.com/realtime/sfu/api/ */
const BASE = 'https://rtc.live.cloudflare.com/v1';

export function voiceReady(env) { return !!(env.REALTIME_APP_ID && env.REALTIME_APP_SECRET); }

export function sfu(env) {
  const base = (env.REALTIME_BASE || BASE) + '/apps/' + encodeURIComponent(env.REALTIME_APP_ID || '');
  async function call(method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: 'Bearer ' + env.REALTIME_APP_SECRET, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.errorCode) throw new Error('sfu ' + path.replace(/[0-9a-f]{12,}/gi, '*') + ' ' + res.status + ' ' + (data.errorCode || ''));
    return data;
  }
  const at = id => '/sessions/' + encodeURIComponent(id);
  return {
    async session() { return (await call('POST', '/sessions/new')).sessionId; },
    // Publish one microphone. The browser's offer in, the SFU's answer out.
    async publish(session, sdp, mid, track) {
      const got = await call('POST', at(session) + '/tracks/new', {
        sessionDescription: { type: 'offer', sdp }, tracks: [{ location: 'local', mid, trackName: track }]
      });
      const bad = (got.tracks || []).find(t => t.errorCode);
      if (bad || !got.sessionDescription) throw new Error('sfu publish ' + (bad ? bad.errorCode : 'no answer'));
      return got.sessionDescription.sdp;
    },
    // Ask for other people's microphones. The SFU's offer comes back.
    async pull(session, list) {
      const got = await call('POST', at(session) + '/tracks/new', {
        tracks: list.map(t => ({ location: 'remote', sessionId: t.session, trackName: t.track }))
      });
      return {
        sdp: got.requiresImmediateRenegotiation && got.sessionDescription ? got.sessionDescription.sdp : '',
        tracks: (got.tracks || []).map(t => ({ mid: t.mid, session: t.sessionId, track: t.trackName, bad: !!t.errorCode || t.mid == null }))
      };
    },
    async answer(session, sdp) { await call('PUT', at(session) + '/renegotiate', { sessionDescription: { type: 'answer', sdp } }); },
    // Stop the sound at Cloudflare's end, whatever the browser does.
    async close(session, mids) {
      for (let i = 0; i < mids.length; i += 64) {
        await call('PUT', at(session) + '/tracks/close', { tracks: mids.slice(i, i + 64).map(mid => ({ mid })), force: true });
      }
    }
  };
}

/* How a browser finds its way to Cloudflare. TURN (for networks that block
   ordinary calls) is optional and free beside the SFU. */
export async function iceServers(env) {
  const plain = [{ urls: ['stun:stun.cloudflare.com:3478'] }];
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return plain;
  try {
    const res = await fetch((env.REALTIME_BASE || BASE) + '/turn/keys/' + encodeURIComponent(env.TURN_KEY_ID) + '/credentials/generate-ice-servers', {
      method: 'POST', headers: { Authorization: 'Bearer ' + env.TURN_KEY_API_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 43200 }), signal: AbortSignal.timeout(6000)
    });
    const got = await res.json();
    return res.ok && Array.isArray(got.iceServers) ? got.iceServers : plain;
  } catch { return plain; }
}
