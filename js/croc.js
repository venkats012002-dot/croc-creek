/* Croc Creek — the crocodile. A mesh built along a bendable spine, and a slow life on a loop. */
(() => {
const CC = window.CC;
const { smooth, clamp, mix } = CC;

const L = 3.8;                 // metres, snout to tail tip
const FRAMES = 72;             // spine frames sent to the GPU each frame

// profile along the body: sLen, half-width, top half-height, bottom half-height, cross-section exponent
const PROFILE = [
  [0.00, 0.038, 0.028, 0.026, 2.2],
  [0.05, 0.072, 0.044, 0.04, 2.4],
  [0.16, 0.096, 0.048, 0.05, 2.6],
  [0.30, 0.118, 0.055, 0.06, 2.7],
  [0.42, 0.142, 0.068, 0.072, 2.7],
  [0.53, 0.162, 0.08, 0.084, 2.8],
  [0.63, 0.166, 0.087, 0.092, 2.8],
  [0.76, 0.168, 0.1, 0.11, 2.8],
  [0.96, 0.25, 0.14, 0.15, 3.0],
  [1.25, 0.31, 0.16, 0.17, 3.1],
  [1.55, 0.3, 0.16, 0.165, 3.1],
  [1.82, 0.245, 0.152, 0.15, 3.0],
  [2.06, 0.17, 0.145, 0.13, 2.8],
  [2.5, 0.11, 0.128, 0.1, 2.5],
  [3.0, 0.068, 0.1, 0.07, 2.3],
  [3.45, 0.036, 0.064, 0.042, 2.2],
  [3.8, 0.008, 0.022, 0.012, 2.0],
];
function prof(s) {
  for (let i = 1; i < PROFILE.length; i++) if (s <= PROFILE[i][0]) {
    const a = PROFILE[i - 1], b = PROFILE[i], t = (s - a[0]) / (b[0] - a[0]);
    const u = t * t * (3 - 2 * t);
    return [mix(a[1], b[1], u), mix(a[2], b[2], u), mix(a[3], b[3], u), mix(a[4], b[4], u)];
  }
  const z = PROFILE[PROFILE.length - 1]; return [z[1], z[2], z[3], z[4]];
}
const EYE_S = 0.43, EYE_X = 0.078;
const gauss = (d, r) => Math.exp(-(d * d) / (r * r));

// raised armour, eye domes, nostrils and the tail crest, as a displacement along the outward normal (top only)
function bumpAt(s, x, hw, top) {
  if (top <= 0) return 0;
  let b = 0;
  // dorsal osteoderms: keeled rows over the back
  if (s > 0.8 && s < 2.1) {
    const fade = smooth(0.8, 0.9, s) * (1 - smooth(1.95, 2.1, s)) * (1 - smooth(hw * 0.62, hw * 0.85, Math.abs(x)));
    const u = Math.abs(x) / 0.06 + 0.5, v = s / 0.068 + (Math.floor(Math.abs(x) / 0.06 + 0.5) % 2) * 0.5;
    const cu = 0.5 + 0.5 * Math.cos(u * Math.PI * 2), cv = 0.5 + 0.5 * Math.cos(v * Math.PI * 2);
    b += Math.pow(cu * cv, 1.4) * 0.02 * fade;
  }
  // nuchal cluster behind the head
  if (s > 0.64 && s < 0.78) {
    for (const [ns, nx] of [[0.69, 0.035], [0.69, -0.035], [0.72, 0.095], [0.72, -0.095], [0.75, 0.05], [0.75, -0.05]]) b += 0.026 * gauss(s - ns, 0.022) * gauss(x - nx, 0.022);
  }
  // tail crest: two rows of tall keels that merge into one
  if (s > 2.0) {
    const merge = smooth(2.75, 3.05, s);
    const rowX = 0.048 * (1 - merge);
    const saw = 1 - Math.abs(2 * ((s / 0.07) % 1) - 1);
    const h = (0.03 + 0.03 * smooth(2.0, 2.3, s) - 0.035 * smooth(2.8, 3.8, s)) * Math.pow(saw, 1.6);
    const lat = merge > 0.5 ? gauss(x, 0.016) : Math.max(gauss(Math.abs(x) - rowX, 0.014), 0);
    b += h * lat * smooth(2.0, 2.12, s);
  }
  // eyes: raised orbits
  b += 0.042 * gauss(s - EYE_S, 0.024) * gauss(Math.abs(x) - EYE_X, 0.024);
  // brow ridge just in front of the eyes
  b += 0.012 * gauss(s - (EYE_S - 0.05), 0.02) * gauss(Math.abs(x) - EYE_X * 0.9, 0.03);
  // nostril dome at the tip of the snout
  b += 0.016 * gauss(s - 0.04, 0.022) * gauss(x, 0.03);
  return b * top;
}

CC.buildCroc = function () {
  const RINGS = 330, AROUND = 60;
  const ring = [];  // positions in local space (x right, y up, z forward), plus attrs
  const local = [], attrs = [];
  for (let r = 0; r <= RINGS; r++) {
    const s = r / RINGS * L;
    const [hw, ht, hb, ex] = prof(s);
    for (let k = 0; k < AROUND; k++) {
      const th = k / AROUND * Math.PI * 2;
      const sx = Math.sin(th), sy = Math.cos(th);
      const pe = 2 / ex;
      let x = hw * Math.sign(sx) * Math.pow(Math.abs(sx), pe);
      let y = (sy >= 0 ? ht : hb) * Math.sign(sy) * Math.pow(Math.abs(sy), pe) - ht;
      // jaw groove along the side of the head
      const jawY = -ht * 1.0;
      if (s < 0.66) y -= 0; // groove handled in shading
      const top = smooth(0.15, 0.6, sy);
      local.push([x, y, -s, top, hw, ht, jawY]);
    }
  }
  // displace by bumps along an approximate outward normal (computed from the undisplaced shape)
  const P = [];
  for (let r = 0; r <= RINGS; r++) for (let k = 0; k < AROUND; k++) {
    const i = r * AROUND + k, [x, y, z, top, hw, ht] = local[i];
    const s = -z;
    const kp = (k + 1) % AROUND, km = (k - 1 + AROUND) % AROUND;
    const a = local[r * AROUND + kp], b = local[r * AROUND + km];
    const tx = a[0] - b[0], ty = a[1] - b[1];
    let nx = -ty, ny = tx; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
    const bump = bumpAt(s, x, hw, top);
    P.push([x + nx * bump * 0.35, y + ny * bump, z, bump]);
  }
  // indices + smooth normals
  const idx = [];
  for (let r = 0; r < RINGS; r++) for (let k = 0; k < AROUND; k++) {
    const a = r * AROUND + k, b = r * AROUND + (k + 1) % AROUND, c = a + AROUND, d = b + AROUND;
    idx.push(a, b, c, b, d, c);
  }
  // caps
  const tipA = P.length; P.push([0, -0.022, 0.012, 0]);
  const tipB = P.length; P.push([0, -0.02, -L - 0.01, 0]);
  for (let k = 0; k < AROUND; k++) {
    idx.push(tipA, (k + 1) % AROUND, k);
    const o = RINGS * AROUND; idx.push(tipB, o + k, o + (k + 1) % AROUND);
  }
  const N = P.map(() => [0, 0, 0]);
  for (let i = 0; i < idx.length; i += 3) {
    const a = P[idx[i]], b = P[idx[i + 1]], c = P[idx[i + 2]];
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = CC.v3.cross(e1, e2);
    for (const j of [idx[i], idx[i + 1], idx[i + 2]]) { N[j][0] += n[0]; N[j][1] += n[1]; N[j][2] += n[2]; }
  }
  // check orientation: normal at the top of the mid body should point up
  const probe = Math.round(RINGS * 0.33) * AROUND;
  const flip = N[probe][1] < 0 ? -1 : 1;

  // legs, folded back along the flanks the way a swimming croc tucks them
  const legVerts = [], legIdx = [];
  function leg(sAttach, side, len, r0) {
    const [hw, ht, hb] = prof(sAttach);
    const base = [side * hw * 0.82, -ht - hb * 0.25, 0];
    const knee = [side * (hw + 0.07), -ht - hb * 0.55, -len * 0.45];
    const foot = [side * (hw * 0.95 + 0.03), -ht - hb * 0.7, -len];
    const SEG = 10, RAD = 8, start = legVerts.length;
    for (let i = 0; i <= SEG; i++) {
      const t = i / SEG;
      const p = t < 0.5 ? CC.v3.lerp(base, knee, t * 2) : CC.v3.lerp(knee, foot, (t - 0.5) * 2);
      const nxt = t < 0.5 ? CC.v3.sub(knee, base) : CC.v3.sub(foot, knee);
      const T = CC.v3.norm(nxt);
      const Nn = CC.v3.norm(CC.v3.cross(T, [0, 1, 0]));
      const B = CC.v3.cross(Nn, T);
      const rr = r0 * (1 - 0.45 * t) * (t > 0.85 ? 1.25 : 1);
      const flat = t > 0.8 ? 0.45 : 1;
      for (let k = 0; k < RAD; k++) {
        const a = k / RAD * Math.PI * 2;
        const n = CC.v3.norm(CC.v3.add(CC.v3.mul(Nn, Math.cos(a)), CC.v3.mul(B, Math.sin(a) / flat)));
        const q = CC.v3.add(p, CC.v3.add(CC.v3.mul(Nn, Math.cos(a) * rr), CC.v3.mul(B, Math.sin(a) * rr * flat)));
        legVerts.push({ s: sAttach, q, n });
      }
    }
    for (let i = 0; i < SEG; i++) for (let k = 0; k < RAD; k++) {
      const a = start + i * RAD + k, b = start + i * RAD + (k + 1) % RAD, c = a + RAD, d = b + RAD;
      legIdx.push(a, c, b, b, c, d);
    }
  }
  leg(0.98, 1, 0.34, 0.045); leg(0.98, -1, 0.34, 0.045);
  leg(1.78, 1, 0.42, 0.06); leg(1.78, -1, 0.42, 0.06);

  // pack: a0 (s01, lx, ly, lzExtra), a1 (nx, ny, nz, bump), a2 (sLen, jaw, eyeX, eyeZ)
  const F = 12, nBody = P.length, nLeg = legVerts.length;
  const vb = new Float32Array((nBody + nLeg) * F);
  for (let i = 0; i < nBody; i++) {
    const [x, y, z, bump] = P[i];
    const s = clamp(-z, 0, L);
    let n = CC.v3.norm(N[i]); n = CC.v3.mul(n, flip);
    const ht = prof(s)[1];
    const jaw = s < 0.66 && y < -ht * 0.4 && y > -ht * 1.7 ? (y + ht * 1.02) : 1;
    let ex = Math.abs(x) - EYE_X, ez = s - EYE_S;
    if (Math.hypot(ex, ez) > 0.03 || y < -0.01) { ex = 1; ez = 1; }
    const o = i * F;
    vb[o] = s / L; vb[o + 1] = x; vb[o + 2] = y; vb[o + 3] = z + s;          // lzExtra: tiny forward offsets (caps)
    vb[o + 4] = n[0]; vb[o + 5] = n[1]; vb[o + 6] = n[2]; vb[o + 7] = bump;
    vb[o + 8] = s; vb[o + 9] = jaw; vb[o + 10] = ex; vb[o + 11] = ez;
  }
  for (let j = 0; j < nLeg; j++) {
    const { s, q, n } = legVerts[j], o = (nBody + j) * F;
    vb[o] = s / L; vb[o + 1] = q[0]; vb[o + 2] = q[1]; vb[o + 3] = q[2];
    vb[o + 4] = n[0]; vb[o + 5] = n[1]; vb[o + 6] = n[2]; vb[o + 7] = -1;
    vb[o + 8] = s + 0.2; vb[o + 9] = 1; vb[o + 10] = 1; vb[o + 11] = 1;
  }
  const ib = new Uint32Array(idx.length + legIdx.length);
  ib.set(idx); for (let i = 0; i < legIdx.length; i++) ib[idx.length + i] = legIdx[i] + nBody;
  // body triangles are wound for normals computed with cross(e1,e2); flip winding if needed is irrelevant (no culling)
  return { vb, ib, count: ib.length };
};

// ---------- behaviour: a croc with somewhere to be. It picks a spot, swims there, dives, drifts ----------
const PHASE = {
  cruise: { speed: 0.62, dur: [18, 40] },
  sink: { speed: 0.55, dur: [5, 5] },
  glide: { speed: 0.85, dur: [8, 16] },
  rise: { speed: 0.5, dur: [5, 5] },
  drift: { speed: 0.04, dur: [8, 22] },
};
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));

CC.Croc = class {
  constructor(seed = 5) {
    this.seed = seed;
    this.frames = new Float32Array(FRAMES * 16);
    this.pts = [];
    this.L = L;
    this.focus = null;
    this.reset();
  }
  reset() {
    const R = this.R = CC.rng(this.seed);
    this.t = 0; this.speed = 0.4; this.sub = 0; this.drift = 0; this.swim = 1;
    this.pos = null;
    const st = this.pickSpot();
    this.pos = st; this.heading = R() < 0.5 ? 0 : Math.PI;
    this.trail = [];
    for (let d = L + 3; d >= 0; d -= 0.05) this.trail.push([st[0] - Math.sin(this.heading) * d, st[1] - Math.cos(this.heading) * d]);
    this.phase = 'cruise'; this.phaseT = 0; this.phaseDur = 22;
    this.goal = this.pickSpot(); this.goalT = 0; this.goalBest = 1e9;
    this.head = [st[0], 0, st[1]]; this.fwd = [0, 0, 1]; this.mid = this.head; this.tail = this.head;
    this.prevImp = [];
    this.update(0);
  }
  // somewhere deep enough, inside the rippling part of the creek; usually near where you are looking
  pickSpot() {
    const R = this.R, H = CC.world.height, { x0, z0, size } = CC.SIM, m = 8;
    for (let i = 0; i < 300; i++) {
      let x, z;
      if (this.focus && R() < 0.7) { const a = R() * Math.PI * 2, r = 4 + R() * 18; x = this.focus[0] + Math.cos(a) * r; z = this.focus[1] + Math.sin(a) * r; }
      else { x = x0 + m + R() * (size - 2 * m); z = z0 + m + R() * (size - 2 * m); }
      if (x < x0 + m || x > x0 + size - m || z < z0 + m || z > z0 + size - m) continue;
      if (H(x, z) > -0.85) continue;
      if (this.pos && Math.hypot(x - this.pos[0], z - this.pos[1]) < 9) continue;
      return [x, z];
    }
    return [CC.world.creekX(0), 0];
  }
  nextPhase() {
    const R = this.R, p = this.phase;
    let n;
    if (p === 'cruise') n = R() < 0.55 ? 'sink' : 'drift';
    else if (p === 'sink') n = 'glide';
    else if (p === 'glide') n = 'rise';
    else if (p === 'rise') n = R() < 0.5 ? 'cruise' : 'drift';
    else n = 'cruise';
    this.phase = n; this.phaseT = 0;
    const [lo, hi] = PHASE[n].dur; this.phaseDur = R.range(lo, hi);
  }
  setTime(t) { this.reset(); for (let x = 0; x < t; x += 0.2) this.update(0.2, 1, true); this.update(0); }
  update(dt, speedMul = 1, skipFrames = false) {
    this.t += dt; this.phaseT += dt;
    if (this.phaseT > this.phaseDur) this.nextPhase();
    const k = this.phaseT / this.phaseDur, ease = smooth(0, 1, k);
    let sub = this.phase === 'sink' ? ease : this.phase === 'glide' ? 1 : this.phase === 'rise' ? 1 - ease : 0;
    const drift = this.phase === 'drift' ? 1 : 0;
    this.speed += (PHASE[this.phase].speed * speedMul - this.speed) * (1 - Math.exp(-dt * 0.7));
    this.sub += (sub - this.sub) * (1 - Math.exp(-dt * 1.5));
    this.drift += (drift - this.drift) * (1 - Math.exp(-dt * 0.5));
    this.swim = smooth(0.08, 0.4, this.speed);

    // steer towards the goal, around shallows and out of the edges of the rippling water
    const H = CC.world.height, { x0, z0, size } = CC.SIM;
    const [px, pz] = this.pos;
    const gx = this.goal[0] - px, gz = this.goal[1] - pz, gd = Math.hypot(gx, gz);
    this.goalT += dt;
    if (gd < this.goalBest - 0.5) { this.goalBest = gd; this.goalT = 0; }
    if (gd < 3 || this.goalT > 25) { this.goal = this.pickSpot(); this.goalBest = 1e9; this.goalT = 0; }
    const ok = h => {
      for (const d of [1.3, 2.6, 3.9]) {
        const x = px + Math.sin(h) * d, z = pz + Math.cos(h) * d;
        if (x < x0 + 5 || x > x0 + size - 5 || z < z0 + 5 || z > z0 + size - 5 || H(x, z) > -0.6) return false;
      }
      return true;
    };
    let want = Math.atan2(gx, gz);
    if (!ok(want)) {
      let found = false;
      for (const off of [0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4, 1.9, -1.9, 2.5, -2.5, Math.PI]) if (ok(this.heading + off)) { want = this.heading + off; found = true; break; }
      if (!found) {
        // boxed in: head for whichever way is deepest, or back towards the middle of the creek
        let best = -1e9;
        for (let k = 0; k < 16; k++) {
          const h = k / 16 * Math.PI * 2, x = px + Math.sin(h) * 2.5, z = pz + Math.cos(h) * 2.5;
          const inBox = x > x0 + 4 && x < x0 + size - 4 && z > z0 + 4 && z < z0 + size - 4;
          const score = -H(x, z) - (inBox ? 0 : 5) - Math.abs(wrapA(h - this.heading)) * 0.05;
          if (score > best) { best = score; want = h; }
        }
      }
    }
    const maxTurn = (0.12 + 0.5 * Math.min(this.speed, 1)) * dt;
    this.heading += clamp(wrapA(want - this.heading), -maxTurn, maxTurn);
    this.heading += (CC.noise(this.t * 0.08, 3.3) - 0.5) * 0.2 * dt;
    const slow = H(px + Math.sin(this.heading) * 1.2, pz + Math.cos(this.heading) * 1.2) > -0.45 ? 0.35 : 1;
    this.pos = [clamp(px + Math.sin(this.heading) * this.speed * slow * dt, x0 + 3, x0 + size - 3), clamp(pz + Math.cos(this.heading) * this.speed * slow * dt, z0 + 3, z0 + size - 3)];
    const last = this.trail[this.trail.length - 1];
    if (Math.hypot(this.pos[0] - last[0], this.pos[1] - last[1]) > 0.04) {
      this.trail.push(this.pos.slice());
      if (this.trail.length > (L + 4) / 0.04) this.trail.shift();
    }
    if (skipFrames) return;
    this.buildFrames();
  }
  // a point `s` metres back along the path the snout has taken
  trailSampler() {
    const tr = this.trail, head = this.pos;
    let i = tr.length - 1, acc = 0, a = head, b = tr[i];
    let segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return s => {
      while (acc + segLen < s && i > 0) { acc += segLen; a = b; i--; b = tr[i]; segLen = Math.hypot(b[0] - a[0], b[1] - a[1]); }
      const t = segLen > 1e-6 ? clamp((s - acc) / segLen, 0, 1) : 0;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
  }
  buildFrames() {
    const H = CC.world.height, t = this.t;
    const pts = this.pts; pts.length = 0;
    const freq = 0.22 + this.speed * 0.55, lam = 2.3;
    const at = this.trailSampler();
    const q0 = [], dirs = [];
    for (let i = 0; i < FRAMES; i++) q0.push(at(i / (FRAMES - 1) * L));
    for (let i = 0; i < FRAMES; i++) {
      const a = q0[Math.max(0, i - 1)], b = q0[Math.min(FRAMES - 1, i + 1)];
      let fx = a[0] - b[0], fz = a[1] - b[1]; const fl = Math.hypot(fx, fz);
      if (fl < 1e-5) { fx = Math.sin(this.heading); fz = Math.cos(this.heading); } else { fx /= fl; fz /= fl; }
      dirs.push([fx, fz]);
    }
    for (let i = 0; i < FRAMES; i++) {
      const s = i / (FRAMES - 1) * L, q = q0[i], [fx, fz] = dirs[i];
      const rx = fz, rz = -fx;
      const amp = (0.015 + 0.22 * smooth(1.0, 3.8, s)) * this.swim + 0.02 * smooth(2.5, 3.8, s) * Math.sin(t * 0.7);
      const wv = Math.sin((s / lam - t * freq) * Math.PI * 2) * amp;
      const x = q[0] + rx * wv, z = q[1] + rz * wv;
      const breath = Math.sin(t * 0.9) * 0.006;
      let yTop = 0.05 + breath;
      yTop -= this.drift * (0.04 + 0.06 * smooth(0.6, 2.2, s));
      yTop += this.drift * 0.012 * (1 - smooth(0.0, 0.6, s));
      yTop -= 0.03 * smooth(2.0, 3.8, s) * (1 - this.drift);
      const deep = -0.62 - 0.08 * Math.sin(s * 0.8);
      let y = mix(yTop, deep, smooth(0, 1, this.sub));
      const [, ht, hb] = prof(s);
      y = Math.max(y, H(x, z) + ht + hb + 0.06);
      pts.push([x, y, z]);
    }
    const F = this.frames;
    for (let i = 0; i < FRAMES; i++) {
      const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(FRAMES - 1, i + 1)];
      let f = CC.v3.sub(a, b); if (CC.v3.len(f) < 1e-5) f = [Math.sin(this.heading), 0, Math.cos(this.heading)];
      f = CC.v3.norm(f);
      if (i === 0) { const g = CC.v3.sub(pts[0], pts[1]); if (CC.v3.len(g) > 1e-5) f = CC.v3.norm(g); }
      const u = CC.v3.norm(CC.v3.sub([0, 1, 0], CC.v3.mul(f, f[1])));
      const r = CC.v3.cross(u, f);
      const o = i * 16;
      F[o] = p[0]; F[o + 1] = p[1]; F[o + 2] = p[2]; F[o + 3] = i / (FRAMES - 1);
      F[o + 4] = r[0]; F[o + 5] = r[1]; F[o + 6] = r[2];
      F[o + 8] = u[0]; F[o + 9] = u[1]; F[o + 10] = u[2];
      F[o + 12] = f[0]; F[o + 13] = f[1]; F[o + 14] = f[2];
    }
    this.head = pts[0];
    this.fwd = CC.v3.norm([Math.sin(this.heading), 0, Math.cos(this.heading)]);
    this.mid = pts[Math.round(FRAMES * 0.33)];
    this.tail = pts[FRAMES - 1];
  }
  // sim impulses: the body displaces water where it arrives and gives it back where it left,
  // so a moving croc sheds a wake and a still one leaves the surface calm
  impulses(simToTex, out, dt) {
    const pts = this.pts; if (!pts.length) return;
    this.prevImp = this.prevImp || [];
    let k = 0;
    for (let i = 0; i < FRAMES; i += 4, k++) {
      const s = i / (FRAMES - 1) * L, p = pts[i];
      const [hw, ht] = prof(s);
      const top = p[1], bottom = p[1] - ht * 2;
      const near = (top < -0.3 || bottom > 0.02) ? 0 : smooth(-0.3, -0.02, top);
      const q = simToTex(p[0], p[2]);
      const prev = this.prevImp[k];
      this.prevImp[k] = q && near > 0 ? { q, a: 0.012 * near * (hw / 0.3), r: Math.max(1.6, hw * 1.6 / q[2]) } : null;
      if (!q || !prev || near <= 0) continue;
      const cur = this.prevImp[k];
      out.push([cur.q[0], cur.q[1], cur.r, -cur.a]);
      out.push([prev.q[0], prev.q[1], prev.r, prev.a]);
    }
    const tp = pts[FRAMES - 4];
    if (tp[1] > -0.25) {
      const q = simToTex(tp[0], tp[2]);
      if (q) out.push([q[0], q[1], 1.6, 0.0012 * Math.sin(this.t * (0.22 + this.speed * 0.55) * Math.PI * 2) * this.swim * dt * 60]);
    }
  }
};
CC.CROC_FRAMES = FRAMES;
})();
