/* Croc Creek — light, weather, cameras, the controls and the loop. */
(() => {
const CC = window.CC;
const { smooth, clamp, mix, v3: V, m4: M } = CC;
const $ = s => document.querySelector(s);

// ---------- light through the day ----------
// hour, zenith, horizon, light (sun or moon), ambient, exposure
const KEYS = [
  [0.0, [0.004, 0.006, 0.014], [0.014, 0.02, 0.034], [0.2, 0.26, 0.42], [0.009, 0.012, 0.022], 2.7],
  [4.8, [0.006, 0.008, 0.018], [0.022, 0.026, 0.04], [0.2, 0.26, 0.42], [0.011, 0.014, 0.025], 2.6],
  [5.55, [0.05, 0.07, 0.14], [0.42, 0.29, 0.27], [0.0, 0.0, 0.0], [0.07, 0.07, 0.09], 2.6],
  [6.3, [0.17, 0.26, 0.44], [0.98, 0.68, 0.48], [2.1, 1.15, 0.6], [0.2, 0.21, 0.25], 1.4],
  [7.5, [0.24, 0.39, 0.68], [0.96, 0.83, 0.68], [3.0, 2.45, 1.8], [0.32, 0.37, 0.44], 1.1],
  [9.5, [0.23, 0.42, 0.77], [0.68, 0.76, 0.84], [3.4, 3.15, 2.8], [0.37, 0.44, 0.54], 1.0],
  [12, [0.21, 0.41, 0.79], [0.64, 0.74, 0.84], [3.6, 3.45, 3.15], [0.39, 0.47, 0.57], 0.96],
  [15, [0.22, 0.41, 0.77], [0.7, 0.76, 0.82], [3.4, 3.1, 2.7], [0.37, 0.44, 0.52], 1.0],
  [16.8, [0.24, 0.37, 0.64], [1.02, 0.83, 0.6], [3.0, 2.2, 1.35], [0.32, 0.35, 0.39], 1.08],
  [17.8, [0.21, 0.29, 0.5], [1.22, 0.62, 0.33], [2.4, 1.15, 0.45], [0.25, 0.23, 0.25], 1.25],
  [18.45, [0.08, 0.1, 0.22], [0.62, 0.29, 0.2], [0.0, 0.0, 0.0], [0.1, 0.09, 0.12], 2.1],
  [19.4, [0.008, 0.012, 0.028], [0.04, 0.042, 0.065], [0.2, 0.26, 0.42], [0.014, 0.018, 0.032], 2.6],
  [24, [0.004, 0.006, 0.014], [0.014, 0.02, 0.034], [0.2, 0.26, 0.42], [0.009, 0.012, 0.022], 2.7],
];
function palette(h) {
  h = ((h % 24) + 24) % 24;
  let i = 1; while (i < KEYS.length - 1 && KEYS[i][0] < h) i++;
  const a = KEYS[i - 1], b = KEYS[i], t = smooth(0, 1, (h - a[0]) / (b[0] - a[0]));
  const L = (x, y) => x.map((v, k) => mix(v, y[k], t));
  return { zenith: L(a[1], b[1]), horizon: L(a[2], b[2]), light: L(a[3], b[3]), ambient: L(a[4], b[4]), exposure: mix(a[5], b[5], t) };
}
const RISE = V.norm([-0.3, 0, -1]), NOON = V.norm([1, 0, -0.3]);
function arc(a, elev) {
  const up = Math.sin(elev), side = Math.cos(elev);
  return V.norm([Math.cos(a) * RISE[0] + Math.sin(a) * NOON[0] * side, Math.sin(a) * up, Math.cos(a) * RISE[2] + Math.sin(a) * NOON[2] * side]);
}
function sunAt(h) { return arc((h - 6.0) / 12.3 * Math.PI, 58 * Math.PI / 180); }
function moonAt(h) { return arc((h - 6.0) / 12.3 * Math.PI - Math.PI * 1.02, 52 * Math.PI / 180); }
const fmtHour = h => { h = ((h % 24) + 24) % 24; const hh = Math.floor(h), mm = Math.floor((h - hh) * 60); return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; };
const dayWord = h => { h = ((h % 24) + 24) % 24; return h < 4.8 ? 'Night' : h < 6.6 ? 'Dawn' : h < 10.5 ? 'Morning' : h < 14.5 ? 'Noon' : h < 16.6 ? 'Afternoon' : h < 18.2 ? 'Golden hour' : h < 19.3 ? 'Dusk' : 'Night'; };

// ---------- the curator's numbers ----------
const TUNE_SPEC = [
  ['Light', [['exposure', 'Exposure', 0.3, 2, 0.01, 0.5], ['contrast', 'Contrast', 0.8, 1.3, 0.01, 1.02], ['saturation', 'Saturation', 0.5, 1.5, 0.01, 1], ['warmth', 'Warmth', -1, 1, 0.01, 0.4], ['bloom', 'Bloom', 0, 0.6, 0.01, 0.4]]],
  ['Air', [['fog', 'Haze in the air', 0, 3, 0.01, 2.23], ['mist', 'Mist on the water', 0, 3, 0.01, 0.43], ['wind', 'Wind', 0, 2, 0.01, 1.64]]],
  ['Water', [['clarity', 'Murk (absorption)', 0.2, 3, 0.01, 1.14], ['tea', 'Tea colour', 0, 1, 0.01, 0.56], ['ripples', 'Ripples', 0, 2.5, 0.01, 1], ['refraction', 'Refraction', 0, 3, 0.01, 0.79], ['reflection', 'Reflection', 0, 1.3, 0.01, 0.64]]],
  ['Croc', [['crocSpeed', 'Pace', 0.3, 2.5, 0.01, 0.6], ['wake', 'Wake strength', 0, 3, 0.01, 1.5]]],
  ['Camera', [['handheld', 'Handheld sway', 0, 3, 0.01, 0], ['fovAdd', 'Lens (wider →)', -15, 30, 0.5, 20]]],
  ['Film', [['grain', 'Grain', 0, 2, 0.01, 0.2], ['vignette', 'Vignette', 0, 1, 0.01, 0.77], ['quality', 'Sharpness', 0.5, 1.5, 0.05, 1.5]]],
];
const TUNE_DEF = {}; for (const [, items] of TUNE_SPEC) for (const [k, , , , , v] of items) TUNE_DEF[k] = v;

// ---------- one camera you hold: orbit, zoom, move; optionally keep the croc in the middle ----------
class OrbitCam {
  constructor(app) {
    this.app = app; this.follow = false; this.vel = { yaw: 0, pitch: 0 }; this.dragging = false; this.custom = null;
  }
  get croc() { return this.app.croc; }
  // nothing (crowns, trunks, prop-root cages) between two points
  sightClear(a, b) {
    const fl = this.app.flora;
    const segDist = p => {
      const ab = V.sub(b, a), t = clamp(V.dot(V.sub(p, a), ab) / V.dot(ab, ab), 0, 1);
      return V.len(V.sub(p, V.add(a, V.mul(ab, t))));
    };
    for (const ball of fl.balls) if (segDist([ball[0], ball[1], ball[2]]) < ball[3] * 0.9) return false;
    for (const t of fl.trees) if (segDist([t.x, t.rhizo ? t.y + 0.8 : t.y + 1.2, t.z]) < (t.rhizo ? 2.4 : 0.5)) return false;
    return true;
  }
  start() {
    // open low on the water a few metres from the croc, over open water with nothing in the way,
    // preferring a spot it is swimming towards
    const c = this.croc, H = CC.world.height;
    const tgt = [c.mid[0], 0.05, c.mid[2]];
    const ahead = Math.atan2(c.fwd[0], c.fwd[2]);
    let best = null;
    for (let k = 0; k < 48; k++) {
      const yaw = k / 48 * Math.PI * 2;
      for (const dist of [6.5, 8, 9.5]) {
        const ex = tgt[0] + Math.sin(yaw) * dist, ez = tgt[2] + Math.cos(yaw) * dist;
        if (H(ex, ez) > -0.25) continue;
        const eye = [ex, 0.35, ez];
        if (!this.sightClear(eye, tgt)) continue;
        const score = Math.abs(Math.atan2(Math.sin(yaw - ahead), Math.cos(yaw - ahead))) + Math.abs(dist - 7.5) * 0.05;
        if (!best || score < best.score) best = { score, yaw, dist };
      }
    }
    const yaw = best ? best.yaw : ahead, dist = best ? best.dist : 7.5;
    this.goal = { target: tgt, yaw, pitch: 0.04, dist };
    this.cur = { target: tgt.slice(), yaw, pitch: 0.04, dist };
  }
  orbit(dx, dy) { this.goal.yaw -= dx * 0.0045; this.goal.pitch = clamp(this.goal.pitch + dy * 0.0035, 0.012, 1.45); }
  zoom(f) { this.goal.dist = clamp(this.goal.dist * f, 1.6, 70); }
  pan(dx, dy) {
    const g = this.goal, k = g.dist * 0.0016;
    const r = [Math.cos(g.yaw), 0, -Math.sin(g.yaw)], f = [-Math.sin(g.yaw), 0, -Math.cos(g.yaw)];
    g.target = [g.target[0] - r[0] * dx * k + f[0] * dy * k, 0.05, g.target[2] - r[2] * dx * k + f[2] * dy * k];
    if (this.follow) this.app.setFollow(false);
  }
  update(dt, tune) {
    if (this.custom) return { eye: this.custom.eye, tgt: this.custom.tgt, up: [0, 1, 0], fov: this.custom.fov, shadowFocus: this.custom.tgt, shadowR: 40 };
    const g = this.goal, c = this.cur;
    if (!this.dragging) {
      g.yaw += this.vel.yaw * dt; g.pitch = clamp(g.pitch + this.vel.pitch * dt, 0.012, 1.45);
      const d = Math.exp(-dt * 3.2); this.vel.yaw *= d; this.vel.pitch *= d;
    }
    if (this.follow) {
      const m = this.croc.mid, k = 1 - Math.exp(-dt / 0.9);
      g.target = [mix(g.target[0], m[0], k), 0.05, mix(g.target[2], m[2], k)];
    }
    g.target[0] = clamp(g.target[0], -45, 55); g.target[2] = clamp(g.target[2], -50, 70);
    const k = 1 - Math.exp(-dt / 0.14);
    c.yaw = mix(c.yaw, g.yaw, k); c.pitch = mix(c.pitch, g.pitch, k); c.dist = mix(c.dist, g.dist, k);
    c.target = V.lerp(c.target, g.target, k);
    const cp = Math.cos(c.pitch);
    let eye = [c.target[0] + Math.sin(c.yaw) * cp * c.dist, c.target[1] + Math.sin(c.pitch) * c.dist, c.target[2] + Math.cos(c.yaw) * cp * c.dist];
    // over water the eye can skim the surface; over the bank it stands up, the way a person would
    const ground = CC.world.height(eye[0], eye[2]);
    const stand = ground + mix(0.3, 1.55, smooth(-0.05, 0.25, ground));
    this.eyeY = mix(this.eyeY ?? eye[1], Math.max(eye[1], stand, 0.12), this.eyeY == null ? 1 : 1 - Math.exp(-dt / 0.25));
    eye[1] = Math.max(this.eyeY, 0.12, ground + 0.25);
    let tgt = c.target.slice();
    const hh = tune.handheld;
    if (hh > 0) {
      const T = this.app.time, n = (a, b) => CC.noise(T * a, b) - 0.5, side = V.norm(V.cross(V.sub(tgt, eye), [0, 1, 0]));
      tgt = V.add(tgt, V.add(V.mul(side, n(0.31, 1.7) * 0.06 * hh * c.dist * 0.1), [0, n(0.27, 8.3) * 0.04 * hh * c.dist * 0.1, 0]));
    }
    return { eye, tgt, up: [0, 1, 0], fov: 34 + tune.fovAdd, shadowFocus: c.target, shadowR: clamp(26 + c.dist * 0.9, 30, 70) };
  }
}

// ---------- the app ----------
class App {
  constructor() {
    this.params = new URLSearchParams(location.search);
    this.time = 0; this.hour = 14.4; this.timelapse = true;
    this.weather = 'rain'; this.wHaze = 0; this.wRain = 1;
    this.tune = { ...TUNE_DEF };
    try { Object.assign(this.tune, JSON.parse(localStorage.getItem('croc-creek:tune') || '{}')); } catch (e) {}
    this.dissolveT = 0; this.snapNext = false;
    this.simAcc = 0; this.clicks = [];
    this.fps = 60; this.frameN = 0;
  }
  dissolve() { if (this.frameN > 2) { this.snapNext = true; this.dissolveT = 1; } }

  async start() {
    const p = this.params;
    if (p.has('hour')) { this.hour = +p.get('hour'); this.timelapse = false; }
    if (p.has('weather')) this.weather = p.get('weather');
    this.freeze = p.has('freeze');
    const status = $('#status');
    const say = t => { if (status) status.textContent = t; };
    say('Growing the mangroves…');
    await new Promise(r => setTimeout(r, 30));
    const t0 = performance.now();
    const terrain = CC.buildTerrain();
    const flora = this.flora = CC.buildFlora(7);
    const bed = CC.buildSimBed();
    const croc = CC.buildCroc();
    this.croc = new CC.Croc(5);
    if (p.has('t')) this.croc.setTime(+p.get('t')); else this.croc.setTime(2);
    // floating leaves
    const R = CC.rng(3), lv = [];
    const { x0, z0, size } = CC.SIM;
    while (lv.length < 300 * 8) {
      const x = x0 + 4 + R() * (size - 8), z = z0 + 4 + R() * (size - 8);
      if (CC.world.height(x, z) > -0.12) continue;
      lv.push(x, z, R() * 6.283, R.range(0.035, 0.065), 0, 0, R.range(-0.2, 0.2), R());
    }
    this.genMs = performance.now() - t0;
    say('Filling the creek…');
    const canvas = $('#c');
    const leafAtlas = CC.buildLeafAtlas(), causticTex = CC.buildCausticTex();
    this.r = await new CC.Renderer().init(canvas, { terrain, flora, bed, croc, leaves: new Float32Array(lv), leafAtlas, causticTex });
    this.cam = new OrbitCam(this);
    this.cam.start();
    this.croc.focus = [this.cam.goal.target[0], this.cam.goal.target[2]];
    this.dissolveT = 0; this.snapNext = false;
    this.bindUI();
    this.resize();
    addEventListener('resize', () => this.resize());
    document.body.classList.add('ready');
    say('');
    this.last = performance.now();
    window.__cc = this.hooks();
    if (!p.has('manual')) requestAnimationFrame(t => this.loop(t));
  }

  resize() {
    const dpr = Math.min(devicePixelRatio || 1, 1.5 * this.tune.quality) * (this.dyn || 1);
    const c = $('#c');
    this.r.resize(c.clientWidth * dpr, c.clientHeight * dpr);
  }

  loop(now) {
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    this.fps = mix(this.fps, 1 / Math.max(dt, 1e-3), 0.05);
    // if frames run long, render fewer pixels; if there is room again, creep back up
    this.dyn = this.dyn || 1;
    this.slowT = this.fps < 50 ? (this.slowT || 0) + dt : 0;
    this.fastT = this.fps > 58 ? (this.fastT || 0) + dt : 0;
    if (this.slowT > 1.5 && this.dyn > 0.5) { this.dyn = Math.max(0.5, this.dyn - 0.1); this.slowT = 0; this.resize(); }
    if (this.fastT > 6 && this.dyn < 1) { this.dyn = Math.min(1, this.dyn + 0.05); this.fastT = 0; this.resize(); }
    this.frame(dt);
    requestAnimationFrame(t => this.loop(t));
  }

  frame(dt) {
    const tune = this.tune, croc = this.croc;
    if (this.freeze) dt = 0;
    this.time += dt;
    if (this.timelapse) { this.hour = (this.hour + dt / 40) % 24; }
    const wantHaze = this.weather === 'haze' ? 1 : 0, wantRain = this.weather === 'rain' ? 1 : 0;
    const wk = 1 - Math.exp(-dt / 2.2);
    this.wHaze += (wantHaze - this.wHaze) * (this.freeze ? 1 : wk);
    this.wRain += (wantRain - this.wRain) * (this.freeze ? 1 : wk);
    croc.update(dt, tune.crocSpeed);
    const cam = this.cam.update(dt, tune);
    croc.focus = [cam.shadowFocus[0], cam.shadowFocus[2]];
    this.dissolveT = Math.max(0, this.dissolveT - dt / 1.1);

    // ripples: fixed 60 Hz steps
    const steps = [];
    this.simAcc += dt;
    const { x0, z0, size, n } = CC.SIM, cell = size / n;
    const toTex = (x, z) => { const u = (x - x0) / cell, v = (z - z0) / cell; return u < 2 || v < 2 || u > n - 2 || v > n - 2 ? null : [u, v, cell]; };
    while (this.simAcc >= 1 / 60 && steps.length < 3) {
      this.simAcc -= 1 / 60;
      const imps = [];
      croc.impulses(toTex, imps, 1 / 60);
      for (const im of imps) im[3] *= tune.wake;
      if (this.clicks.length) { for (const c of this.clicks) imps.push(c); this.clicks.length = 0; }
      steps.push(imps);
    }
    if (this.freeze && !this.frameN) steps.push([]);

    const scene = this.sceneData(cam);      // also decides where the light comes from
    const cams = this.cameras(cam);         // also fits the shadow map
    scene.set(this.shadowVP, 64);
    this.r.render({
      ...cams,
      scene,
      spine: croc.frames,
      simSteps: steps, simC2: 0.11, simDamp: 0.9975,
      leafDt: steps.length / 60,
      snap: this.snapNext, rain: this.wRain, skip: this.skip,
    });
    this.snapNext = false;
    this.frameN++;
    if (this.frameN % 15 === 0) this.updateHud();
  }

  cameras(cam) {
    const r = this.r, aspect = r.W / r.H;
    const fov = clamp(cam.fov, 12, 95) * Math.PI / 180;
    const P = M.persp(fov, aspect, 0.06, 1500);
    const view = M.lookAt(cam.eye, cam.tgt, cam.up);
    const vp = M.mul(P, view.m);
    const pack = (vpm, eye, clip, right, up, params) => {
      const a = new Float32Array(48);
      a.set(vpm, 0); a.set(M.invert(vpm), 16);
      a.set([eye[0], eye[1], eye[2], clip], 32); a.set([...right, 0], 36); a.set([...up, 0], 40); a.set(params, 44);
      return a;
    };
    const params = [1 / r.W, 1 / r.H, this.time, 0];
    this.vp = vp; this.camEye = cam.eye;
    const camMain = pack(vp, cam.eye, 0, view.x, view.y, params);
    const vpR = M.mul(vp, M.mirrorY());
    const camRefl = pack(vpR, [cam.eye[0], -cam.eye[1], cam.eye[2]], 1, view.x, view.y, params);
    // sun shadow: ortho box around the action, snapped to texels so it does not shimmer
    const L = this.lightDir;
    const lv = M.lookAt(V.mul(L, 400), [0, 0, 0], Math.abs(L[1]) > 0.98 ? [0, 0, 1] : [0, 1, 0]).m;
    const f = cam.shadowFocus, R = cam.shadowR;
    let cx = lv[0] * f[0] + lv[4] * f[1] + lv[8] * f[2] + lv[12];
    let cy = lv[1] * f[0] + lv[5] * f[1] + lv[9] * f[2] + lv[13];
    const tex = 2 * R / 2048; cx = Math.round(cx / tex) * tex; cy = Math.round(cy / tex) * tex;
    const svp = M.mul(M.ortho(cx - R, cx + R, cy - R, cy + R, 200, 640), lv);
    this.shadowVP = svp;
    const camShadow = pack(svp, V.mul(L, 400), 0, [1, 0, 0], [0, 1, 0], params);
    return { camMain, camRefl, camShadow };
  }

  sceneData(cam) {
    const tune = this.tune, h = this.hour, pal = palette(h);
    const haze = this.wHaze, rain = this.wRain;
    const sun = sunAt(h), moon = moonAt(h);
    const night = 1 - smooth(-0.2, 0.02, sun[1]);
    const useSun = sun[1] > -0.06;
    let L = useSun ? sun : moon;
    L = V.norm([L[0], Math.max(L[1], 0.04), L[2]]);
    this.lightDir = L;
    const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const grey = (c, k, dim) => c.map(v => mix(v, lum(c), k) * dim);
    let zen = pal.zenith, hor = pal.horizon, light = pal.light, amb = pal.ambient;
    // haze: softer sun, whiter air
    light = light.map(v => v * (1 - 0.3 * haze)); hor = hor.map((v, i) => mix(v, lum(hor) * 1.08, 0.35 * haze));
    // rain: overcast, grey and dim
    zen = grey(zen, 0.75 * rain, 1 - 0.45 * rain); hor = grey(hor, 0.7 * rain, 1 - 0.35 * rain);
    light = light.map(v => v * (1 - 0.82 * rain)); amb = amb.map(v => v * (1 - 0.15 * rain));
    const fogCol = V.lerp(hor, zen, 0.12).map(v => mix(v, lum(hor), 0.3 * haze + 0.2 * rain));
    const dens = 0.0032 * tune.fog * (1 + 2.6 * haze + 2.2 * rain);
    const mist = ((smooth(4.6, 5.8, h) * (1 - smooth(7.2, 8.8, h))) + 0.25 * night + 0.45 * haze + 0.35 * rain) * tune.mist;
    const tea = tune.tea;
    const sigma = [mix(0.2, 0.44, tea), mix(0.17, 0.3, tea), mix(0.48, 1.0, tea)];
    const wind = (0.35 + 0.35 * haze + 0.9 * rain) * tune.wind;
    const a = new Float32Array(80);
    a.set([...L, useSun ? 1 : 0], 0);
    a.set([...light, this.time], 4);
    a.set([...sun, h], 8);
    a.set([...moon, night], 12);
    a.set([...zen, clamp(0.32 + 0.25 * haze + 0.7 * rain, 0, 1)], 16);
    a.set([...hor, rain], 20);
    a.set([...amb, clamp(rain * 1.2, 0, 1)], 24);
    a.set([...fogCol, dens], 28);
    a.set([0.1, mist, haze, 0.9 * (1 - rain)], 32);
    a.set([tune.clarity, tune.ripples, tune.refraction, tune.reflection], 36);
    a.set([...sigma, 0.4], 40);
    a.set([0.8, 0.6, wind, 0], 44);
    a.set([pal.exposure * tune.exposure, tune.contrast, tune.saturation, tune.warmth], 48);
    a.set([tune.bloom, tune.grain, tune.vignette, this.dissolveT], 52);
    const { x0, z0, size } = CC.SIM;
    a.set([x0, z0, size, 1 / size], 56);
    a.set([...this.croc.head, night * (1 - rain * 0.5)], 60);
    return a;
  }

  // ---------- controls ----------
  bindUI() {
    const bar = $('#bar');
    // follow the croc
    $('#follow').addEventListener('click', () => this.setFollow(!this.cam.follow));
    // weather
    $('#weather').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; this.setWeather(b.dataset.v); });
    this.setWeather(this.weather, true);
    // time
    const range = $('#hour');
    range.addEventListener('input', () => { this.hour = +range.value; this.syncHour(); });
    $('#lapse').addEventListener('click', () => { this.timelapse = !this.timelapse; this.syncHour(); });
    this.syncHour();
    // tune panel
    this.buildTune();
    $('#tuneBtn').addEventListener('click', () => this.toggleTune());
    $('#tuneClose').addEventListener('click', () => this.toggleTune(false));
    // keys
    addEventListener('keydown', e => {
      if (e.target.closest && e.target.closest('input')) return;
      const k = e.key.toLowerCase();
      if (k === 'f') this.setFollow(!this.cam.follow);
      else if (k === 't') this.toggleTune();
      else if (k === 'h') document.body.classList.toggle('clean');
      else if (k === 'l') { this.timelapse = !this.timelapse; this.syncHour(); }
      else if (k === ' ') { this.freeze = !this.freeze; e.preventDefault(); }
      this.wake();
    });
    // drag to look around, scroll or pinch to zoom, right-drag (or shift-drag, or two fingers) to move;
    // a click on the water drops a ripple
    const c = $('#c'), cam = this.cam, pts = new Map();
    let gesture = null;
    c.addEventListener('contextmenu', e => e.preventDefault());
    c.addEventListener('pointerdown', e => {
      c.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const panMode = e.button === 2 || e.shiftKey;
      gesture = { mode: pts.size > 1 ? 'two' : panMode ? 'pan' : 'orbit', moved: 0, t: performance.now(), sx: e.clientX, sy: e.clientY };
      if (pts.size === 2) { const [a, b] = [...pts.values()]; gesture.d = Math.hypot(a.x - b.x, a.y - b.y); gesture.mx = (a.x + b.x) / 2; gesture.my = (a.y + b.y) / 2; }
      cam.dragging = true; cam.vel.yaw = 0; cam.vel.pitch = 0;
    });
    c.addEventListener('pointermove', e => {
      const p = pts.get(e.pointerId); if (!p || !gesture) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
      gesture.moved = Math.max(gesture.moved, Math.hypot(e.clientX - gesture.sx, e.clientY - gesture.sy));
      const now = performance.now(), dts = Math.max(1, now - gesture.t) / 1000; gesture.t = now;
      if (gesture.mode === 'two' && pts.size >= 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if (gesture.d) cam.zoom(gesture.d / Math.max(d, 1));
        cam.pan(mx - gesture.mx, my - gesture.my);
        gesture.d = d; gesture.mx = mx; gesture.my = my;
      } else if (gesture.mode === 'pan') cam.pan(dx, dy);
      else if (gesture.mode === 'orbit') {
        cam.orbit(dx, dy);
        cam.vel.yaw = mix(cam.vel.yaw, -dx * 0.0045 / dts, 0.5); cam.vel.pitch = mix(cam.vel.pitch, dy * 0.0035 / dts, 0.5);
      }
    });
    const end = e => {
      const had = pts.delete(e.pointerId);
      if (!had || !gesture) return;
      if (gesture.mode === 'orbit' && gesture.moved < 5 && e.type === 'pointerup') { this.poke(e.clientX, e.clientY); cam.vel.yaw = cam.vel.pitch = 0; }
      if (performance.now() - gesture.t > 80) { cam.vel.yaw = 0; cam.vel.pitch = 0; }
      if (pts.size === 0) { gesture = null; cam.dragging = false; }
      else gesture.mode = 'orbit';
    };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', e => {
      e.preventDefault();
      const k = e.ctrlKey ? 0.012 : 0.0012;
      cam.zoom(Math.exp(e.deltaY * k));
      this.wake();
    }, { passive: false });
    // the controls fade away when you stop moving
    addEventListener('pointermove', () => this.wake(), { passive: true });
    this.wake();
    if (this.params.get('ui') === '0') document.body.classList.add('clean');
  }
  wake() {
    document.body.classList.remove('idle');
    clearTimeout(this.idleT);
    this.idleT = setTimeout(() => { if (!document.body.classList.contains('tuning')) document.body.classList.add('idle'); }, 3500);
  }
  setFollow(on) {
    this.cam.follow = on;
    $('#follow').setAttribute('aria-pressed', on);
    $('#follow').title = on ? 'Stop following (F)' : 'Keep the croc in view (F)';
  }
  setWeather(v, quiet) {
    this.weather = v;
    for (const b of document.querySelectorAll('#weather button')) b.setAttribute('aria-pressed', b.dataset.v === v);
    if (quiet && this.freeze) { this.wHaze = v === 'haze' ? 1 : 0; this.wRain = v === 'rain' ? 1 : 0; }
  }
  syncHour() {
    const r = $('#hour'); if (document.activeElement !== r) r.value = this.hour.toFixed(2);
    $('#clock').textContent = fmtHour(this.hour);
    $('#dayword').textContent = dayWord(this.hour);
    $('.time .clock b').textContent = fmtHour(this.hour);
    $('.time .clock span').textContent = dayWord(this.hour);
    $('#lapse').setAttribute('aria-pressed', this.timelapse);
    $('#lapse').title = this.timelapse ? 'Stop the clock (L)' : 'Let time pass: an hour every 40 seconds (L)';
  }
  updateHud() {
    if (this.timelapse) this.syncHour();
    const f = $('#fps'); if (f) f.textContent = `${Math.round(this.fps)} fps · ${this.r.W}×${this.r.H}`;
  }
  poke(cx, cy) {
    const c = $('#c'), rect = c.getBoundingClientRect();
    const nx = (cx - rect.left) / rect.width * 2 - 1, ny = 1 - (cy - rect.top) / rect.height * 2;
    const inv = M.invert(this.vp);
    const un = (z) => { const x = inv[0] * nx + inv[4] * ny + inv[8] * z + inv[12], y = inv[1] * nx + inv[5] * ny + inv[9] * z + inv[13], w = inv[3] * nx + inv[7] * ny + inv[11] * z + inv[15], zz = inv[2] * nx + inv[6] * ny + inv[10] * z + inv[14]; return [x / w, y / w, zz / w]; };
    const a = un(1), b = un(0.01);
    const d = V.sub(b, a);
    if (d[1] >= 0) return;
    const t = -a[1] / d[1];
    const p = V.add(a, V.mul(d, t));
    if (CC.world.height(p[0], p[2]) > -0.04) return;
    const { x0, z0, size, n } = CC.SIM, cell = size / n;
    const u = (p[0] - x0) / cell, v = (p[2] - z0) / cell;
    if (u < 4 || v < 4 || u > n - 4 || v > n - 4) return;
    this.clicks.push([u, v, 2.2, 0.05]);
    setTimeout(() => this.clicks.push([u, v, 1.4, -0.025]), 90);
  }
  buildTune() {
    const host = $('#tuneBody');
    host.innerHTML = TUNE_SPEC.map(([group, items]) => `<section><h3>${group}</h3>${items.map(([k, label, lo, hi, st]) =>
      `<label class="row"><span>${label}</span><output data-o="${k}"></output><input type="range" min="${lo}" max="${hi}" step="${st}" data-k="${k}"></label>`).join('')}</section>`).join('');
    const fmt = (k, v) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2));
    const paint = () => {
      for (const inp of host.querySelectorAll('input')) { const k = inp.dataset.k; inp.value = this.tune[k]; host.querySelector(`[data-o="${k}"]`).textContent = fmt(k, this.tune[k]); }
    };
    paint();
    host.addEventListener('input', e => {
      const k = e.target.dataset.k; if (!k) return;
      this.tune[k] = +e.target.value;
      host.querySelector(`[data-o="${k}"]`).textContent = fmt(k, this.tune[k]);
      try { localStorage.setItem('croc-creek:tune', JSON.stringify(this.tune)); } catch (err) {}
      if (k === 'quality') this.resize();
    });
    $('#tuneCopy').addEventListener('click', async () => {
      const diff = {}; for (const k in this.tune) if (Math.abs(this.tune[k] - TUNE_DEF[k]) > 1e-6) diff[k] = +this.tune[k].toFixed(3);
      const text = JSON.stringify({ hour: +this.hour.toFixed(2), weather: this.weather, follow: this.cam.follow, tune: this.tune, changed: diff }, null, 2);
      try { await navigator.clipboard.writeText(text); $('#tuneCopy').textContent = 'Copied'; } catch (err) { $('#tuneCopy').textContent = 'Copy failed'; console.log(text); }
      setTimeout(() => { $('#tuneCopy').textContent = 'Copy values'; }, 1600);
    });
    $('#tuneReset').addEventListener('click', () => { this.tune = { ...TUNE_DEF }; try { localStorage.removeItem('croc-creek:tune'); } catch (e) {} paint(); this.resize(); });
  }
  toggleTune(force) {
    const on = force ?? !document.body.classList.contains('tuning');
    document.body.classList.toggle('tuning', on);
    $('#tuneBtn').setAttribute('aria-pressed', on);
    this.wake();
  }

  // ---------- test hooks ----------
  hooks() {
    const self = this;
    return {
      ready: true,
      errors: () => self.r.errors.slice(),
      async step(n = 1, dt = 1 / 60) { for (let i = 0; i < n; i++) self.frame(dt); await self.r.device.queue.onSubmittedWorkDone(); return self.croc.phase; },
      set(o) {
        if (o.hour != null) { self.hour = o.hour; self.syncHour(); }
        if (o.weather) { self.setWeather(o.weather); self.wHaze = o.weather === 'haze' ? 1 : 0; self.wRain = o.weather === 'rain' ? 1 : 0; }
        if (o.t != null) self.croc.setTime(o.t);
        if (o.follow != null) self.setFollow(o.follow);
        if (o.view) { Object.assign(self.cam.goal, o.view); Object.assign(self.cam.cur, o.view); self.cam.custom = null; }
        if (o.freeze != null) self.freeze = o.freeze;
        if (o.tune) Object.assign(self.tune, o.tune);
        if (o.skip) self.skip = o.skip;
        self.dissolveT = 0;
        return self.croc.phase;
      },
      cam(eye, tgt, fov = 30) { self.cam.custom = eye ? { eye, tgt, fov } : null; },
      head: () => ({ head: self.croc.head, fwd: self.croc.fwd, mid: self.croc.mid }),
      info: () => ({ phase: self.croc.phase, head: self.croc.head.map(v => +v.toFixed(2)), follow: self.cam.follow, view: { yaw: +self.cam.cur.yaw.toFixed(2), pitch: +self.cam.cur.pitch.toFixed(3), dist: +self.cam.cur.dist.toFixed(2), target: self.cam.cur.target.map(v => +v.toFixed(1)) }, fps: self.fps, size: [self.r.W, self.r.H], genMs: Math.round(self.genMs) }),
    };
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new App();
  app.start().catch(e => {
    console.error(e);
    document.body.classList.add('nogpu');
    const s = $('#status');
    if (s) s.textContent = '';
    const m = $('#nogpu-msg');
    if (m && e.message !== 'no-webgpu' && e.message !== 'no-adapter') m.textContent = 'Something went wrong while starting the scene: ' + e.message;
  });
});
})();
