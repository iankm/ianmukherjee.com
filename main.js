// Tiled Instagram grid: each photo wiggles on its own, and photos lean toward the cursor.
(() => {
  const canvas = document.getElementById('feed-canvas');
  const gl = canvas.getContext('webgl', {
    antialias: false,
    premultipliedAlpha: false,
  });
  if (!gl) return;

  // ---------- settings ----------
  const TILE_CSS = 180; // tile size in CSS px (tight grid)
  const SLOT_MAX = 512; // atlas slot resolution per image (shrinks if the GPU's texture limit needs it)
  let SLOT = 256;
  const MAX_IMAGES = 64;

  // Each square stays fixed; the photo inside it is zoomed in slightly and moves within the square.
  const ZOOM = 1; // how far each photo is zoomed in, leaving room to move inside its square
  const WIGGLE_MOVE = 0.01; // idle drift, as a fraction of the photo
  const WIGGLE_TURN = 0.01; // idle rotation, radians (~2 degrees)
  const WIGGLE_SPEED = 1.1; // idle wiggle speed

  const PULL_RADIUS = 2.6; // how far the mouse reaches, in squares
  const PULL_STRENGTH = 0.12; // how far a photo shifts toward the mouse (fraction of the photo, per square of distance)
  const PULL_ZOOM = 0.2; // extra zoom for the photos closest to the mouse

  const TINT = [0.45, 1.0, 0.55]; // green tint colour (multiplied over the photos)
  const TINT_AMOUNT = 0.6; // 0 = none, 1 = fully tinted

  const f3 = (n) => n.toFixed(4);

  // ---------- shaders ----------
  const vert = `
    attribute vec2 aPos;
    void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
  `;

  const frag = `
    precision highp float;
    uniform sampler2D uAtlas;
    uniform vec2  uRes;        // canvas size in device px
    uniform float uTime;
    uniform float uTile;       // tile size in device px
    uniform vec2  uAtlasGrid;  // atlas cols, rows
    uniform float uCount;      // number of images
    uniform vec2  uMouse;      // smoothed mouse, device px, y-down
    uniform float uPull;       // 0..1, eases in when the mouse enters

    float hash(vec2 c) { return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453); }

    void main() {
      vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
      vec2 cell = floor(p / uTile);
      vec2 local = fract(p / uTile) - 0.5; // position inside the fixed square, -0.5..0.5
      float cols = ceil(uRes.x / uTile) + 1.0;
      vec2 center = (cell + 0.5) * uTile;
      float h1 = hash(cell), h2 = hash(cell + 17.0), h3 = hash(cell + 41.0);

      // pull: the closer the square is to the mouse, the harder its photo leans toward it
      vec2 toMouse = (uMouse - center) / uTile;
      float d = length(toMouse);
      float f = exp(-(d * d) / ${f3(PULL_RADIUS * PULL_RADIUS)}) * uPull;
      vec2 shift = toMouse * ${f3(PULL_STRENGTH)} * f;
      float zoom = ${f3(ZOOM)} + ${f3(PULL_ZOOM)} * f;

      // idle wiggle, each photo on its own rhythm
      float t = uTime * ${f3(WIGGLE_SPEED)};
      shift += vec2(sin(t * (0.8 + h1) + h2 * 6.283),
                    cos(t * (0.7 + h2) + h3 * 6.283)) * ${f3(WIGGLE_MOVE)};
      float ang = sin(t * (0.9 + h3) + h1 * 6.283) * ${f3(WIGGLE_TURN)};

      // keep the photo covering its whole square: limit the shift to the spare margin
      float half_ = 0.5 / zoom;
      float margin = max(0.0, 0.5 - half_ * (abs(cos(ang)) + abs(sin(ang))));
      shift = clamp(shift, -margin, margin);

      // where this pixel lands on the photo
      float s = sin(ang), c = cos(ang);
      vec2 v = vec2(c * local.x - s * local.y, s * local.x + c * local.y) / zoom;
      vec2 bestLocal = clamp(v - shift + 0.5, 0.0, 1.0);
      vec2 bestCell = cell;

      // walk the feed in reading order across the grid
      float idx = mod(bestCell.x + bestCell.y * cols, uCount);
      idx = mod(idx + uCount, uCount);
      vec2 slot = vec2(mod(idx, uAtlasGrid.x), floor(idx / uAtlasGrid.x));

      vec2 inset = vec2(1.0 / 512.0);
      vec2 uv = (slot + inset + bestLocal * (1.0 - 2.0 * inset)) / uAtlasGrid;
      vec3 src = texture2D(uAtlas, uv).rgb;
      float lum = dot(src, vec3(0.299, 0.587, 0.114));
      vec3 col = vec3(lum); // black + white
      vec3 tinted = lum * vec3(${TINT.map(f3).join(', ')}) * 1.25;
      gl_FragColor = vec4(mix(col, tinted, ${f3(TINT_AMOUNT)}), 1.0);
    }
  `;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vert));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const aPos = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const U = {};
  [
    'uAtlas',
    'uRes',
    'uTime',
    'uTile',
    'uAtlasGrid',
    'uCount',
    'uMouse',
    'uPull',
  ].forEach((n) => (U[n] = gl.getUniformLocation(prog, n)));

  // ---------- atlas ----------
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  function placeholder(i) {
    const c = document.createElement('canvas');
    c.width = c.height = SLOT;
    const x = c.getContext('2d');
    const h = (210 + i * 37) % 360;
    const g = x.createLinearGradient(0, 0, SLOT, SLOT);
    g.addColorStop(0, `hsl(${h},70%,62%)`);
    g.addColorStop(1, `hsl(${(h + 40) % 360},75%,38%)`);
    x.fillStyle = g;
    x.fillRect(0, 0, SLOT, SLOT);
    x.fillStyle = `hsla(${(h + 180) % 360},80%,85%,.8)`;
    x.beginPath();
    x.arc(SLOT * 0.35 + (i % 3) * 30, SLOT * 0.4, SLOT * 0.22, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = 'rgba(0,0,0,.25)';
    x.fillRect(0, SLOT * 0.72, SLOT, SLOT * 0.06);
    return c;
  }

  function loadImage(src) {
    return new Promise((res) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => res(img);
      img.onerror = () => res(null);
      img.src = src;
    });
  }

  let atlasGrid = [1, 1];
  let count = 1;

  function buildAtlas(sources) {
    count = sources.length;
    const cols = Math.ceil(Math.sqrt(count));
    const rows = Math.ceil(count / cols);
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    SLOT = Math.min(SLOT_MAX, Math.floor(maxTex / Math.max(cols, rows)));
    atlasGrid = [cols, rows];
    const a = document.createElement('canvas');
    a.width = cols * SLOT;
    a.height = rows * SLOT;
    const x = a.getContext('2d');
    sources.forEach((img, i) => {
      // center-crop to square ("cover")
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const s = Math.min(w, h);
      x.drawImage(
        img,
        (w - s) / 2,
        (h - s) / 2,
        s,
        s,
        (i % cols) * SLOT,
        Math.floor(i / cols) * SLOT,
        SLOT,
        SLOT,
      );
    });
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, a);
  }

  buildAtlas(Array.from({ length: 9 }, (_, i) => placeholder(i)));

  const list = (window.FEED_IMAGES || []).slice(0, MAX_IMAGES);
  if (list.length) {
    Promise.all(list.map(loadImage)).then((imgs) => {
      const ok = imgs.filter(Boolean);
      if (!ok.length) return;
      try {
        buildAtlas(ok);
      } catch (e) {
        console.warn(
          "Couldn't upload images (open the site through a local server, not file://).",
          e,
        );
      }
    });
  }

  // ---------- sizing ----------
  let dpr = 1;
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  window.addEventListener('resize', resize);
  resize();

  // ---------- mouse ----------
  const mouse = { x: 0, y: 0, sx: 0, sy: 0, inside: false, pull: 0 };

  function pointer(e) {
    const r = canvas.getBoundingClientRect();
    mouse.x = (e.clientX - r.left) * dpr;
    mouse.y = (e.clientY - r.top) * dpr;
    if (!mouse.inside && mouse.pull < 0.01) {
      mouse.sx = mouse.x;
      mouse.sy = mouse.y;
    }
    mouse.inside = true;
  }
  canvas.addEventListener('pointermove', pointer);
  canvas.addEventListener('pointerdown', pointer);
  canvas.addEventListener('pointerleave', () => (mouse.inside = false));

  // ---------- loop ----------
  const t0 = performance.now();
  function frame(now) {
    // smoothed follower so tiles glide after the cursor rather than snap
    mouse.sx += (mouse.x - mouse.sx) * 0.12;
    mouse.sy += (mouse.y - mouse.sy) * 0.12;
    // ease the pull in when the mouse arrives, and let tiles settle back when it leaves
    mouse.pull += ((mouse.inside ? 1 : 0) - mouse.pull) * 0.06;

    gl.uniform1i(U.uAtlas, 0);
    gl.uniform2f(U.uRes, canvas.width, canvas.height);
    gl.uniform1f(U.uTime, (now - t0) / 1000);
    gl.uniform1f(U.uTile, TILE_CSS * dpr);
    gl.uniform2f(U.uAtlasGrid, atlasGrid[0], atlasGrid[1]);
    gl.uniform1f(U.uCount, count);
    gl.uniform2f(U.uMouse, mouse.sx, mouse.sy);
    gl.uniform1f(U.uPull, mouse.pull);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
