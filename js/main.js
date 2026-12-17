import * as THREE from 'three';

const gsap = window.gsap;
const ScrollTrigger = window.ScrollTrigger;
gsap.registerPlugin(ScrollTrigger);

/* ------------------------------------------------------------------ */
/* config                                                               */
/* ------------------------------------------------------------------ */
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = matchMedia('(pointer: fine)').matches;

// Scroll-progress windows (0..1 across the film) for each chapter.
const CHAPTERS = [
  { in: 0.095, out: 0.185, side: 'left' },
  { in: 0.215, out: 0.350, side: 'right' },
  { in: 0.380, out: 0.505, side: 'left' },
  { in: 0.540, out: 0.750, side: 'left' },
  { in: 0.800, out: null,  side: 'left' },
];

const $ = (s, c = document) => c.querySelector(s);
const $$ = (s, c = document) => [...c.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

document.body.classList.add('is-loading');

/* ------------------------------------------------------------------ */
/* smooth scroll (Lenis) wired into GSAP                                */
/* ------------------------------------------------------------------ */
let lenis = null;
if (window.Lenis && !reduceMotion) {
  // no wheel smoothing at all: scrolling is 1:1 with your hand (Lenis only handles anchor jumps)
  lenis = new window.Lenis({ duration: 1.2, easing: (t) => 1 - Math.pow(1 - t, 3), smoothWheel: false });
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  lenis.stop();
}
const scrollToY = (y, opts = {}) => {
  if (lenis) lenis.scrollTo(y, { duration: 1.6, ...opts });
  else window.scrollTo({ top: y, behavior: reduceMotion ? 'auto' : 'smooth' });
};

/* ------------------------------------------------------------------ */
/* helpers: text splitting                                              */
/* ------------------------------------------------------------------ */
function splitChars(el) {
  const text = el.textContent;
  el.textContent = '';
  const mask = document.createElement('span');
  mask.className = 'line-mask';
  [...text].forEach((ch) => {
    const s = document.createElement('span');
    s.className = 'char';
    s.textContent = ch === ' ' ? ' ' : ch;
    mask.appendChild(s);
  });
  el.appendChild(mask);
  return $$('.char', el);
}
function splitWords(el) {
  const words = el.textContent.trim().split(/\s+/);
  el.textContent = '';
  return words.map((w, i) => {
    const s = document.createElement('span');
    s.className = 'w';
    s.textContent = w + (i < words.length - 1 ? ' ' : '');
    el.appendChild(s);
    return s;
  });
}

/* ------------------------------------------------------------------ */
/* frames: the footage, played by scroll                                */
/* ------------------------------------------------------------------ */
const FRAME_COUNT = 492;
// Phones held upright only ever show the middle of each frame, so they get a lighter set
// cropped to that middle (half the bytes). Everything else gets the full-width frames.
const PHONE_PORTRAIT_MQ = matchMedia('(max-width: 767px) and (max-aspect-ratio: 3/4)');
const PORTRAIT_PHONE = PHONE_PORTRAIT_MQ.matches;
// Turning the phone sideways (or back) needs the other frame set, so reload once to get it.
// This must NOT react to the on-screen keyboard or the browser toolbar, which also change the
// viewport's shape: only a real rotation (or a phone page suddenly becoming desktop-wide) counts.
let swapTimer = 0;
const wantsOtherSet = () => PHONE_PORTRAIT_MQ.matches !== PORTRAIT_PHONE;
const typing = () => /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName);
const checkSwap = (needWide) => {
  clearTimeout(swapTimer);
  swapTimer = setTimeout(() => {
    if (typing() || !wantsOtherSet()) return;
    if (needWide && !(PORTRAIT_PHONE && innerWidth >= 900)) return;
    location.reload();
  }, 500);
};
if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', () => checkSwap(false));
else addEventListener('orientationchange', () => checkSwap(false));
addEventListener('resize', () => checkSwap(true)); // width never changes with a keyboard; only a real window resize passes
// Big screens on a decent connection get the sharp 2560x1440 frames; slow or data-saving
// connections and mid-size screens get the standard 1280x720 set.
const conn = navigator.connection;
const SLOW_NET = !!conn && (conn.saveData || /(^|-)(2g|3g)$/.test(conn.effectiveType || ''));
const HD_FRAMES = !PORTRAIT_PHONE && innerWidth >= 1000 && !SLOW_NET;
const FRAME_DIR = PORTRAIT_PHONE ? 'frames-m' : HD_FRAMES ? 'frames-hd' : 'frames';
const framePath = (i) => `${FRAME_DIR}/frame_${String(i).padStart(4, '0')}.webp`;
const IMG = (n) => `images/s${String(n).padStart(3, '0')}.webp`; // stills used for menu previews

const loaderBar = $('#loaderBar');
const loaderPct = $('#loaderPct');
const pctState = { v: 0 };

function setLoadProgress(p) {
  gsap.to(pctState, {
    v: p, duration: 0.4, overwrite: true, ease: 'power2.out',
    onUpdate: () => {
      loaderBar.style.transform = `scaleX(${pctState.v})`;
      loaderPct.textContent = String(Math.round(pctState.v * 100)).padStart(2, '0');
    },
  });
}

// The page opens once the first frames are in; the other ~470 stream in behind it,
// always nearest to wherever the playhead is, so first load stays fast.
const FIRST_FRAMES = 16;
const frameReady = new Uint8Array(FRAME_COUNT);
let playheadHint = 0;

// closest frame that has actually arrived (looks backwards first, so you never see the future early)
function nearestReady(i) {
  if (frameReady[i]) return i;
  for (let d = 1; d < FRAME_COUNT; d++) {
    if (i - d >= 0 && frameReady[i - d]) return i - d;
    if (i + d < FRAME_COUNT && frameReady[i + d]) return i + d;
  }
  return 0;
}

async function preloadFrames() {
  const imgs = Array.from({ length: FRAME_COUNT }, () => new Image());
  const started = new Uint8Array(FRAME_COUNT);
  let firstDone = 0;
  let resolveFirst;
  const firstReady = new Promise((r) => { resolveFirst = r; });

  const pickNext = () => {
    for (let k = 0; k < FIRST_FRAMES; k++) if (!started[k]) return k; // opening frames first
    for (let i = playheadHint; i < FRAME_COUNT; i++) if (!started[i]) return i; // then ahead of the playhead
    for (let i = playheadHint - 1; i >= 0; i--) if (!started[i]) return i;      // then behind it
    return -1;
  };

  const worker = async () => {
    for (;;) {
      const i = pickNext();
      if (i < 0) return;
      started[i] = 1;
      await new Promise((res) => {
        const im = imgs[i];
        im.decoding = 'async';
        let tries = 0;
        im.onload = () => { frameReady[i] = 1; res(); };
        // a flaky mobile connection (or a brief server hiccup) shouldn't leave a hole: retry twice
        im.onerror = () => {
          if (tries++ < 2) setTimeout(() => { im.src = `${framePath(i + 1)}?retry=${tries}`; }, 600 * tries);
          else res();
        };
        im.src = framePath(i + 1);
      });
      if (i < FIRST_FRAMES && ++firstDone >= FIRST_FRAMES) resolveFirst();
      if (i < FIRST_FRAMES) setLoadProgress(firstDone / FIRST_FRAMES);
    }
  };
  for (let w = 0; w < 8; w++) worker(); // keeps running after the page opens
  await firstReady;
  return imgs;
}

/* ------------------------------------------------------------------ */
/* Three.js: shader frame-player (cross-faded frames)                   */
/* ------------------------------------------------------------------ */
function createStage(imgs) {
  const stage = $('#stage');
  const canvas = $('#gl');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.autoClear = false;
  renderer.setClearColor(0x120d09, 1);

  // --- background plane that plays the frames ---
  const bgScene = new THREE.Scene();
  const bgCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // One texture. Frames are decoded ahead of the playhead into ImageBitmaps (off the main
  // thread) so large HD frames never stall scrolling. A bitmap can't be flipped on upload,
  // so the shader flips it instead.
  let USE_BITMAP = typeof createImageBitmap === 'function';
  const tex = new THREE.Texture();
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = !USE_BITMAP;

  const first = imgs[0];
  const bgMat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: tex },
      uFlip: { value: USE_BITMAP ? 1 : 0 },
      uRes: { value: new THREE.Vector2(1, 1) },
      uAspect: { value: (first.naturalWidth || 1280) / (first.naturalHeight || 720) },
      uPar: { value: new THREE.Vector2(0, 0) },
      uCam: { value: new THREE.Vector3(1.05, 0, 0) }, // zoom, pan x, pan y (driven by scroll)
      uFade: { value: 0 },
    },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }
    `,
    fragmentShader: /* glsl */`
      precision highp float;
      uniform sampler2D uTex;
      uniform vec3 uCam;
      uniform vec2 uRes, uPar;
      uniform float uAspect, uFlip, uFade;
      varying vec2 vUv;

      vec2 cover(vec2 uv){
        float ra = uRes.x / uRes.y;
        vec2 s = ra > uAspect ? vec2(1., uAspect / ra) : vec2(ra / uAspect, 1.);
        return (uv - .5) * s + .5;
      }
      void main(){
        float ra = uRes.x / uRes.y;

        // scroll-driven camera (push-in and drift) + very slight mouse parallax
        vec2 uv = (vUv - .5) / uCam.x + .5 + uCam.yz + uPar;
        vec2 cuv = cover(uv);
        if (uFlip > .5) cuv.y = 1. - cuv.y;

        vec3 col = texture2D(uTex, cuv).rgb;

        // soft vignette only: no tint, no glow, no colour fringing
        float v = smoothstep(1.25, .3, length((vUv - .5) * vec2(ra * .8, 1.)));
        col *= mix(.62, 1., v);

        col *= uFade;
        gl_FragColor = vec4(col, 1.);
      }
    `,
    depthTest: false, depthWrite: false,
  });
  bgScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgMat));

  // --- fallback: if the images can't be used as WebGL textures (for example when the page
  // runs in a cross-origin sandbox), draw the very same frames with a 2D canvas instead ---
  const tainted = (img) => {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 1;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, 1, 1); x.getImageData(0, 0, 1, 1);
      return false;
    } catch (e) { return true; }
  };
  let mode = tainted(imgs[0]) || /[?&]canvas2d\b/.test(location.search) ? '2d' : 'gl';
  let c2d = null, ctx2d = null;
  function size2D() {
    if (!c2d) return;
    const dpr = Math.min(devicePixelRatio, 1.5);
    c2d.width = Math.round(W * dpr); c2d.height = Math.round(H * dpr);
  }
  function enter2D() {
    mode = '2d';
    canvas.style.display = 'none';
    c2d = document.createElement('canvas');
    c2d.setAttribute('aria-hidden', 'true');
    c2d.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:0;opacity:0';
    stage.insertBefore(c2d, canvas);
    ctx2d = c2d.getContext('2d');
    size2D();
  }
  function draw2D(img, cam, fade) {
    const cw = c2d.width, ch = c2d.height, iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || !ih) return;
    const ir = iw / ih, cr = cw / ch;
    let sw = cr > ir ? iw : ih * cr;
    let sh = cr > ir ? iw / cr : ih;
    sw /= cam.x; sh /= cam.x;
    const sx = clamp((iw - sw) / 2 + cam.y * iw, 0, iw - sw);
    const sy = clamp((ih - sh) / 2 - cam.z * ih, 0, ih - sh);
    ctx2d.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
    const g = ctx2d.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.25, cw / 2, ch / 2, Math.max(cw, ch) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.38)');
    ctx2d.fillStyle = g; ctx2d.fillRect(0, 0, cw, ch);
    c2d.style.opacity = fade;
  }

  // --- sizing ---
  let W = 1, H = 1;
  function resize() {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (w === W && h === H) return; // toolbars sliding in and out fire resize constantly on phones
    W = w; H = h;
    renderer.setSize(W, H, false);
    bgMat.uniforms.uRes.value.set(W * renderer.getPixelRatio(), H * renderer.getPixelRatio());
    size2D();
  }
  resize();
  if (mode === '2d') enter2D();
  addEventListener('resize', resize);

  // --- pointer ---
  const mouse = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
  stage.addEventListener('pointermove', (e) => {
    const r = stage.getBoundingClientRect();
    mouse.tx = (e.clientX - r.left) / r.width;
    mouse.ty = 1 - (e.clientY - r.top) / r.height;
  });

  // --- state ---
  const state = { target: 0, cur: 0, idx: 0, visible: true, fade: 0 };
  const hudFrame = $('#hudFrame');
  const hudEl = hudFrame.closest('.hud');
  let isBuffering = false;

  const bitmaps = new Map();   // frame index -> decoded ImageBitmap (a small window around the playhead)
  const pending = new Set();
  let bitmapFails = 0;         // if the browser can't make bitmaps, frames go straight from the <img>
  let waitFrom = 0;            // when we started waiting for the current frame's bitmap
  let centre = 0;
  let a0 = -1;                 // frame currently on screen
  const wantBitmap = (i) => {
    if (i < 0 || i >= FRAME_COUNT || !frameReady[i] || bitmaps.has(i) || pending.has(i)) return;
    pending.add(i);
    createImageBitmap(imgs[i]).then((bmp) => {
      pending.delete(i);
      if (i < centre - 8 || i > centre + 14) bmp.close(); else bitmaps.set(i, bmp);
    }).catch(() => { pending.delete(i); bitmapFails++; });
  };
  function pumpBitmaps(a) {
    centre = a;
    for (let d = 0; d <= 10; d++) { wantBitmap(a + d); if (d <= 4) wantBitmap(a - d); }
    for (const [k, bmp] of bitmaps) if (k < a - 6 || k > a + 12) { bmp.close(); bitmaps.delete(k); }
  }

  // show exactly frame a (whole frames only, no blending between them)
  function setPlayhead(a) {
    a = clamp(Math.round(a), 0, FRAME_COUNT - 1);
    if (a !== a0) {
      let src = null, isBmp = false;
      if (USE_BITMAP) {
        pumpBitmaps(a);
        const bmp = bitmaps.get(a);
        if (bmp) { src = bmp; isBmp = true; waitFrom = 0; }
        else {
          // still decoding: keep the previous frame for a moment. If it is taking too long (or the
          // browser can't make bitmaps at all), upload the <img> itself instead of freezing.
          const now = performance.now();
          if (!waitFrom) waitFrom = now;
          const im = imgs[a];
          if ((bitmapFails >= 3 || now - waitFrom > 120) && im.complete && im.naturalWidth) { src = im; waitFrom = 0; }
          else return;
        }
      } else {
        src = imgs[a];
      }
      tex.flipY = !isBmp;                 // a bitmap can't be flipped on upload, an <img> can
      bgMat.uniforms.uFlip.value = isBmp ? 1 : 0;
      tex.image = src;
      tex.needsUpdate = true;
      a0 = a;
      state.idx = a;
      hudFrame.textContent = String(a + 1).padStart(4, '0');
    } else if (USE_BITMAP) {
      pumpBitmaps(a);
    }
  }

  function render(_t, dtMs) {
    if (!state.visible) return;
    const dt = Math.min(dtMs, 64) / 1000;

    // tightly coupled to the scroll: it follows your hand and settles almost at once,
    // so the page never keeps "playing" on its own
    const k = 1 - Math.exp(-dt * (reduceMotion ? 60 : 45));
    const diff = state.target - state.cur;
    state.cur += Math.abs(diff) < 0.5 ? diff : diff * k;
    const want = Math.round(clamp(state.cur, 0, FRAME_COUNT - 1));
    playheadHint = want;           // tells the loader which frames to fetch next
    const shown = nearestReady(want);
    setPlayhead(shown); // show the closest frame that has arrived
    const buffering = Math.abs(shown - want) > 8;
    if (buffering !== isBuffering) { isBuffering = buffering; hudEl.classList.toggle('is-buffering', buffering); }

    // camera also steps frame by frame, so nothing ever glides between frames
    const pr = Math.round(state.cur) / (FRAME_COUNT - 1);
    const TAU = Math.PI * 2;
    bgMat.uniforms.uCam.value.set(
      1.07 + 0.05 * Math.sin(pr * TAU * 2.5),
      0.014 * Math.sin(pr * TAU * 1.5),
      0.009 * Math.cos(pr * TAU * 2),
    );

    mouse.x += (mouse.tx - mouse.x) * (1 - Math.exp(-dt * 3));
    mouse.y += (mouse.ty - mouse.y) * (1 - Math.exp(-dt * 3));

    const u = bgMat.uniforms;
    const par = finePointer && !reduceMotion ? 1 : 0;
    u.uPar.value.set((mouse.x - 0.5) * -0.010 * par, (mouse.y - 0.5) * -0.007 * par);
    u.uFade.value = state.fade;

    if (mode === 'gl') {
      try {
        renderer.clear();
        renderer.render(bgScene, bgCam);
      } catch (e) {
        console.warn('WebGL texture upload blocked; switching to the 2D canvas', e);
        enter2D();
      }
    }
    if (mode === '2d') draw2D(imgs[state.idx] || imgs[0], u.uCam.value, state.fade);
  }
  gsap.ticker.add(render);

  return {
    state,
    setTarget(p) { state.target = p * (FRAME_COUNT - 1); },
    setVisible(v) { state.visible = v; },
    fadeIn() { return gsap.to(state, { fade: 1, duration: 1.6, ease: 'power2.out' }); },
  };
}

/* ------------------------------------------------------------------ */
/* film choreography (chapters, HUD, rail)                              */
/* ------------------------------------------------------------------ */
function initFilm(engine) {
  const film = $('#film');
  const hero = $('#hero');
  const hint = $('#scrollhint');
  const chapters = $$('.chapter');
  const railBtns = $$('#rail button');
  const hudBar = $('#hudBar');
  const badge = $('#badge');

  // one scrubbed timeline covers the whole film (duration = 1 = 100% progress)
  const tl = gsap.timeline({ defaults: { ease: 'none' }, scrollTrigger: { trigger: film, start: 'top top', end: 'bottom bottom', scrub: 0.3 } });
  tl.to([hero, hint], { autoAlpha: 0, y: -50, duration: 0.03 }, 0.045);
  tl.to(hero.querySelector('.hero__title'), { scale: 1.12, duration: 0.09 }, 0);

  chapters.forEach((ch, i) => {
    const c = CHAPTERS[i];
    const kids = [...ch.children];
    tl.fromTo(kids, { autoAlpha: 0, y: 46 }, { autoAlpha: 1, y: 0, duration: 0.032, stagger: 0.007, ease: 'power2.out' }, c.in);
    if (c.out) tl.to(kids, { autoAlpha: 0, y: -34, duration: 0.026, stagger: 0.004, ease: 'power1.in' }, c.out);
  });
  tl.to({}, { duration: 0 }, 1); // pad to exactly 1

  let active = -1;
  ScrollTrigger.create({
    trigger: film, start: 'top top', end: 'bottom bottom',
    onUpdate(self) {
      const p = self.progress;
      engine.setTarget(p);
      hudBar.style.transform = `scaleX(${p})`;
      gsap.set(badge, { rotation: p * 540 });

      // which chapter is "current" (also decides the readable-side shade)
      let a = -1;
      CHAPTERS.forEach((c, i) => { if (p >= c.in - 0.01 && (c.out === null || p < c.out + 0.02)) a = i; });
      if (a !== active) {
        active = a;
        railBtns.forEach((b, i) => b.classList.toggle('is-active', i === a));
        film.dataset.side = a >= 0 ? CHAPTERS[a].side : 'none';
      }
    },
  });
  ScrollTrigger.create({
    trigger: film, start: 'top bottom', end: 'bottom top',
    onToggle: (s) => engine.setVisible(s.isActive),
  });

  // rail → jump to chapter
  railBtns.forEach((b) => b.addEventListener('click', () => {
    const i = +b.dataset.goto;
    const range = film.offsetHeight - innerHeight;
    scrollToY(film.offsetTop + range * (CHAPTERS[i].in + 0.06));
  }));
}

/* ------------------------------------------------------------------ */
/* loader exit + hero intro                                             */
/* ------------------------------------------------------------------ */
function intro(engine) {
  const loader = $('#loader');
  const titleLines = $$('.hero__title [data-split]');
  const chars = titleLines.flatMap(splitChars);
  const heroBits = [$('.hero .eyebrow'), $('.hero__sub'), $('#scrollhint')];

  gsap.set(chars, { yPercent: 115, rotate: 6 });
  gsap.set(heroBits, { autoAlpha: 0, y: 20 });
  gsap.set('.nav', { yPercent: -100 });

  const tl = gsap.timeline({
    onComplete() {
      document.body.classList.remove('is-loading');
      if (lenis) lenis.start();
      ScrollTrigger.refresh();
    },
  });
  tl.to('.loader__inner', { autoAlpha: 0, y: -20, duration: 0.5, ease: 'power2.in' }, 0.1)
    .add(engine.fadeIn(), 0.2)
    .to(loader, { yPercent: -100, duration: 1.1, ease: 'expo.inOut' }, 0.45)
    .to(chars, { yPercent: 0, rotate: 0, duration: 1.3, ease: 'expo.out', stagger: 0.045 }, 1.05)
    .to(heroBits, { autoAlpha: 1, y: 0, duration: 1, ease: 'power3.out', stagger: 0.12 }, 1.4)
    .to('.nav', { yPercent: 0, duration: 1, ease: 'expo.out' }, 1.5)
    .set(loader, { display: 'none' });
}

/* ------------------------------------------------------------------ */
/* nav, overlay, anchors                                                */
/* ------------------------------------------------------------------ */
function initNav() {
  const nav = $('#nav');
  const toggle = $('#navToggle');
  const overlay = $('#overlay');

  let last = 0;
  ScrollTrigger.create({
    start: 0, end: 'max',
    onUpdate(self) {
      const y = self.scroll();
      nav.classList.toggle('is-scrolled', y > 40);
      const filmEnd = $('#film').offsetTop + $('#film').offsetHeight - innerHeight;
      nav.classList.toggle('is-glass', y > filmEnd + 40);
      nav.classList.toggle('is-hidden', y > last && y > 600 && !overlay.classList.contains('is-open'));
      last = y;
    },
  });

  const setOverlay = (open) => {
    overlay.classList.toggle('is-open', open);
    overlay.setAttribute('aria-hidden', String(!open));
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    if (lenis) open ? lenis.stop() : lenis.start();
  };
  toggle.addEventListener('click', () => setOverlay(!overlay.classList.contains('is-open')));

  $$('a[href^="#"]').forEach((a) => a.addEventListener('click', (e) => {
    const id = a.getAttribute('href');
    const el = id === '#top' ? document.body : $(id);
    if (!el) return;
    e.preventDefault();
    setOverlay(false);
    scrollToY(id === '#top' || id === '#film' ? 0 : el.getBoundingClientRect().top + scrollY, { duration: 1.8 });
  }));
  $('#toTop').addEventListener('click', () => scrollToY(0, { duration: 2.2 }));
}

/* ------------------------------------------------------------------ */
/* cursor + magnetic buttons                                            */
/* ------------------------------------------------------------------ */
function initCursor() {
  if (!finePointer) return;
  const ring = $('#cursor');
  const dot = $('#cursorDot');
  const label = $('#cursorLabel');
  document.documentElement.classList.add('cursor-active');

  const rx = gsap.quickTo(ring, 'x', { duration: 0.5, ease: 'power3' });
  const ry = gsap.quickTo(ring, 'y', { duration: 0.5, ease: 'power3' });
  const dx = gsap.quickTo(dot, 'x', { duration: 0.1, ease: 'power3' });
  const dy = gsap.quickTo(dot, 'y', { duration: 0.1, ease: 'power3' });

  addEventListener('pointermove', (e) => {
    rx(e.clientX); ry(e.clientY); dx(e.clientX); dy(e.clientY);
    ring.classList.add('is-on'); dot.classList.add('is-on');
  });
  document.addEventListener('pointerleave', () => { ring.classList.remove('is-on'); dot.classList.remove('is-on'); });

  const sel = 'a, button, [data-cursor], .item, input, select';
  document.addEventListener('pointerover', (e) => {
    const t = e.target.closest(sel);
    if (!t) return;
    ring.classList.add('is-hover');
    const txt = t.dataset.cursor;
    if (txt) { label.textContent = txt; ring.classList.add('has-label'); }
  });
  document.addEventListener('pointerout', (e) => {
    if (!e.target.closest(sel)) return;
    ring.classList.remove('is-hover', 'has-label');
  });

  // magnetic pull
  $$('.magnetic').forEach((el) => {
    const qx = gsap.quickTo(el, 'x', { duration: 0.6, ease: 'elastic.out(1, 0.5)' });
    const qy = gsap.quickTo(el, 'y', { duration: 0.6, ease: 'elastic.out(1, 0.5)' });
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      qx((e.clientX - (r.left + r.width / 2)) * 0.3);
      qy((e.clientY - (r.top + r.height / 2)) * 0.4);
    });
    el.addEventListener('pointerleave', () => { qx(0); qy(0); });
  });
}

/* ------------------------------------------------------------------ */
/* hero: "kaapi" cycling through Tamil, Telugu, Kannada, Malayalam      */
/* ------------------------------------------------------------------ */
function initLangs() {
  const words = $$('#langs .langs__w');
  if (!words.length || reduceMotion) return;
  const steps = words.length - 1; // last word duplicates the first for a seamless loop
  const tl = gsap.timeline({ repeat: -1 });
  for (let i = 1; i <= steps; i++) {
    tl.to(words, { yPercent: -100 * i, duration: 0.9, ease: 'expo.inOut' }, i === 1 ? '+=1.6' : '+=1.4');
  }
  tl.set(words, { yPercent: 0 }, '+=1.4');
}

/* ------------------------------------------------------------------ */
/* kolam: lines draw themselves as the section scrolls into view        */
/* ------------------------------------------------------------------ */
function initKolam() {
  $$('[data-kolam]').forEach((host) => {
    const petals = Array.from({ length: 8 }, (_, i) =>
      `<ellipse class="k-line" pathLength="1" rx="150" ry="36" transform="rotate(${i * 22.5})"/>`).join('');
    const rings = [172, 96, 46].map((r) => `<circle class="k-line" pathLength="1" r="${r}"/>`).join('');
    const dot = (r, n, size, off = 0) => Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 + off;
      return `<circle class="k-dot" cx="${(Math.cos(a) * r).toFixed(1)}" cy="${(Math.sin(a) * r).toFixed(1)}" r="${size}"/>`;
    }).join('');
    const dots = dot(192, 24, 2.6) + dot(122, 8, 2.4, Math.PI / 8) + `<circle class="k-dot" r="4.5"/>`;
    host.innerHTML = `<svg viewBox="-205 -205 410 410" fill="none" stroke="currentColor" stroke-width="1.2" vector-effect="non-scaling-stroke">${petals}${rings}<g fill="currentColor" stroke="none">${dots}</g></svg>`;

    if (host.dataset.kolam === 'static') return; // stage kolam: fully drawn, rotated by the film timeline

    const svg = $('svg', host);
    const lines = $$('.k-line', host);
    const kdots = $$('.k-dot', host);
    gsap.set(lines, { strokeDasharray: 1, strokeDashoffset: 1 });
    gsap.set(kdots, { opacity: 0 });

    const tl = gsap.timeline({
      defaults: { ease: 'none' },
      scrollTrigger: { trigger: host.parentElement, start: 'top 85%', end: 'bottom 35%', scrub: 1 },
    });
    tl.to(kdots, { opacity: 1, duration: 0.3, stagger: { each: 0.4 / kdots.length } }, 0)
      .to(lines, { strokeDashoffset: 0, duration: 0.5, stagger: 0.04 }, 0.1)
      .to(svg, { rotation: 110, duration: 1, transformOrigin: '50% 50%' }, 0);
  });
}

/* ------------------------------------------------------------------ */
/* story, marquee, reveals                                              */
/* ------------------------------------------------------------------ */
function initSections() {
  // word-by-word reveal
  const words = splitWords($('#storyText'));
  gsap.fromTo(words, { opacity: 0.14 }, {
    opacity: 1, stagger: 0.12, ease: 'none',
    scrollTrigger: { trigger: '#storyText', start: 'top 82%', end: 'bottom 48%', scrub: true },
  });

  // counters
  $$('[data-count]').forEach((el) => {
    const end = +el.dataset.count;
    const o = { v: 0 };
    ScrollTrigger.create({
      trigger: el, start: 'top 90%', once: true,
      onEnter: () => gsap.to(o, { v: end, duration: 1.8, ease: 'power3.out', onUpdate: () => { el.textContent = Math.round(o.v); } }),
    });
  });

  // generic reveal
  $$('[data-reveal]').forEach((el) => {
    gsap.from(el, {
      y: 48, autoAlpha: 0, duration: 1.1, ease: 'expo.out',
      scrollTrigger: { trigger: el, start: 'top 88%', once: true },
    });
  });

  // marquee that speeds up with scroll velocity
  const track = $('#marquee');
  const loop = gsap.to(track, { xPercent: -50, ease: 'none', duration: 28, repeat: -1 });
  ScrollTrigger.create({
    onUpdate(self) {
      const boost = 1 + Math.min(Math.abs(self.getVelocity()) / 220, 9);
      gsap.to(loop, { timeScale: boost * self.direction, duration: 0.25, overwrite: true });
      gsap.to(loop, { timeScale: self.direction, duration: 1.2, delay: 0.25, overwrite: 'auto' });
    },
  });
  gsap.from('.marquee', { opacity: 0, duration: 1, scrollTrigger: { trigger: '.marquee', start: 'top 95%', once: true } });

  // footer wordmark
  const word = $('#footerWord');
  'Chaapi'.split('').forEach((ch, i) => {
    const s = document.createElement('span');
    s.className = 'fc' + (i > 3 ? ' amp' : ''); // last two letters: italic amber
    s.textContent = ch === ' ' ? ' ' : ch;
    word.appendChild(s);
  });
  gsap.from('.fc', {
    yPercent: 60, autoAlpha: 0, duration: 1.4, ease: 'expo.out', stagger: 0.05,
    scrollTrigger: { trigger: word, start: 'top 95%', once: true },
  });
}

/* ------------------------------------------------------------------ */
/* menu: data, filter tabs, hover peek                                  */
/* ------------------------------------------------------------------ */
const MENU = [
  { cat: 'filter', name: 'Filter Kaapi', note: 'Slow-dripped decoction, frothy milk, poured high in a davara-tumbler', price: 90 },
  { cat: 'filter', name: 'Degree Kaapi', note: 'Pure milk, strong decoction, nothing watered down', price: 110 },
  { cat: 'filter', name: 'Karuppatti Kaapi', note: 'Sweetened with palm jaggery instead of sugar', price: 120 },
  { cat: 'filter', name: 'Chicory Blend', note: 'The old-school bite, with a touch of roasted chicory', price: 100 },
  { cat: 'espresso', name: 'Espresso', note: 'Our house roast, 18g in, 36g out', price: 120 },
  { cat: 'espresso', name: 'Doppio', note: 'Double the shot, double the crema', price: 150 },
  { cat: 'espresso', name: 'Americano', note: 'Espresso lengthened with hot water', price: 140 },
  { cat: 'milk', name: 'Flat White', note: 'Velvet microfoam over a double ristretto', price: 180 },
  { cat: 'milk', name: 'Cappuccino', note: 'Equal parts shot, steam and foam', price: 170 },
  { cat: 'milk', name: 'Cold Kaapi', note: 'Filter decoction, milk and ice, shaken until frothy', price: 150 },
  { cat: 'bites', name: 'Ghee Podi Idli', note: 'Mini idlis tossed in gunpowder and ghee', price: 140 },
  { cat: 'bites', name: 'Medu Vada', note: 'Crisp outside, soft inside, with coconut chutney', price: 110 },
  { cat: 'bites', name: 'Mysore Pak', note: 'Gram flour and ghee, melts the moment you bite', price: 90 },
];
// which still to show in the floating preview for each category
const PEEK_IMG = { filter: 30, espresso: 282, milk: 465, bites: 408 };

// photo credits for the menu images (written by the download step)
async function initCredits() {
  const ul = $('#creditsList');
  if (!ul) return;
  try {
    const res = await fetch('images/menu/credits.json');
    const items = await res.json();
    ul.innerHTML = items.map((c) =>
      `<li>${c.item}: <a href="${c.page}" target="_blank" rel="noopener">“${c.title.replace(/\.[a-z]+$/i, '')}”</a>${c.artist ? ` by ${c.artist}` : ''}, ${c.license}</li>`).join('');
  } catch (err) {
    console.warn('credits unavailable', err);
  }
}

function initMenu() {
  const list = $('#menuList');
  list.innerHTML = MENU.map((m, i) => `
    <li class="item" data-cat="${m.cat}" data-img="images/menu/${m.name.toLowerCase().replace(/\s+/g, '-')}.webp" data-cursor="Peek">
      <span class="item__no">${String(i + 1).padStart(2, '0')}</span>
      <span class="item__name">${m.name}</span>
      <img class="item__thumb" alt="" loading="lazy" src="images/menu/${m.name.toLowerCase().replace(/\s+/g, '-')}.webp">
      <span class="item__price">₹${m.price}</span>
      <span class="item__note">${m.note}</span>
    </li>`).join('');
  const items = $$('.item', list);

  gsap.from(items, {
    y: 40, autoAlpha: 0, duration: 1, ease: 'expo.out', stagger: 0.05,
    scrollTrigger: { trigger: list, start: 'top 85%', once: true },
  });

  // tabs
  const tabs = $$('#tabs button');
  tabs.forEach((tab) => tab.addEventListener('click', () => {
    tabs.forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
    const f = tab.dataset.filter;
    const show = items.filter((it) => f === 'all' || it.dataset.cat === f);
    const hide = items.filter((it) => !show.includes(it));
    gsap.to(hide, {
      autoAlpha: 0, y: -16, duration: 0.25, ease: 'power2.in',
      onComplete() {
        hide.forEach((it) => { it.style.display = 'none'; });
        show.forEach((it) => { it.style.display = ''; });
        gsap.fromTo(show, { autoAlpha: 0, y: 28 }, { autoAlpha: 1, y: 0, duration: 0.7, ease: 'expo.out', stagger: 0.05, overwrite: true });
        ScrollTrigger.refresh();
      },
    });
  }));

  // floating preview that follows the cursor
  if (!finePointer) return;
  const peek = $('#peek');
  const img = $('#peekImg');
  const px = gsap.quickTo(peek, 'x', { duration: 0.6, ease: 'power3' });
  const py = gsap.quickTo(peek, 'y', { duration: 0.6, ease: 'power3' });
  const rot = gsap.quickTo(peek, 'rotation', { duration: 0.8, ease: 'power3' });
  let lastX = 0;
  list.addEventListener('pointermove', (e) => {
    // sit to the right of the dish name so the photo never covers the title you're reading
    px(Math.min(Math.max(e.clientX + 40, innerWidth * 0.5), innerWidth - 340)); py(e.clientY - 110);
    rot(clamp((e.clientX - lastX) * 0.4, -8, 8));
    lastX = e.clientX;
  });
  list.addEventListener('pointerover', (e) => {
    const it = e.target.closest('.item');
    if (!it) return;
    // the exact photo for this item; fall back to a category still if a file is missing
    img.onerror = () => { img.onerror = null; img.src = IMG(PEEK_IMG[it.dataset.cat]); };
    img.src = it.dataset.img;
    gsap.to(peek, { autoAlpha: 1, scale: 1, duration: 0.5, ease: 'expo.out', overwrite: 'auto' });
  });
  list.addEventListener('pointerleave', () => gsap.to(peek, { autoAlpha: 0, scale: 0.6, duration: 0.4, ease: 'power2.in', overwrite: 'auto' }));
}

/* ------------------------------------------------------------------ */
/* reservation form                                                     */
/* ------------------------------------------------------------------ */
function initForm() {
  const form = $('#reserve');
  const name = $('#name');
  const date = $('#date');
  const time = $('#time');
  const guestsEl = $('#guests');
  let guests = 2;

  // times 6:30 – 20:30
  const opts = [];
  for (let h = 6; h <= 20; h++) for (const m of [0, 30]) {
    if (h === 6 && m === 0) continue;
    const hh = String(h).padStart(2, '0');
    const mm = String(m).padStart(2, '0');
    const label = new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    opts.push(`<option value="${hh}:${mm}">${label}</option>`);
  }
  time.innerHTML = opts.join('');
  time.value = '09:00';

  const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const today = new Date();
  date.min = iso(today);
  date.value = iso(new Date(today.getTime() + 86400000));

  const bump = (d) => { guests = clamp(guests + d, 1, 8); guestsEl.textContent = guests; gsap.fromTo(guestsEl, { scale: 1.3 }, { scale: 1, duration: 0.5, ease: 'back.out(3)' }); };
  $('#minus').addEventListener('click', () => bump(-1));
  $('#plus').addEventListener('click', () => bump(1));

  const setErr = (input, errEl, msg) => {
    errEl.textContent = msg;
    input.closest('.field').classList.toggle('has-error', !!msg);
    input.setAttribute('aria-invalid', String(!!msg));
  };
  name.addEventListener('input', () => setErr(name, $('#nameErr'), ''));
  date.addEventListener('input', () => setErr(date, $('#dateErr'), ''));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    let ok = true;
    if (name.value.trim().length < 2) { setErr(name, $('#nameErr'), 'Please tell us your name.'); ok = false; }
    if (!date.value || date.value < date.min) { setErr(date, $('#dateErr'), 'Pick today or a future date.'); ok = false; }
    if (!ok) {
      gsap.fromTo('#fields', { x: -8 }, { x: 0, duration: 0.6, ease: 'elastic.out(1, 0.3)' });
      (name.value.trim().length < 2 ? name : date).focus();
      return;
    }
    const d = new Date(date.value + 'T00:00');
    const when = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    const t = time.options[time.selectedIndex].text;
    $('#successTitle').textContent = `Vanakkam, ${name.value.trim().split(' ')[0]}.`;
    $('#successText').textContent = `A table for ${guests} is held for ${when} at ${t}. Come hungry, and a little early if you can.`;
    gsap.to('#fields', {
      autoAlpha: 0, y: -16, duration: 0.35, onComplete() {
        $('#fields').hidden = true;
        const s = $('#success'); s.hidden = false;
        gsap.fromTo(s.children, { autoAlpha: 0, y: 24 }, { autoAlpha: 1, y: 0, duration: 0.8, ease: 'expo.out', stagger: 0.08 });
        ScrollTrigger.refresh();
      },
    });
  });
  $('#again').addEventListener('click', () => {
    $('#success').hidden = true;
    const f = $('#fields'); f.hidden = false;
    gsap.fromTo(f, { autoAlpha: 0, y: 16 }, { autoAlpha: 1, y: 0, duration: 0.6, ease: 'expo.out' });
    form.reset(); guests = 2; guestsEl.textContent = 2;
    date.value = iso(new Date(today.getTime() + 86400000)); time.value = '09:00';
    ScrollTrigger.refresh();
  });
}

/* ------------------------------------------------------------------ */
/* boot                                                                 */
/* ------------------------------------------------------------------ */
(async function boot() {
  scrollTo(0, 0);
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

  let imgs;
  try {
    imgs = await preloadFrames();
  } catch (err) {
    console.error('Image preload failed', err);
    return;
  }

  let engine;
  try {
    engine = createStage(imgs);
  } catch (err) {
    // WebGL unavailable: keep the page usable with a static first image
    console.error('WebGL failed', err);
    $('#stage').style.background = `center / cover url(${IMG(1)})`;
    $('#loader').remove();
    document.body.classList.remove('is-loading');
    lenis && lenis.start();
    return;
  }

  initNav();
  initCursor();
  initSections();
  initKolam();
  initLangs();
  initMenu();
  initCredits();
  initForm();
  initFilm(engine);
  intro(engine);

  window.addEventListener('load', () => ScrollTrigger.refresh());
  document.fonts && document.fonts.ready.then(() => ScrollTrigger.refresh());
})();
