// Full-window fireworks celebration, shown once every gene in a project
// has been marked complete (see setCurrentGeneComplete in scripts.js).
//
// The scene: a night sky over a lake. Rockets launch from behind the far
// shore's treeline, burst in the sky, and are mirrored (shimmering) in the
// water, while the caped ParaSorter fish (img/fish-cape.png) leaps out of
// the lake a few times with a splash.
//
// Self-contained: draws on a temporary canvas overlay that ignores the
// mouse, so the app stays usable underneath, and removes itself when the
// show is over. Calling it again while a show is running does nothing.
var showFireworks = (function () {
  var running = false;

  // Fish sprite: in the image the head points up-left, at this angle
  // (radians) from the +x axis. Loaded once, on first use.
  var FISH_SRC = 'img/fish-cape.png';
  var FISH_HEAD_ANGLE = Math.atan2(-220, -190);
  var fishImg = null;

  return function showFireworks(opts) {
    if (running) return;
    running = true;
    opts = opts || {};
    var duration = opts.duration || 8000;   // ms of new launches
    var fadeOut = 1500;
    var message = opts.message || '';

    if (!fishImg) { fishImg = new Image(); fishImg.src = FISH_SRC; }

    var canvas = document.createElement('canvas');
    canvas.className = 'fireworks-overlay';
    document.body.appendChild(canvas);
    var ctx = canvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    var w, h, horizon, waterLine, shore, stars;

    // Everything that depends on the window size: the horizon (far shore),
    // the line the fish jumps from (nearer, lower on screen), the treeline
    // silhouette and the stars.
    function resize() {
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      horizon = Math.round(h * 0.68);
      waterLine = horizon + (h - horizon) * 0.55;
      shore = [];
      for (var x = -20; x < w + 40; x += 14 + Math.random() * 22) {
        shore.push({x: x, top: 10 + Math.random() * 34, half: 7 + Math.random() * 9});
      }
      stars = [];
      for (var i = 0; i < Math.round(w * h / 9000); i++) {
        stars.push({x: Math.random() * w, y: Math.random() * horizon * 0.9,
                    r: Math.random() * 1.2 + 0.3, phase: Math.random() * 6.3});
      }
    }
    resize();
    window.addEventListener('resize', resize);

    var banner = null;
    if (message) {
      banner = document.createElement('div');
      banner.className = 'fireworks-banner';
      banner.textContent = message;
      document.body.appendChild(banner);
    }

    var rockets = [], sparks = [], drops = [], ripples = [];
    var firstVolley = true;
    var start = performance.now(), last = start, nextLaunch = start;
    var gravity = 0.00012; // px per ms^2 (sparks, splash drops)
    var rocketGravity = 0.0007; // rockets climb fast so bursts start within ~1s

    // Fish leaps: start time (ms), where it leaves/re-enters the water as
    // fractions of the window width, and how long it is in the air.
    var jumps = [
      {at: 900,  x0: 0.18, x1: 0.42, dur: 1500},
      {at: 3700, x0: 0.82, x1: 0.58, dur: 1500},
      {at: 6300, x0: 0.36, x1: 0.62, dur: 1600}
    ];
    jumps.forEach(function (j) { j.splashed = [false, false]; });

    function launch() {
      var x = w * (0.08 + Math.random() * 0.84);
      var y0 = horizon - 12;
      var targetY = h * (0.08 + Math.random() * 0.3);
      rockets.push({
        x: x, y: y0,
        vx: (Math.random() - 0.5) * 0.08,
        vy: -Math.sqrt(2 * rocketGravity * (y0 - targetY)) * 1.05,
        targetY: targetY,
        hue: Math.floor(Math.random() * 360)
      });
    }

    function explode(r) {
      var n = 110 + Math.floor(Math.random() * 60);
      var speed = 0.3 + Math.random() * 0.2;
      var twoTone = Math.random() < 0.4;
      for (var i = 0; i < n; i++) {
        var a = (Math.PI * 2 * i) / n + Math.random() * 0.1;
        var s = speed * (0.6 + Math.random() * 0.4);
        sparks.push({
          x: r.x, y: r.y,
          vx: Math.cos(a) * s, vy: Math.sin(a) * s,
          life: 1, decay: 0.0005 + Math.random() * 0.0004,
          hue: twoTone && i % 2 ? (r.hue + 180) % 360 : r.hue
        });
      }
    }

    function splash(x, strength) {
      ripples.push({x: x, age: 0});
      for (var i = 0; i < 26 * strength; i++) {
        var a = -Math.PI / 2 + (Math.random() - 0.5) * 1.6;
        var s = (0.15 + Math.random() * 0.25) * strength;
        drops.push({x: x + (Math.random() - 0.5) * 30, y: waterLine,
                    vx: Math.cos(a) * s, vy: Math.sin(a) * s, r: 1.5 + Math.random() * 2.5});
      }
    }

    // A spark/rocket streak, plus its reflection in the lake: mirrored about
    // the horizon, squashed (the water is seen at a low angle), dimmer, and
    // wobbled sideways so it shimmers.
    function streak(x0, y0, x1, y1, color, width, alpha, now) {
      if (y1 > horizon) return;
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color; ctx.lineWidth = width;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      var ry0 = horizon + (horizon - y0) * 0.45, ry1 = horizon + (horizon - y1) * 0.45;
      if (ry1 < h) {
        var wob = Math.sin(now / 180 + ry1 / 9) * 4;
        ctx.globalAlpha = alpha * 0.3;
        ctx.lineWidth = width * 1.6;
        ctx.beginPath(); ctx.moveTo(x0 + wob, ry0); ctx.lineTo(x1 + wob, ry1); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    function drawScene(now, tint) {
      // sky
      var sky = ctx.createLinearGradient(0, 0, 0, horizon);
      sky.addColorStop(0, 'rgba(5, 9, 26,' + 0.92 * tint + ')');
      sky.addColorStop(1, 'rgba(24, 34, 68,' + 0.88 * tint + ')');
      ctx.fillStyle = sky; ctx.fillRect(0, 0, w, horizon);
      for (var i = 0; i < stars.length; i++) {
        var s = stars[i];
        ctx.fillStyle = 'rgba(255,255,240,' + tint * (0.45 + 0.4 * Math.sin(now / 400 + s.phase)) + ')';
        ctx.fillRect(s.x, s.y, s.r, s.r);
      }
      // lake
      var lake = ctx.createLinearGradient(0, horizon, 0, h);
      lake.addColorStop(0, 'rgba(22, 40, 74,' + 0.94 * tint + ')');
      lake.addColorStop(1, 'rgba(4, 12, 28,' + 0.97 * tint + ')');
      ctx.fillStyle = lake; ctx.fillRect(0, horizon, w, h - horizon);
      // gentle moving glints on the water
      ctx.strokeStyle = 'rgba(160, 190, 230,' + 0.18 * tint + ')';
      ctx.lineWidth = 1;
      for (var k = 0; k < 28; k++) {
        var gy = horizon + 6 + ((k * 37) % 100) / 100 * (h - horizon - 10);
        var gx = ((k * 211 + now * 0.012 * (1 + (k % 3))) % (w + 120)) - 60;
        var len = 20 + (k % 5) * 14 * (gy - horizon) / (h - horizon);
        ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(gx + len, gy); ctx.stroke();
      }
    }

    function drawShore(tint) {
      ctx.fillStyle = 'rgba(3, 7, 16,' + 0.97 * tint + ')';
      ctx.beginPath(); ctx.moveTo(0, horizon + 1);
      for (var i = 0; i < shore.length; i++) {
        var t = shore[i];
        ctx.lineTo(t.x - t.half, horizon - 6);
        ctx.lineTo(t.x, horizon - 6 - t.top);
        ctx.lineTo(t.x + t.half, horizon - 6);
      }
      ctx.lineTo(w, horizon - 6); ctx.lineTo(w, horizon + 1); ctx.closePath(); ctx.fill();
    }

    // The fish on its arc at time `elapsed`: rotated to follow its path,
    // mirrored when jumping left-to-right, hidden below the waterline (so
    // it emerges from the water), with a faint reflection underneath.
    function drawFish(elapsed, tint) {
      if (!fishImg.complete || !fishImg.naturalWidth) return;
      var size = Math.max(70, Math.min(140, h * 0.13));
      for (var i = 0; i < jumps.length; i++) {
        var j = jumps[i];
        var t = (elapsed - j.at) / j.dur;
        if (t >= 0 && !j.splashed[0]) { j.splashed[0] = true; splash(w * j.x0, 1); }
        if (t >= 1 && !j.splashed[1]) { j.splashed[1] = true; splash(w * j.x1, 1.4); }
        if (t < 0 || t > 1) continue;
        var peak = waterLine - h * 0.3;
        var x0 = w * j.x0, x1 = w * j.x1;
        // start and end a fish-length under water so it slides in and out
        var depth = size * 0.6;
        var x = x0 + (x1 - x0) * t;
        var y = waterLine + depth - (4 * (peak + depth) * t * (1 - t));
        var vx = (x1 - x0), vy = -4 * (peak + depth) * (1 - 2 * t);
        var heading = Math.atan2(vy, vx);
        var flip = x1 > x0;
        var head = flip ? Math.PI - FISH_HEAD_ANGLE : FISH_HEAD_ANGLE;
        var rot = heading - head;
        var aspect = fishImg.naturalHeight / fishImg.naturalWidth;

        var paint = function (alpha) {
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(x, y);
          ctx.rotate(rot);
          ctx.scale(flip ? -1 : 1, 1);
          ctx.drawImage(fishImg, -size / 2, -size * aspect / 2, size, size * aspect);
          ctx.restore();
        };
        // above the water
        ctx.save();
        ctx.beginPath(); ctx.rect(0, 0, w, waterLine); ctx.clip();
        paint(tint);
        ctx.restore();
        // reflection
        ctx.save();
        ctx.beginPath(); ctx.rect(0, waterLine, w, h - waterLine); ctx.clip();
        ctx.translate(0, 2 * waterLine); ctx.scale(1, -1);
        paint(0.25 * tint);
        ctx.restore();
      }
    }

    function drawSplashes(dt, tint) {
      for (var i = ripples.length - 1; i >= 0; i--) {
        var rp = ripples[i];
        rp.age += dt;
        var life = 1 - rp.age / 1600;
        if (life <= 0) { ripples.splice(i, 1); continue; }
        for (var ring = 0; ring < 3; ring++) {
          var rad = rp.age * 0.06 - ring * 14;
          if (rad <= 0) continue;
          ctx.strokeStyle = 'rgba(190, 215, 245,' + 0.55 * life * tint + ')';
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.ellipse(rp.x, waterLine + 3, rad, rad * 0.22, 0, 0, Math.PI * 2); ctx.stroke();
        }
      }
      ctx.fillStyle = 'rgba(210, 230, 255,' + 0.85 * tint + ')';
      for (var d = drops.length - 1; d >= 0; d--) {
        var p = drops[d];
        p.vy += gravity * 4 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt;
        if (p.y > waterLine + 4) { drops.splice(d, 1); continue; }
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
      }
    }

    function frame(now) {
      var dt = Math.min(now - last, 50);
      last = now;
      var elapsed = now - start;

      if (firstVolley) { launch(); launch(); launch(); firstVolley = false; }
      if (elapsed < duration && now >= nextLaunch) {
        launch();
        if (Math.random() < 0.5) launch();
        nextLaunch = now + 200 + Math.random() * 350;
      }

      // The whole night scene fades in, then out after the last launch.
      var tint = Math.min(1, elapsed / 600, Math.max(0, (duration + fadeOut - elapsed) / fadeOut));

      ctx.clearRect(0, 0, w, h);
      drawScene(now, tint);
      ctx.lineCap = 'round';

      for (var i = rockets.length - 1; i >= 0; i--) {
        var r = rockets[i];
        var ox = r.x, oy = r.y;
        r.x += r.vx * dt; r.y += r.vy * dt; r.vy += rocketGravity * dt;
        streak(ox, oy + 14, r.x, r.y, 'hsl(' + r.hue + ',100%,72%)', 2, 0.95 * tint, now);
        if (r.y <= r.targetY || r.vy >= 0) { explode(r); rockets.splice(i, 1); }
      }

      for (var j = sparks.length - 1; j >= 0; j--) {
        var p = sparks[j];
        var drag = Math.pow(0.9975, dt); p.vx *= drag; p.vy *= drag;
        p.vy += gravity * 0.6 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt;
        p.life -= p.decay * dt;
        if (p.life <= 0 || p.y > horizon) { sparks.splice(j, 1); continue; }
        // Each spark is a short streak along its velocity (about 60ms of
        // travel) so bursts read as trails, not specks.
        streak(p.x - p.vx * 60, p.y - p.vy * 60, p.x, p.y,
               'hsl(' + p.hue + ',100%,' + (55 + 20 * p.life) + '%)', 3, Math.sqrt(p.life) * tint, now);
      }

      drawShore(tint);
      drawFish(elapsed, tint);
      drawSplashes(dt, tint);

      var fishBusy = jumps.some(function (jp) { return elapsed < jp.at + jp.dur + 1600; });
      if (elapsed < duration + fadeOut || fishBusy) {
        requestAnimationFrame(frame);
      } else {
        window.removeEventListener('resize', resize);
        canvas.remove();
        if (banner) banner.remove();
        running = false;
      }
    }
    requestAnimationFrame(frame);
  };
})();
