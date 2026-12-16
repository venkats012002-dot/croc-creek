/* Croc Creek — the place. A mangrove creek that opens into a lake, Bhitarkanika-style.
   Everything here is generated from code on load: terrain, trees, roots, reeds, the croc's route. */
(() => {
const CC = window.CC;
const { fbm, noise, smooth, clamp } = CC;

// ---------- the shape of the water ----------
const creekX = z => 6 * Math.sin(z * 0.035) + 3 * Math.sin(z * 0.011 + 1.3);
const creekHalfW = z => 6.6 + 1.6 * Math.sin(z * 0.05 + 0.4) + 1.4 * (fbm(z * 0.03, 3.3, 2) - 0.5);
const LAKE = { x: 14, z: 96, rx: 64, rz: 46 };
function smin(a, b, k) { const h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1); return b + (a - b) * h - k * h * (1 - h); }

// signed distance to the shore: negative = water, positive = land (metres, roughly)
function shore(x, z) {
  const dC = Math.abs(x - creekX(z)) - creekHalfW(z);
  const kx = (x - LAKE.x) / LAKE.rx, kz = (z - LAKE.z) / LAKE.rz;
  const dL = (Math.hypot(kx, kz) - 1) * Math.min(LAKE.rx, LAKE.rz) * 0.85;
  let d = smin(dC, dL, 12);
  d += (fbm(x * 0.05, z * 0.05, 3) - 0.5) * 7 + (noise(x * 0.31, z * 0.31) - 0.5) * 1.1;
  // a small backwater inlet on the east bank, where the croc likes to drift
  const bx = x - (creekX(-6) + 9.5), bz = (z + 6) * 0.6;
  d = smin(d, Math.hypot(bx, bz) - 3.2, 3);
  return d;
}

function height(x, z) {
  const d = shore(x, z);
  const n = fbm(x * 0.14 + 3.1, z * 0.14 - 7.7, 3) - 0.5;
  const amp = CC.mix(0.28, 0.16, smooth(-2, 2, d));
  let h;
  if (d < 0) h = -0.12 - 1.35 * smooth(0, -6, d) - 0.7 * smooth(-10, -32, d);
  else h = -0.12 + 0.5 * smooth(0, 4, d) + 0.55 * smooth(4, 22, d) + 1.6 * smooth(18, 70, d) * fbm(x * 0.02, z * 0.02, 2);
  return h + n * amp;
}

CC.world = { creekX, creekHalfW, shore, height, LAKE };

// clearings on the banks where a person could stand and watch: kept free of trees when the forest grows
CC.buildViewpoints = function () {
  const vps = [];
  const zs = [-21, -14, -7, 0, 7, 14, 21, 27];
  zs.forEach((z, i) => {
    for (const side of [i % 2 ? 1 : -1]) {
      const cx = creekX(z);
      let x = cx + side * 2.5, found = null;
      for (let d = 2.5; d < 16; d += 0.2) {
        x = cx + side * d;
        if (height(x, z) > 0.08) { found = x + side * 0.5; break; }
      }
      if (found == null) continue;
      vps.push({ x: found, z, y: Math.max(height(found, z), 0.05), side, lookX: cx, lookZ: z });
    }
  });
  CC.world.viewpoints = vps;
  return vps;
};

// ---------- terrain mesh: a grid that is dense near the creek and coarse far away ----------
CC.buildTerrain = function () {
  const NX = 440, NZ = 460;
  const X0 = -140, X1 = 160, Z0 = -150, Z1 = 190, CXm = 4, CZm = 2;
  const warp = t => t * (0.33 + 0.67 * t * t);
  const xs = new Float32Array(NX), zs = new Float32Array(NZ);
  for (let i = 0; i < NX; i++) { const t = i / (NX - 1) * 2 - 1; xs[i] = t < 0 ? CXm + warp(t) * (CXm - X0) : CXm + warp(t) * (X1 - CXm); }
  for (let j = 0; j < NZ; j++) { const t = j / (NZ - 1) * 2 - 1; zs[j] = t < 0 ? CZm + warp(t) * (CZm - Z0) : CZm + warp(t) * (Z1 - CZm); }
  const H = new Float32Array(NX * NZ), D = new Float32Array(NX * NZ);
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i; H[k] = height(xs[i], zs[j]); D[k] = shore(xs[i], zs[j]);
  }
  const F = 7, vb = new Float32Array(NX * NZ * F);
  for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i, o = k * F;
    const i0 = Math.max(0, i - 1), i1 = Math.min(NX - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(NZ - 1, j + 1);
    const dhx = (H[j * NX + i1] - H[j * NX + i0]) / (xs[i1] - xs[i0]);
    const dhz = (H[j1 * NX + i] - H[j0 * NX + i]) / (zs[j1] - zs[j0]);
    const nl = Math.hypot(dhx, 1, dhz);
    vb[o] = xs[i]; vb[o + 1] = H[k]; vb[o + 2] = zs[j];
    vb[o + 3] = -dhx / nl; vb[o + 4] = 1 / nl; vb[o + 5] = -dhz / nl; vb[o + 6] = D[k];
  }
  const ib = new Uint32Array((NX - 1) * (NZ - 1) * 6);
  let p = 0;
  for (let j = 0; j < NZ - 1; j++) for (let i = 0; i < NX - 1; i++) {
    const a = j * NX + i, b = a + 1, c = a + NX, d = c + 1;
    ib[p++] = a; ib[p++] = c; ib[p++] = b; ib[p++] = b; ib[p++] = c; ib[p++] = d;
  }
  return { vb, ib, count: ib.length };
};

// ---------- tubes (trunks, prop roots, branches, logs) ----------
function bez(p0, p1, p2, p3, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1], a * p0[2] + b * p1[2] + c * p2[2] + d * p3[2]];
}
function Tubes() {
  const v = [], idx = [];
  const V = CC.v3;
  return {
    v, idx,
    // ctrl: 4 bezier points; r0, r1 radii; seg radial; vOffset for bark uv
    add(ctrl, r0, r1, radial = 6, kind = 0) {
      const len = V.len(V.sub(ctrl[3], ctrl[0])) * 1.15;
      const steps = Math.max(3, Math.min(18, Math.round(len / 0.28)));
      const pts = [];
      for (let s = 0; s <= steps; s++) pts.push(bez(ctrl[0], ctrl[1], ctrl[2], ctrl[3], s / steps));
      let prevN = null, along = 0;
      const base = v.length / 9;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps, P = pts[s];
        const T = V.norm(V.sub(pts[Math.min(steps, s + 1)], pts[Math.max(0, s - 1)]));
        let N;
        if (!prevN) { const ref = Math.abs(T[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]; N = V.norm(V.cross(ref, T)); }
        else { N = V.norm(V.sub(prevN, V.mul(T, V.dot(prevN, T)))); }
        prevN = N;
        const B = V.cross(T, N);
        const r = r0 + (r1 - r0) * Math.pow(t, 0.8);
        if (s > 0) along += V.len(V.sub(P, pts[s - 1]));
        for (let k = 0; k <= radial; k++) {
          const a = k / radial * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
          const n = [N[0] * ca + B[0] * sa, N[1] * ca + B[1] * sa, N[2] * ca + B[2] * sa];
          v.push(P[0] + n[0] * r, P[1] + n[1] * r, P[2] + n[2] * r, n[0], n[1], n[2], k / radial, along, kind);
        }
      }
      for (let s = 0; s < steps; s++) for (let k = 0; k < radial; k++) {
        const a = base + s * (radial + 1) + k, b = a + 1, c = a + radial + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
  };
}

// ---------- the whole set: trees, roots, leaf sprays, reeds, pneumatophores ----------
CC.buildFlora = function (seed = 7) {
  const R = CC.rng(seed), V = CC.v3;
  const tubes = Tubes();
  const cores = [];    // dark inner crowns: x, y, z, radius, squash, seed, tint, 0
  const cards = [];    // leaf sprays: x, y, z, size, nx, ny, nz, seed, ox, oy, oz, roll
  const blades = [];   // x, y, z, height, width, yaw, lean, curve, seed, kind, tint, 0
  const trees = [];

  const gradShore = (x, z) => {
    const e = 0.8, gx = shore(x + e, z) - shore(x - e, z), gz = shore(x, z + e) - shore(x, z - e);
    const l = Math.hypot(gx, gz) || 1; return [gx / l, gz / l];
  };
  // a crown = leaf rosettes filling an ellipsoid (far crowns also get a solid core to read as mass)
  const balls = [];
  const crown = (c, r, squash, far) => {
    const tint = R();
    balls.push([c[0], c[1], c[2], r]);
    if (far) cores.push(c[0], c[1], c[2], r * 0.72, squash * 0.85, R(), tint, 1);
    const n = Math.round(clamp(r * r * (far ? 6 : 30), 10, 380));
    for (let k = 0; k < n; k++) {
      const u = R() * 2 - 1, th = R() * Math.PI * 2, sq = Math.sqrt(1 - u * u);
      let dir = [sq * Math.cos(th), u, sq * Math.sin(th)];
      if (dir[1] < -0.35 && R() < 0.65) dir[1] *= -0.4;
      dir = V.norm(dir);
      const f = far ? 0.62 + 0.42 * Math.sqrt(R()) : 0.22 + 0.82 * Math.sqrt(R());
      const pos = [c[0] + dir[0] * r * f, c[1] + dir[1] * r * squash * f, c[2] + dir[2] * r * f];
      const size = far ? R.range(1.1, 1.7) : R.range(0.5, 0.78);
      const nrm = V.norm(V.add(dir, [R.range(-0.9, 0.9), R.range(-0.2, 1.1), R.range(-0.9, 0.9)]));
      cards.push(pos[0], pos[1], pos[2], size, nrm[0], nrm[1], nrm[2], R() + tint * 0.001, dir[0] * f, dir[1] * f, dir[2] * f, R() * 6.283);
    }
  };
  const wobble = (p, a) => [p[0] + R.range(-a, a), p[1], p[2] + R.range(-a, a)];

  function rhizophora(x, z, y, d, s) {
    const [sx, sz] = gradShore(x, z);
    const leanAmt = d < 4 ? R.range(0.1, 0.45) : R.range(0, 0.12);
    const lean = [-sx * leanAmt, 0, -sz * leanAmt];
    const base = y + R.range(0.55, 1.05) * s;
    const h = R.range(1.3, 2.4) * s;
    const top = [x + lean[0] * h, base + h, z + lean[2] * h];
    const rT = R.range(0.08, 0.14) * s;
    tubes.add([[x, base, z], wobble([x + lean[0] * h * 0.3, base + h * 0.35, z + lean[2] * h * 0.3], 0.15), wobble([top[0], top[1] - h * 0.3, top[2]], 0.15), top], rT, rT * 0.7, 7, 0);
    // prop roots, uneven like the real thing
    const nR = 10 + Math.floor(R() * 9);
    const angles = Array.from({ length: nR }, () => R() * Math.PI * 2).sort((a, b) => a - b);
    for (const a of angles) {
      const hs = R.range(-0.35, 1.3) * s;
      const P0 = [x + lean[0] * hs, base + hs, z + lean[2] * hs];
      const reach = R.range(0.8, 1.6) + Math.max(0, hs) * R.range(0.4, 0.9);
      const gxp = x + Math.cos(a) * reach, gzp = z + Math.sin(a) * reach;
      const gy = height(gxp, gzp) - 0.25;
      const out = [Math.cos(a), 0, Math.sin(a)];
      const lift = R.range(0.15, 0.55);
      const P1 = V.add(P0, V.add(V.mul(out, reach * R.range(0.25, 0.5)), [R.range(-0.15, 0.15), lift, R.range(-0.15, 0.15)]));
      const P2 = [gxp - out[0] * reach * R.range(0.0, 0.25), gy + R.range(0.35, 1.0), gzp - out[2] * reach * R.range(0.0, 0.25)];
      tubes.add([P0, P1, P2, [gxp, gy, gzp]], R.range(0.028, 0.05) * s, R.range(0.022, 0.035), 5, 1);
    }
    // branches, crowns and a few drop roots hanging straight down
    const nB = 3 + Math.floor(R() * 3);
    crown([top[0], top[1] + R.range(0.6, 1.2), top[2]], R.range(1.4, 2.1) * s, R.range(0.5, 0.65));
    for (let b = 0; b < nB; b++) {
      const a = R() * Math.PI * 2, out = [Math.cos(a), 0, Math.sin(a)];
      const len = R.range(1.4, 2.8) * s;
      const from = V.lerp([x, base, z], top, R.range(0.55, 1.0));
      const end = [from[0] + out[0] * len, from[1] + R.range(0.4, 1.4), from[2] + out[2] * len];
      tubes.add([from, wobble(V.add(from, [out[0] * len * 0.3, 0.5, out[2] * len * 0.3]), 0.2), V.lerp(from, end, 0.75), end], rT * 0.55, rT * 0.22, 5, 0);
      crown(end, R.range(1.1, 1.8) * s, R.range(0.5, 0.68));
      if (R() < 0.45) {
        const dp = V.lerp(from, end, R.range(0.4, 0.9)), gy = height(dp[0], dp[2]) - 0.15;
        tubes.add([dp, [dp[0], CC.mix(dp[1], gy, 0.33), dp[2]], [dp[0] + R.range(-0.1, 0.1), CC.mix(dp[1], gy, 0.66), dp[2] + R.range(-0.1, 0.1)], [dp[0] + R.range(-0.15, 0.15), gy, dp[2] + R.range(-0.15, 0.15)]], 0.012, 0.016, 4, 1);
      }
    }
    if (d < 3.5 && R() < 0.6) {      // a long low limb out over the water
      const reach = R.range(3, 6);
      const P0 = [x + lean[0] * 0.8, base + R.range(0.5, 1.2), z + lean[2] * 0.8];
      const end = [P0[0] - sx * reach, P0[1] + R.range(-0.3, 0.6), P0[2] - sz * reach];
      tubes.add([P0, [P0[0] - sx * reach * 0.4, P0[1] + 0.45, P0[2] - sz * reach * 0.4], [end[0] + sx * 0.8, end[1] + 0.25, end[2] + sz * 0.8], end], rT * 0.6, 0.03, 6, 0);
      crown([end[0], end[1] + 0.45, end[2]], R.range(0.9, 1.5), 0.55);
    }
  }
  function avicennia(x, z, y, d, s) {
    const stems = 1 + Math.floor(R() * 3);
    for (let k = 0; k < stems; k++) {
      const a = R() * Math.PI * 2, tilt = R.range(0.05, 0.35);
      const h = R.range(2.2, 3.8) * s, rT = R.range(0.07, 0.13) * s;
      const b0 = [x + Math.cos(a) * 0.2, y - 0.1, z + Math.sin(a) * 0.2];
      const top = [b0[0] + Math.cos(a) * h * tilt, b0[1] + h, b0[2] + Math.sin(a) * h * tilt];
      tubes.add([b0, wobble(V.lerp(b0, top, 0.33), 0.2), wobble(V.lerp(b0, top, 0.66), 0.2), top], rT, rT * 0.6, 6, 3);
      crown([top[0], top[1] + 0.4, top[2]], R.range(1.5, 2.4) * s, R.range(0.6, 0.78));
      for (let b = 0; b < 2; b++) {
        const ba = R() * Math.PI * 2, len = R.range(1.0, 2.0);
        const from = V.lerp(b0, top, R.range(0.6, 0.9));
        const end = [from[0] + Math.cos(ba) * len, from[1] + R.range(0.3, 1.0), from[2] + Math.sin(ba) * len];
        tubes.add([from, V.lerp(from, end, 0.33), V.lerp(from, end, 0.66), end], rT * 0.5, rT * 0.25, 5, 3);
        crown(end, R.range(1.1, 1.7) * s, 0.62);
      }
    }
    if (d < 10) for (let k = 0; k < 140; k++) {
      const a = R() * Math.PI * 2, rr = 0.4 + Math.sqrt(R()) * 3.6, px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
      const py = height(px, pz);
      if (py < -0.35 || py > 0.7) continue;
      blades.push(px, py - 0.02, pz, R.range(0.1, 0.34), R.range(0.012, 0.022), R() * 6.283, R.range(0, 0.12), 0, R(), 2, R(), 0);
    }
  }
  function shrub(x, z, y, s) {   // the low fringe that hides the trunks behind it
    const n = 2 + Math.floor(R() * 3);
    for (let k = 0; k < n; k++) {
      const c = [x + R.range(-1.2, 1.2), y + R.range(0.7, 1.7) * s, z + R.range(-1.2, 1.2)];
      tubes.add([[c[0], y - 0.1, c[2]], [c[0] + R.range(-0.2, 0.2), CC.mix(y, c[1], 0.4), c[2]], [c[0], CC.mix(y, c[1], 0.8), c[2] + R.range(-0.2, 0.2)], c], 0.05, 0.03, 5, 0);
      crown(c, R.range(0.9, 1.5) * s, R.range(0.55, 0.75));
    }
  }

  const vps = CC.world.viewpoints || CC.buildViewpoints();
  const nearVp = (x, z, r) => vps.some(v => Math.hypot(v.x - x, v.z - z) < r);
  // keep the spot itself and the wedge of view towards the water open; trees behind and beside it stay
  const inView = (x, z) => vps.some(v => {
    const dx = x - v.x, dz = z - v.z, d = Math.hypot(dx, dz);
    if (d < 3.4) return true;
    if (d > 11) return false;
    const fx = -v.side, cos = (dx * fx) / d;
    return cos > 0.5;
  });
  // trees: dense along the water, clumped further back, a canopy mass in the distance
  for (let gx = -136; gx < 158; gx += 3.1) for (let gz = -146; gz < 188; gz += 3.1) {
    const x = gx + R.range(-1.3, 1.3), z = gz + R.range(-1.3, 1.3);
    const d = shore(x, z);
    if (d < -1.3) continue;
    if (inView(x, z)) continue;
    const far = Math.hypot(x - 4, z - 2);
    const step = far < 80 ? 1 : 2.6;   // thin out far away (bigger crowns make up for it)
    if (far >= 80 && R() > 1 / (step * step)) continue;
    let dens = d < 2.5 ? 0.62 : d < 9 ? 0.42 : d < 25 ? 0.22 : 0.18;
    dens *= 0.35 + 1.1 * CC.noise(x * 0.06 + 11, z * 0.06 - 4);
    if (R() > dens) continue;
    const y = height(x, z);
    trees.push({ x, z, y, d, rhizo: false });
    if (far >= 80) {
      const h = R.range(3.5, 6.5), r = R.range(3.2, 5.0);
      tubes.add([[x, y - 0.2, z], [x, y + h * 0.3, z], [x, y + h * 0.6, z], [x, y + h - r * 0.3, z]], 0.25, 0.14, 5, 0);
      crown([x, y + h, z], r, R.range(0.42, 0.55), true);
      continue;
    }
    const roll = R();
    const s = R.range(0.85, 1.2);
    if (d < 4.5) { if (roll < 0.55) { rhizophora(x, z, y, d, s); trees[trees.length - 1].rhizo = true; } else if (roll < 0.88) shrub(x, z, y, s); else avicennia(x, z, y, d, s); }
    else if (d < 16) { if (roll < 0.3) { rhizophora(x, z, y, d, s); trees[trees.length - 1].rhizo = true; } else if (roll < 0.62) avicennia(x, z, y, d, s); else shrub(x, z, y, s * 1.2); }
    else { if (roll < 0.5) avicennia(x, z, y, d, s * 1.15); else { shrub(x, z, y, s * 1.4); } }
  }

  // fallen and half-sunk logs along the banks near the action
  for (let k = 0; k < 11; k++) {
    const z = R.range(-26, 32), side = R() < 0.5 ? -1 : 1;
    const cx = creekX(z), hw = creekHalfW(z);
    const xs = cx + side * (hw + R.range(0.5, 2.5)), ys = height(xs, z) + 0.15;
    const xe = cx + side * (hw - R.range(1.5, 3.5)), ze = z + R.range(-3, 3), ye = Math.max(height(xe, ze), -0.5) + R.range(-0.05, 0.12);
    tubes.add([[xs, ys, z], [CC.mix(xs, xe, 0.35), ys + 0.2, CC.mix(z, ze, 0.35)], [CC.mix(xs, xe, 0.7), ye + 0.15, CC.mix(z, ze, 0.7)], [xe, ye, ze]], R.range(0.09, 0.16), 0.05, 7, 2);
  }

  // sedge clumps crowd the water's edge
  for (let k = 0; k < 9000; k++) {
    const x = R.range(-60, 66), z = R.range(-60, 72);
    const d = shore(x, z);
    if (d < -1.1 || d > 3.0) continue;
    if (R() > 0.16) continue;
    if (nearVp(x, z, 2.2)) continue;
    const n = 50 + Math.floor(R() * 90), rad = R.range(0.3, 1.0), hBase = R.range(1.1, 2.1);
    const dry = R() * 0.35;
    for (let b = 0; b < n; b++) {
      const a = R() * Math.PI * 2, rr = Math.sqrt(R()) * rad, px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
      const py = height(px, pz);
      blades.push(px, py - 0.05, pz, hBase * R.range(0.55, 1.15), R.range(0.012, 0.022), a + R.range(-0.5, 0.5), R.range(0.05, 0.4) * (rr / rad + 0.25), R.range(0.1, 0.7), R(), 0, R() < dry ? 1 : R() * 0.7, 0);
    }
  }
  // short grass and seedlings on the banks
  for (let k = 0; k < 5000; k++) {
    const x = R.range(-48, 56), z = R.range(-50, 60);
    const d = shore(x, z);
    if (d < 1.5 || d > 30 || R() > 0.45) continue;
    if (nearVp(x, z, 1.2)) continue;
    const n = 10 + Math.floor(R() * 24), rad = R.range(0.15, 0.5);
    for (let b = 0; b < n; b++) {
      const a = R() * Math.PI * 2, rr = Math.sqrt(R()) * rad, px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
      blades.push(px, height(px, pz) - 0.02, pz, R.range(0.18, 0.6), R.range(0.01, 0.018), a, R.range(0.15, 0.6), R.range(0.2, 0.9), R(), 1, R(), 0);
    }
  }
  // pneumatophores in patches on the open mud
  for (let k = 0; k < 26000; k++) {
    const x = R.range(-40, 50), z = R.range(-42, 52);
    const y = height(x, z);
    if (y < -0.3 || y > 0.5) continue;
    if (CC.noise(x * 0.22, z * 0.22) < 0.55) continue;
    blades.push(x, y - 0.02, z, R.range(0.08, 0.3), R.range(0.012, 0.02), R() * 6.283, R.range(0, 0.1), 0, R(), 2, R(), 0);
  }

  return {
    tubes: { vb: new Float32Array(tubes.v), ib: new Uint32Array(tubes.idx), count: tubes.idx.length },
    cores: new Float32Array(cores), coreCount: cores.length / 8,
    cards: new Float32Array(cards), cardCount: cards.length / 12,
    blades: new Float32Array(blades), bladeCount: blades.length / 12,
    trees, balls,
  };
};

// ---------- leaf atlas: four bunches of thick oval leaves, drawn once, mipmapped ----------
CC.buildLeafAtlas = function () {
  const N = 512, cell = 256, R = CC.rng(11);
  const base = new Uint8Array(N * N * 4);
  for (let v = 0; v < 4; v++) {
    const ox = (v % 2) * cell, oy = (v >> 1) * cell;
    const leaves = [];
    for (let k = 0; k < 8; k++) {
      const a = R() * Math.PI * 2;
      leaves.push({ cx: R.range(-0.52, 0.52), cy: R.range(-0.52, 0.52), dx: Math.cos(a), dy: Math.sin(a), len: R.range(0.28, 0.44), id: R() });
    }
    for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
      const u = (x + 0.5) / cell * 2 - 1, w = (y + 0.5) / cell * 2 - 1;
      let best = 0, id = 0, tilt = 0.5, rib = 0;
      for (const L of leaves) {
        const px = u - L.cx, py = w - L.cy;
        const lx = px * L.dx + py * L.dy, ly = -px * L.dy + py * L.dx;
        if (Math.abs(lx) > L.len) continue;
        const t = lx / L.len * 0.5 + 0.5;
        const halfW = L.len * 0.42 * Math.pow(Math.max(Math.sin(Math.PI * Math.pow(t, 0.85)), 0), 0.6);
        const m = CC.smooth(halfW, halfW * 0.8, Math.abs(ly));
        if (m > best) { best = m; id = L.id; tilt = 0.5 + 0.5 * CC.clamp(ly / Math.max(halfW, 1e-3), -1, 1); rib = CC.smooth(0.012, 0.0, Math.abs(ly)) * (t > 0.08 && t < 0.92 ? 1 : 0); }
      }
      const o = ((oy + y) * N + ox + x) * 4;
      base[o] = best * 255; base[o + 1] = id * 255; base[o + 2] = tilt * 255; base[o + 3] = rib * 255;
    }
  }
  const mips = [base];
  let size = N, cur = base;
  while (size > 1) {
    const ns = size >> 1, nx = new Uint8Array(ns * ns * 4);
    for (let y = 0; y < ns; y++) for (let x = 0; x < ns; x++) for (let c = 0; c < 4; c++) {
      const a = cur[((2 * y) * size + 2 * x) * 4 + c], b = cur[((2 * y) * size + 2 * x + 1) * 4 + c];
      const d = cur[((2 * y + 1) * size + 2 * x) * 4 + c], e = cur[((2 * y + 1) * size + 2 * x + 1) * 4 + c];
      nx[(y * ns + x) * 4 + c] = (a + b + d + e) >> 2;
    }
    mips.push(nx); cur = nx; size = ns;
  }
  return { size: N, mips };
};

// ---------- caustic network: tileable cell edges, baked once ----------
CC.buildCausticTex = function () {
  const N = 512, G = 12, R = CC.rng(17), pts = [];
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) pts.push([i + 0.1 + R() * 0.8, j + 0.1 + R() * 0.8]);
  const out = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = (x + 0.5) / N * G, v = (y + 0.5) / N * G, ci = Math.floor(u), cj = Math.floor(v);
    let d1 = 9, d2 = 9;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = ci + di, jj = cj + dj;
      const p = pts[(((jj % G) + G) % G) * G + (((ii % G) + G) % G)];
      const qx = p[0] - (((ii % G) + G) % G) + ii, qy = p[1] - (((jj % G) + G) % G) + jj;
      const dd = (qx - u) * (qx - u) + (qy - v) * (qy - v);
      if (dd < d1) { d2 = d1; d1 = dd; } else if (dd < d2) d2 = dd;
    }
    const e = Math.sqrt(d2) - Math.sqrt(d1);
    const c = 1 - CC.smooth(0, 0.42, e);
    const o = (y * N + x) * 4; out[o] = out[o + 1] = out[o + 2] = c * 255; out[o + 3] = 255;
  }
  return { size: N, data: out };
};

// ---------- the croc's route: a slow loop up one side of the creek and down the other ----------
CC.buildRoute = function () {
  const pts = [];
  const zsUp = [-20, -13, -6, 1, 8, 15, 22, 27];
  for (const z of zsUp) pts.push([creekX(z) + 2.5 + Math.sin(z * 0.4) * 0.6, z]);
  pts.push([creekX(31) + 1.0, 31.2]); pts.push([creekX(31.5) - 1.6, 31]);
  for (const z of [...zsUp].reverse()) pts.push([creekX(z) - 2.4 + Math.cos(z * 0.33) * 0.6, z]);
  pts.push([creekX(-24.5) - 1.0, -25]); pts.push([creekX(-25) + 1.4, -25.3]);
  return CC.loopPath(pts, 48);
};

// ---------- the water simulation's bed: terrain heights over the sim box ----------
CC.SIM = { x0: -29, z0: -29, size: 64, n: 512 };
CC.buildSimBed = function () {
  const { x0, z0, size, n } = CC.SIM, out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    out[j * n + i] = height(x0 + (i + 0.5) / n * size, z0 + (j + 0.5) / n * size);
  }
  return out;
};
})();
