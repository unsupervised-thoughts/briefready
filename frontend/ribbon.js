/* Hero film ribbon: client messages on a strip that snakes around the headline.
   Path: in from the left above the headline, round the right side, behind the
   headline, round the left side, across the front at the bottom, out right.
   Two canvases sandwich the hero text so the strip can pass behind and in front. */
(() => {
  const hero = document.querySelector('.hero');
  if (!hero || matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const LINES = [
    'Hey, we need a clean website for our bakery. Something modern. Can you finish it by next month?',
    'Looking for a logo and a 5-page site for our dental clinic. Budget is flexible. Just make it look premium.',
    'We need an online store for 40 products. Payments by UPI and cards. My cousin said Shopify is easy.',
    'Can you build an app like Urban Company but for local plumbers? We can start small and see how it goes.',
    'Our landing page feels old. Please redesign it, keep the text, and launch it soon.',
    'We need 10 short reels a month. Simple edits, captions, and music. We pay per reel.',
    'Build a booking page for our yoga studio. Show three teachers, the class schedule, and WhatsApp reminders.',
    'Need a designer for a pitch deck. 12 slides. We have rough notes but no visuals. It is for an investor meeting on Friday.',
  ];
  const FONT = 'Anton';
  const SQUISH = 0.9;   // horizontal compression of the caps
  const SPEED = 190;    // px per second along the path
  const STEP = 4;       // slice length in px
  const FOG_STEPS = 14;
  const FOCAL = 1400;   // perspective distance
  const TILE = 2048;

  const [back, front] = ['back', 'front'].map((side) => {
    const c = document.createElement('canvas');
    c.className = `ribbon ribbon--${side}`;
    c.setAttribute('aria-hidden', 'true');
    hero.appendChild(c);
    return c.getContext('2d');
  });

  let W = 0, H = 0, dpr = 1, band = 80, path = [], length = 0, tiles = [], strip = 0;
  let travelled = 0, last = 0, raf = 0, visible = true;

  function buildStrip() {
    const size = band * 0.68;
    const font = `${size}px ${FONT}, Impact, sans-serif`;
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = font;
    const runs = [];
    let x = band * 0.5;
    const push = (text, color) => {
      const w = probe.measureText(text).width * SQUISH;
      runs.push({ text, color, x, w });
      x += w;
    };
    LINES.forEach((line) => { push(line.toUpperCase(), '#efe6d8'); push(' | ', '#f26a2c'); });
    strip = Math.ceil(x);

    tiles = [];
    const hole = band * 0.075;
    const pitch = hole * 2.6;
    for (let start = 0; start < strip; start += TILE) {
      const c = document.createElement('canvas');
      c.width = (TILE + STEP * 2) * dpr;
      c.height = Math.ceil(band * dpr);
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      g.translate(-start, 0);
      g.fillStyle = '#1b1613';
      g.fillRect(start, 0, TILE + STEP * 2, band);
      g.font = font;
      g.textBaseline = 'middle';
      runs.forEach((r) => {
        if (r.x > start + TILE + STEP * 2 || r.x + r.w < start) return;
        g.save();
        g.translate(r.x, band * 0.53);
        g.scale(SQUISH, 1);
        g.fillStyle = r.color;
        g.fillText(r.text, 0, 0);
        g.restore();
      });
      // sprocket holes are punched through, so the page shows in them
      for (let h = Math.floor(start / pitch) * pitch; h < start + TILE + STEP * 2; h += pitch) {
        g.clearRect(h, band * 0.045, hole * 1.3, hole);
        g.clearRect(h, band * 0.955 - hole, hole * 1.3, hole);
      }
      tiles.push(c);
    }
  }

  // Catmull-Rom through the control points, resampled every STEP px.
  function buildPath() {
    const origin = hero.getBoundingClientRect();
    const box = (sel) => {
      const r = hero.querySelector(sel).getBoundingClientRect();
      return { top: r.top - origin.top, mid: r.top - origin.top + r.height / 2, bottom: r.bottom - origin.top };
    };
    const title = box('h1');
    const head = box('.hero-head');
    const top = Math.max(band * 0.55, box('.hero-badge').top - band * 0.95);
    const mid = title.mid;
    const low = head.bottom + band * 0.3;
    const d = Math.min(1, W / 1100); // shallower depth on narrow screens

    const P = [
      [-0.30, top + 30, 0], [-0.08, top - 6, 20], [0.20, top + 16, 30],
      [0.48, top - 12, 0], [0.76, top + 14, 20],
      [0.93, top + 50, 0], [0.97, (top + mid) / 2 + 40, -110], [0.83, mid + 12, -240],
      [0.60, mid - 14, -330], [0.38, mid + 22, -330], [0.17, mid + 4, -240],
      [0.03, mid + 60, -100], [0.02, (mid + low) / 2 + 30, 70], [0.15, low - 26, 170],
      [0.38, low + 18, 210], [0.62, low - 22, 190], [0.82, low + 20, 130],
      [1.02, low - 8, 60], [1.32, low + 10, 0],
    ].map(([x, y, z]) => [x * W, y, z * d]);
    // narrow screens: flatten the small waves and push the side loops off the text
    if (W < 700) {
      [[0, 5, top], [7, 11, mid], [13, 19, low]].forEach(([from, to, level]) => {
        for (let i = from; i < to; i++) P[i][1] = level + (P[i][1] - level) * 0.25;
      });
      P.forEach((p) => { p[0] = W / 2 + (p[0] - W / 2) * 1.1; });
    }

    const dense = [];
    for (let i = 1; i < P.length - 2; i++) {
      const [a, b, c, e] = [P[i - 1], P[i], P[i + 1], P[i + 2]];
      for (let j = 0; j < 80; j++) {
        const t = j / 80, t2 = t * t, t3 = t2 * t;
        dense.push([0, 1, 2].map((k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t
          + (2 * a[k] - 5 * b[k] + 4 * c[k] - e[k]) * t2
          + (3 * b[k] - a[k] - 3 * c[k] + e[k]) * t3)));
      }
    }

    const points = [dense[0]];
    let carry = 0;
    for (let i = 1; i < dense.length; i++) {
      const a = dense[i - 1], b = dense[i];
      const seg = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      let at = STEP - carry;
      for (; at <= seg; at += STEP) points.push([0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * (at / seg)));
      carry = seg - (at - STEP);
    }

    // Ribbon edges: width runs "down", squared off against the direction of travel.
    path = points.map((p, i) => {
      const a = points[Math.max(0, i - 1)], b = points[Math.min(points.length - 1, i + 1)];
      const n = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1;
      const t = [0, 1, 2].map((k) => (b[k] - a[k]) / n);
      const w = [-t[1] * t[0], 1 - t[1] * t[1], -t[1] * t[2]];
      const m = Math.hypot(...w) || 1;
      const edge = (side) => {
        const q = [0, 1, 2].map((k) => p[k] + (w[k] / m) * side * band / 2);
        const s = FOCAL / (FOCAL - q[2]);
        return [W / 2 + (q[0] - W / 2) * s, mid + (q[1] - mid) * s];
      };
      return { up: edge(-1), down: edge(1), z: p[2] };
    });
    length = (path.length - 1) * STEP;
  }

  function draw() {
    const tail = travelled - strip; // path distance where the text starts
    const slices = [];
    const first = Math.max(0, Math.ceil(tail / STEP));
    const end = Math.min(path.length - 1, Math.floor(travelled / STEP));
    for (let i = first; i < end; i++) slices.push(i);
    slices.sort((a, b) => path[a].z - path[b].z);

    for (const g of [back, front]) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, g.canvas.width, g.canvas.height);
    }
    const haze = Array.from({ length: FOG_STEPS }, () => new Path2D());
    const over = STEP + 1.2; // slight overlap hides seams
    for (const i of slices) {
      const a = path[i], b = path[i + 1];
      const u = i * STEP - tail;
      const n = Math.floor(u / TILE);
      const tile = tiles[n];
      if (!tile) continue;
      const g = a.z < 0 ? back : front;
      // Fit the slice to the average of both edges, so curves spread the error
      // evenly instead of fraying along the bottom.
      const xx = (b.up[0] - a.up[0] + b.down[0] - a.down[0]) / 2 / STEP;
      const xy = (b.up[1] - a.up[1] + b.down[1] - a.down[1]) / 2 / STEP;
      const yx = (a.down[0] - a.up[0] + b.down[0] - b.up[0]) / 2 / band;
      const yy = (a.down[1] - a.up[1] + b.down[1] - b.up[1]) / 2 / band;
      const ox = (a.up[0] + b.up[0] + a.down[0] + b.down[0]) / 4 - (xx * STEP + yx * band) / 2;
      const oy = (a.up[1] + b.up[1] + a.down[1] + b.down[1]) / 4 - (xy * STEP + yy * band) / 2;
      g.setTransform(dpr * xx, dpr * xy, dpr * yx, dpr * yy, dpr * ox, dpr * oy);
      g.drawImage(tile, (u - n * TILE) * dpr, 0, over * dpr, tile.height, 0, 0, over, band);

      const level = Math.round(Math.min(1, Math.max(0, -a.z / 260)) * (FOG_STEPS - 1));
      if (level) {
        const quad = haze[level];
        quad.moveTo(...a.up);
        quad.lineTo(...b.up);
        quad.lineTo(...b.down);
        quad.lineTo(...a.down);
        quad.closePath();
      }
    }

    // Depth fade: the far side melts toward the page so the headline stays readable.
    // One fill per depth level, so it stays cheap and never stacks into stripes.
    back.setTransform(dpr, 0, 0, dpr, 0, 0);
    back.globalCompositeOperation = 'source-atop';
    haze.forEach((quad, level) => {
      back.fillStyle = `rgba(228, 224, 209, ${0.86 * level / (FOG_STEPS - 1)})`;
      back.fill(quad);
    });
    back.globalCompositeOperation = 'source-over';
  }

  function tick(now) {
    travelled += Math.min(50, now - (last || now)) / 1000 * SPEED;
    last = now;
    if (travelled > length + strip) travelled = 0; // tail has left: run it again
    draw();
    raf = requestAnimationFrame(tick);
  }

  function run() {
    cancelAnimationFrame(raf);
    last = 0;
    if (visible && W && tiles.length) raf = requestAnimationFrame(tick);
  }

  function layout() {
    W = hero.clientWidth;
    H = hero.clientHeight;
    if (!W) return run();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const g of [back, front]) {
      g.canvas.width = W * dpr;
      g.canvas.height = H * dpr;
    }
    const next = Math.round(Math.min(104, Math.max(38, W * 0.068)));
    if (next !== band || !tiles.length) {
      band = next;
      buildStrip();
    }
    buildPath();
    if (!travelled) travelled = length * 0.55; // open with the strip already on screen
    run();
  }

  document.fonts.load(`80px ${FONT}`).finally(() => {
    new ResizeObserver(layout).observe(hero);
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      run();
    }).observe(hero);
  });

  window.heroRibbon = { seek(px) { travelled = px; draw(); } };
})();
