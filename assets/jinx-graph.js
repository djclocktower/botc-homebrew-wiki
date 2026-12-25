/* The jinx relationship map (/jinxes).

   Every character on the wiki that takes part in a jinx, drawn as a node,
   with a line to each character it is jinxed with. Official characters are
   here too as anchor nodes: most jinxes point at one, so without them the
   map would be a handful of disconnected pairs. Jinxes between two OFFICIAL
   characters are an opt-in layer (setBaseLayer), off by default: this is a
   map of the homebrew wiki, and the base game's own rules would drown it.

   Hand-rolled SVG on purpose. The repo vendors everything and has no
   bundler, and a graph library would be the first CDN dependency on the
   site; a small spring layout is a few hundred lines and stays inside the
   house style.

   Four things worth knowing before changing the layout:

   1. Positions are seeded from a hash of the node id, not from Math.random,
      so the map has the same shape every visit. People navigate it by
      remembering where things are; a layout that reshuffles on reload is
      much harder to use than a slightly worse layout that holds still.
   2. The simulation runs a fixed number of ticks and then STOPS. It is not
      a live animation. A permanently running rAF loop on a page people
      leave open is a battery cost for no benefit, and dragging re-heats
      only the neighbourhood being dragged.
   3. The simulation never runs in one go on the page. At 1,000 nodes it is
      over a second of solid work on a desktop and several on a phone, and it
      used to freeze the page for all of it. It runs in a worker (or, where
      there is none, on the page a few milliseconds at a time), and the
      finished positions are kept in localStorage until a node, a line or the
      code changes. The api works from the start: what is asked for before the
      map is drawn (a character, a filter, link mode) is there when it is.
   4. An icon is fetched when its node comes near the visible part, not all
      thousand at once.

   mountJinxGraph({mount, data, onSelect, onPair, onLinkStep}) -> api:
     focus(id), filter(fn), fit(), fitAll(), resetLayout(), hasMoved(),
     setBaseLayer(on), setLinkMode(on), select(id), destroy(). */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';

  var TEAM_COLORS = {
    townsfolk: '#2c5b9a', outsider: '#2c8a8a', minion: '#b8852a',
    demon: '#9a2c2c', traveller: '#6a4a8a', traveler: '#6a4a8a',
    fabled: '#b89a2a', loric: '#3a7a4a', other: '#4a2548'
  };
  var OFFICIAL_COLOR = '#8a7a5c';
  var EDGE_GOOD = '#2f6fb8';
  var EDGE_EVIL = '#9a0d12';
  var BASE_COLOR = '#8a7a5c';   // base-game jinxes, the same grey as official rings

  function el(name, attrs) {
    var n = document.createElementNS(SVG_NS, name);
    for (var k in attrs) if (attrs.hasOwnProperty(k)) n.setAttribute(k, attrs[k]);
    return n;
  }

  /* Deterministic per-id seed: same map every visit. */
  function hash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h * 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /* The spring layout. in: {seeds: [hash], r: [radius], links: [a, b, a, b…]}
     by node index. Returns run(until), which works until performance.now()
     passes `until` and answers null, or the positions [x, y, x, y…] once done.

     SELF-CONTAINED: a worker runs this function's own source text, so the page
     and the worker are always the same version and it is no extra request. It
     may use nothing from outside itself.

     The answer is the map people remember, to the last bit: the order of every
     addition matters, and migration/tests/jinx-graph.test.mjs compares it with
     the plain two-loops-over-every-pair version. */
  function layoutEngine(input) {
    /* Repulsion is an inverse-square term, so two nodes that happen to seed
       almost on top of each other produce an enormous first-tick force and
       fling the whole map apart, and gravity never gets it back.
       REPEL_CAP is what keeps the opening tick sane; do not remove it. */
    var REPEL = 26000;
    var REPEL_CAP = 58;
    var REPEL_RANGE2 = 1440000;  // beyond 1200px apart, ignore each other
    var LINK_REST = 175;         // slack in a jinx line, on top of both radii
    var NODE_GAP = 52;           // clear parchment between two icons

    var N = input.seeds.length, L = input.links.length;
    /* Every pair, every tick, is the whole cost of this, and the map grows
       with the wiki. Trade ticks for size past 150 nodes: a bigger map needs
       fewer of them anyway, because there is more room to spread into. */
    var ticks = N > 150
      ? Math.max(180, Math.round(560 * Math.pow(150 / N, 1.5)))
      : 560;
    var X = new Float64Array(N), Y = new Float64Array(N);
    var VX = new Float64Array(N), VY = new Float64Array(N);
    var R = Float64Array.from(input.r), LINKS = Int32Array.from(input.links);
    var maxR = 0;
    for (var s = 0; s < N; s++) {
      // Spread the seed over a disc rather than a square: a square start
      // leaves visible corners in the finished layout.
      var h = input.seeds[s];
      var ang = (h % 3600) / 3600 * Math.PI * 2;
      var rad = 60 + ((h >> 12) % 1000) / 1000 * 340;
      X[s] = Math.cos(ang) * rad;
      Y[s] = Math.sin(ang) * rad;
      if (R[s] > maxR) maxR = R[s];
    }

    // Repulsion between node i and every later one.
    function repel(i) {
      var px = X, py = Y, wx = VX, wy = VY, n = N;
      var x = px[i], y = py[i], vx = wx[i], vy = wy[i];
      for (var j = i + 1; j < n; j++) {
        var dx = px[j] - x, dy = py[j] - y;
        var d2 = dx * dx + dy * dy;
        if (d2 > REPEL_RANGE2) continue;
        if (d2 < 1) {
          // Exactly coincident: push apart along a fixed axis so the
          // pair separates instead of dividing by zero.
          dx = ((i * 7 + j) % 13) - 6; dy = ((i * 5 + j) % 11) - 5;
          d2 = dx * dx + dy * dy || 1;
        }
        var len = Math.sqrt(d2);
        var force = REPEL / d2;
        if (force > REPEL_CAP) force = REPEL_CAP;
        var fx = dx / len * force, fy = dy / len * force;
        vx -= fx; vy -= fy;
        wx[j] += fx; wy[j] += fy;
      }
      wx[i] = vx; wy[i] = vy;
    }

    // Springs along the jinx lines, then gravity towards the middle.
    function move(cool) {
      var i;
      for (i = 0; i < L; i += 2) {
        var a = LINKS[i], b = LINKS[i + 1];
        var dx = X[b] - X[a], dy = Y[b] - Y[a];
        var len = Math.sqrt(dx * dx + dy * dy) || 0.01;
        var rest = LINK_REST + R[a] + R[b];
        var force = (len - rest) * 0.09;
        if (force > 12) force = 12;
        var sx = (dx / len) * force, sy = (dy / len) * force;
        VX[a] += sx; VY[a] += sy;
        VX[b] -= sx; VY[b] -= sy;
      }
      for (i = 0; i < N; i++) {
        VX[i] -= X[i] * 0.022;
        VY[i] -= Y[i] * 0.022;
        X[i] += VX[i] * cool;
        Y[i] += VY[i] * cool;
        VX[i] *= 0.72;
        VY[i] *= 0.72;
      }
    }

    /* Hard separation, so icons do not sit on top of one another. The
       spring/repulsion balance alone leaves the densest clusters overlapping,
       and an unreadable pile is worse than a wider map. */
    function separate(i) {
      var px = X, py = Y, pr = R, n = N, reach = R[i] + NODE_GAP;
      var x = px[i], y = py[i];
      var far = (reach + maxR) * (reach + maxR) + 1;   // too far for any pair: the quick way out
      for (var j = i + 1; j < n; j++) {
        var dx = px[j] - x, dy = py[j] - y;
        var d2 = dx * dx + dy * dy;
        if (d2 >= far) continue;
        var want = pr[i] + pr[j] + NODE_GAP;
        if (d2 >= want * want || d2 === 0) continue;
        var len = Math.sqrt(d2) || 0.01;
        var push = (want - len) / 2;
        var ux = dx / len, uy = dy / len;
        x -= ux * push; y -= uy * push;
        px[j] += ux * push; py[j] += uy * push;
      }
      px[i] = x; py[i] = y;
    }

    var tick = 0, apart = false, row = 0;
    return function run(until) {
      while (tick < ticks) {
        for (; row < N; row++) {
          if (performance.now() > until) return null;
          if (apart) separate(row); else repel(row);
        }
        row = 0;
        if (apart) tick++;
        // Cooling: big moves early, fine adjustment late.
        else move(Math.max(1 - tick / ticks, 0.03));
        apart = !apart;
      }
      var out = new Float64Array(N * 2);
      for (var i = 0; i < N; i++) { out[i * 2] = X[i]; out[i * 2 + 1] = Y[i]; }
      return out;
    };
  }

  /* The last finished layout, kept in this browser against a hash of what it
     was worked out from (and of the code). One entry, replaced each time. */
  var KEPT = 'botc_jinx_layout', KEPT_MAX = 4000;
  function keptLayout(sig, count) {
    try {
      var kept = JSON.parse(localStorage.getItem(KEPT));
      if (kept && kept.sig === sig && kept.pos.length === count * 2 && kept.pos.every(Number.isFinite)) return kept.pos;
    } catch (e) { /* nothing kept, or storage is off */ }
    return null;
  }

  /* Hands `done` the positions for `input`, never in this same task. Returns
     a function that calls it off. */
  function findLayout(input, done) {
    var count = input.seeds.length, worker = null, timer = 0, over = false, onPage = false;
    var text = JSON.stringify(input) + layoutEngine;
    var sig = hash(text) + '.' + hash('jinx' + text);

    function stop() {
      over = true;
      clearTimeout(timer);
      if (worker) worker.terminate();
    }
    function finish(pos, isNew) {
      if (over) return;
      stop();
      done(pos);
      if (!isNew || count > KEPT_MAX) return;
      try { localStorage.setItem(KEPT, JSON.stringify({ sig: sig, pos: Array.from(pos) })); }
      catch (e) { /* full, or storage is off: worked out again next time */ }
    }
    // No worker: the same work on the page, 8ms at a time.
    function here() {
      if (over || onPage) return;
      onPage = true;
      if (worker) worker.terminate();
      clearTimeout(timer);
      var run = layoutEngine(input);
      timer = setTimeout(function slice() {
        var pos = run(performance.now() + 8);
        if (pos) finish(pos, true);
        else timer = setTimeout(slice, 0);
      }, 0);
    }

    var kept = keptLayout(sig, count);
    if (kept) {
      // After the next paint, so the rest of the page is not held up.
      requestAnimationFrame(function () { timer = setTimeout(function () { finish(kept); }, 0); });
      return stop;
    }
    try {
      var url = URL.createObjectURL(new Blob([
        'onmessage=function(e){postMessage(0);var p=(' + layoutEngine + ')(e.data)(Infinity);postMessage(p,[p.buffer])}'
      ], { type: 'text/javascript' }));
      worker = new Worker(url);
      worker.onmessage = function (e) {
        clearTimeout(timer);
        // It has started. A minute is for one the phone has quietly ended.
        if (!e.data) { timer = setTimeout(here, 60000); return; }
        if (e.data.length === count * 2) finish(e.data, true); else here();
      };
      worker.onerror = function (e) { e.preventDefault(); here(); };
      worker.postMessage(input);
      setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
      timer = setTimeout(here, 5000);   // blocked without saying so
    } catch (e) { here(); }
    return stop;
  }

  function mountJinxGraph(opts) {
    opts = opts || {};
    var mount = typeof opts.mount === 'string' ? document.getElementById(opts.mount) : opts.mount;
    if (!mount) return null;
    var data = opts.data || { nodes: [], edges: [] };
    if (!data.nodes.length) return null;

    // ---- model -------------------------------------------------------
    var nodes = data.nodes.map(function (n) {
      // x, y: where it is; homeX, homeY: where the simulation left it.
      return { d: n, id: n.id, x: 0, y: 0, homeX: 0, homeY: 0, deg: 0, on: true, links: [] };
    });
    var byId = {};
    nodes.forEach(function (n) { byId[n.id] = n; });

    var links = [];
    (data.edges || []).forEach(function (e) {
      var a = byId[e.a], b = byId[e.b];
      if (!a || !b || a === b) return;
      a.deg++; b.deg++;
      var l = { a: a, b: b, e: e, on: true };
      a.links.push(l); b.links.push(l);
      links.push(l);
    });
    /* Official-to-official jinxes. They are laid out with everything else so
       the shape does not jump when they are switched on, but they start
       hidden: they are base-game rules, not what this wiki made. */
    var baseLinks = [];
    (data.baseEdges || []).forEach(function (e) {
      var a = byId[e.a], b = byId[e.b];
      if (!a || !b || a === b) return;
      var l = { a: a, b: b, e: e, on: true, base: true };
      a.links.push(l); b.links.push(l);
      baseLinks.push(l);
    });

    // A node's pull grows with how connected it is, but slowly: the busiest
    // character has an order of magnitude more jinxes than the median and
    // would otherwise sit in a hole with everything else on the rim.
    nodes.forEach(function (n) { n.r = 11 + Math.sqrt(n.deg) * 3.4; });

    // ---- layout ------------------------------------------------------
    nodes.forEach(function (n, i) { n.i = i; });
    var stopLayout = findLayout({
      seeds: nodes.map(function (n) { return hash(n.id); }),
      r: nodes.map(function (n) { return n.r; }),
      links: links.reduce(function (out, l) { out.push(l.a.i, l.b.i); return out; }, [])
    }, draw);

    // ---- svg ---------------------------------------------------------
    /* The map is made while its positions are being worked out, a few
       milliseconds at a time, in an <svg> nobody can see yet: a thousand
       characters and three thousand lines in one go is a freeze of its own. */
    var svg = el('svg', { class: 'jg-svg', xmlns: SVG_NS });
    svg.style.opacity = 0;
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label',
      'Relationship map of ' + nodes.length + ' characters connected by ' + links.length + ' jinxes');
    var root = el('g', {});
    var gEdges = el('g', { class: 'jg-edges' });
    var gNodes = el('g', { class: 'jg-nodes' });
    root.appendChild(gEdges);
    root.appendChild(gNodes);
    svg.appendChild(root);

    // Clips every icon to the circle inside its box: one clip for them all.
    var defs = el('defs', {});
    var clip = el('clipPath', { id: 'jgclip', clipPathUnits: 'objectBoundingBox' });
    clip.appendChild(el('circle', { cx: 0.5, cy: 0.5, r: 0.5 }));
    defs.appendChild(clip);
    svg.insertBefore(defs, root);
    mount.appendChild(svg);

    // Shown until the positions are in.
    var wait = document.createElement('p');
    wait.className = 'jg-wait';
    wait.textContent = 'Loading the map…';
    mount.appendChild(wait);

    function makeLine(l) {
      l.el = el('line', {
        class: 'jg-edge' + (l.base ? ' jg-base' : ''),
        stroke: l.base ? BASE_COLOR : (l.e.align === 'evil' ? EDGE_EVIL : EDGE_GOOD)
      });
      if (l.base) l.el.setAttribute('hidden', 'hidden');
      gEdges.appendChild(l.el);
    }

    function makeNode(n) {
      var g = el('g', { class: 'jg-node' + (n.d.official ? ' jg-official' : '') });
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', n.d.name + (n.d.official ? ' (official)' : '') +
        ', ' + n.deg + ' jinx' + (n.deg === 1 ? '' : 'es'));

      var ring = el('circle', {
        class: 'jg-ring', r: n.r,
        fill: '#f7f0e0',
        stroke: n.d.official ? OFFICIAL_COLOR : (TEAM_COLORS[n.d.team] || OFFICIAL_COLOR)
      });
      g.appendChild(ring);
      if (n.d.icon) {
        var img = el('image', {
          x: -n.r, y: -n.r, width: n.r * 2, height: n.r * 2,
          'clip-path': 'url(#jgclip)',
          preserveAspectRatio: 'xMidYMid slice'
        });
        // No address yet: loadIcons() gives it one.
        // A missing icon leaves the coloured ring, which still reads as a node.
        img.addEventListener('error', function () { img.remove(); });
        g.appendChild(img);
        n.img = img;
      }
      g.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); select(n); }
      });
      g.addEventListener('focus', function () {
        if (!pointerFocus) showTipFor(n);
      });
      g.addEventListener('blur', hideTip);
      n.el = g;
      n.ring = ring;
      gNodes.appendChild(g);
    }

    // each(item) over a list, a few milliseconds a turn, then done().
    var turn = 0;
    function inTurns(list, each, done) {
      var i = 0;
      (function go() {
        var until = performance.now() + 20;
        while (i < list.length && performance.now() < until) each(list[i++]);
        if (i < list.length) turn = setTimeout(go, 0); else done();
      })();
    }

    var positions = null, made = false, drawn = false;
    turn = setTimeout(function () {
      inTurns(links.concat(baseLinks), makeLine, function () {
        inTurns(nodes, makeNode, function () { made = true; draw(); });
      });
    }, 0);

    // Once with the elements made, once with the positions found.
    function draw(pos) {
      if (pos) positions = pos;
      if (!made || !positions) return;
      nodes.forEach(function (n) {
        n.x = positions[n.i * 2]; n.y = positions[n.i * 2 + 1];
        // Where the simulation left it. Dragging is meant to be a way to
        // untangle a corner and then put it back, so the computed layout is
        // kept and "Reset layout" restores it.
        n.homeX = n.x; n.homeY = n.y;
      });
      inTurns(nodes, placeNode, function () {
        drawn = true;
        wait.remove();
        svg.style.opacity = '';
        fit(fitOpts);
        if (centred) centreOn(centred);
        setBaseLayer(showBase);
      });
    }

    // Put a node, and its end of each line, where it is.
    function placeNode(n) {
      n.links.forEach(function (l) {
        var end = l.a === n ? 1 : 2;
        l.el.setAttribute('x' + end, n.x); l.el.setAttribute('y' + end, n.y);
      });
      n.el.setAttribute('transform', 'translate(' + n.x + ',' + n.y + ')');
    }
    function place(list) {
      if (!drawn) return;
      list.forEach(placeNode);
      queueIcons();
    }

    /* Fetch the icons in view and a little around it, each once. Asked for
       whenever the camera or a node moves; a few a frame, as starting a
       picture is slow work on a phone. */
    var iconsQueued = false;
    function queueIcons() {
      if (iconsQueued) return;
      iconsQueued = true;
      requestAnimationFrame(loadIcons);
    }
    function loadIcons() {
      iconsQueued = false;
      if (!drawn) return;
      var s = size(), pad = 120, until = performance.now() + 8;
      var x0 = (-pad - view.x) / view.k, x1 = (s.w + pad - view.x) / view.k;
      var y0 = (-pad - view.y) / view.k, y1 = (s.h + pad - view.y) / view.k;
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (!n.img || n.x + n.r < x0 || n.x - n.r > x1 || n.y + n.r < y0 || n.y - n.r > y1) continue;
        if (performance.now() > until) { queueIcons(); return; }
        n.img.setAttributeNS('http://www.w3.org/1999/xlink', 'href', n.d.icon);
        n.img.setAttribute('href', n.d.icon);
        n.img = null;
      }
    }

    // ---- viewport: pan + zoom ----------------------------------------
    var view = { x: 0, y: 0, k: 1 };
    function applyView() {
      root.setAttribute('transform',
        'translate(' + view.x + ',' + view.y + ') scale(' + view.k + ')');
      queueIcons();
    }
    function size() {
      var r = svg.getBoundingClientRect();
      return { w: r.width || mount.clientWidth || 800, h: r.height || 520 };
    }
    /* The smallest a character icon may be drawn at when the map first
       opens. Fitting 170-odd nodes into a phone-width box mathematically
       cannot leave them legible: it lands around 8px, which is the "grouped
       so tight together it's hard to read" complaint. So the opening view is
       allowed to overflow: it zooms only as far out as MIN_ICON_PX and lets
       the reader pan. Pinching out past this is still fine (minimum zoom is
       0.15); the floor governs the default view, not what the reader may do. */
    var MIN_ICON_PX = 26;
    var medianR = nodes.map(function (n) { return n.r; })
      .sort(function (a, b) { return a - b; })[Math.floor(nodes.length / 2)] || 14;

    /* Fit the map, once, and whenever the box changes size.
       fit({all: true}) ignores the legibility floor and really does show
       everything, however small that ends up. */
    /* Whether the reader has moved the camera since the last fit. A resize
       (a phone turned sideways) re-fits an untouched map, but must not throw
       away a view somebody panned or zoomed to — that one only keeps its
       centre in the middle of the new box. */
    var viewTouched = false, fitOpts = null;
    var centred = null;   // the character asked for, until the map is drawn
    function fit(o) {
      viewTouched = false;
      fitOpts = o || null;
      if (!drawn) { centred = null; return; }
      var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      nodes.forEach(function (n) {
        minX = Math.min(minX, n.x - n.r); maxX = Math.max(maxX, n.x + n.r);
        minY = Math.min(minY, n.y - n.r); maxY = Math.max(maxY, n.y + n.r);
      });
      var s = size();
      var pad = 20;
      var k = Math.min((s.w - pad * 2) / (maxX - minX || 1),
                       (s.h - pad * 2) / (maxY - minY || 1));
      if (!(o && o.all)) k = Math.max(k, MIN_ICON_PX / (medianR * 2));
      view.k = Math.max(0.15, Math.min(k, 2));
      view.x = s.w / 2 - ((minX + maxX) / 2) * view.k;
      view.y = s.h / 2 - ((minY + maxY) / 2) * view.k;
      applyView();
    }

    function zoomAt(cx, cy, factor) {
      viewTouched = true;
      var k = Math.max(0.15, Math.min(view.k * factor, 6));
      var f = k / view.k;
      view.x = cx - (cx - view.x) * f;
      view.y = cy - (cy - view.y) * f;
      view.k = k;
      applyView();
    }

    function localPoint(ev) {
      var r = svg.getBoundingClientRect();
      return { x: ev.clientX - r.left, y: ev.clientY - r.top };
    }

    svg.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var p = localPoint(ev);
      zoomAt(p.x, p.y, ev.deltaY < 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });

    // Pointer handling covers mouse, pen and touch in one path. Two active
    // pointers means a pinch; one means a drag (of a node or the canvas).
    var pointers = {};
    var dragNode = null, panFrom = null, pinchFrom = null;
    // Press and release almost always have a pointermove between them: a
    // mouse jitters, a finger rolls. Treating any movement as a drag swallowed
    // the click, so a drag only begins past this many pixels.
    var DRAG_SLOP = 5;
    // setPointerCapture retargets every later event to the <svg>, so pointerup
    // cannot be asked what was under the cursor, so the node is remembered
    // from pointerdown.
    var downAt = null, downNode = null, dragged = false;
    // Set when a second finger joins the gesture; cleared once every finger
    // is up. Lifting the fingers off a pinch is not a tap on anything.
    var pinched = false;

    function nodeFromEvent(ev) {
      var t = ev.target;
      while (t && t !== svg) {
        if (t.classList && t.classList.contains('jg-node')) {
          for (var i = 0; i < nodes.length; i++) if (nodes[i].el === t) return nodes[i];
          return null;
        }
        t = t.parentNode;
      }
      return null;
    }

    function toWorld(p) {
      return { x: (p.x - view.x) / view.k, y: (p.y - view.y) / view.k };
    }

    /* Whether focus arrived from a pointer or from the keyboard. The hover
       tooltip is a mouse affordance: on a touch screen there is no hover to
       end it, so tapping a character left it stranded on the parchment (and
       saying the same thing as the panel that just opened). It is now shown
       for the mouse and for keyboard focus, and never for a tap. */
    var pointerFocus = false;
    // Tab moves focus without ever reaching the node's own keydown, so the
    // reset has to be watched for at the document.
    function onKeyNav(ev) {
      if (ev.key === 'Tab' || ev.key.indexOf('Arrow') === 0) pointerFocus = false;
    }
    document.addEventListener('keydown', onKeyNav, true);

    svg.addEventListener('pointerdown', function (ev) {
      pointerFocus = true;
      hideTip();
      svg.setPointerCapture(ev.pointerId);
      pointers[ev.pointerId] = localPoint(ev);
      var ids = Object.keys(pointers);
      if (ids.length >= 2) {
        // A second finger turns whatever the first one started into a pinch:
        // a node it had picked up is let go (left fixed, it never moved
        // again), and nothing from that first touch may become a click.
        if (dragNode) dragNode.fixed = false;
        dragNode = null; panFrom = null; downNode = null; downAt = null;
        pinched = true;
        if (ids.length > 2) return;
        var a = pointers[ids[0]], b = pointers[ids[1]];
        pinchFrom = {
          dist: Math.hypot(a.x - b.x, a.y - b.y),
          cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, k: view.k
        };
        return;
      }
      dragged = false;
      downAt = { x: ev.clientX, y: ev.clientY };
      var n = nodeFromEvent(ev);
      downNode = n;
      if (n) {
        dragNode = n;
        n.fixed = true;
      } else {
        panFrom = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y };
      }
    });

    svg.addEventListener('pointermove', function (ev) {
      if (!pointers[ev.pointerId]) {
        if (!dragNode && !panFrom) hoverAt(ev);
        return;
      }
      pointers[ev.pointerId] = localPoint(ev);
      var ids = Object.keys(pointers);

      if (pinchFrom && ids.length === 2) {
        var a = pointers[ids[0]], b = pointers[ids[1]];
        var dist = Math.hypot(a.x - b.x, a.y - b.y);
        var k = Math.max(0.15, Math.min(pinchFrom.k * (dist / pinchFrom.dist), 6));
        var f = k / view.k;
        view.x = pinchFrom.cx - (pinchFrom.cx - view.x) * f;
        view.y = pinchFrom.cy - (pinchFrom.cy - view.y) * f;
        view.k = k;
        viewTouched = true;
        applyView();
        return;
      }
      if (downAt && !dragged &&
          Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y) > DRAG_SLOP) {
        dragged = true;
      }
      if (!dragged) return;
      if (dragNode) {
        var w = toWorld(pointers[ev.pointerId]);
        dragNode.x = w.x; dragNode.y = w.y;
        // Re-settle just the neighbourhood, so dragging one character does
        // not rearrange the entire map under the reader's finger.
        place(settleAround(dragNode).concat(dragNode));
      } else if (panFrom) {
        view.x = panFrom.vx + (ev.clientX - panFrom.x);
        view.y = panFrom.vy + (ev.clientY - panFrom.y);
        viewTouched = true;
        applyView();
      }
    });

    function endPointer(ev) {
      delete pointers[ev.pointerId];
      if (Object.keys(pointers).length < 2) pinchFrom = null;
      if (dragNode) { dragNode.fixed = false; dragNode = null; }
      panFrom = null;
      downAt = null;
      downNode = null;
    }
    svg.addEventListener('pointerup', function (ev) {
      var wasDrag = dragged;
      var wasPinch = pinched;
      var n = downNode;
      var hadPointer = !!pointers[ev.pointerId];
      endPointer(ev);
      if (!Object.keys(pointers).length) pinched = false;
      // Neither finger lifting off a pinch is a click on anything.
      if (!hadPointer || wasDrag || wasPinch) return;
      select(n || null);
    });
    svg.addEventListener('pointercancel', function (ev) {
      endPointer(ev);
      if (!Object.keys(pointers).length) pinched = false;
    });
    svg.addEventListener('pointerleave', function () { hideTip(); });

    function settleAround(n) {
      var near = links.filter(function (l) { return l.a === n || l.b === n; })
        .map(function (l) { return l.a === n ? l.b : l.a; });
      near.forEach(function (m) {
        if (m.fixed) return;
        var dx = m.x - n.x, dy = m.y - n.y;
        var dist = Math.sqrt(dx * dx + dy * dy) || 0.01;
        var rest = 70 + n.r + m.r;
        var f = (dist - rest) * 0.08;
        m.x -= (dx / dist) * f;
        m.y -= (dy / dist) * f;
      });
      return near;
    }

    // ---- selection ----------------------------------------------------
    /* Link mode: pick two characters on the map and the page opens the
       "add a jinx" form for that pair. It reuses the ordinary click, because
       a second gesture on a touch screen (long press, two-finger) is both
       harder to discover and easy to trigger by accident. */
    var linkMode = false, linkFirst = null;

    function setLinkMode(on) {
      linkMode = !!on;
      linkFirst = null;
      selected = null;
      svg.classList.toggle('jg-linking', linkMode);
      paint();
      if (opts.onLinkStep) opts.onLinkStep(linkMode ? { step: 1 } : null);
    }

    function linkedAlready(a, b) {
      for (var i = 0; i < links.length; i++) {
        if ((links[i].a === a && links[i].b === b) ||
            (links[i].a === b && links[i].b === a)) return true;
      }
      return false;
    }

    function linkPick(n) {
      if (!n) { linkFirst = null; paint(); if (opts.onLinkStep) opts.onLinkStep({ step: 1 }); return; }
      if (!linkFirst) {
        linkFirst = n;
        paint();
        if (opts.onLinkStep) opts.onLinkStep({ step: 2, first: n.d });
        return;
      }
      if (n === linkFirst) { linkPick(null); return; }
      var pair = { a: linkFirst.d, b: n.d, linked: linkedAlready(linkFirst, n) };
      setLinkMode(false);
      if (opts.onPair) opts.onPair(pair);
    }

    var showBase = false;
    function setBaseLayer(on) {
      showBase = !!on;
      if (drawn) baseLinks.forEach(function (l) {
        if (showBase) l.el.removeAttribute('hidden');
        else l.el.setAttribute('hidden', 'hidden');
      });
      paint();
      return baseLinks.length;
    }

    var selected = null;
    function select(n) {
      // Selecting replaces the tooltip with the panel; leaving both up is
      // duplicate information, and on touch the tooltip would never leave.
      hideTip();
      if (linkMode) return linkPick(n);
      selected = n;
      paint();
      if (opts.onSelect) {
        opts.onSelect(n ? {
          node: n.d,
          jinxes: links.concat(showBase ? baseLinks : [])
            .filter(function (l) { return l.a === n || l.b === n; })
            .map(function (l) {
              var other = l.a === n ? l.b : l.a;
              // `a` is the side that declares the jinx, so it is the page
              // that stores it and the only one that can edit it.
              return { with: other.d, align: l.e.align, text: l.e.text,
                       storedOn: l.a.d, base: !!l.e.base };
            })
        } : null);
      }
    }

    /* One repaint for selection AND filtering: a node is dimmed when it is
       filtered out, or when something else is selected and it is not a
       neighbour of it. Doing both in one place is what keeps the two from
       fighting over the same class. */
    function paint() {
      if (!drawn) return;
      var near = null;
      if (selected) {
        near = {};
        near[selected.id] = 1;
        links.concat(showBase ? baseLinks : []).forEach(function (l) {
          if (l.a === selected) near[l.b.id] = 1;
          if (l.b === selected) near[l.a.id] = 1;
        });
      }
      nodes.forEach(function (n) {
        var dim = !n.on || (near && !near[n.id]);
        n.el.classList.toggle('jg-dim', !!dim);
        n.el.classList.toggle('jg-sel', n === selected);
        n.el.classList.toggle('jg-pick', n === linkFirst);
      });
      links.concat(showBase ? baseLinks : []).forEach(function (l) {
        var visible = l.a.on && l.b.on;
        var lit = !selected || l.a === selected || l.b === selected;
        l.el.classList.toggle('jg-dim', !visible || !lit);
        l.el.classList.toggle('jg-lit', !!selected && lit && visible);
      });
    }

    // ---- tooltip ------------------------------------------------------
    var tip = document.createElement('div');
    tip.className = 'jg-tip';
    tip.hidden = true;
    mount.appendChild(tip);

    function showTip(html, x, y) {
      tip.innerHTML = html;
      tip.hidden = false;
      var box = mount.getBoundingClientRect();
      var tw = tip.offsetWidth, th = tip.offsetHeight;
      // Keep it inside the box: near the right edge it flips to the left of
      // the cursor, near the bottom it flips above.
      var left = x + 14, top = y + 14;
      if (left + tw > box.width - 4) left = x - tw - 14;
      if (top + th > box.height - 4) top = y - th - 14;
      tip.style.left = Math.max(4, left) + 'px';
      tip.style.top = Math.max(4, top) + 'px';
    }
    function hideTip() { tip.hidden = true; }

    function escHTML(s) {
      return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      });
    }

    function showTipFor(n, p) {
      var meta = n.d.official ? 'Official character'
        : ((n.d.team ? escHTML(n.d.team.charAt(0).toUpperCase() + n.d.team.slice(1)) : '') +
           (n.d.creator ? ' &middot; ' + escHTML(n.d.creator) : ''));
      // Keyboard focus has no cursor to sit beside, so fall back to where the
      // node actually is on screen rather than the corner of the box.
      var at = p || { x: n.x * view.k + view.x, y: n.y * view.k + view.y + n.r * view.k };
      showTip('<strong>' + escHTML(n.d.name) + '</strong>' +
        '<span>' + meta + '</span>' +
        '<span>' + n.deg + ' jinx' + (n.deg === 1 ? '' : 'es') + '</span>',
        at.x, at.y);
    }

    function hoverAt(ev) {
      var p = localPoint(ev);
      var n = nodeFromEvent(ev);
      if (n) { showTipFor(n, p); return; }
      var t = ev.target;
      if (t && t.classList && t.classList.contains('jg-edge')) {
        var all = links.concat(baseLinks);
        for (var i = 0; i < all.length; i++) {
          if (all[i].el === t) {
            var l = all[i];
            showTip('<strong>' + escHTML(l.a.d.name) + ' <span class="ico ico-swap" aria-hidden="true"></span> ' + escHTML(l.b.d.name) + '</strong>' +
              '<span class="jg-tip-text">' + escHTML(l.e.text) + '</span>', p.x, p.y);
            return;
          }
        }
      }
      hideTip();
    }

    // ---- public api ---------------------------------------------------
    function centreOn(n) {
      var s = size();
      view.k = Math.max(view.k, 1.1);
      view.x = s.w / 2 - n.x * view.k;
      view.y = s.h / 2 - n.y * view.k;
      viewTouched = true;
      applyView();
    }
    function focus(id) {
      var n = byId[id];
      if (!n) return false;
      if (drawn) centreOn(n); else centred = n;
      select(n);
      return true;
    }

    function filter(fn) {
      nodes.forEach(function (n) { n.on = fn ? !!fn(n.d, n.deg) : true; });
      // A selection that has just been filtered out should not keep the rest
      // of the map dimmed around it.
      if (selected && !selected.on) select(null);
      else paint();
      return nodes.filter(function (n) { return n.on; }).length;
    }

    var ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      var lastSize = null;
      ro = new ResizeObserver(function () {
        var s = size();
        if (!drawn) { lastSize = s; return; }   // draw() fits it to the box as it is then
        if (!lastSize) { lastSize = s; if (!viewTouched) fit(fitOpts); return; }
        var dw = s.w - lastSize.w, dh = s.h - lastSize.h;
        // Only a real change of size: observers also fire for a sub-pixel
        // reflow, and re-fitting on those would fight the reader.
        if (Math.abs(dw) < 1 && Math.abs(dh) < 1) return;
        lastSize = s;
        if (!viewTouched) { fit(fitOpts); return; }
        view.x += dw / 2; view.y += dh / 2;
        applyView();
      });
      ro.observe(mount);
    }

    return {
      focus: focus,
      filter: filter,
      fit: fit,
      fitAll: function () { select(null); fit({ all: true }); },
      /* Put every dragged character back where the simulation left it. The
         camera is not touched: someone who has zoomed into a corner wants to
         stay there while the tangle underneath straightens out. */
      resetLayout: function () {
        var moved = 0;
        nodes.forEach(function (n) {
          if (n.x !== n.homeX || n.y !== n.homeY) moved++;
          n.x = n.homeX; n.y = n.homeY; n.fixed = false;
        });
        place(nodes);
        return moved;
      },
      hasMoved: function () {
        for (var i = 0; i < nodes.length; i++) {
          if (nodes[i].x !== nodes[i].homeX || nodes[i].y !== nodes[i].homeY) return true;
        }
        return false;
      },
      setBaseLayer: setBaseLayer,
      baseCount: baseLinks.length,
      setLinkMode: setLinkMode,
      isLinkMode: function () { return linkMode; },
      select: function (id) { return id ? focus(id) : select(null); },
      nodeCount: nodes.length,
      edgeCount: links.length,
      destroy: function () {
        stopLayout();
        clearTimeout(turn);
        wait.remove();
        document.removeEventListener('keydown', onKeyNav, true);
        if (ro) ro.disconnect();
        if (svg.parentNode) svg.parentNode.removeChild(svg);
        if (tip.parentNode) tip.parentNode.removeChild(tip);
      }
    };
  }

  if (typeof window !== 'undefined') window.mountJinxGraph = mountJinxGraph;
  // For migration/tests/jinx-graph.test.mjs.
  if (typeof module !== 'undefined' && module.exports) module.exports = { layoutEngine: layoutEngine, findLayout: findLayout, mountJinxGraph: mountJinxGraph };
})();
