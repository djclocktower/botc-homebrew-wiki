/* Voice in an online Grimoire room. Loaded by grimoire-live.js on the first
   press of "Join voice".

   Two connections, both to Cloudflare and never to another player: one sends
   this microphone, one receives everybody this browser may hear. WHO that is
   is not decided here: the room sends a list (`ears`), this asks for the
   voices on it, and the room refuses or cuts any other.

   Every change to the receiving connection waits for the one before it, since
   WebRTC settles one at a time. */
(function () {
  'use strict';
  window.GrimoireVoice = function (o) {
    var tx = null, rx = null, mic = null, ice = null, gone = false, busy = true, listenOnly = false;
    var asks = {}, askNo = 0;
    var want = [], have = {};      // have: {person: {no, mid, audio, track}}
    var line = Promise.resolve(), syncing = false, tries = 0, lost = 0, lock = null;

    function call(op, data) {
      return new Promise(function (ok, no) {
        var q = ++askNo, t = setTimeout(function () { delete asks[q]; no(new Error('late')); }, 20000);
        asks[q] = function (m) { clearTimeout(t); delete asks[q]; if (m.bad) { var e = new Error(m.bad); e.say = m.bad; no(e); } else ok(m); };
        if (!o.send(Object.assign({ op: op, q: q }, data || {}))) asks[q]({ bad: 'Not connected.' });
      });
    }
    // The SFU takes a whole offer or answer, so the ways in are gathered first.
    function gathered(pc) {
      return new Promise(function (ok) {
        if (pc.iceGatheringState === 'complete') return ok();
        var t = setTimeout(ok, 2500);
        pc.addEventListener('icegatheringstatechange', function () { if (pc.iceGatheringState === 'complete') { clearTimeout(t); ok(); } });
      });
    }
    function connected(pc) {
      return new Promise(function (ok, no) {
        var t = setTimeout(function () { no(new Error('blocked')); }, 15000);
        function look() {
          if (pc.connectionState === 'connected') { clearTimeout(t); ok(); }
          if (pc.connectionState === 'failed' || pc.connectionState === 'closed') { clearTimeout(t); no(new Error('blocked')); }
        }
        pc.addEventListener('connectionstatechange', look); look();
      });
    }
    function make() { return new RTCPeerConnection({ iceServers: ice, bundlePolicy: 'max-bundle' }); }

    function openMic() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.reject(new Error('none'));
      return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    }
    function start() {
      busy = true;
      (mic || listenOnly ? Promise.resolve(mic) : openMic().then(function (s) {
        mic = s;
        // Unplugged, or taken by a phone call: say so rather than go silent.
        s.getAudioTracks()[0].addEventListener('ended', function () { if (!gone) o.failed('The microphone stopped. Join voice again.'); });
      }, function (e) {
        listenOnly = true;
        o.say(e && e.name === 'NotAllowedError' ? 'No microphone: it is blocked for this site. You can still listen.' : 'No microphone found. You can still listen.');
      })).then(function () { return call('ice'); }).then(function (d) {
        ice = d.ice;
        if (gone) return;
        return listenOnly ? call('listen') : publish();
      }).then(function () {
        if (gone) return release();
        busy = false; tries = 0; awake(); o.changed(); pump();
      }).catch(function (e) {
        if (gone) return release();
        shutTx();
        if (!e.say && tries++ < 2) return setTimeout(function () { if (!gone) start(); }, 1000 * tries);
        end(); o.failed(e.say || 'Voice could not connect. This network may block calls.');
      });
    }
    function publish() {
      var track = mic.getAudioTracks()[0], pc = tx = make();
      // 32 kbps is clear for speech and keeps a full table within a phone's reach.
      var tr = pc.addTransceiver(track, { direction: 'sendonly', sendEncodings: [{ maxBitrate: 32000 }] });
      return pc.createOffer().then(function (d) { return pc.setLocalDescription(d); }).then(function () { return gathered(pc); }).then(function () {
        return call('join', { sdp: pc.localDescription.sdp, mid: tr.mid });
      }).then(function (d) { return pc.setRemoteDescription({ type: 'answer', sdp: d.sdp }); }).then(function () { return connected(pc); }).then(function () {
        pc.addEventListener('connectionstatechange', function () { if (pc === tx && pc.connectionState === 'failed') restart(); });
        return call('ready');
      });
    }
    function restart() { if (gone || busy) return; shutTx(); shutRx(); start(); }

    /* ── listening ── */
    function sync(ears, me) {
      want = ears || [];
      Object.keys(have).forEach(function (id) { if (!want.some(function (w) { return w[0] === id && w[1] === have[id].no; })) drop(id); });
      // The room let this browser's voice go while it was away: join again.
      if (!busy && me && !me.mic && ears) { if (++lost > 1) { lost = 0; restart(); } } else lost = 0;
      pump();
    }
    function drop(id) {
      var h = have[id]; delete have[id];
      if (h && h.audio) { h.audio.srcObject = null; h.audio.remove(); }
    }
    function pump() {
      if (syncing || busy || gone) return;
      var need = want.filter(function (w) { return !have[w[0]]; }).map(function (w) { return w[0]; });
      if (!need.length) return;
      syncing = true;
      line = line.then(function () { return pull(need); }).then(function (n) {
        syncing = false;
        // Nobody new came: whoever is missing is not sending yet. Ask again shortly.
        setTimeout(pump, n ? 0 : 1500);
      }, function () {
        syncing = false;
        if (gone) return;
        fresh();
      });
    }
    function pull(ids) {
      if (!rx) {
        var pc = rx = make();
        pc.addEventListener('connectionstatechange', function () { if (pc === rx && pc.connectionState === 'failed') fresh(); });
      }
      var pc2 = rx, got;
      return call('pull', { of: ids }).then(function (d) {
        got = d.got || [];
        if (!d.sdp || pc2 !== rx) return 0;
        return pc2.setRemoteDescription({ type: 'offer', sdp: d.sdp }).then(function () { return pc2.createAnswer(); }).then(function (a) { return pc2.setLocalDescription(a); })
          .then(function () { return gathered(pc2); }).then(function () { return call('answer', { sdp: pc2.localDescription.sdp }); }).then(function () {
            got.forEach(function (g) {
              var tr = pc2.getTransceivers().filter(function (t) { return t.mid === String(g[0]); })[0];
              if (!tr || !want.some(function (w) { return w[0] === g[1] && w[1] === g[2]; })) return;
              drop(g[1]);
              var a = document.createElement('audio');
              a.autoplay = true; a.setAttribute('playsinline', ''); a.hidden = true;
              a.srcObject = new MediaStream([tr.receiver.track]);
              document.body.appendChild(a);
              var p = a.play(); if (p) p.catch(function () {});
              have[g[1]] = { no: g[2], mid: g[0], audio: a, recv: tr.receiver };
            });
            return got.length;
          });
      });
    }
    // Start the receiving side over; the room forgets what it had.
    var freshAt = 0;
    function fresh() {
      if (gone || busy) return;
      shutRx();
      var wait = Date.now() - freshAt < 10000 ? 3000 : 0; freshAt = Date.now();
      syncing = true;
      setTimeout(function () { line = line.catch(function () {}).then(function () { return call('fresh'); }).catch(function () {}).then(function () { syncing = false; pump(); }); }, wait);
    }
    function shutTx() { var p = tx; tx = null; if (p) p.close(); }
    function shutRx() { Object.keys(have).forEach(drop); var p = rx; rx = null; if (p) p.close(); }

    /* ── who is speaking ── */
    var before = '', quietFor = {};
    var meter = setInterval(function () {
      if (busy || gone) return;
      var now = {};
      Object.keys(have).forEach(function (id) {
        var s = have[id].recv.getSynchronizationSources ? have[id].recv.getSynchronizationSources()[0] : null;
        if (s && s.audioLevel > 0.015) now[id] = 1;
      });
      var own = tx && mic && mic.getAudioTracks()[0].enabled ? tx.getStats().then(function (r) {
        r.forEach(function (x) { if (x.type === 'media-source' && x.audioLevel > 0.015) now[''] = 1; });
      }, function () {}) : Promise.resolve();
      own.then(function () {
        // Held a moment, so the ring does not flicker between words.
        Object.keys(now).forEach(function (id) { quietFor[id] = 3; });
        var ids = Object.keys(quietFor).filter(function (id) { return quietFor[id]-- > 0 ? true : (delete quietFor[id], false); }).sort(), t = ids.join();
        if (t !== before && !gone) { before = t; o.loud(ids); }
      });
    }, 250);

    // A phone that goes to sleep drops the call.
    function awake() {
      if (!navigator.wakeLock || document.hidden || lock) return;
      navigator.wakeLock.request('screen').then(function (l) { lock = l; l.addEventListener('release', function () { lock = null; }); if (gone) l.release(); }, function () {});
    }
    function shown() { if (!document.hidden && !gone) awake(); }
    document.addEventListener('visibilitychange', shown);

    function release() { if (mic) mic.getTracks().forEach(function (t) { t.stop(); }); mic = null; shutTx(); shutRx(); }
    function end() {
      gone = true; clearInterval(meter); document.removeEventListener('visibilitychange', shown);
      if (lock) { lock.release().catch(function () {}); lock = null; }
      release();
    }
    return {
      start: start, stop: end, sync: sync, fresh: fresh,
      got: function (m) { if (asks[m.q]) asks[m.q](m); },
      busy: function () { return busy; },
      muted: function () { return !mic || !mic.getAudioTracks()[0].enabled; },
      mute: function (on) { if (mic) mic.getAudioTracks()[0].enabled = !on; return !!on; },
      hearing: function () { return Object.keys(have); }
    };
  };
})();
