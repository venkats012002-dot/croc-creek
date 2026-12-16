/* Croc Creek — the WebGPU renderer. Passes per frame:
   ripples (compute) → leaves (compute) → sun shadow → mirrored scene for reflections →
   main scene (4x MSAA, colour + distance) → water, floating leaves, rain → bloom → film finish. */
(() => {
const CC = window.CC;
const U = GPUBufferUsage, TU = GPUTextureUsage, SS = GPUShaderStage;

CC.Renderer = class {
  async init(canvas, assets) {
    if (!navigator.gpu) throw new Error('no-webgpu');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no-adapter');
    const device = this.device = await adapter.requestDevice();
    this.errors = [];
    device.addEventListener('uncapturederror', e => { const m = e.error && e.error.message; console.error('[gpu]', m); this.errors.push(m); });
    device.lost.then(info => console.error('[gpu] device lost', info.message));
    this.canvas = canvas;
    this.ctx = canvas.getContext('webgpu');
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device, format: this.format, alphaMode: 'opaque' });
    this.buildStatic(assets);
    await this.buildPipelines();
    return this;
  }

  buf(data, usage) {
    const b = this.device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: usage | U.COPY_DST });
    this.device.queue.writeBuffer(b, 0, data);
    return b;
  }

  buildStatic(a) {
    const d = this.device;
    this.terrain = { vb: this.buf(a.terrain.vb, U.VERTEX), ib: this.buf(a.terrain.ib, U.INDEX), count: a.terrain.count };
    this.tubes = { vb: this.buf(a.flora.tubes.vb, U.VERTEX), ib: this.buf(a.flora.tubes.ib, U.INDEX), count: a.flora.tubes.count };
    // a lumpy sphere for the crowns
    const LON = 14, LAT = 10, sv = [], si = [];
    for (let j = 0; j <= LAT; j++) for (let i = 0; i <= LON; i++) {
      const th = j / LAT * Math.PI, ph = i / LON * Math.PI * 2;
      sv.push(Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph));
    }
    for (let j = 0; j < LAT; j++) for (let i = 0; i < LON; i++) {
      const a0 = j * (LON + 1) + i, b0 = a0 + 1, c0 = a0 + LON + 1, d0 = c0 + 1;
      si.push(a0, c0, b0, b0, c0, d0);
    }
    this.sphere = { vb: this.buf(new Float32Array(sv), U.VERTEX), ib: this.buf(new Uint32Array(si), U.INDEX), count: si.length };
    this.cores = { ib: this.buf(a.flora.cores, U.VERTEX), count: a.flora.coreCount };
    this.cards = { ib: this.buf(a.flora.cards, U.VERTEX), count: a.flora.cardCount };
    const at = a.leafAtlas;
    this.leafTex = d.createTexture({ size: [at.size, at.size], format: 'rgba8unorm', mipLevelCount: at.mips.length, usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    at.mips.forEach((m, lv) => { const sz = Math.max(1, at.size >> lv); d.queue.writeTexture({ texture: this.leafTex, mipLevel: lv }, m, { bytesPerRow: sz * 4 }, [sz, sz]); });
    const ct = a.causticTex;
    this.causticTex = d.createTexture({ size: [ct.size, ct.size], format: 'rgba8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    d.queue.writeTexture({ texture: this.causticTex }, ct.data, { bytesPerRow: ct.size * 4 }, [ct.size, ct.size]);
    this.repSmp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
    this.leafSmp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 4 });
    this.blades = { ib: this.buf(a.flora.blades, U.VERTEX), count: a.flora.bladeCount };
    this.croc = { vb: this.buf(a.croc.vb, U.VERTEX), ib: this.buf(a.croc.ib, U.INDEX), count: a.croc.count };
    this.spine = d.createBuffer({ size: CC.CROC_FRAMES * 64, usage: U.STORAGE | U.COPY_DST });
    // floating leaves
    this.leafCount = a.leaves.length / 8;
    this.leaves = this.buf(a.leaves, U.STORAGE);
    // uniforms
    this.camMain = d.createBuffer({ size: 192, usage: U.UNIFORM | U.COPY_DST });
    this.camRefl = d.createBuffer({ size: 192, usage: U.UNIFORM | U.COPY_DST });
    this.camShadow = d.createBuffer({ size: 192, usage: U.UNIFORM | U.COPY_DST });
    this.sceneBuf = d.createBuffer({ size: 320, usage: U.UNIFORM | U.COPY_DST });
    this.simParams = [0, 1, 2].map(() => d.createBuffer({ size: 16 + 48 * 16, usage: U.UNIFORM | U.COPY_DST }));
    this.leafParams = d.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });
    this.ppBufs = [0, 1, 2, 3, 4, 5].map(() => d.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST }));
    // samplers
    this.linSmp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.cmpSmp = d.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
    // shadow map
    this.shadowTex = d.createTexture({ size: [2048, 2048], format: 'depth32float', usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    this.dummyDepth = d.createTexture({ size: [1, 1], format: 'depth32float', usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    // ripple simulation
    const N = CC.SIM.n;
    this.simA = d.createTexture({ size: [N, N], format: 'rg32float', usage: TU.STORAGE_BINDING | TU.TEXTURE_BINDING });
    this.simB = d.createTexture({ size: [N, N], format: 'rg32float', usage: TU.STORAGE_BINDING | TU.TEXTURE_BINDING });
    this.waterTex = d.createTexture({ size: [N, N], format: 'rgba16float', usage: TU.STORAGE_BINDING | TU.TEXTURE_BINDING });
    this.bedTex = d.createTexture({ size: [N, N], format: 'r32float', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    d.queue.writeTexture({ texture: this.bedTex }, a.bed, { bytesPerRow: N * 4 }, [N, N]);
    this.simParity = 0;
  }

  async buildPipelines() {
    const d = this.device, W = CC.WGSL;
    const V = SS.VERTEX, F = SS.FRAGMENT, Cm = SS.COMPUTE;
    this.g0 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: V | F, buffer: { type: 'uniform' } },
      { binding: 1, visibility: V | F, buffer: { type: 'uniform' } },
      { binding: 2, visibility: F, texture: { sampleType: 'depth' } },
      { binding: 3, visibility: F, sampler: { type: 'comparison' } },
      { binding: 4, visibility: V | F, sampler: { type: 'filtering' } },
      { binding: 5, visibility: V | F, texture: { sampleType: 'float' } },
      { binding: 6, visibility: F, texture: { sampleType: 'float' } },
      { binding: 7, visibility: F, sampler: { type: 'filtering' } },
    ] });
    this.gCroc = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: V, buffer: { type: 'read-only-storage' } }] });
    this.gWater = d.createBindGroupLayout({ entries: [0, 1, 2].map(b => ({ binding: b, visibility: F, texture: { sampleType: 'float' } })) });
    this.gLeaf = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: F, texture: { sampleType: 'float' } }, { binding: 1, visibility: F, sampler: { type: 'filtering' } }] });
    this.gLeaves = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: V, buffer: { type: 'read-only-storage' } }] });
    this.gSim = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: Cm, texture: { sampleType: 'unfilterable-float' } },
      { binding: 1, visibility: Cm, storageTexture: { access: 'write-only', format: 'rg32float' } },
      { binding: 2, visibility: Cm, storageTexture: { access: 'write-only', format: 'rgba16float' } },
      { binding: 3, visibility: Cm, texture: { sampleType: 'unfilterable-float' } },
      { binding: 4, visibility: Cm, buffer: { type: 'uniform' } },
    ] });
    this.gLeafSim = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: Cm, buffer: { type: 'storage' } },
      { binding: 1, visibility: Cm, texture: { sampleType: 'unfilterable-float' } },
      { binding: 2, visibility: Cm, texture: { sampleType: 'unfilterable-float' } },
      { binding: 3, visibility: Cm, buffer: { type: 'uniform' } },
    ] });
    this.gPP = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'float' } },
      { binding: 1, visibility: F, sampler: { type: 'filtering' } },
      { binding: 2, visibility: F, buffer: { type: 'uniform' } },
    ] });
    this.gFinal = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'float' } },
      { binding: 1, visibility: F, texture: { sampleType: 'float' } },
      { binding: 2, visibility: F, texture: { sampleType: 'float' } },
      { binding: 3, visibility: F, texture: { sampleType: 'float' } },
      { binding: 4, visibility: F, sampler: { type: 'filtering' } },
      { binding: 5, visibility: F, buffer: { type: 'uniform' } },
    ] });

    const mod = async (code, label) => {
      const m = d.createShaderModule({ code, label });
      const info = await m.getCompilationInfo();
      for (const msg of info.messages) {
        const line = `[wgsl ${label}] ${msg.type} ${msg.lineNum}:${msg.linePos} ${msg.message}`;
        if (msg.type === 'error') { console.error(line); this.errors.push(line); } else console.warn(line);
      }
      return m;
    };
    const layout = (...g) => d.createPipelineLayout({ bindGroupLayouts: g });
    const MAIN_T = [{ format: 'rgba16float' }, { format: 'r16float' }], REFL_T = [{ format: 'rgba16float' }];
    const DEPTH_MAIN = { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' };
    const DEPTH_SH = { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2.5 };
    const obj = async (label, code, buffers, o = {}) => {
      const module = await mod(code, label);
      const lay = layout(this.g0, ...(o.extra || []));
      const primitive = { topology: o.topology || 'triangle-list', cullMode: 'none' };
      const vertex = { module, entryPoint: 'vs', buffers };
      const p = {};
      p.main = await d.createRenderPipelineAsync({ layout: lay, vertex, primitive, fragment: { module, entryPoint: 'fs_main', targets: MAIN_T }, depthStencil: DEPTH_MAIN, multisample: { count: 4, alphaToCoverageEnabled: !!o.a2c } });
      p.refl = await d.createRenderPipelineAsync({ layout: lay, vertex, primitive, fragment: { module, entryPoint: 'fs_refl', targets: REFL_T }, depthStencil: DEPTH_MAIN });
      if (!o.noShadow) p.shadow = await d.createRenderPipelineAsync({ layout: lay, vertex, primitive, depthStencil: DEPTH_SH, ...(o.shadowFrag ? { fragment: { module, entryPoint: 'fs_shadow', targets: [] } } : {}) });
      return p;
    };
    const f3 = (loc, off) => ({ shaderLocation: loc, offset: off, format: 'float32x3' });
    const f4 = (loc, off) => ({ shaderLocation: loc, offset: off, format: 'float32x4' });
    try {
      this.pTerrain = await obj('terrain', W.TERRAIN, [{ arrayStride: 28, attributes: [f3(0, 0), f3(1, 12), { shaderLocation: 2, offset: 24, format: 'float32' }] }]);
      this.pTubes = await obj('tubes', W.TUBES, [{ arrayStride: 36, attributes: [f3(0, 0), f3(1, 12), { shaderLocation: 2, offset: 24, format: 'float32x2' }, { shaderLocation: 3, offset: 32, format: 'float32' }] }]);
      this.pCores = await obj('cores', W.CORES, [{ arrayStride: 12, attributes: [f3(0, 0)] }, { arrayStride: 32, stepMode: 'instance', attributes: [f4(1, 0), f4(2, 16)] }]);
      this.pCards = await obj('cards', W.CARDS, [{ arrayStride: 48, stepMode: 'instance', attributes: [f4(0, 0), f4(1, 16), f4(2, 32)] }], { a2c: true, shadowFrag: true, topology: 'triangle-strip', extra: [this.gLeaf] });
      this.pBlades = await obj('blades', W.BLADES, [{ arrayStride: 48, stepMode: 'instance', attributes: [f4(0, 0), f4(1, 16), f4(2, 32)] }], { topology: 'triangle-strip' });
      this.pCroc = await obj('croc', W.CROC, [{ arrayStride: 48, attributes: [f4(0, 0), f4(1, 16), f4(2, 32)] }], { extra: [this.gCroc] });
      const skyM = await mod(W.SKY, 'sky');
      const skyDepth = { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' };
      this.pSky = {
        main: await d.createRenderPipelineAsync({ layout: layout(this.g0), vertex: { module: skyM, entryPoint: 'vs' }, fragment: { module: skyM, entryPoint: 'fs_main', targets: MAIN_T }, depthStencil: skyDepth, multisample: { count: 4 } }),
        refl: await d.createRenderPipelineAsync({ layout: layout(this.g0), vertex: { module: skyM, entryPoint: 'vs' }, fragment: { module: skyM, entryPoint: 'fs_refl', targets: REFL_T }, depthStencil: skyDepth }),
      };
      const wM = await mod(W.WATER, 'water'), lM = await mod(W.LEAVES, 'leaves'), rM = await mod(W.RAIN, 'rain');
      const COMP_T = [{ format: 'rgba16float' }];
      const BLEND = [{ format: 'rgba16float', blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } }];
      this.pWater = await d.createRenderPipelineAsync({ layout: layout(this.g0, this.gWater), vertex: { module: wM, entryPoint: 'vs' }, fragment: { module: wM, entryPoint: 'fs', targets: COMP_T }, primitive: { topology: 'triangle-strip' } });
      this.pLeaves = await d.createRenderPipelineAsync({ layout: layout(this.g0, this.gWater, this.gLeaves), vertex: { module: lM, entryPoint: 'vs' }, fragment: { module: lM, entryPoint: 'fs', targets: COMP_T }, primitive: { topology: 'triangle-strip' } });
      this.pRain = await d.createRenderPipelineAsync({ layout: layout(this.g0, this.gWater), vertex: { module: rM, entryPoint: 'vs' }, fragment: { module: rM, entryPoint: 'fs', targets: BLEND }, primitive: { topology: 'triangle-strip' } });
      const sM = await mod(W.SIM, 'sim'), lsM = await mod(W.LEAFSIM, 'leafsim');
      this.pSim = await d.createComputePipelineAsync({ layout: layout(this.gSim), compute: { module: sM, entryPoint: 'step' } });
      this.pLeafSim = await d.createComputePipelineAsync({ layout: layout(this.gLeafSim), compute: { module: lsM, entryPoint: 'update' } });
      const bM = await mod(W.BLOOM, 'bloom'), fM = await mod(W.FINAL, 'final');
      this.pBright = await d.createRenderPipelineAsync({ layout: layout(this.gPP), vertex: { module: bM, entryPoint: 'vs' }, fragment: { module: bM, entryPoint: 'bright', targets: COMP_T } });
      this.pBlur = await d.createRenderPipelineAsync({ layout: layout(this.gPP), vertex: { module: bM, entryPoint: 'vs' }, fragment: { module: bM, entryPoint: 'blur', targets: COMP_T } });
      this.pFinal = await d.createRenderPipelineAsync({ layout: layout(this.gFinal), vertex: { module: fM, entryPoint: 'vs' }, fragment: { module: fM, entryPoint: 'fs', targets: [{ format: this.format }] } });
    } catch (e) {
      this.errors.push('pipeline: ' + e.message);
      throw e;
    }

    // bind groups that never change
    const d0 = this.device;
    const g0 = (cam, shadowView) => d0.createBindGroup({ layout: this.g0, entries: [
      { binding: 0, resource: { buffer: cam } }, { binding: 1, resource: { buffer: this.sceneBuf } },
      { binding: 2, resource: shadowView }, { binding: 3, resource: this.cmpSmp },
      { binding: 4, resource: this.linSmp }, { binding: 5, resource: this.waterTex.createView() },
      { binding: 6, resource: this.causticTex.createView() }, { binding: 7, resource: this.repSmp },
    ] });
    this.bgMain = g0(this.camMain, this.shadowTex.createView());
    this.bgRefl = g0(this.camRefl, this.shadowTex.createView());
    this.bgShadow = g0(this.camShadow, this.dummyDepth.createView());
    this.bgLeaf = d0.createBindGroup({ layout: this.gLeaf, entries: [{ binding: 0, resource: this.leafTex.createView() }, { binding: 1, resource: this.leafSmp }] });
    this.bgCroc = d0.createBindGroup({ layout: this.gCroc, entries: [{ binding: 0, resource: { buffer: this.spine } }] });
    this.bgLeaves = d0.createBindGroup({ layout: this.gLeaves, entries: [{ binding: 0, resource: { buffer: this.leaves } }] });
    const simBG = (src, dst, pb) => d0.createBindGroup({ layout: this.gSim, entries: [
      { binding: 0, resource: src.createView() }, { binding: 1, resource: dst.createView() },
      { binding: 2, resource: this.waterTex.createView() }, { binding: 3, resource: this.bedTex.createView() },
      { binding: 4, resource: { buffer: pb } },
    ] });
    this.bgSim = [this.simParams.map(pb => simBG(this.simA, this.simB, pb)), this.simParams.map(pb => simBG(this.simB, this.simA, pb))];
    this.bgLeafSim = d0.createBindGroup({ layout: this.gLeafSim, entries: [
      { binding: 0, resource: { buffer: this.leaves } }, { binding: 1, resource: this.waterTex.createView() },
      { binding: 2, resource: this.bedTex.createView() }, { binding: 3, resource: { buffer: this.leafParams } },
    ] });
  }

  resize(w, h) {
    w = Math.max(16, Math.floor(w)); h = Math.max(16, Math.floor(h));
    if (this.W === w && this.H === h) return;
    this.W = w; this.H = h;
    const d = this.device;
    for (const k of ['sceneMS', 'distMS', 'depthMS', 'sceneTex', 'distTex', 'compTex', 'snapTex', 'reflTex', 'reflDepth', 'q1', 'q2', 'e1', 'e2']) this[k] && this[k].destroy();
    const RA = TU.RENDER_ATTACHMENT, TB = TU.TEXTURE_BINDING;
    this.sceneMS = d.createTexture({ size: [w, h], format: 'rgba16float', sampleCount: 4, usage: RA });
    this.distMS = d.createTexture({ size: [w, h], format: 'r16float', sampleCount: 4, usage: RA });
    this.depthMS = d.createTexture({ size: [w, h], format: 'depth32float', sampleCount: 4, usage: RA });
    this.sceneTex = d.createTexture({ size: [w, h], format: 'rgba16float', usage: RA | TB | TU.COPY_SRC });
    this.distTex = d.createTexture({ size: [w, h], format: 'r16float', usage: RA | TB });
    this.compTex = d.createTexture({ size: [w, h], format: 'rgba16float', usage: RA | TB | TU.COPY_DST | TU.COPY_SRC });
    this.snapTex = d.createTexture({ size: [w, h], format: 'rgba16float', usage: TB | TU.COPY_DST });
    const rw = Math.ceil(w / 2), rh = Math.ceil(h / 2);
    this.reflTex = d.createTexture({ size: [rw, rh], format: 'rgba16float', usage: RA | TB });
    this.reflDepth = d.createTexture({ size: [rw, rh], format: 'depth32float', usage: RA });
    const qw = Math.ceil(w / 4), qh = Math.ceil(h / 4), ew = Math.ceil(w / 8), eh = Math.ceil(h / 8);
    this.q1 = d.createTexture({ size: [qw, qh], format: 'rgba16float', usage: RA | TB });
    this.q2 = d.createTexture({ size: [qw, qh], format: 'rgba16float', usage: RA | TB });
    this.e1 = d.createTexture({ size: [ew, eh], format: 'rgba16float', usage: RA | TB });
    this.e2 = d.createTexture({ size: [ew, eh], format: 'rgba16float', usage: RA | TB });
    const q = d.queue;
    q.writeBuffer(this.ppBufs[0], 0, new Float32Array([1.0, 0, 0, 0]));
    q.writeBuffer(this.ppBufs[1], 0, new Float32Array([0, 0, 1 / qw, 0]));
    q.writeBuffer(this.ppBufs[2], 0, new Float32Array([0, 0, 0, 1 / qh]));
    q.writeBuffer(this.ppBufs[3], 0, new Float32Array([0.0, 0, 0, 0]));
    q.writeBuffer(this.ppBufs[4], 0, new Float32Array([0, 0, 1.5 / ew, 0]));
    q.writeBuffer(this.ppBufs[5], 0, new Float32Array([0, 0, 0, 1.5 / eh]));
    this.bgWater = d.createBindGroup({ layout: this.gWater, entries: [
      { binding: 0, resource: this.sceneTex.createView() }, { binding: 1, resource: this.distTex.createView() }, { binding: 2, resource: this.reflTex.createView() },
    ] });
    const pp = (tex, b) => d.createBindGroup({ layout: this.gPP, entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: this.linSmp }, { binding: 2, resource: { buffer: b } }] });
    this.bgBright = pp(this.compTex, this.ppBufs[0]);
    this.bgBlurH = pp(this.q1, this.ppBufs[1]);
    this.bgBlurV = pp(this.q2, this.ppBufs[2]);
    this.bgDown = pp(this.q1, this.ppBufs[3]);
    this.bgBlurHe = pp(this.e1, this.ppBufs[4]);
    this.bgBlurVe = pp(this.e2, this.ppBufs[5]);
    this.bgFinal = d.createBindGroup({ layout: this.gFinal, entries: [
      { binding: 0, resource: this.compTex.createView() }, { binding: 1, resource: this.q1.createView() },
      { binding: 2, resource: this.e1.createView() }, { binding: 3, resource: this.snapTex.createView() },
      { binding: 4, resource: this.linSmp }, { binding: 5, resource: { buffer: this.sceneBuf } },
    ] });
    this.canvas.width = w; this.canvas.height = h;
  }

  // f: { camMain, camRefl, camShadow (Float32Array 48), scene (Float32Array 80), spine, simSteps: [[imp...]...], leafDt, snap, rain }
  render(f) {
    const d = this.device, q = d.queue;
    q.writeBuffer(this.camMain, 0, f.camMain);
    q.writeBuffer(this.camRefl, 0, f.camRefl);
    q.writeBuffer(this.camShadow, 0, f.camShadow);
    q.writeBuffer(this.sceneBuf, 0, f.scene);
    q.writeBuffer(this.spine, 0, f.spine);
    const enc = d.createCommandEncoder();
    const N = CC.SIM.n;

    // ripples
    f.simSteps.forEach((imps, k) => {
      const data = new Float32Array(4 + 48 * 4);
      const n = Math.min(48, imps.length);
      data[0] = n; data[1] = f.simC2; data[2] = f.simDamp; data[3] = CC.SIM.size / N;
      for (let i = 0; i < n; i++) data.set(imps[i], 4 + i * 4);
      q.writeBuffer(this.simParams[k], 0, data);
      const cp = enc.beginComputePass();
      cp.setPipeline(this.pSim);
      cp.setBindGroup(0, this.bgSim[this.simParity][k]);
      cp.dispatchWorkgroups(N / 8, N / 8);
      cp.end();
      this.simParity ^= 1;
    });
    if (f.leafDt > 0) {
      q.writeBuffer(this.leafParams, 0, new Float32Array([f.leafDt, CC.SIM.x0, CC.SIM.z0, CC.SIM.size]));
      const cp = enc.beginComputePass();
      cp.setPipeline(this.pLeafSim); cp.setBindGroup(0, this.bgLeafSim);
      cp.dispatchWorkgroups(Math.ceil(this.leafCount / 64));
      cp.end();
    }

    const sk = f.skip || {};
    const drawSet = (pass, kind, bg) => {
      pass.setBindGroup(0, bg);
      if (sk.all) return;
      if (!sk.terrain) { pass.setPipeline(this.pTerrain[kind]); pass.setVertexBuffer(0, this.terrain.vb); pass.setIndexBuffer(this.terrain.ib, 'uint32'); pass.drawIndexed(this.terrain.count); }
      if (!sk.tubes) { pass.setPipeline(this.pTubes[kind]); pass.setVertexBuffer(0, this.tubes.vb); pass.setIndexBuffer(this.tubes.ib, 'uint32'); pass.drawIndexed(this.tubes.count); }
      pass.setPipeline(this.pCroc[kind]); pass.setBindGroup(1, this.bgCroc); pass.setVertexBuffer(0, this.croc.vb); pass.setIndexBuffer(this.croc.ib, 'uint32'); pass.drawIndexed(this.croc.count);
      if (!sk.blades) { pass.setPipeline(this.pBlades[kind]); pass.setVertexBuffer(0, this.blades.ib); pass.draw(16, this.blades.count); }
      pass.setPipeline(this.pCores[kind]); pass.setVertexBuffer(0, this.sphere.vb); pass.setVertexBuffer(1, this.cores.ib); pass.setIndexBuffer(this.sphere.ib, 'uint32'); pass.drawIndexed(this.sphere.count, this.cores.count);
      if (!sk.cards) { pass.setPipeline(this.pCards[kind]); pass.setBindGroup(1, this.bgLeaf); pass.setVertexBuffer(0, this.cards.ib); pass.draw(4, this.cards.count); }
    };

    // shadow
    {
      const p = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: this.shadowTex.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
      if (!sk.shadow) drawSet(p, 'shadow', this.bgShadow);
      p.end();
    }
    // reflection (mirrored camera, half resolution)
    {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: this.reflTex.createView(), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }],
        depthStencilAttachment: { view: this.reflDepth.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
      if (!sk.refl) drawSet(p, 'refl', this.bgRefl);
      p.setPipeline(this.pSky.refl); p.setBindGroup(0, this.bgRefl); p.draw(3);
      p.end();
    }
    // main
    {
      const p = enc.beginRenderPass({ colorAttachments: [
        { view: this.sceneMS.createView(), resolveTarget: this.sceneTex.createView(), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'discard' },
        { view: this.distMS.createView(), resolveTarget: this.distTex.createView(), loadOp: 'clear', clearValue: [30000, 0, 0, 0], storeOp: 'discard' },
      ], depthStencilAttachment: { view: this.depthMS.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
      drawSet(p, 'main', this.bgMain);
      p.setPipeline(this.pSky.main); p.setBindGroup(0, this.bgMain); p.draw(3);
      p.end();
    }
    if (f.snap) enc.copyTextureToTexture({ texture: this.compTex }, { texture: this.snapTex }, [this.W, this.H]);
    enc.copyTextureToTexture({ texture: this.sceneTex }, { texture: this.compTex }, [this.W, this.H]);
    // water, leaves, rain
    {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: this.compTex.createView(), loadOp: 'load', storeOp: 'store' }] });
      p.setBindGroup(0, this.bgMain); p.setBindGroup(1, this.bgWater);
      if (!sk.water) { p.setPipeline(this.pWater); p.draw(4); }
      p.setPipeline(this.pLeaves); p.setBindGroup(2, this.bgLeaves); p.draw(4, this.leafCount);
      if (f.rain > 0.01) { p.setPipeline(this.pRain); p.draw(4, Math.round(3000 * f.rain)); }
      p.end();
    }
    // bloom
    const fsPass = (tex, pipe, bg) => {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }] });
      p.setPipeline(pipe); p.setBindGroup(0, bg); p.draw(3); p.end();
    };
    fsPass(this.q1, this.pBright, this.bgBright);
    fsPass(this.q2, this.pBlur, this.bgBlurH);
    fsPass(this.q1, this.pBlur, this.bgBlurV);
    fsPass(this.e1, this.pBright, this.bgDown);
    fsPass(this.e2, this.pBlur, this.bgBlurHe);
    fsPass(this.e1, this.pBlur, this.bgBlurVe);
    // finish
    fsPass(this.ctx.getCurrentTexture(), this.pFinal, this.bgFinal);
    q.submit([enc.finish()]);
  }
};
})();
