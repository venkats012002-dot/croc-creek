/* Croc Creek — every shader, in WGSL. */
(() => {
const CC = window.CC;

const SCENE_STRUCT = /* wgsl */`
struct Scene {
  lightDir: vec4f,   // xyz towards the main light (sun or moon), w = 1 sun / 0 moon
  lightCol: vec4f,   // rgb radiance, w = time in seconds
  sunDir: vec4f,     // xyz, w = hour
  moonDir: vec4f,    // xyz, w = night 0..1
  zenith: vec4f,     // rgb, w = cloud cover
  horizon: vec4f,    // rgb, w = rain 0..1
  ambient: vec4f,    // rgb sky light, w = wetness
  fogCol: vec4f,     // rgb, w = density
  fog2: vec4f,       // x height falloff, y mist, z haze, w sun glow in the air
  water: vec4f,      // x clarity (absorption scale), y ripple strength, z refraction, w reflection
  waterTint: vec4f,  // rgb absorption per metre, w murk
  wind: vec4f,       // xy direction, z strength, w unused
  grade: vec4f,      // exposure, contrast, saturation, warmth
  post: vec4f,       // bloom, grain, vignette, dissolve
  simBox: vec4f,     // x0, z0, size, 1/size
  croc: vec4f,       // head xyz, eyeshine
  shadowVP: mat4x4f,
};`;

const COMMON = SCENE_STRUCT + /* wgsl */`
struct Camera { viewProj: mat4x4f, invViewProj: mat4x4f, pos: vec4f, right: vec4f, up: vec4f, params: vec4f };
@group(0) @binding(0) var<uniform> C: Camera;
@group(0) @binding(1) var<uniform> S: Scene;
@group(0) @binding(2) var shadowTex: texture_depth_2d;
@group(0) @binding(3) var shadowSmp: sampler_comparison;
@group(0) @binding(4) var linSmp: sampler;
@group(0) @binding(5) var waterTex: texture_2d<f32>;
@group(0) @binding(6) var causticTex: texture_2d<f32>;
@group(0) @binding(7) var repSmp: sampler;

struct MainOut { @location(0) color: vec4f, @location(1) dist: f32 };

fn T() -> f32 { return S.lightCol.w; }
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
fn h2(p: vec2i) -> f32 { return f32(pcg(bitcast<u32>(p.x) + pcg(bitcast<u32>(p.y)))) * 2.3283064e-10; }
fn h3(p: vec3i) -> f32 { return f32(pcg(bitcast<u32>(p.x) + pcg(bitcast<u32>(p.y) + pcg(bitcast<u32>(p.z))))) * 2.3283064e-10; }
fn vn2(p: vec2f) -> f32 {
  let i = vec2i(floor(p)); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2i(1, 0)), u.x), mix(h2(i + vec2i(0, 1)), h2(i + vec2i(1, 1)), u.x), u.y);
}
fn vn3(p: vec3f) -> f32 {
  let i = vec3i(floor(p)); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  let a = mix(mix(h3(i), h3(i + vec3i(1, 0, 0)), u.x), mix(h3(i + vec3i(0, 1, 0)), h3(i + vec3i(1, 1, 0)), u.x), u.y);
  let b = mix(mix(h3(i + vec3i(0, 0, 1)), h3(i + vec3i(1, 0, 1)), u.x), mix(h3(i + vec3i(0, 1, 1)), h3(i + vec3i(1, 1, 1)), u.x), u.y);
  return mix(a, b, u.z);
}
fn fbm2(p: vec2f, oct: i32) -> f32 {
  var s = 0.0; var a = 0.5; var q = p; var n = 0.0;
  for (var i = 0; i < oct; i++) { s += a * vn2(q); n += a; a *= 0.5; q = q * 2.03 + vec2f(17.3, -9.1); }
  return s / n;
}
// value noise with its slope, in one go: (value, d/dx, d/dy)
fn vn2d(p: vec2f) -> vec3f {
  let i = vec2i(floor(p)); let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f); let du = 6.0 * f * (1.0 - f);
  let a = h2(i); let b = h2(i + vec2i(1, 0)); let c = h2(i + vec2i(0, 1)); let d = h2(i + vec2i(1, 1));
  let k = a - b - c + d;
  return vec3f(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, du * vec2f((b - a) + k * u.y, (c - a) + k * u.x));
}
fn fbm2d(p: vec2f, oct: i32) -> vec3f {
  var s = vec3f(0.0); var a = 0.5; var q = p; var fr = 1.0; var n = 0.0;
  for (var i = 0; i < oct; i++) { let r = vn2d(q); s += vec3f(r.x, r.yz * fr) * a; n += a; a *= 0.5; q = q * 2.03 + vec2f(17.3, -9.1); fr *= 2.03; }
  return s / n;
}
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

// ---------- sky ----------
fn skyBase(d: vec3f) -> vec3f {
  let y = d.y;
  var c = mix(S.horizon.rgb, S.zenith.rgb, pow(clamp(y, 0.0, 1.0), 0.45));
  c = mix(c, S.horizon.rgb * 0.82, smoothstep(0.0, -0.3, y));
  let sunUp = smoothstep(-0.16, 0.04, S.sunDir.y);
  let sd = max(dot(d, S.sunDir.xyz), 0.0);
  c += S.horizon.rgb * (pow(sd, 5.0) * 0.3 + pow(sd, 48.0) * 0.8) * sunUp * (1.0 - 0.6 * S.horizon.w);
  return c;
}
fn cloudAt(d: vec3f) -> f32 {
  if (d.y <= 0.0) { return 0.0; }
  let p = d.xz / (d.y + 0.12) * 0.85 + vec2f(T() * 0.0035, T() * 0.0013);
  let n = fbm2(p, 5);
  let cover = S.zenith.w;
  return smoothstep(1.0 - cover, 1.0 - cover + 0.3, n) * smoothstep(0.0, 0.2, d.y);
}
fn skyColor(d: vec3f) -> vec3f {
  var c = skyBase(d);
  let sunUp = smoothstep(-0.16, 0.04, S.sunDir.y);
  let sd = max(dot(d, S.sunDir.xyz), 0.0);
  let cl = cloudAt(d);
  let lit = S.horizon.rgb * 0.95 + S.lightCol.rgb * 0.22 * S.lightDir.w + vec3f(0.03);
  let shade = S.zenith.rgb * 0.55 + S.horizon.rgb * 0.35;
  let cloudCol = mix(lit, shade, 0.3 + 0.45 * S.horizon.w) * (1.0 + pow(sd, 6.0) * 0.7 * sunUp);
  c = mix(c, cloudCol, cl * 0.88);
  c += S.lightCol.rgb * S.lightDir.w * smoothstep(0.99955, 0.99985, sd) * sunUp * (1.0 - cl) * 22.0;
  let night = S.moonDir.w;
  if (night > 0.01 && d.y > 0.0) {
    let q = d.xz / (d.y + 0.4) * 230.0;
    let cid = vec2i(floor(q)); let hv = h2(cid);
    let fp = fract(q) - 0.5;
    let tw = 0.6 + 0.4 * sin(T() * (1.5 + hv * 4.0) + hv * 50.0);
    let st = smoothstep(0.3, 0.0, length(fp)) * step(0.991, hv) * tw;
    c += vec3f(0.8, 0.86, 1.0) * st * 1.4 * night * (1.0 - cl) * smoothstep(0.0, 0.25, d.y);
  }
  let md = max(dot(d, S.moonDir.xyz), 0.0);
  c += vec3f(0.92, 0.94, 1.0) * (smoothstep(0.99972, 0.99986, md) * 3.0 + pow(md, 260.0) * 0.1) * night * (1.0 - cl * 0.85);
  return c;
}

// ---------- air: height fog, low mist over the water, sun glow ----------
fn fogFrom(col: vec3f, wp: vec3f, org: vec3f) -> vec3f {
  let dv = wp - org; let dist = length(dv);
  if (dist < 0.01) { return col; }
  let dir = dv / dist;
  let k = S.fog2.x;
  let base = S.fogCol.w * exp(-k * max(org.y, -2.0));
  var od = base * dist;
  if (abs(dv.y) > 0.01) { od = base * (1.0 - exp(-k * dv.y)) / (k * dv.y) * dist; }
  let mist = S.fog2.y;
  if (mist > 0.001) {
    let yl = max(min(org.y, wp.y), 0.0);
    let mn = 0.45 + 0.55 * vn2((org.xz + wp.xz) * 0.02 + vec2f(T() * 0.015, T() * 0.004));
    od += mist * 0.014 * exp(-yl / 1.4) * dist * mn;
  }
  let f = 1.0 - exp(-od);
  let sunUp = smoothstep(-0.12, 0.1, S.sunDir.y);
  let sg = pow(max(dot(dir, S.sunDir.xyz), 0.0), 7.0) * S.fog2.w * sunUp;
  return mix(col, S.fogCol.rgb + S.horizon.rgb * sg, f);
}
// in the reflection pass the camera sits below the water: fog only the part of the path above it
fn reflOrigin(wp: vec3f) -> vec3f {
  let e = C.pos.xyz;
  let s = clamp(-e.y / max(wp.y - e.y, 1e-4), 0.0, 1.0);
  return e + (wp - e) * s;
}
fn airFog(col: vec3f, wp: vec3f) -> vec3f {
  if (C.pos.w > 0.5) { return fogFrom(col, wp, reflOrigin(wp)); }
  if (wp.y < 0.0) { return col; }     // under the surface: the water pass fogs the surface instead
  return fogFrom(col, wp, C.pos.xyz);
}

// ---------- light ----------
fn shadowAt(wp: vec3f, n: vec3f) -> f32 {
  let q = S.shadowVP * vec4f(wp + n * 0.05, 1.0);
  let uv = vec2f(q.x * 0.5 + 0.5, 0.5 - q.y * 0.5);
  let z = q.z - 0.0006;
  let tx = 1.6 / 2048.0;
  // 8 taps on a rotated disc: soft dapple edges like real leaf shadows
  let ang = h2(vec2i(i32(wp.x * 97.0), i32(wp.z * 89.0))) * 6.2832;
  let ca = cos(ang); let sa = sin(ang);
  var s = 0.0;
  let near = length(wp - C.pos.xyz) < 16.0;
  let taps = select(4, 8, near);
  let D = array<vec2f, 8>(vec2f(-0.61, 0.33), vec2f(0.18, -0.92), vec2f(0.77, 0.41), vec2f(-0.27, -0.38),
                          vec2f(0.35, 0.86), vec2f(-0.9, -0.27), vec2f(0.55, -0.37), vec2f(-0.13, 0.4));
  for (var k = 0; k < taps; k++) {
    let o = vec2f(D[k].x * ca - D[k].y * sa, D[k].x * sa + D[k].y * ca) * tx;
    s += textureSampleCompareLevel(shadowTex, shadowSmp, uv + o, z);
  }
  let inside = uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0 && q.z < 1.0;
  return select(1.0, s / f32(taps), inside);
}
fn causticsAt(wp: vec3f) -> f32 {
  // two drifting layers of a baked caustic network; where they cross, the light focuses
  let t = T();
  let w = vec2f(sin(wp.z * 0.41 + t * 0.45) + sin(wp.x * 0.23 - t * 0.2), cos(wp.x * 0.37 - t * 0.38) + cos(wp.z * 0.19 + t * 0.25)) * 0.03;
  let p = wp.xz * (1.7 / 12.0) + w;
  let q = mat2x2f(0.799, -0.602, 0.602, 0.799) * p * 1.37;
  let a = textureSampleLevel(causticTex, repSmp, p + vec2f(t * 0.011, t * 0.007), 0.0).r;
  let b = textureSampleLevel(causticTex, repSmp, q + vec2f(0.31 - t * 0.009, t * 0.012) - w * 0.7, 0.0).r;
  let m = 0.35 + 0.65 * vn2(wp.xz * 0.35 + vec2f(t * 0.04, -t * 0.03));
  return pow(a * b, 1.8) * 2.4 * m;
}
fn hemi(n: vec3f) -> vec3f {
  let down = S.ambient.rgb * vec3f(0.62, 0.56, 0.4) * 0.42;
  return mix(down, S.ambient.rgb, clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
}
fn waterAtten(depth: f32) -> vec3f { return exp(-S.waterTint.rgb * S.water.x * depth * 1.3); }
fn lightAt(wp: vec3f, n: vec3f) -> vec3f {
  var l = S.lightCol.rgb * shadowAt(wp, n);
  if (wp.y < 0.0) {
    l *= waterAtten(-wp.y);
    if (wp.y > -2.2 && length(wp - C.pos.xyz) < 45.0) {
      let cz = causticsAt(wp) * exp(wp.y * 0.8);
      l *= 0.72 + 0.85 * cz;
    } else { l *= 0.85; }
  }
  return l;
}
fn shade(alb: vec3f, n: vec3f, wp: vec3f, rough: f32, f0: f32, ao: f32, trans: f32) -> vec3f {
  let L = S.lightDir.xyz;
  let V = normalize(C.pos.xyz - wp);
  let li = lightAt(wp, n);
  let ndl = max(dot(n, L), 0.0);
  var amb = hemi(n) * ao;
  if (wp.y < 0.0) { amb = mix(amb, vec3f(luma(amb)) * vec3f(0.8, 0.9, 0.5), 0.7) * waterAtten(-wp.y); }
  var c = alb * (li * ndl + amb);
  c += alb * li * trans * pow(max(dot(-V, L), 0.0), 3.0) * 0.9;
  let H = normalize(L + V);
  let ndv = max(dot(n, V), 0.001);
  let fr = f0 + (1.0 - f0) * pow(1.0 - ndv, 5.0);
  let sp = mix(6.0, 1400.0, pow(1.0 - rough, 3.0));
  c += li * ndl * fr * pow(max(dot(n, H), 0.0), sp) * (sp + 8.0) * 0.04;
  if (wp.y > -0.02) { c += skyBase(reflect(-V, n)) * fr * (1.0 - rough) * (1.0 - rough) * ao * 0.7; }
  return c;
}
`;

// ---------- terrain ----------
const TERRAIN = COMMON + /* wgsl */`
struct TV { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) d: f32 };
@vertex fn vs(@location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) d: f32) -> TV {
  var o: TV; o.cp = C.viewProj * vec4f(pos, 1.0); o.wp = pos; o.n = nrm; o.d = d; return o;
}
fn terrainCol(i: TV) -> vec3f {
  let wp = i.wp; let y = wp.y;
  var n = normalize(i.n);
  if (length(wp - C.pos.xyz) < 28.0) {
    let d = fbm2d(wp.xz * 2.4, 3);
    n = normalize(n + vec3f(-d.y, 0.0, -d.z) * 0.12);
  }
  let big = fbm2(wp.xz * 0.21 + vec2f(3.0, 1.0), 4);
  let mid = vn2(wp.xz * 1.3);
  // under the water: pale sand, weed beds, ripple marks, sunk leaves
  var sand = vec3f(0.52, 0.44, 0.27) * (0.78 + 0.35 * fbm2(wp.xz * 0.7, 2));
  let ripple = sin(dot(wp.xz, vec2f(0.4, 3.1)) * 2.2 + big * 9.0);
  sand *= 0.93 + 0.07 * ripple;
  let weed = smoothstep(0.5, 0.64, big + (mid - 0.5) * 0.15) * smoothstep(-0.12, -0.5, y);
  sand = mix(sand, vec3f(0.055, 0.07, 0.028) * (0.7 + 0.6 * mid), weed);
  let sunk = smoothstep(0.66, 0.82, vn2(wp.xz * 4.0)) * smoothstep(-0.7, -0.05, y);
  sand = mix(sand, vec3f(0.17, 0.1, 0.045), sunk * 0.7);
  // wet mud at the edge
  let mud = vec3f(0.1, 0.078, 0.056) * (0.8 + 0.4 * mid);
  // leaf litter higher up
  let leaf = vn2(wp.xz * 6.0 + vec2f(big * 3.0));
  var dry = mix(vec3f(0.15, 0.115, 0.075), vec3f(0.26, 0.2, 0.1), smoothstep(0.45, 0.85, leaf));
  dry = mix(dry, vec3f(0.09, 0.08, 0.055), smoothstep(0.55, 0.3, leaf) * 0.6);
  dry = mix(dry, vec3f(0.1, 0.13, 0.045), smoothstep(0.55, 0.75, big) * smoothstep(0.5, 1.2, y));
  let wSand = smoothstep(-0.03, -0.18, y);
  let mudTop = 0.32 + (big - 0.5) * 0.4;
  let wDry = smoothstep(mudTop, mudTop + 0.25, y);
  var alb = mix(mix(mud, dry, wDry), sand, wSand);
  let wet = max(1.0 - wDry, S.ambient.w);
  alb *= mix(1.0, 0.72, wet * (1.0 - wSand));
  let rough = mix(0.9, 0.42, wet * (1.0 - wSand));
  return shade(alb, n, wp, rough, 0.03, 1.0, 0.0);
}
@fragment fn fs_main(i: TV) -> MainOut {
  let col = airFog(terrainCol(i), i.wp);
  return MainOut(vec4f(col, 1.0), length(i.wp - C.pos.xyz));
}
@fragment fn fs_refl(i: TV) -> @location(0) vec4f {
  if (i.wp.y < -0.01) { discard; }
  return vec4f(airFog(terrainCol(i), i.wp), 1.0);
}
`;

// ---------- trunks, prop roots, branches, logs ----------
const TUBES = COMMON + /* wgsl */`
struct BV { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) @interpolate(flat) kind: f32 };
@vertex fn vs(@location(0) pos: vec3f, @location(1) nrm: vec3f, @location(2) uv: vec2f, @location(3) kind: f32) -> BV {
  var o: BV; o.cp = C.viewProj * vec4f(pos, 1.0); o.wp = pos; o.n = nrm; o.uv = uv; o.kind = kind; return o;
}
fn barkCol(i: BV) -> vec3f {
  let wp = i.wp; let u = i.uv.x; let v = i.uv.y;
  let grain = vn2(vec2f(u * 7.0, v * 1.4));
  let groove = 0.8 + 0.2 * sin(u * 6.283 * 4.0 + grain * 5.0);
  var alb = vec3f(0.15, 0.125, 0.1) * groove * (0.8 + 0.4 * vn2(vec2f(u * 3.0, v * 0.5)));
  if (i.kind > 0.5 && i.kind < 1.5) { alb *= vec3f(1.15, 0.9, 0.78); }
  if (i.kind > 1.5 && i.kind < 2.5) { alb = vec3f(0.22, 0.2, 0.17) * groove * (0.72 + 0.5 * grain); }
  if (i.kind > 2.5) { alb = vec3f(0.27, 0.26, 0.23) * (0.85 + 0.3 * grain); }
  alb = mix(alb, vec3f(0.44, 0.46, 0.38), smoothstep(0.62, 0.8, vn2(vec2f(u * 5.0, v * 2.0) + 3.0)) * 0.22 * smoothstep(0.8, 2.0, wp.y));
  let tide = smoothstep(0.62, 0.4, wp.y + (vn2(wp.xz * 2.0) - 0.5) * 0.25);
  alb = mix(alb, vec3f(0.11, 0.087, 0.062), tide * 0.85);
  let bar = step(0.8, vn2(vec2f(u * 26.0, v * 30.0))) * smoothstep(0.0, 0.15, wp.y + 0.1) * tide * step(i.kind, 1.5) * step(0.5, i.kind);
  alb = mix(alb, vec3f(0.5, 0.48, 0.42), bar * 0.8);
  alb = mix(alb, alb * vec3f(0.6, 0.85, 0.45), smoothstep(0.0, -0.3, wp.y));
  let rough = mix(0.78, 0.3, max(tide, S.ambient.w));
  return shade(alb, normalize(i.n), wp, rough, 0.03, 1.0, 0.0);
}
@fragment fn fs_main(i: BV) -> MainOut {
  let inside = dot(i.n, C.pos.xyz - i.wp) < 0.0;   // looking into the open end of a cut trunk or log
  return MainOut(vec4f(airFog(barkCol(i) * select(1.0, 0.12, inside), i.wp), 1.0), length(i.wp - C.pos.xyz));
}
@fragment fn fs_refl(i: BV) -> @location(0) vec4f {
  if (i.wp.y < -0.01) { discard; }
  let inside = dot(i.n, C.pos.xyz - i.wp) < 0.0;
  return vec4f(airFog(barkCol(i) * select(1.0, 0.1, inside), i.wp), 1.0);
}
`;

// ---------- tree crowns: a dark lumpy core... ----------
const CORES = COMMON + /* wgsl */`
struct CV { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) dir: vec3f, @location(3) @interpolate(flat) info: vec4f };
@vertex fn vs(@location(0) p: vec3f, @location(1) c: vec4f, @location(2) k: vec4f) -> CV {
  let lump = vn3(p * 2.1 + vec3f(k.y * 31.0)) * 0.7 + vn3(p * 5.0 + vec3f(k.y * 17.0)) * 0.3;
  let r = c.w * (0.7 + 0.5 * lump);
  var wp = c.xyz + vec3f(p.x * r, p.y * r * k.x, p.z * r);
  let sw = sin(T() * 0.8 + c.x * 0.15 + k.y * 6.0) * 0.05 * S.wind.z * clamp((wp.y - c.y + c.w) / c.w, 0.0, 2.0);
  wp.x += S.wind.x * sw; wp.z += S.wind.y * sw;
  var o: CV; o.cp = C.viewProj * vec4f(wp, 1.0); o.wp = wp;
  o.n = normalize(vec3f(p.x, p.y / max(k.x, 0.3), p.z)); o.dir = p; o.info = k; return o;
}
fn coreCol(i: CV) -> vec3f {
  let q = i.wp * select(4.0, 1.6, i.info.w > 0.5) + vec3f(i.info.y * 13.0);
  let jit = vec3f(vn3(q), vn3(q + 9.0), vn3(q + 19.0)) - 0.5;
  let n = normalize(i.n + jit * 1.4);
  let far = i.info.w;
  let ao = mix(0.35 + 0.4 * smoothstep(-0.9, 0.8, i.dir.y), 0.55 + 0.45 * smoothstep(-0.9, 0.8, i.dir.y), far);
  var alb = vec3f(0.035, 0.062, 0.018) * (0.75 + 0.5 * i.info.z) * (0.75 + 0.5 * vn3(q * 2.0));
  return shade(alb, n, i.wp, 0.5, 0.04, ao, 0.25);
}
@fragment fn fs_main(i: CV) -> MainOut { return MainOut(vec4f(airFog(coreCol(i), i.wp), 1.0), length(i.wp - C.pos.xyz)); }
@fragment fn fs_refl(i: CV) -> @location(0) vec4f { if (i.wp.y < -0.01) { discard; } return vec4f(airFog(coreCol(i), i.wp), 1.0); }
`;

// ---------- ...wrapped in leaf sprays (instanced cards, leaves drawn procedurally) ----------
const CARDS = COMMON + /* wgsl */`
struct FV { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) uv: vec2f, @location(2) n: vec3f, @location(3) o: vec3f, @location(4) @interpolate(flat) seed: f32 };
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) a0: vec4f, @location(1) a1: vec4f, @location(2) a2: vec4f) -> FV {
  let q = vec2f(f32(vi & 1u), f32((vi >> 1u) & 1u)) * 2.0 - 1.0;
  let n = normalize(a1.xyz);
  let rf = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(n.y) > 0.9);
  let t = normalize(cross(rf, n)); let b = cross(n, t);
  let cr = cos(a2.w); let sr = sin(a2.w);
  let t2 = t * cr + b * sr; let b2 = b * cr - t * sr;
  var wp = a0.xyz + (t2 * q.x + b2 * q.y) * a0.w * 0.5;
  let ph = T() * 1.9 + a1.w * 40.0 + a0.x * 0.2;
  let fl = S.wind.z * (0.035 + 0.025 * sin(ph)) * a0.w;
  wp += vec3f(S.wind.x, 0.35 * sin(ph * 1.3), S.wind.y) * fl * (q.x * 0.5 + 0.5);
  var o: FV; o.cp = C.viewProj * vec4f(wp, 1.0); o.wp = wp; o.uv = q; o.n = n; o.o = a2.xyz; o.seed = a1.w; return o;
}
@group(1) @binding(0) var leafTex: texture_2d<f32>;
@group(1) @binding(1) var leafSmp: sampler;
fn atlasUV(uv: vec2f, seed: f32) -> vec2f {
  let v = floor(fract(seed * 7.31) * 4.0);
  let cell = vec2f(v % 2.0, floor(v / 2.0));
  let r = fract(seed * 3.17) > 0.5;
  let q = select(uv, vec2f(-uv.y, uv.x), r);
  return (cell + (q * 0.49 + 0.5)) * 0.5;
}
fn leafCol(i: FV, id: f32, tilt: f32, rib: f32) -> vec3f {
  let jit = vec3f(fract(id * 7.13), fract(id * 13.7), fract(id * 3.31)) - 0.5;
  let side = normalize(cross(i.n, vec3f(0.0, 1.0, 0.0)) + vec3f(1e-4));
  let n = normalize(normalize(i.o) * 0.55 + i.n * 0.45 + jit * 0.8 + side * (tilt - 0.5) * 0.9);
  let tint = fract(i.seed * 7.0);
  var alb = mix(vec3f(0.026, 0.052, 0.014), vec3f(0.06, 0.1, 0.022), id);
  alb = mix(alb, vec3f(0.14, 0.19, 0.04), step(0.93, fract(id * 17.0 + tint)) * 0.8);
  alb = mix(alb, vec3f(0.36, 0.3, 0.06), step(0.985, fract(id * 29.0 + tint * 3.0)));
  alb *= (0.8 + 0.4 * tint) * (1.0 - 0.25 * rib);
  let depth = length(i.o);
  let ao = clamp((0.35 + 0.65 * (normalize(i.o).y * 0.5 + 0.5)) * mix(0.45, 1.0, smoothstep(0.3, 0.95, depth)), 0.18, 1.0);
  return shade(alb, n, i.wp, 0.45, 0.04, ao, 0.75);
}
@fragment fn fs_main(i: FV) -> MainOut {
  let t = textureSample(leafTex, leafSmp, atlasUV(i.uv, i.seed));
  let near = smoothstep(0.7, 2.2, length(i.wp - C.pos.xyz));
  let a = clamp((t.r - 0.42) / max(fwidth(t.r), 1e-4) + 0.5, 0.0, 1.0) * near;
  if (a < 0.02) { discard; }
  return MainOut(vec4f(airFog(leafCol(i, t.g, t.b, t.a), i.wp), a), length(i.wp - C.pos.xyz));
}
@fragment fn fs_refl(i: FV) -> @location(0) vec4f {
  let t = textureSampleLevel(leafTex, leafSmp, atlasUV(i.uv, i.seed), 1.0);
  if (t.r < 0.45 || i.wp.y < -0.01) { discard; }
  return vec4f(airFog(leafCol(i, t.g, t.b, t.a), i.wp), 1.0);
}
@fragment fn fs_shadow(i: FV) {
  if (textureSampleLevel(leafTex, leafSmp, atlasUV(i.uv, i.seed), 2.0).r < 0.45) { discard; }
}
`;

// ---------- sedges, grass and pneumatophores ----------
const BLADES = COMMON + /* wgsl */`
struct GV { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) t: f32, @location(3) @interpolate(flat) info: vec4f };
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) a0: vec4f, @location(1) a1: vec4f, @location(2) a2: vec4f) -> GV {
  let t = f32(vi / 2u) / 7.0; let side = f32(vi % 2u);
  let h = a0.w; let kind = a2.y;
  let fwd = vec2f(cos(a1.y), sin(a1.y));
  let wax = vec2f(-fwd.y, fwd.x);
  let bend = a1.z * t + a1.w * t * t;
  var off = fwd * bend * h;
  var y = h * t * (1.0 - 0.25 * bend);
  if (kind < 1.5) {
    let ph = T() * 1.4 + a0.x * 0.31 + a0.z * 0.23 + a2.x * 6.283;
    let gust = vn2(a0.xz * 0.07 + vec2f(T() * 0.25, 0.0));
    let w = S.wind.z * (0.35 + 0.65 * gust) * (0.7 + 0.3 * sin(ph));
    off += S.wind.xy * w * t * t * h * 0.22;
    y -= w * t * t * h * 0.04;
  }
  var width = a1.x * pow(1.0 - t, 0.6);
  if (kind > 1.5) { width = a1.x * (1.0 - 0.55 * t); }
  let wp = a0.xyz + vec3f(off.x, y, off.y) + vec3f(wax.x, 0.0, wax.y) * (side - 0.5) * width;
  let slope = (a1.z + 2.0 * a1.w * t) * h;
  let tang = normalize(vec3f(fwd.x * slope, h, fwd.y * slope));
  var o: GV; o.cp = C.viewProj * vec4f(wp, 1.0); o.wp = wp;
  o.n = normalize(cross(vec3f(wax.x, 0.0, wax.y), tang)); o.t = t; o.info = a2; return o;
}
fn bladeCol(i: GV) -> vec3f {
  let kind = i.info.y; let tint = i.info.z; let t = i.t;
  var alb: vec3f;
  var trans = 0.6;
  if (kind > 1.5) {
    alb = mix(vec3f(0.08, 0.065, 0.05), vec3f(0.24, 0.21, 0.17) * (0.8 + 0.4 * tint), smoothstep(0.0, 0.5, t));
    trans = 0.0;
  } else if (kind > 0.5) {
    alb = mix(vec3f(0.05, 0.07, 0.02), vec3f(0.17, 0.24, 0.06) * (0.8 + 0.4 * tint), t);
  } else {
    let green = mix(vec3f(0.035, 0.06, 0.02), vec3f(0.16, 0.27, 0.06), smoothstep(0.0, 0.6, t));
    let tip = mix(green, vec3f(0.44, 0.4, 0.15), smoothstep(0.55, 1.0, t) * tint);
    alb = select(tip, mix(vec3f(0.2, 0.16, 0.09), vec3f(0.44, 0.36, 0.21), t), tint > 0.99);
  }
  var n = normalize(i.n);
  if (dot(n, C.pos.xyz - i.wp) < 0.0) { n = -n; }
  let ao = mix(0.35, 1.0, smoothstep(0.0, 0.5, t));
  return shade(alb, n, i.wp, 0.5, 0.04, ao, trans);
}
@fragment fn fs_main(i: GV) -> MainOut { return MainOut(vec4f(airFog(bladeCol(i), i.wp), 1.0), length(i.wp - C.pos.xyz)); }
@fragment fn fs_refl(i: GV) -> @location(0) vec4f { if (i.wp.y < -0.01) { discard; } return vec4f(airFog(bladeCol(i), i.wp), 1.0); }
`;

// ---------- the crocodile ----------
const CROC = COMMON + /* wgsl */`
struct Frame { p: vec4f, r: vec4f, u: vec4f, f: vec4f };
@group(1) @binding(0) var<storage, read> spine: array<Frame>;
struct KV { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f, @location(2) a: vec4f, @location(3) b: vec2f };
@vertex fn vs(@location(0) a0: vec4f, @location(1) a1: vec4f, @location(2) a2: vec4f) -> KV {
  let N = arrayLength(&spine);
  let fi = clamp(a0.x, 0.0, 1.0) * f32(N - 1u);
  let i0 = min(u32(floor(fi)), N - 1u); let i1 = min(i0 + 1u, N - 1u); let k = fi - f32(i0);
  let F0 = spine[i0]; let F1 = spine[i1];
  let p = mix(F0.p.xyz, F1.p.xyz, k);
  let r = normalize(mix(F0.r.xyz, F1.r.xyz, k));
  let u = normalize(mix(F0.u.xyz, F1.u.xyz, k));
  let f = normalize(mix(F0.f.xyz, F1.f.xyz, k));
  let wp = p + r * a0.y + u * a0.z + f * a0.w;
  var o: KV; o.cp = C.viewProj * vec4f(wp, 1.0); o.wp = wp;
  o.n = normalize(r * a1.x + u * a1.y + f * a1.z); o.a = a2; o.b = vec2f(a1.w, a1.y); return o;
}
fn crocCol(i: KV, mirror: f32) -> vec3f {
  let s = i.a.x; let jaw = i.a.y; let eye = i.a.zw; let bump = i.b.x; let lny = i.b.y;
  let n = normalize(i.n);
  let mott = vn2(vec2f(s * 11.0, lny * 6.0 + jaw * 3.0));
  let blot = smoothstep(0.5, 0.66, vn2(vec2f(s * 7.0 + 3.0, lny * 9.0)));
  let isLeg = step(bump, -0.5);
  let sc = vec2f(s / 0.024, lny * 7.0 + floor(s / 0.024) * 0.5);
  let groove = smoothstep(0.08, 0.0, min(abs(fract(sc.x) - 0.5) - 0.42, abs(fract(sc.y) - 0.5) - 0.42) + 0.08);
  var back = vec3f(0.03, 0.033, 0.02) * (0.8 + 0.4 * mott);
  back = mix(back, vec3f(0.07, 0.07, 0.045), clamp(bump / 0.025, 0.0, 1.0) * 0.6);
  var flank = mix(vec3f(0.15, 0.14, 0.075), vec3f(0.035, 0.035, 0.024), blot);
  let band = smoothstep(0.2, 0.8, sin(s * 6.283 / 0.3 + mott * 2.5)) * smoothstep(1.0, 1.4, s);
  flank = mix(flank, vec3f(0.06, 0.06, 0.04), band * 0.7);
  back = mix(back, back * 0.6, band * 0.5);
  let belly = vec3f(0.56, 0.52, 0.38) * (0.85 + 0.3 * mott);
  var alb = mix(flank, back, smoothstep(0.25, 0.6, lny));
  alb = mix(alb, belly, smoothstep(-0.25, -0.6, lny));
  alb = mix(alb, mix(vec3f(0.06, 0.058, 0.036), vec3f(0.028, 0.028, 0.02), blot), isLeg);
  alb *= 1.0 - 0.35 * groove * smoothstep(0.5, 0.1, lny);
  if (s < 0.68 && isLeg < 0.5) {
    let snout = mix(vec3f(0.15, 0.14, 0.085), vec3f(0.06, 0.06, 0.04), smoothstep(0.2, 0.6, lny));
    alb = mix(alb, snout * (0.85 + 0.3 * mott), 0.65);
    let tcell = floor(s / 0.026);
    let th = fract(sin(tcell * 91.3) * 43758.5);
    let teeth = step(abs(jaw + 0.002 - th * 0.004), 0.0035 + th * 0.002) * step(abs(fract(s / 0.026) - 0.5), 0.16 + th * 0.12) * step(0.45, th) * step(0.05, s) * step(s, 0.58);
    alb = mix(alb, alb * 0.4, smoothstep(0.014, 0.0, abs(jaw)) * (1.0 - teeth));
    alb = mix(alb, vec3f(0.62, 0.58, 0.46), teeth);
  }
  var emis = vec3f(0.0);
  let er = length(eye);
  if (er < 0.021) {
    let iris = mix(vec3f(0.36, 0.3, 0.08), vec3f(0.14, 0.15, 0.05), er / 0.021);
    let slitW = 0.0024 * (1.0 - (eye.y / 0.021) * (eye.y / 0.021));
    let slit = smoothstep(slitW, slitW * 0.4, abs(eye.x));
    alb = mix(iris, vec3f(0.008), slit);
    emis = vec3f(1.0, 0.5, 0.14) * S.croc.w * smoothstep(0.018, 0.004, er) * 3.0;
  }
  let rough = mix(select(0.42, 0.56, i.wp.y > 0.03), 0.95, mirror);
  return shade(alb * (1.0 - 0.3 * mirror), n, i.wp, rough, 0.03, 1.0, 0.0) + emis;
}
@fragment fn fs_main(i: KV) -> MainOut { return MainOut(vec4f(airFog(crocCol(i, 0.0), i.wp), 1.0), length(i.wp - C.pos.xyz)); }
@fragment fn fs_refl(i: KV) -> @location(0) vec4f {
  if (i.wp.y < -0.005) { discard; }
  // where the water cuts the body, the mirror camera can see into the shell: that inside is a dark cavity
  let inside = dot(i.n, C.pos.xyz - i.wp) < 0.0;
  return vec4f(airFog(crocCol(i, 1.0) * select(1.0, 0.06, inside), i.wp), 1.0);
}
`;

// ---------- sky dome (fullscreen) ----------
const SKY = COMMON + /* wgsl */`
struct SV { @builtin(position) cp: vec4f, @location(0) ndc: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> SV {
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u)) * 2.0 - 1.0;
  var o: SV; o.cp = vec4f(p, 0.0, 1.0); o.ndc = p; return o;
}
fn skyDir(ndc: vec2f) -> vec3f {
  let w = C.invViewProj * vec4f(ndc, 0.5, 1.0);
  return normalize(w.xyz / w.w - C.pos.xyz);
}
@fragment fn fs_main(i: SV) -> MainOut { return MainOut(vec4f(skyColor(skyDir(i.ndc)), 1.0), 30000.0); }
@fragment fn fs_refl(i: SV) -> @location(0) vec4f { return vec4f(skyColor(skyDir(i.ndc)), 1.0); }
`;

// ---------- the water surface ----------
const WATER_HEAD = COMMON + /* wgsl */`
@group(1) @binding(0) var sceneTex: texture_2d<f32>;
@group(1) @binding(1) var distTex: texture_2d<f32>;
@group(1) @binding(2) var reflTex: texture_2d<f32>;
fn simSample(xz: vec2f) -> vec4f {
  let uv = (xz - S.simBox.xy) * S.simBox.w;
  let edge = min(min(uv.x, uv.y), min(1.0 - uv.x, 1.0 - uv.y));
  let v = textureSampleLevel(waterTex, linSmp, clamp(uv, vec2f(0.001), vec2f(0.999)), 0.0);
  return v * smoothstep(0.0, 0.05, edge);
}
`;
const WATER = WATER_HEAD + /* wgsl */`
struct WV { @builtin(position) cp: vec4f, @location(0) wp: vec3f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> WV {
  let q = vec2f(f32(vi & 1u), f32((vi >> 1u) & 1u)) * 2.0 - 1.0;
  let wp = vec3f(q.x * 900.0 + C.pos.x, 0.0, q.y * 900.0 + C.pos.z);
  var o: WV; o.cp = C.viewProj * vec4f(wp, 1.0); o.wp = wp; return o;
}
fn wavesH(p: vec2f, t: f32) -> f32 {
  let w = S.wind.xy;
  let a = fbm2(p * 2.2 - w * t * 0.35, 3);
  let b = vn2(p * 6.5 + vec2f(-w.y, w.x) * t * 0.5 - w * t * 0.9);
  return a * 0.7 + b * 0.3;
}
fn microGrad(p: vec2f, t: f32) -> vec2f {
  let w = S.wind.xy;
  let a = fbm2d(p * 2.2 - w * t * 0.35, 3).yz * 2.2;
  let b = vn2d(p * 6.5 + vec2f(-w.y, w.x) * t * 0.5 - w * t * 0.9).yz * 6.5;
  return (a * 0.7 + b * 0.3) * 0.018;
}
fn rainRings(xz: vec2f, t: f32) -> vec2f {
  var g = vec2f(0.0);
  let rain = S.horizon.w;
  if (rain < 0.01) { return g; }
  for (var layer = 0; layer < 2; layer++) {
    let sc = select(2.0, 3.3, layer == 1);
    let p = xz * sc + f32(layer) * 13.1;
    let ip = vec2i(floor(p));
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let c = ip + vec2i(x, y);
        if (h2(c + vec2i(9, layer * 5)) > rain * 0.9) { continue; }
        let tt = fract(t / 1.05 + h2(c + vec2i(layer * 71, 3)));
        let ctr = vec2f(c) + vec2f(h2(c + vec2i(4, 1)), h2(c + vec2i(2, 8)));
        let dv = p - ctr; let d = length(dv);
        let r = tt * 0.85;
        let ring = sin((d - r) * 30.0) * smoothstep(0.22, 0.0, abs(d - r)) * (1.0 - tt) * (1.0 - tt);
        g += dv / max(d, 1e-3) * ring;
      }
    }
  }
  return g * 0.35;
}
@fragment fn fs(i: WV) -> @location(0) vec4f {
  let px = vec2i(i.cp.xy);
  let wp = i.wp; let eye = C.pos.xyz;
  let wd = length(wp - eye);
  let sd = textureLoad(distTex, px, 0).r;
  if (sd < wd - 0.015) { discard; }
  let t = T();
  let sim = simSample(wp.xz);
  var g = sim.xy * S.water.y;
  g += microGrad(wp.xz, t) * (0.3 + 0.9 * S.wind.z) * S.water.y / (1.0 + wd * 0.035);
  if (wd < 40.0) { g += rainRings(wp.xz, t) * smoothstep(40.0, 25.0, wd); }
  g = g / max(1.0, length(g) / 0.2);
  let n = normalize(vec3f(-g.x, 1.0, -g.y));
  let V = (eye - wp) / wd;
  let uv = i.cp.xy * C.params.xy;
  let thick0 = max(sd - wd, 0.0);
  let ro = vec2f(n.x, -n.z) * S.water.z * clamp(thick0, 0.0, 1.5) * 0.35 / max(wd * 0.25, 1.0);
  var ruv = uv + ro;
  var sd2 = textureSampleLevel(distTex, linSmp, ruv, 0.0).r;
  if (sd2 < wd) { ruv = uv; sd2 = sd; }
  let refr = textureSampleLevel(sceneTex, linSmp, ruv, 0.0).rgb;
  let thick = max(sd2 - wd, 0.0);
  let Tr = exp(-S.waterTint.rgb * S.water.x * thick);
  let sh = shadowAt(wp, vec3f(0.0, 1.0, 0.0));
  let inLight = S.lightCol.rgb * max(S.lightDir.y, 0.0) * (0.2 + 0.8 * sh) + S.ambient.rgb;
  let murk = vec3f(0.07, 0.068, 0.036) * S.waterTint.w * inLight * (vec3f(1.0) - Tr);
  let under = refr * Tr + murk;
  let ndv = max(dot(n, V), 0.0);
  let fr = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  let rflUv = uv + vec2f(n.x, n.z) * 0.16 / max(wd * 0.3, 1.0);
  let refl = textureSampleLevel(reflTex, linSmp, rflUv, 0.0).rgb * S.water.w;
  var col = mix(under, refl, fr);
  let H = normalize(S.lightDir.xyz + V);
  let glint = pow(max(dot(n, H), 0.0), 1100.0) * 90.0 + pow(max(dot(n, H), 0.0), 160.0) * 1.2;
  col += S.lightCol.rgb * sh * glint * (0.04 + fr);
  return vec4f(fogFrom(col, wp, eye), 1.0);
}
`;

// ---------- floating leaves (drawn on the surface, pushed about by the ripples) ----------
const LEAVES = WATER_HEAD + /* wgsl */`
struct Leaf { a: vec4f, b: vec4f };
@group(2) @binding(0) var<storage, read> leaves: array<Leaf>;
struct LV { @builtin(position) cp: vec4f, @location(0) wp: vec3f, @location(1) q: vec2f, @location(2) @interpolate(flat) kind: f32 };
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> LV {
  let L = leaves[ii];
  let q = vec2f(f32(vi & 1u), f32((vi >> 1u) & 1u)) * 2.0 - 1.0;
  let ang = L.a.z; let sz = L.a.w;
  let ca = cos(ang); let sa = sin(ang);
  let lq = vec2f(q.x * sz, q.y * sz * 0.5);
  let off = vec2f(lq.x * ca - lq.y * sa, lq.x * sa + lq.y * ca);
  let xz = L.a.xy + off;
  let h = simSample(xz).z * S.water.y;
  let wp = vec3f(xz.x, h + 0.006, xz.y);
  var o: LV; o.cp = C.viewProj * vec4f(wp, 1.0); o.wp = wp; o.q = q; o.kind = L.b.w; return o;
}
@fragment fn fs(i: LV) -> @location(0) vec4f {
  let u = i.q.x; let v = i.q.y;
  let w = 0.95 * pow(max(1.0 - u * u, 0.0), 0.75);
  if (abs(v) > w) { discard; }
  let sd = textureLoad(distTex, vec2i(i.cp.xy), 0).r;
  if (sd < length(i.wp - C.pos.xyz) - 0.01) { discard; }
  var alb = vec3f(0.5, 0.38, 0.09);
  if (i.kind > 0.33) { alb = vec3f(0.27, 0.16, 0.07); }
  if (i.kind > 0.66) { alb = vec3f(0.17, 0.25, 0.05); }
  alb *= 0.85 + 0.25 * vn2(i.q * 3.0 + vec2f(i.kind * 40.0));
  alb *= 1.0 - 0.35 * smoothstep(0.08, 0.0, abs(v)) * step(abs(u), 0.85);
  let n = vec3f(0.0, 1.0, 0.0);
  let col = shade(alb, n, i.wp, 0.3, 0.05, 1.0, 0.4);
  return vec4f(fogFrom(col, i.wp, C.pos.xyz), 1.0);
}
`;

// ---------- rain streaks ----------
const RAIN = WATER_HEAD + /* wgsl */`
struct RV { @builtin(position) cp: vec4f, @location(0) q: vec2f, @location(1) wp: vec3f };
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> RV {
  let id = i32(ii);
  let seed = vec3f(h2(vec2i(id, 1)), h2(vec2i(id, 2)), h2(vec2i(id, 3)));
  let box = vec3f(22.0, 12.0, 22.0);
  let t = T();
  var p = seed * box;
  p.y -= t * (7.5 + seed.x * 2.0);
  p.x += t * S.wind.x * 1.2; p.z += t * S.wind.y * 1.2;
  let base = C.pos.xyz - vec3f(box.x * 0.5, box.y * 0.45, box.z * 0.5);
  p = base + (((p - base) % box) + box) % box;
  let dirv = normalize(vec3f(S.wind.x * 0.15, -1.0, S.wind.y * 0.15));
  let side = normalize(cross(dirv, normalize(C.pos.xyz - p)));
  let q = vec2f(f32(vi & 1u) - 0.5, f32((vi >> 1u) & 1u));
  let wp = p + side * q.x * 0.011 + dirv * q.y * 0.42;
  var o: RV; o.cp = C.viewProj * vec4f(wp, 1.0); o.q = q; o.wp = wp; return o;
}
@fragment fn fs(i: RV) -> @location(0) vec4f {
  let sd = textureLoad(distTex, vec2i(i.cp.xy), 0).r;
  if (sd < length(i.wp - C.pos.xyz)) { discard; }
  let a = (1.0 - abs(i.q.x) * 2.0) * smoothstep(0.0, 0.3, i.q.y) * smoothstep(1.0, 0.6, i.q.y) * 0.16 * S.horizon.w * smoothstep(1.2, 3.0, length(i.wp - C.pos.xyz));
  return vec4f(S.ambient.rgb * 1.6 + S.lightCol.rgb * 0.1, a);
}
`;

// ---------- ripple simulation (compute) ----------
const SIM = /* wgsl */`
struct SimP { info: vec4f, imp: array<vec4f, 48> };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rg32float, write>;
@group(0) @binding(2) var outTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var bed: texture_2d<f32>;
@group(0) @binding(4) var<uniform> P: SimP;
@compute @workgroup_size(8, 8) fn step(@builtin(global_invocation_id) id: vec3u) {
  let N = i32(textureDimensions(src).x);
  let p = vec2i(id.xy);
  if (p.x >= N || p.y >= N) { return; }
  let mx = vec2i(N - 1);
  let cur = textureLoad(src, p, 0).xy;
  let hl = textureLoad(src, clamp(p - vec2i(1, 0), vec2i(0), mx), 0).x;
  let hr = textureLoad(src, clamp(p + vec2i(1, 0), vec2i(0), mx), 0).x;
  let hd = textureLoad(src, clamp(p - vec2i(0, 1), vec2i(0), mx), 0).x;
  let hu = textureLoad(src, clamp(p + vec2i(0, 1), vec2i(0), mx), 0).x;
  let wall = textureLoad(bed, p, 0).x > -0.03;
  var v = cur.y + P.info.y * (hl + hr + hd + hu - 4.0 * cur.x);
  v *= P.info.z;
  var h = cur.x + v;
  let fp = vec2f(p) + 0.5;
  let cnt = i32(P.info.x);
  for (var k = 0; k < cnt; k++) {
    let im = P.imp[k];
    let dd = fp - im.xy;
    let d2 = dot(dd, dd);
    let r2 = im.z * im.z;
    if (d2 < r2 * 9.0) { h += im.w * exp(-d2 / r2); }
  }
  h *= 0.9993;
  let e = f32(min(min(p.x, p.y), min(N - 1 - p.x, N - 1 - p.y)));
  let ek = mix(0.94, 1.0, clamp(e / 20.0, 0.0, 1.0));
  h *= ek; v *= ek;
  if (wall) { h = 0.0; v = 0.0; }
  textureStore(dst, p, vec4f(h, v, 0.0, 0.0));
  let gx = (hr - hl) / (2.0 * P.info.w);
  let gz = (hu - hd) / (2.0 * P.info.w);
  textureStore(outTex, p, vec4f(gx, gz, cur.x, abs(cur.y)));
}
`;

// ---------- leaves drifting on the ripples (compute) ----------
const LEAFSIM = /* wgsl */`
struct Leaf { a: vec4f, b: vec4f };
@group(0) @binding(0) var<storage, read_write> leaves: array<Leaf>;
@group(0) @binding(1) var wt: texture_2d<f32>;
@group(0) @binding(2) var bed: texture_2d<f32>;
@group(0) @binding(3) var<uniform> LP: vec4f;   // dt, x0, z0, size
@compute @workgroup_size(64) fn update(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&leaves)) { return; }
  var L = leaves[i];
  let N = f32(textureDimensions(wt).x);
  let box = LP.yz; let size = LP.w; let dt = LP.x;
  let uv = clamp((L.a.xy - box) / size, vec2f(0.0), vec2f(0.999));
  let w = textureLoad(wt, vec2i(uv * N), 0);
  var vel = L.b.xy;
  vel += (-w.xy * 5.0 + (vec2f(0.0, 0.018) - vel) * 0.06) * dt;
  vel *= 1.0 - 0.6 * dt;
  var pos = L.a.xy + vel * dt;
  let uvn = clamp((pos - box) / size, vec2f(0.0), vec2f(0.999));
  if (textureLoad(bed, vec2i(uvn * N), 0).x > -0.04 || any(uvn <= vec2f(0.01)) || any(uvn >= vec2f(0.99))) { pos = L.a.xy; vel = -vel * 0.4; }
  let spin = L.b.z + (w.x - w.y) * 0.8 * dt;
  L.a = vec4f(pos, L.a.z + spin * dt, L.a.w);
  L.b = vec4f(vel, spin * (1.0 - 0.5 * dt), L.b.w);
  leaves[i] = L;
}
`;

// ---------- post: bloom + film finish ----------
const FS_TRI = /* wgsl */`
struct PV { @builtin(position) cp: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> PV {
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  var o: PV; o.cp = vec4f(p * 2.0 - 1.0, 0.0, 1.0); o.uv = vec2f(p.x, 1.0 - p.y); return o;
}
`;
const BLOOM = FS_TRI + /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var<uniform> PP: vec4f;   // x threshold, y unused, zw texel step for blur
@fragment fn bright(i: PV) -> @location(0) vec4f {
  let d = 1.0 / vec2f(textureDimensions(src));
  var c = textureSampleLevel(src, smp, i.uv + d * vec2f(-1.0, -1.0), 0.0).rgb;
  c += textureSampleLevel(src, smp, i.uv + d * vec2f(1.0, -1.0), 0.0).rgb;
  c += textureSampleLevel(src, smp, i.uv + d * vec2f(-1.0, 1.0), 0.0).rgb;
  c += textureSampleLevel(src, smp, i.uv + d * vec2f(1.0, 1.0), 0.0).rgb;
  c *= 0.25;
  let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  let k = max(l - PP.x, 0.0) / max(l, 1e-4);
  return vec4f(min(c * k, vec3f(40.0)), 1.0);
}
@fragment fn blur(i: PV) -> @location(0) vec4f {
  let st = PP.zw;
  var c = textureSampleLevel(src, smp, i.uv, 0.0).rgb * 0.227;
  c += (textureSampleLevel(src, smp, i.uv + st * 1.385, 0.0).rgb + textureSampleLevel(src, smp, i.uv - st * 1.385, 0.0).rgb) * 0.316;
  c += (textureSampleLevel(src, smp, i.uv + st * 3.231, 0.0).rgb + textureSampleLevel(src, smp, i.uv - st * 3.231, 0.0).rgb) * 0.07;
  return vec4f(c, 1.0);
}
`;
const FINAL = FS_TRI + SCENE_STRUCT + /* wgsl */`
@group(0) @binding(0) var comp: texture_2d<f32>;
@group(0) @binding(1) var bloomA: texture_2d<f32>;
@group(0) @binding(2) var bloomB: texture_2d<f32>;
@group(0) @binding(3) var snap: texture_2d<f32>;
@group(0) @binding(4) var smp: sampler;
@group(0) @binding(5) var<uniform> S: Scene;
fn aces(x: vec3f) -> vec3f { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0)); }
fn toSrgb(c: vec3f) -> vec3f {
  let lo = c * 12.92; let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055;
  return select(hi, lo, c <= vec3f(0.0031308));
}
fn grade(c0: vec3f) -> vec3f {
  var c = c0 * S.grade.x;
  c *= vec3f(1.0 + S.grade.w * 0.07, 1.0 + S.grade.w * 0.01, 1.0 - S.grade.w * 0.08);
  c = aces(c);
  let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3f(l), c, S.grade.z), vec3f(0.0));
  c = clamp((c - 0.45) * S.grade.y + 0.45, vec3f(0.0), vec3f(1.0));
  return c;
}
fn hashp(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453); }
@fragment fn fs(i: PV) -> @location(0) vec4f {
  var c = textureSampleLevel(comp, smp, i.uv, 0.0).rgb;
  c += (textureSampleLevel(bloomA, smp, i.uv, 0.0).rgb * 0.6 + textureSampleLevel(bloomB, smp, i.uv, 0.0).rgb * 0.4) * S.post.x;
  var g = grade(c);
  if (S.post.w > 0.001) { g = mix(g, grade(textureSampleLevel(snap, smp, i.uv, 0.0).rgb), S.post.w); }
  let dims = vec2f(textureDimensions(comp));
  let asp = dims.x / dims.y;
  let vq = (i.uv - 0.5) * vec2f(asp, 1.0);
  g *= mix(1.0, smoothstep(1.25, 0.25, length(vq)), S.post.z);
  var o = toSrgb(g);
  let px = i.uv * dims;
  o += (hashp(px + fract(S.lightCol.w * 7.31) * 100.0) - 0.5) * S.post.y * 0.035;
  return vec4f(o, 1.0);
}
`;

CC.WGSL = { TERRAIN, TUBES, CORES, CARDS, BLADES, CROC, SKY, WATER, LEAVES, RAIN, SIM, LEAFSIM, BLOOM, FINAL };
})();
