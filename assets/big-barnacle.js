/* The Big Barnacle's page (worker/big-barnacle.js): the encounter, once, and
   the Replay button. Nothing else loads this file.

   One WebGL canvas: a sky, sea and town (BG), the lightning (BOLT), the crab
   (CRAB, its own skin lit through a relief map, bent by joints on a grid) and
   the rain, mist and eyes over it all (AIR). `T` is the running order, in
   seconds from the music starting; a strike is never more than two flashes in
   a second, and prefers-reduced-motion gets slow glows and no shaking.

   The music is YouTube's own player, which has to stay visible. A browser
   that will not start it by itself gets the player in the middle of the dark
   screen to press, and the encounter starts when it does. */
(function () {
  'use strict';
  var SEEN = 'botc_barnacle', SONG = 'eBqCDuwZsCs', YT = 'https://www.youtube-nocookie.com';
  var doc = document, html = doc.documentElement;
  var ART = (window.LINK_ROOT || '/') + 'assets/big-barnacle/';
  var T = { rain: 1.5, town: 3, crab: 12, eyes: 17, glow: 20.5, walk: 25, near: 54, snap: 58.4 };
  // [when, where (-1..1), how bright, a bolt or only a flash]
  var STRIKES = [[4.2, -.7, .3, 0], [7, .5, .75, 1], [10, -.45, .8, 1], [13.1, .16, 1, 1], [15.4, -.2, .75, 1],
    [22.6, .6, .5, 1], [28.4, -.6, .6, 1], [33.8, .42, .6, 1], [39, -.3, .7, 1], [43.6, .62, .6, 1],
    [47.7, -.55, .7, 1], [51, .3, .8, 1], [54.4, -.35, .9, 1], [57, .1, .8, 0]];
  var STEP = 1.45, STEPS = Math.floor((T.near - T.walk) / STEP);
  var calm = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function ease(a, b, t) { t = clamp((t - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function mix(a, b, k) { return a + (b - a) * k; }
  function seeded(n) { return function () { n = (n * 16807) % 2147483647; return n / 2147483647; }; }

  /* ── the crab's joints ──
     In units of a third of an icon pixel, measured in the box make-art.py
     crops (1320 x 1350). Each one turns what is inside `poly` about `at`, more
     the further it is from there (up to `r`), then `on`, what it hangs from. */
  var W = 1320, H = 1350, FEET = 1240;
  var JOINTS = {
    armL: { at: [290, 765], r: 150, poly: [[40, 750], [40, 180], [500, 180], [500, 520], [405, 535], [332, 600], [322, 705], [262, 800]] },
    armR: { at: [945, 760], r: 170, poly: [[486, 130], [600, 40], [1300, 40], [1300, 700], [1046, 745], [955, 760], [848, 745], [835, 680], [735, 535], [560, 440], [486, 300]] },
    tipL1: { on: 'armL', at: [285, 440], r: 70, poly: [[200, 450], [200, 200], [500, 200], [500, 335], [400, 340], [335, 390], [318, 450], [250, 475]] },
    tipL2: { on: 'armL', at: [345, 490], r: 60, poly: [[335, 462], [395, 400], [440, 335], [500, 338], [500, 480], [380, 545]] },
    tipR1: { on: 'armR', at: [895, 425], r: 90, poly: [[590, 40], [960, 40], [990, 420], [930, 430], [838, 415], [700, 210], [600, 140]] },
    tipR2: { on: 'armR', at: [770, 490], r: 90, poly: [[480, 150], [575, 140], [610, 300], [775, 440], [745, 530], [600, 490], [480, 310]] },
    legL1: { at: [240, 860], r: 110, poly: [[40, 770], [180, 765], [262, 830], [236, 930], [205, 1000], [275, 1200], [40, 1200]] },
    legL2: { at: [290, 920], r: 80, poly: [[232, 930], [345, 935], [318, 1010], [335, 1110], [245, 1110], [225, 1010]] },
    legR1: { at: [940, 970], r: 90, poly: [[830, 990], [930, 920], [1036, 1035], [1046, 1240], [890, 1270], [935, 1060]] },
    legR2: { at: [1000, 890], r: 130, poly: [[960, 850], [1290, 830], [1290, 1290], [1060, 1290], [1100, 1130], [1047, 1040], [1000, 960]] },
    eyeL: { at: [440, 640], r: 70, poly: [[400, 520], [495, 520], [490, 635], [410, 640]] },
    eyeR: { at: [645, 665], r: 70, poly: [[610, 530], [690, 530], [685, 660], [620, 665]] }
  };
  var EYES = [[459, 556], [649, 572]];
  function within(x, y, poly) {
    for (var on = false, i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var a = poly[i], b = poly[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) on = !on;
    }
    return on;
  }
  // The joints moving this point, the outermost first: [[name, weight]].
  function joints(x, y) {
    var tips = [], limbs = [];
    Object.keys(JOINTS).forEach(function (k) {
      var j = JOINTS[k];
      if (within(x, y, j.poly)) (j.on ? tips : limbs).push([k, ease(0, j.r, Math.hypot(x - j.at[0], y - j.at[1]))]);
    });
    return tips.concat(limbs);
  }
  function bend(x, y, by, pose) {
    for (var i = 0; i < by.length; i++) {
      var at = JOINTS[by[i][0]].at, a = (pose[by[i][0]] || 0) * by[i][1], c = Math.cos(a), s = Math.sin(a);
      var dx = x - at[0], dy = y - at[1];
      x = at[0] + dx * c - dy * s; y = at[1] + dx * s + dy * c;
    }
    return [x, y];
  }

  /* ── shaders ── */
  var NOISE = 'precision highp float;uniform vec2 uRes;uniform float uU,uT,uFlash,uFlashX,uGlow,uHor;' +
    'float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}' +
    'float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}' +
    'float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*noise(p);p=mat2(1.6,1.2,-1.2,1.6)*p+7.3;a*=.5;}return v;}' +
    'const vec3 EERIE=vec3(.20,.62,.50);const vec3 BOLT=vec3(.66,.76,1.);';
  var FULL = 'attribute vec2 aP;void main(){gl_Position=vec4(aP,0.,1.);}';
  var BG = NOISE + 'uniform sampler2D uTown;uniform float uLit,uZoom;void main(){' +
    'vec2 p=(gl_FragCoord.xy-.5*uRes)/uU;float y=p.y-uHor;vec3 c=vec3(0.);' +
    'if(y>0.){' +
      'float cl=fbm(vec2(p.x*1.5+uT*.02,y*2.6-uT*.012)+fbm(p*2.2+uT*.03)*.8);' +
      'float near=exp(-pow(abs(p.x-uFlashX)*1.1,2.))*.75+.25;' +
      'c+=BOLT*uFlash*near*(.10+1.15*pow(cl,2.2))*(.55+.45*exp(-y*1.2));' +
      'c+=EERIE*uGlow*(exp(-y*1.5)*(.16+.8*cl*cl)+.09*cl+.22*cl*cl*cl);' +
      'vec2 q=vec2(p.x/uZoom/2.4+.5,1.-y/uZoom/.3);' +
      'if(q.x>0.&&q.x<1.&&q.y>0.){vec4 w=texture2D(uTown,q);float far=.16*uGlow+.05*uFlash;' +
        'c=mix(c,EERIE*far*.35,w.a);' +
        'c+=vec3(1.,.66,.28)*w.r*step(w.g,uLit)*.85*(.8+.2*noise(vec2(w.g*90.,uT*3.)));}' +
    '}else{' +
      'float d=.09/(.012-y);vec2 s=vec2(p.x*d*5.,d*9.+uT*.35);' +
      'float n=fbm(s)+.5*noise(s*vec2(2.,5.)+uT*.6);float sp=pow(clamp(n*.95,0.,1.),5.);' +
      'float sky=exp(y*2.4);' +
      'c+=EERIE*uGlow*(.045+sp*.55)*sky;' +
      'c+=BOLT*uFlash*(.03+sp*.8)*(exp(-pow(abs(p.x-uFlashX)*1.6,2.))*.8+.2)*sky;' +
    '}gl_FragColor=vec4(c,1.);}';
  var BOLT_V = 'attribute vec2 aP;attribute vec2 aS;varying vec2 vS;uniform vec2 uRes;uniform float uU,uHor;' +
    'void main(){vS=aS;gl_Position=vec4((aP+vec2(0.,uHor))*2.*uU/uRes,0.,1.);}';
  var BOLT_F = 'precision mediump float;varying vec2 vS;uniform float uPow;void main(){float d=abs(vS.x);' +
    'float g=smoothstep(.16,.03,d)+.30*pow(1.-d,3.);vec3 c=mix(vec3(.45,.58,1.),vec3(1.),smoothstep(.2,0.,d));' +
    'gl_FragColor=vec4(c*g*vS.y*uPow,0.);}';
  var CRAB_V = 'attribute vec2 aP;attribute vec2 aUV;varying vec2 vUV;varying vec2 vP;uniform vec2 uRes;uniform float uU,uMirror,uFeet,uT;' +
    'void main(){vUV=aUV;vec2 p=aP;if(uMirror>.5){p.y=uFeet-(p.y-uFeet)*.55;}vP=p;gl_Position=vec4(p*2.*uU/uRes,0.,1.);}';
  var CRAB_F = NOISE + 'varying vec2 vUV;varying vec2 vP;uniform sampler2D uSkin,uRelief;uniform vec2 uEye0,uEye1;' +
    'uniform float uEyes,uFar,uMirror,uFeet,uSize,uRoll;void main(){' +
    'vec2 uv=vUV;if(uMirror>.5)uv.x+=(noise(vec2(vP.x*9.,vP.y*60.+uT*2.))-.5)*.05;' +
    'vec4 k=texture2D(uSkin,uv);if(k.a<.01)discard;vec3 r=texture2D(uRelief,uv).rgb;' +
    'vec2 g=(r.xy-.5)*1.5;float cs=cos(uRoll),sn=sin(uRoll);g=mat2(cs,sn,-sn,cs)*g;vec3 n=normalize(vec3(g,.62));' +
    'vec3 a=pow(k.rgb,vec3(1.7));float rim=pow(1.-n.z,2.2);' +
    // the light behind it, the light on it, and its own eyes
    'vec3 c=EERIE*uGlow*(rim*(1.1+.9*n.y)*1.3+a*1.25*(max(dot(n,normalize(vec3(-.5,.75,.5))),0.)*.95+.10));' +
    'c+=vec3(1.,.30,.16)*a*uGlow*max(dot(n,normalize(vec3(.75,-.1,.55))),0.)*.42;' +
    'vec3 f=normalize(vec3(clamp((uFlashX-vP.x)*1.4,-1.,1.),.8,-.05));' +
    'c+=BOLT*uFlash*(max(dot(n,f),0.)*(.5+1.6*a)*.9+pow(max(dot(n,normalize(f+vec3(0,0,1.))),0.),24.)*.5);' +
    'for(int i=0;i<2;i++){vec2 e=(i==0?uEye0:uEye1)-vP;float d=length(e)/uSize;' +
      'c+=vec3(1.,.42,.20)*(a*1.5+.03)*uEyes*max(dot(n,normalize(vec3(e/uSize,.10))),0.)*.0042/(d*d+.008);}' +
    'c*=.62+.38*r.b;' +
    'vec3 fog=EERIE*uGlow*.16+BOLT*uFlash*.05;float low=exp(-max(vP.y-uFeet,0.)/uSize*5.);' +
    'c=mix(c,fog,clamp(uFar*.55+low*(.25+.5*uFar),0.,.92));float al=k.a;' +
    'if(uMirror>.5){al*=.34*exp(-(uFeet-vP.y)/uSize*2.4);}gl_FragColor=vec4(c*al,al);}';
  var AIR = NOISE + 'uniform vec2 uEye0,uEye1,uAim;uniform float uEyes,uSize,uRain,uMist;' +
    'float rain(vec2 p,float k,float v){p.x+=p.y*.10;p*=vec2(k,k*.055);p.y+=uT*v;vec2 i=floor(p);p.y+=hash(vec2(i.x,3.))*9.;i=floor(p);vec2 f=fract(p);' +
      'float h=hash(i);return step(.80,h)*smoothstep(.12,0.,abs(f.x-.5))*smoothstep(0.,.35,f.y)*smoothstep(1.,.6,f.y);}' +
    'vec3 eye(vec2 p,vec2 e,float m){vec2 d=p-e;float l=length(d)/uSize,s=.011;float core=smoothstep(s*1.7,s*.55,l);' +
      'float halo=.0011/(l*l+.0011)+.05*exp(-l*9.);' +
      'float flare=exp(-abs(d.y)/uSize*150.)*exp(-abs(d.x)/uSize*6.)*.55;' +
      'float ang=dot(normalize(d+1e-5),uAim);float beam=pow(max(ang,0.),46.)*exp(-l*1.05)*smoothstep(0.,.08,l)*(.35+.9*m);' +
      'return vec3(1.,.93,.80)*core*1.5+vec3(1.,.36,.14)*(halo*.9+flare)+vec3(1.,.60,.34)*beam*.50;}' +
    'void main(){vec2 p=(gl_FragCoord.xy-.5*uRes)/uU;float m=fbm(p*vec2(1.6,3.2)+vec2(uT*.05,-uT*.015));' +
    'float band=exp(-pow((p.y-uHor+.05)*3.4,2.));float mist=band*smoothstep(.25,.85,m)*uMist;' +
    'vec3 c=(EERIE*uGlow*.30+BOLT*uFlash*.16)*mist;float a=mist*.62;' +
    'float lit=uGlow*.16+uFlash*.55+uEyes*.05*exp(-length(p-uEye0)*2.)+.012;' +
    'float r=rain(p,26.,2.6)+.6*rain(p+4.,46.,3.4)+.4*rain(p+9.,80.,4.2);c+=vec3(.72,.86,.95)*r*lit*uRain;' +
    'c+=(eye(p,uEye0,m)+eye(p,uEye1,m))*uEyes;' +
    'vec2 v=gl_FragCoord.xy/uRes-.5;float vig=smoothstep(.45,1.05,length(v*vec2(1.25,1.15)))*.8;c*=1.-vig;a=a+(1.-a)*vig;' +
    'c+=(hash(gl_FragCoord.xy+fract(uT)*91.)-.5)*.016;gl_FragColor=vec4(max(c,0.),a);}';

  function program(gl, v, f) {
    var p = gl.createProgram();
    [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]].forEach(function (s) {
      var sh = gl.createShader(s[0]);
      gl.shaderSource(sh, s[1]); gl.compileShader(sh); gl.attachShader(p, sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(sh));
    });
    gl.linkProgram(p);
    var at = {};
    return {
      use: function (u) {
        gl.useProgram(p);
        for (var k in u) {
          if (!(k in at)) at[k] = gl.getUniformLocation(p, k);
          if (Array.isArray(u[k])) gl.uniform2f(at[k], u[k][0], u[k][1]);
          else if (k.slice(0, 2) === 's_') gl.uniform1i(gl.getUniformLocation(p, k.slice(2)), u[k]);
          else gl.uniform1f(at[k], u[k]);
        }
      },
      attr: function (name, buf, size, stride, off) {
        var i = gl.getAttribLocation(p, name);
        if (i < 0) return;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride || 0, off || 0);
      }
    };
  }
  function texture(gl, unit, src) {
    var t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /* The town on the shore, clocktower and all: alpha is the silhouette, red a
     lit window and green when that window goes dark (uLit). */
  function town() {
    var c = doc.createElement('canvas'), w = c.width = 2048, h = c.height = 256, x = c.getContext('2d'), R = seeded(41);
    function house(l, wd, ht, roof) {
      x.fillStyle = '#000';
      x.fillRect(l, h - ht, wd, ht);
      x.beginPath(); x.moveTo(l - 4, h - ht); x.lineTo(l + wd / 2, h - ht - roof); x.lineTo(l + wd + 4, h - ht); x.fill();
      if (R() > .5) x.fillRect(l + wd * .7, h - ht - roof * .9, 6, roof * .8);
      for (var wy = h - ht + 10; wy < h - 12; wy += 17) for (var wx = l + 7; wx < l + wd - 9; wx += 14) {
        if (R() > .24) continue;
        x.fillStyle = 'rgb(' + Math.round(130 + R() * 125) + ',' + Math.round(20 + R() * 225) + ',0)';
        x.fillRect(wx, wy, 5, 8);
      }
    }
    var edge, l, k;
    for (l = -20; l < w; l += 24 + R() * 34) {
      edge = 1 - Math.pow(Math.abs(l / w - .5) * 2, 2.2);
      k = .35 + .65 * edge;
      house(l, 34 + R() * 40, (22 + R() * 52) * k, (16 + R() * 32) * k);
    }
    // the clocktower, left of the middle so the crab does not stand on it
    var t = 740;
    x.fillStyle = '#000';
    x.fillRect(t, h - 168, 46, 168); x.fillRect(t - 6, h - 172, 58, 8); x.fillRect(t - 4, h - 118, 54, 5);
    x.beginPath(); x.moveTo(t - 4, h - 172); x.lineTo(t + 23, h - 246); x.lineTo(t + 50, h - 172); x.fill();
    x.fillStyle = 'rgb(235,8,0)'; x.beginPath(); x.arc(t + 23, h - 144, 15, 0, 7); x.fill();
    x.strokeStyle = '#000'; x.lineWidth = 2.5; x.beginPath(); x.moveTo(t + 23, h - 144); x.lineTo(t + 23, h - 156); x.moveTo(t + 23, h - 144); x.lineTo(t + 20, h - 153); x.stroke();
    return c;
  }

  // One bolt's triangles, from above the screen to the shore: x, y (from the
  // horizon), across, brightness.
  function bolt(x, seed) {
    var R = seeded(1000 + seed * 977), out = [];
    function line(ax, ay, bx, by, wide, lit, depth) {
      var pts = [[ax, ay], [bx, by]], sway = Math.hypot(bx - ax, by - ay) * .17;
      for (var n = 0; n < 6; n++) {
        for (var i = pts.length - 1; i > 0; i--) {
          var a = pts[i - 1], b = pts[i];
          pts.splice(i, 0, [(a[0] + b[0]) / 2 + (R() - .5) * sway * 1.5, (a[1] + b[1]) / 2 + (R() - .5) * sway * .5]);
        }
        sway *= .52;
      }
      for (var j = 1; j < pts.length; j++) {
        var p = pts[j - 1], q = pts[j], k0 = 1 - .55 * (j - 1) / pts.length, k1 = 1 - .55 * j / pts.length;
        var dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy) || 1, nx = -dy / len * wide, ny = dx / len * wide;
        var A = [p[0] + nx * k0, p[1] + ny * k0, 1, lit], B = [p[0] - nx * k0, p[1] - ny * k0, -1, lit],
          C = [q[0] + nx * k1, q[1] + ny * k1, 1, lit], D = [q[0] - nx * k1, q[1] - ny * k1, -1, lit];
        out.push.apply(out, A.concat(B, C, B, D, C));
        if (depth < 2 && j > 6 && j < pts.length - 8 && R() < (depth ? .03 : .075)) {
          var side = (R() < .5 ? -1 : 1), far = (depth ? .12 : .3) * (.5 + R());
          line(q[0], q[1], q[0] + side * far * .8, q[1] - far, wide * .5, lit * .55, depth + 1);
        }
      }
    }
    line(x + (R() - .5) * .5, 2.4, x, 0, .024, 1, 0);
    return new Float32Array(out);
  }

  /* ── what the crab is doing at t ── */
  function scene(t) {
    var s = {}, k = clamp((t - T.walk) / STEP, 0, STEPS), n = Math.floor(k), f = k - n;
    var walking = t > T.walk && k < STEPS, lift = walking ? Math.sin(f * Math.PI) : 0, side = n % 2 ? 1 : -1;
    var far = n + ease(.12, .88, f), last = ease(T.near + .3, T.snap - .5, t), bite = ease(T.snap - .2, T.snap, t);
    s.size = .44 * Math.pow(2.15 / .44, far / STEPS) * (1 + .5 * last + .25 * bite);
    s.far = 1 - ease(0, STEPS, far);
    s.roll = side * lift * .045 + Math.sin(t * .7) * .008;
    s.x = Math.sin(far * .9) * .05 * s.size * (1 - last);
    s.hor = mix(-.26, -.40 * 2.15, ease(0, STEPS, far) * ease(.45, 1.9, s.size));
    s.feet = s.hor - .10 * s.size + lift * .022 * s.size;
    var breathe = Math.sin(t * 1.15), sway = Math.sin(t * .8 + 1), open = ease(T.near, T.snap - .7, t);
    var swing = walking ? Math.sin((k + .5) * Math.PI) : 0;
    s.pose = {
      armL: .05 * breathe + swing * .05 - .10 * open, armR: -.035 * sway - swing * .045 + .02 * open,
      tipL1: -.05 * sway - .22 * open + .42 * bite, tipL2: .06 * sway + .22 * open - .42 * bite,
      tipR1: .05 * breathe + .13 * open - .30 * bite, tipR2: -.05 * breathe - .13 * open + .34 * bite,
      legL1: side > 0 ? lift * .16 : -lift * .05, legL2: side > 0 ? -lift * .05 : lift * .17,
      legR1: side > 0 ? -lift * .16 : lift * .05, legR2: side > 0 ? lift * .05 : -lift * .15,
      eyeL: .07 * Math.sin(t * 1.7), eyeR: .07 * Math.sin(t * 1.4 + 2)
    };
    // For the last stretch the open claw comes to the middle of the screen.
    s.aim = last;
    return s;
  }
  function place(s, x, y) {
    var lx = (x - W / 2) / H * s.size, ly = (FEET - y) / H * s.size, c = Math.cos(s.roll), n = Math.sin(s.roll);
    return [s.x + lx * c - ly * n, s.feet + lx * n + ly * c];
  }
  function flashAt(t) {
    var v = 0, x = 0, at = -1;
    STRIKES.forEach(function (s, i) {
      var d = t - s[0];
      if (d < 0 || d > 2.4) return;
      var e = calm ? .4 * ease(0, .7, d) * (1 - ease(.7, 2.2, d))
        : Math.max(d < .04 ? d / .04 : Math.exp(-(d - .04) * 8), d > .2 ? .8 * Math.exp(-(d - .2) * 3.1) : 0);
      if (e * s[2] > v) { v = e * s[2]; x = s[1]; at = i; }
    });
    return { v: v, x: x, at: at };
  }

  function image(src) {
    return new Promise(function (ok, no) { var i = new Image(); i.onload = function () { ok(i); }; i.onerror = no; i.src = src; });
  }

  function renderer(canvas, skin, relief) {
    var gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('no WebGL');
    var bg = program(gl, FULL, BG), zap = program(gl, BOLT_V, BOLT_F), crab = program(gl, CRAB_V, CRAB_F), air = program(gl, FULL, AIR);
    texture(gl, 0, town()); texture(gl, 1, skin); texture(gl, 2, relief);
    function buffer(data, how) { var b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, how || gl.STATIC_DRAW); return b; }
    var quad = buffer(new Float32Array([-1, -1, 3, -1, -1, 3]));
    var NX = 72, NY = 72, pts = [], uvs = [], idx = [], i, j;
    for (j = 0; j <= NY; j++) for (i = 0; i <= NX; i++) {
      var x = i / NX * W, y = j / NY * H;
      pts.push({ x: x, y: y, by: joints(x, y) }); uvs.push(i / NX, j / NY);
      if (i < NX && j < NY) { var a = j * (NX + 1) + i; idx.push(a, a + 1, a + NX + 1, a + 1, a + NX + 2, a + NX + 1); }
    }
    var uvBuf = buffer(new Float32Array(uvs)), pos = new Float32Array(pts.length * 2), posBuf = buffer(pos, gl.DYNAMIC_DRAW);
    var idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    var bolts = {}, budget = 1.5e6, slow = 0;
    gl.enable(gl.BLEND);

    function fit() {
      var w = canvas.clientWidth, h = canvas.clientHeight, k = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(budget / Math.max(1, w * h)));
      w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      gl.viewport(0, 0, w, h);
    }
    return {
      // A phone that cannot keep up gets fewer pixels, not fewer frames.
      pace: function (ms) { slow = ms > 30 ? slow + 1 : Math.max(0, slow - 1); if (slow > 20 && budget > 3e5) { budget *= .7; slow = 0; } },
      draw: function (t, shake) {
        fit();
        var res = [canvas.width, canvas.height], U = Math.min(res[1], res[0] * 1.2), s = scene(t), fl = flashAt(t);
        if (s.aim) {          // centre the gap of the big claw, then the bite
          var g = place(s, 705, 330);
          s.x -= g[0] * s.aim; s.feet -= g[1] * s.aim; s.hor -= g[1] * s.aim;
        }
        s.x += shake[0]; s.feet += shake[1]; s.hor += shake[1];
        var eyes = EYES.map(function (e) { var b = bend(e[0], e[1], joints(e[0], e[1]), s.pose); return place(s, b[0], b[1]); });
        var open = ease(T.eyes, T.eyes + .5, t) * (t < T.eyes + 1.1 && t > T.eyes + .75 ? .15 : 1);
        var swing = Math.sin(t * .42) * .5, aim = [Math.sin(swing), -Math.cos(swing) * .8], al = Math.hypot(aim[0], aim[1]);
        var all = { uRes: res, uU: U, uT: t % 600, uFlash: fl.v, uFlashX: fl.x, uGlow: ease(T.glow, T.glow + 6, t), uHor: s.hor };
        function also(o) { for (var k in all) o[k] = all[k]; return o; }

        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        bg.use(also({ s_uTown: 0, uLit: ease(T.town, T.town + 5, t) * (1 - ease(T.eyes - 1, T.eyes + 4, t)), uZoom: 1 + .25 * (1 - s.far) }));
        bg.attr('aP', quad, 2);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        if (fl.at >= 0 && STRIKES[fl.at][3]) {
          var b = bolts[fl.at];
          if (!b) { var v = bolt(STRIKES[fl.at][1], fl.at); b = bolts[fl.at] = { buf: buffer(v), n: v.length / 4 }; }
          gl.blendFunc(gl.ONE, gl.ONE);
          zap.use({ uRes: res, uU: U, uHor: s.hor, uPow: fl.v * 1.3 });
          zap.attr('aP', b.buf, 2, 16, 0); zap.attr('aS', b.buf, 2, 16, 8);
          gl.drawArrays(gl.TRIANGLES, 0, b.n);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }

        if (t > T.crab) {
          for (var i = 0; i < pts.length; i++) {
            var q = pts[i], m = q.by.length ? bend(q.x, q.y, q.by, s.pose) : [q.x, q.y], w = place(s, m[0], m[1]);
            pos[i * 2] = w[0]; pos[i * 2 + 1] = w[1];
          }
          gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
          [1, 0].forEach(function (mirror) {
            crab.use(also({ s_uSkin: 1, s_uRelief: 2, uEye0: eyes[0], uEye1: eyes[1], uEyes: open, uFar: s.far, uMirror: mirror,
              uFeet: s.feet + .045 * s.size, uSize: s.size, uRoll: s.roll }));
            crab.attr('aP', posBuf, 2); crab.attr('aUV', uvBuf, 2);
            gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
          });
        }
        air.use(also({ uEye0: eyes[0], uEye1: eyes[1], uAim: [aim[0] / al, aim[1] / al], uEyes: open, uSize: s.size,
          uRain: ease(T.rain, T.rain + 3, t), uMist: 1 - .7 * ease(T.near, T.snap, t) }));
        air.attr('aP', quad, 2);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      free: function () { var x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); }
    };
  }

  /* ── thunder, footsteps and the snap, under the music ── */
  function sounds() {
    var AC = window.AudioContext || window.webkitAudioContext, ac;
    try { ac = new AC(); } catch (e) { return { thunder: no, step: no, snap: no, wake: no, stop: no }; }
    function no() {}
    var out = ac.createGain(); out.gain.value = .5; out.connect(ac.destination);
    var noise = ac.createBuffer(1, ac.sampleRate * 3, ac.sampleRate), d = noise.getChannelData(0);
    for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    function burst(type, from, to, vol, wait, long) {
      if (ac.state !== 'running') return;
      var s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), t = ac.currentTime + wait;
      s.buffer = noise; s.loop = true; f.type = type;
      f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + long);
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .03); g.gain.exponentialRampToValueAtTime(.0001, t + long);
      s.connect(f); f.connect(g); g.connect(out); s.start(t, Math.random() * 2); s.stop(t + long + .1);
    }
    return {
      thunder: function (v) { burst('lowpass', 900, 60, v * .9, .25, 1.2); burst('lowpass', 190, 45, v, .5, 3.6); },
      step: function (v) { burst('lowpass', 130, 30, v, 0, .7); },
      snap: function () { burst('highpass', 1800, 500, .9, 0, .09); burst('lowpass', 500, 40, 1, 0, .5); },
      wake: function () { if (ac.state === 'suspended') ac.resume().catch(no); },
      stop: function () { setTimeout(function () { ac.close().catch(no); }, 900); }
    };
  }

  /* ── the music ── YouTube's embed, spoken to through postMessage (what its
     own API script does), so none of their code runs on this page. */
  function music(box, on) {
    var f = doc.createElement('iframe'), heard = false;
    f.title = 'Who Will Know, Shiro Sagisu (YouTube)';
    f.allow = 'autoplay; encrypted-media';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.src = YT + '/embed/' + SONG + '?enablejsapi=1&autoplay=1&playsinline=1&rel=0&origin=' + encodeURIComponent(location.origin);
    function say(o) { try { f.contentWindow.postMessage(JSON.stringify(o), YT); } catch (e) {} }
    function hear(e) {
      if (e.origin !== YT || e.source !== f.contentWindow) return;
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (!heard) { heard = true; on.ready(); }
      if (m.event === 'onError') on.fail();
      var st = m.event === 'onStateChange' ? m.info : m.info && m.info.playerState;
      if (st === 1) on.play();
    }
    window.addEventListener('message', hear);
    var call = 0;
    f.onload = function () { clearInterval(call); call = setInterval(function () { if (heard) clearInterval(call); else say({ event: 'listening', id: 1, channel: 'widget' }); }, 250); };
    box.appendChild(f);
    return { stop: function () { clearInterval(call); window.removeEventListener('message', hear); f.remove(); } };
  }

  var busy = false;
  function encounter() {
    if (busy) return;
    busy = true;
    html.classList.add('bb-on');
    var stage = doc.createElement('div');
    stage.className = 'bb-stage';
    stage.setAttribute('role', 'dialog'); stage.setAttribute('aria-modal', 'true'); stage.setAttribute('aria-label', 'Big Barnacle');
    stage.innerHTML = '<canvas aria-hidden="true"></canvas><div class="bb-music"></div>' +
      '<p class="bb-ask" hidden>Press play<button type="button" class="bb-btn" data-quiet>No sound</button></p>' +
      '<button type="button" class="bb-btn bb-skip">Skip</button>';
    doc.body.appendChild(stage);
    var ask = stage.querySelector('.bb-ask'), canvas = stage.querySelector('canvas'), skip = stage.querySelector('.bb-skip');
    var sfx = sounds(), view = null, art = false, go = false, over = false, t = 0, was = 0, raf = 0, timers = [], jolt = 0, song;
    skip.focus({ preventScroll: true });

    function end() {
      if (over) return;
      over = true;
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
      doc.removeEventListener('keydown', key, true);
      if (song) song.stop();
      sfx.stop();
      if (view) view.free();
      try { localStorage.setItem(SEEN, '1'); } catch (e) {}
      window.scrollTo(0, 0);
      stage.remove();
      html.classList.remove('bb-on');
      if (window.fitCharTitle) window.fitCharTitle();
      busy = false;
    }
    function snap() {
      sfx.snap();
      canvas.style.visibility = 'hidden';
      if (song) song.stop();
      timers.push(setTimeout(end, 160));
    }
    function key(e) { if (e.key === 'Escape') { e.preventDefault(); end(); } }
    doc.addEventListener('keydown', key, true);
    skip.addEventListener('click', end);
    stage.addEventListener('pointerdown', sfx.wake);

    function frame(now) {
      if (over) return;
      raf = requestAnimationFrame(frame);
      var dt = was ? (now - was) / 1000 : 0, before = t;
      was = now;
      if (dt < .5) view.pace(dt * 1000);
      t += Math.min(dt, .1);          // a hidden tab waits
      STRIKES.forEach(function (s) { if (before < s[0] && t >= s[0]) sfx.thunder(s[2]); });
      var n = function (v) { return Math.floor((v - T.walk) / STEP - .88); };
      if (n(t) > n(before) && n(t) >= 0 && n(t) < STEPS) { jolt = mix(.25, 1, n(t) / STEPS); sfx.step(jolt); }
      jolt *= Math.exp(-dt * 5);
      if (t >= T.snap) { cancelAnimationFrame(raf); return snap(); }
      var k = calm ? 0 : jolt * .016;
      view.draw(t, [Math.sin(t * 61) * k * .6, Math.sin(t * 47) * k]);
    }
    function start() {
      if (go || over) return;
      go = true;
      ask.hidden = true;
      stage.classList.remove('bb-asking');
      begin();
    }
    function begin() {
      if (!go || !art || over || raf) return;
      try { localStorage.setItem(SEEN, '1'); } catch (e) {}
      raf = requestAnimationFrame(frame);
    }
    ask.querySelector('[data-quiet]').addEventListener('click', function () { sfx.wake(); if (song) song.stop(); song = null; start(); });

    Promise.all([image(ART + 'skin-v1.webp'), image(ART + 'relief-v1.webp')]).then(function (a) {
      if (over) return;
      view = renderer(canvas, a[0], a[1]);
      art = true;
      begin();
    }).catch(function () { end(); });

    // Nothing from YouTube at all (blocked, offline): on with it, in silence.
    var silent = setTimeout(start, 6000);
    timers.push(silent);
    song = music(stage.querySelector('.bb-music'), {
      ready: function () {
        clearTimeout(silent);
        timers.push(setTimeout(function () { if (!go && !over) { stage.classList.add('bb-asking'); ask.hidden = false; } }, 3000));
      },
      play: start,
      // Not playable here (some countries): no box saying so, only the storm.
      fail: function () { if (song) song.stop(); song = null; start(); }
    });
  }

  clearTimeout(window.__bbWait);
  window.BotcData.badgeEvent('super-crab');
  if (window.fitCharTitle) window.fitCharTitle();
  var card = doc.querySelector('.char-infocard');
  if (card) {
    var again = doc.createElement('button');
    again.type = 'button'; again.className = 'add-to-script-btn'; again.textContent = 'Replay Encounter';
    again.addEventListener('click', encounter);
    card.appendChild(again);
  }
  if (html.classList.contains('bb-on')) encounter();
})();
