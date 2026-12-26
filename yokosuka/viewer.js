/* 横須賀線 BVE路線データ：路線・点群・ストラクチャの 3D 表示（WebGL2、外部のライブラリなし）
   データは tools/webview/build.py・points.py が作る（view/*.bin）。座標は BVE と同じ左手系（x 右・y 上・z 前）で、描く時に z を反転する。 */
"use strict";
(() => {
const $ = id => document.getElementById(id);
const cv = $("v-canvas"), msg = $("v-msg");
const gl = cv.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
if (!gl) { msg.textContent = "このブラウザでは 3D を表示できません（WebGL2 が必要です）。"; return; }
if (typeof DecompressionStream === "undefined") { msg.textContent = "このブラウザでは表示できません。新しい版の Chrome・Edge・Safari・Firefox で開いてください。"; return; }
const PHONE = matchMedia("(pointer: coarse)").matches || innerWidth < 760;
const AHEAD = PHONE ? 420 : 750, BEHIND = PHONE ? 160 : 300;
const SKY = [0.74, 0.83, 0.91];
const V = "view/";

// ---------------------------------------------------------------- シェーダー
const VS = `#version 300 es
layout(location=0) in vec3 p; layout(location=1) in vec2 t;
layout(location=2) in vec3 m0; layout(location=3) in vec3 m1; layout(location=4) in vec3 m2; layout(location=5) in vec3 m3;
uniform mat4 vp; uniform vec3 org; out vec2 uv; out float d;
void main(){ vec3 q = p.x*m0 + p.y*m1 + p.z*m2 + m3 + org; q.z = -q.z; gl_Position = vp*vec4(q,1.); uv = t; d = length(q); }`;
const FS = `#version 300 es
precision mediump float; in vec2 uv; in float d; uniform sampler2D s; uniform vec4 c; uniform float cut; uniform vec3 sky; uniform vec2 fog; out vec4 o;
void main(){ vec4 k = texture(s,uv)*c; if(cut>0.){ k.a = clamp((k.a-cut)/max(fwidth(k.a),.0001)+.5,0.,1.); if(k.a<.1) discard; }
 o = vec4(mix(k.rgb, sky, smoothstep(fog.x,fog.y,d)), k.a); }`;
const PVS = `#version 300 es
layout(location=0) in vec3 p; layout(location=1) in vec3 c; uniform mat4 vp; uniform vec3 org; uniform vec2 sz; out vec3 k;
void main(){ vec3 q = p + org; q.z = -q.z; gl_Position = vp*vec4(q,1.); gl_PointSize = clamp(sz.x/max(gl_Position.w,.1), sz.y, sz.y*9.); k = c; }`;
const PFS = `#version 300 es
precision mediump float; in vec3 k; out vec4 o; void main(){ vec2 r = gl_PointCoord-.5; if(dot(r,r)>.25) discard; o = vec4(k,1.); }`;
// 空と雲（コードで描いた物。BVE6 の空の絵は使っていない）
const SVS = `#version 300 es
out vec2 n; void main(){ n = vec2(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1.); gl_Position = vec4(n,1.,1.); }`;
const SFS = `#version 300 es
precision highp float; in vec2 n; uniform vec3 r, u, f; uniform vec3 k; uniform vec3 sky; out vec4 o;
float h(vec2 p){ p = fract(p*vec2(.1031,.1030)); p += dot(p,p.yx+33.33); return fract((p.x+p.y)*p.x); }
float v(vec2 p){ vec2 i = floor(p), q = fract(p); q = q*q*(3.-2.*q); return mix(mix(h(i),h(i+vec2(1,0)),q.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),q.x),q.y); }
void main(){ vec3 d = normalize(f + r*n.x*k.x + u*(n.y-k.z)*k.y); float e = max(d.y,0.); vec3 c = mix(sky, vec3(.45,.66,.90), smoothstep(0.,.55,e));
 vec2 p = d.xz/(e+.12)*1.6; float a = 0., w = .5; for(int i=0;i<5;i++){ a += w*v(p); p = p*2.03+7.1; w *= .5; }
 o = vec4(mix(c, vec3(.97,.98,.99), smoothstep(.44,.72,a)*smoothstep(0.,.10,e)*.85), 1.); }`;
function prog(v, f) {
  const p = gl.createProgram();
  for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(h)); gl.attachShader(p, h); }
  gl.linkProgram(p); const u = {}; for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); } return { p, u };
}
const PM = prog(VS, FS), PP = prog(PVS, PFS), PS = prog(SVS, SFS);
const ANISO = gl.getExtension("EXT_texture_filter_anisotropic");
const white = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, white); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));

// ---------------------------------------------------------------- 束を読む
let ver = ""; // データの版。前の版がブラウザに残っていても、混ざらないようにする
async function unzip(url) {
  const r = await fetch(url + (ver && (url.includes("?") ? "&v=" : "?v=") + ver)); if (!r.ok) throw new Error(url + " " + r.status);
  const b = await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const n = new Uint32Array(b, 0, 1)[0]; return { h: JSON.parse(new TextDecoder().decode(new Uint8Array(b, 4, n))), b: new Uint8Array(b, 4 + n) };
}
function plane(b, o, n) { const a = new Uint16Array(n); let v = 0; for (let i = 0; i < n; i++) { v = (v + b[o + i] + (b[o + n + i] << 8)) & 65535; a[i] = v; } return a; }
// 部品 1 つ（材質ごと）を開く: {tex, c, pos: Float32Array, uv, idx}
function decode(pk, id) {
  return pk.h.mesh[id].map(([tex, c, nv, ni, o, pl, ps, ul, us, n0, n1]) => {
    const b = pk.b, pos = new Float32Array(nv * 3), uv = new Float32Array(nv * 2);
    for (let j = 0; j < 3; j++) { const q = plane(b, o, nv); o += 2 * nv; for (let i = 0; i < nv; i++) pos[i * 3 + j] = pl[j] + q[i] * ps[j]; }
    for (let j = 0; j < 2; j++) { const q = plane(b, o, nv); o += 2 * nv; for (let i = 0; i < nv; i++) uv[i * 2 + j] = ul[j] + q[i] * us[j]; }
    const idx = new Uint32Array(ni); let v = 0;
    for (let i = 0; i < ni; i++) { const z = b[o + i] | b[o + ni + i] << 8 | b[o + 2 * ni + i] << 16; v += (z >>> 1) ^ -(z & 1); idx[i] = v; }
    return { tex, c, pos, uv, idx, seg: [n0, n1, ni], r: Math.hypot(...[0, 1, 2].map(j => Math.max(Math.abs(pl[j]), Math.abs(pl[j] + 65535 * ps[j])))) };
  });
}
// 絵: どの束にあるかを覚えておき、使う時に読む。使う束が無くなったら消す
const tex = new Map(); // id → {t, a, n(使っている束の数)}
function useTex(id, pk) {
  if (!id) return null;
  let e = tex.get(id);
  if (!e) {
    const src = pk.h.tex[id] ? pk : common, h = src && src.h.tex[id]; if (!h) return null;
    e = { t: null, a: h[2], n: 0 }; tex.set(id, e);
    createImageBitmap(new Blob([src.b.subarray(h[0], h[0] + h[1])], { type: "image/webp" }), { premultiplyAlpha: "none", colorSpaceConversion: "none" }).then(im => {
      if (tex.get(id) !== e) return;
      e.t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, e.t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); if (ANISO) gl.texParameterf(gl.TEXTURE_2D, ANISO.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      im.close(); redraw();
    }).catch(() => {});
  }
  e.n++; return id;
}
function dropTex(id) { const e = tex.get(id); if (e && --e.n <= 0) { if (e.t) gl.deleteTexture(e.t); tex.delete(id); } }

function vao(pos, uv, idx, inst) {
  const a = gl.createVertexArray(), bufs = []; gl.bindVertexArray(a);
  const vb = (loc, size, data, div) => { const b = gl.createBuffer(); bufs.push(b); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); if (div) gl.vertexAttribDivisor(loc, 1); } };
  vb(0, 3, pos); vb(1, 2, uv);
  if (inst) { vb(-1, 3, inst); for (let k = 0; k < 4; k++) { gl.enableVertexAttribArray(2 + k); gl.vertexAttribPointer(2 + k, 3, gl.FLOAT, false, 48, 12 * k); gl.vertexAttribDivisor(2 + k, 1); } }
  const ib = gl.createBuffer(); bufs.push(ib); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); gl.bindVertexArray(null);
  return { a, bufs };
}
// 並ぶ物を 60m くらいの組に分ける（組ごとに、遠さで細かさを変え、写らない組は飛ばす）
function groups(m, r) {
  const G = []; let g = null;
  for (let o = 0; o < m.length; o += 12) {
    const p = [m[o + 9], m[o + 10], m[o + 11]];
    if (!g || Math.hypot(p[0] - g.p[0], p[2] - g.p[2]) > 60) G.push(g = { p, o, L: [] }); g.L.push(p);
  }
  return G.map(({ o, L }) => { const c = [0, 1, 2].map(j => (Math.min(...L.map(p => p[j])) + Math.max(...L.map(p => p[j]))) / 2); return { m: m.slice(o, o + L.length * 12), n: L.length, c, r: r * 1.05 + Math.max(...L.map(p => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]))) }; });
}
const tick = () => new Promise(r => setTimeout(r));
const comMesh = new Map(); // common の部品を開いた物
// 束（置く所の一覧）→ 描く物。1 つしか無い物・小さい物は材質ごとにまとめ、たくさん並ぶ物は 1 つの形を何回も描く
async function build(pk, place) {
  const bk = new Map(), draws = [], ids = []; let t0 = performance.now();
  for (const [id, m] of place) {
    const n = m.length / 12, own = !!pk.h.mesh[id]; let g = own ? decode(pk, id) : comMesh.get(id);
    if (!g) { g = decode(common, id); comMesh.set(id, g); }
    for (const q of g) {
      if (n > 1 && n * q.idx.length > 6000) {
        for (const g of groups(m, q.r)) draws.push({ ...vao(q.pos, q.uv, q.idx, new Float32Array(g.m)), seg: q.seg, i: g.n, tex: useTex(q.tex, pk), c: q.c, o: g.c, r: g.r }); continue;
      }
      const key = q.tex + "|" + q.c; let b = bk.get(key); if (!b) bk.set(key, b = { q, L: [], nv: 0, ni: 0 });
      for (let i = 0; i < n; i++) { b.L.push([q, m, i * 12]); b.nv += q.pos.length / 3; b.ni += q.idx.length; }
    }
    if (performance.now() - t0 > 8) { await tick(); t0 = performance.now(); }
  }
  for (const b of bk.values()) {
    const pos = new Float32Array(b.nv * 3), uv = new Float32Array(b.nv * 2), idx = new Uint32Array(b.ni), seg = [0, 0, b.ni], base = []; let v = 0, k = 0; const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (const [q, m, o] of b.L) {
      const P = q.pos, nv = P.length / 3; uv.set(q.uv, v * 2);
      for (let i = 0; i < nv; i++) { const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], w = (v + i) * 3; for (let j = 0; j < 3; j++) { const e = pos[w + j] = x * m[o + j] + y * m[o + 3 + j] + z * m[o + 6 + j] + m[o + 9 + j]; if (e < lo[j]) lo[j] = e; if (e > hi[j]) hi[j] = e; } }
      base.push(v); v += nv;
    }
    for (let l = 0; l < 3; l++) { b.L.forEach(([q], e) => { for (let i = l ? q.seg[l - 1] : 0; i < q.seg[l]; i++) idx[k++] = q.idx[i] + base[e]; }); seg[l] = k; }
    draws.push({ ...vao(pos, uv, idx), seg, i: 0, tex: useTex(b.q.tex, pk), c: b.q.c, o: lo.map((e, j) => (e + hi[j]) / 2), r: Math.hypot(...lo.map((e, j) => (hi[j] - e) / 2)) });
    if (performance.now() - t0 > 8) { await tick(); t0 = performance.now(); }
  }
  return draws;
}
function free(ds) { for (const d of ds) { gl.deleteVertexArray(d.a); d.bufs.forEach(b => gl.deleteBuffer(b)); if (d.tex) dropTex(d.tex); } }

// ---------------------------------------------------------------- 路線
let route = null, common = null, parts = null, points = [];
const chunks = new Map(); // 番号 → {org, draws} か "読み込み中"
const clouds = new Map(); // 番号 → {a, n, lo}
let loading = 0, busy = false;
const st = { mode: "route", s: 0, track: "下り", side: 0, h: 2.6, yaw: 0, pitch: 0, fov: 41.3, play: false, speed: 60, str: true, pts: false, part: 0, oy: 0.7, op: 0.28, od: 1 };
const kiloText = s => { let k = Math.round(s - route.ys); if (k < 0) k += 46520; return Math.floor(k / 1000) + "k" + String(k % 1000).padStart(3, "0"); };
const sMax = () => (route.tracks["下り"].length / 3 - 2) * route.step;
function at(s, name) {
  const P = route.tracks[name], i = Math.max(0, Math.min(P.length / 3 - 2, Math.floor(s / route.step))), t = s / route.step - i, o = i * 3;
  return [0, 1, 2].map(j => P[o + j] + (P[o + 3 + j] - P[o + j]) * t);
}
function pose(s, name, up) { // 位置と向き（上り線では逆向き）
  const p = at(s, name), a = at(s - 6, name), b = at(s + 6, name), f = up ? -1 : 1;
  return { p, hd: Math.atan2((b[0] - a[0]) * f, (b[2] - a[2]) * f), gr: Math.atan2((b[1] - a[1]) * f, Math.hypot(b[0] - a[0], b[2] - a[2])) };
}
async function pump() { // 近い順に 1 つずつ読む
  if (busy || !route || st.mode !== "route") return; busy = true;
  try {
    for (;;) {
      const f = st.track === "上り" ? -1 : 1, C = route.chunk, want = route.chunks.map(([c]) => { const m = (c + .5) * C, d = (m - st.s) * f; return [c, d > 0 ? d : -d * 2.2, d]; })
        .filter(q => st.str && q[2] < AHEAD + C / 2 && q[2] > -BEHIND - C / 2).sort((a, b) => a[1] - b[1]).map(q => q[0]);
      for (const [c, k] of chunks) if (!want.includes(c)) { const d = Math.abs((c + .5) * C - st.s); if (d > AHEAD + C || !st.str) { free(k.draws); chunks.delete(c); } }
      const c = want.find(q => !chunks.has(q));
      if (c == null) break;
      say("読み込み中… " + kiloText(c * C)); const pk = await unzip(V + "c" + String(c).padStart(2, "0") + ".bin"); chunks.set(c, { org: pk.h.org, draws: await build(pk, pk.h.place) }); redraw();
    }
    if (st.pts) for (let i = 0; i < points.length; i++) {
      const q = points[i], s0 = q.k0 + route.ys, s1 = q.k1 + route.ys; if (clouds.has(i) || st.s < s0 - 500 || st.s > s1 + 500) continue;
      say("点群を読み込み中… " + q.name); const { h, b } = await unzip(V + q.file + "?n=" + q.size), n = h.n, a = gl.createVertexArray(), P = new Float32Array(n * 3), K = new Uint8Array(n * 4);
      for (let j = 0; j < 3; j++) { const e = plane(b, j * 2 * n, n), c = 6 * n + j * n; for (let k = 0; k < n; k++) { P[k * 3 + j] = e[k] * h.st[j]; K[k * 4 + j] = b[c + k]; } }
      gl.bindVertexArray(a); for (const [l, z, d, t, nm] of [[0, 3, P, gl.FLOAT, false], [1, 4, K, gl.UNSIGNED_BYTE, true]]) { gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, z, t, nm, 0, 0); }
      gl.bindVertexArray(null); clouds.set(i, { a, n, lo: h.lo, sz: q.sz || 1 }); redraw();
    }
    say("");
  } catch (e) { say("読み込めませんでした。ページを開き直してください。"); console.error(e); }
  busy = false;
}
function say(t) { msg.textContent = t; msg.hidden = !t; }

// ---------------------------------------------------------------- 描く
let need = false; function redraw() { if (!need) { need = true; requestAnimationFrame(frame); } }
const CAB = 41.3, SHIFT = .367; // BVE6 の画面から測った縦の画角（度）と、地平線の高さ（まん中から上へ、画面の半分を 1 とする）
const fov0 = () => st.h > 6 ? 58 : CAB;
function persp(fov, asp, n, f, up = 0) { const t = 1 / Math.tan(fov / 2); return [t / asp, 0, 0, 0, 0, t, 0, 0, 0, -up, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0]; }
function mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; }
function rot(yaw, pitch) { const c = Math.cos(yaw), s = Math.sin(yaw), a = Math.cos(pitch), b = Math.sin(pitch); // 前 = (sin yaw, 0, -cos yaw)
  return [c, -s * b, -s * a, 0, 0, a, -b, 0, s, c * b, c * a, 0, 0, 0, 0, 1]; }
// 写る物だけを選び、遠さで細かさ（seg の何番目まで描くか）を決める
function pick(list, cam, vp, lod) {
  const P = [[1, 0], [-1, 0], [1, 1], [-1, 1]].map(([s, a]) => { const q = [0, 1, 2, 3].map(c => vp[c * 4 + 3] + s * vp[c * 4 + a]), n = Math.hypot(q[0], q[1], q[2]); return q.map(e => e / n); });
  for (const { org, draws } of list) for (const d of draws) {
    if (!lod) { d.n = d.seg[2]; continue; }
    const x = org[0] + d.o[0] - cam[0], y = org[1] + d.o[1] - cam[1], z = org[2] + d.o[2] - cam[2], far = Math.hypot(x, y, z) - d.r;
    d.n = far > AHEAD + 80 || P.some(q => q[0] * x + q[1] * y - q[2] * z + q[3] < -d.r) ? 0 : d.seg[far < lod[0] ? 2 : far < lod[1] ? 1 : 0];
  }
}
function drawList(list, cam, vp, fog, lod) {
  pick(list, cam, vp, lod);
  gl.useProgram(PM.p); gl.uniformMatrix4fv(PM.u.vp, false, vp); gl.uniform3fv(PM.u.sky, SKY); gl.uniform2fv(PM.u.fog, fog); gl.uniform1i(PM.u.s, 0); gl.activeTexture(gl.TEXTURE0);
  gl.vertexAttrib3f(2, 1, 0, 0); gl.vertexAttrib3f(3, 0, 1, 0); gl.vertexAttrib3f(4, 0, 0, 1); gl.vertexAttrib3f(5, 0, 0, 0);
  for (const pass of [0, 1, 2]) {
    if (pass === 1) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE); else gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    if (pass === 2) { gl.enable(gl.BLEND); gl.depthMask(false); }
    for (const { org, draws } of list) {
      gl.uniform3f(PM.u.org, org[0] - cam[0], org[1] - cam[1], org[2] - cam[2]);
      for (const d of draws) {
        if (!d.n) continue;
        const e = d.tex && tex.get(d.tex), al = !!(e && e.a), k = d.c[3] < .99 ? 2 : al ? 1 : 0; if (k !== pass || (d.tex && (!e || !e.t))) continue;
        gl.bindTexture(gl.TEXTURE_2D, e ? e.t : white); gl.uniform4fv(PM.u.c, d.c); gl.uniform1f(PM.u.cut, pass === 1 ? .45 : 0); gl.bindVertexArray(d.a);
        if (d.i) gl.drawElementsInstanced(gl.TRIANGLES, d.n, gl.UNSIGNED_INT, 0, d.i); else gl.drawElements(gl.TRIANGLES, d.n, gl.UNSIGNED_INT, 0);
      }
    }
  }
  gl.disable(gl.BLEND); gl.depthMask(true); gl.bindVertexArray(null);
}
let last = 0;
function frame(now) {
  need = false; const dt = Math.min(.1, (now - last) / 1000 || 0); last = now;
  if (!route) return;
  if (st.play) { const f = st.track === "上り" ? -1 : 1; st.s += f * st.speed / 3.6 * dt; if (st.s < 5 || st.s > sMax() - 5) setPlay(false); clampS(); syncUI(); pump(); }
  const dpr = Math.min(devicePixelRatio || 1, PHONE ? 1.6 : 2), W = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  gl.viewport(0, 0, W, H); const only = st.mode === "route" && st.pts && !st.str; gl.clearColor(...(only ? [.05, .09, .17] : SKY), 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.frontFace(gl.CW); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  const asp = W / H, fv = st.fov * Math.PI / 180, fov = asp < 1 ? 2 * Math.atan(Math.tan(fv / 2) / Math.max(asp, .62)) * .86 : fv;
  if (st.mode === "route") {
    const q = pose(st.s, st.track, st.track === "上り"), yaw = q.hd + st.yaw, pitch = st.pitch + q.gr * Math.cos(st.yaw), cam = [q.p[0], q.p[1] + st.h, q.p[2]];
    const up = st.h > 6 || only ? 0 : asp < 1 ? SHIFT / 2 : SHIFT, vp = mul(persp(fov, asp, .25, 2600, up), rot(yaw, pitch));
    if (!only) {
      const c = Math.cos(yaw), s = Math.sin(yaw), a = Math.cos(pitch), b = Math.sin(pitch), y = Math.tan(fov / 2);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.useProgram(PS.p); gl.uniform3f(PS.u.r, c, 0, -s); gl.uniform3f(PS.u.u, -s * b, a, -c * b); gl.uniform3f(PS.u.f, s * a, b, c * a); gl.uniform3f(PS.u.k, y * asp, y, up); gl.uniform3fv(PS.u.sky, SKY); gl.bindVertexArray(null); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);
    }
    if (st.str) drawList([...chunks.values()].filter(k => k.draws), cam, vp, [AHEAD * .72, AHEAD + 60], PHONE ? [12, 55] : [25, 100]);
    if (st.pts) {
      gl.disable(gl.CULL_FACE); gl.useProgram(PP.p); gl.uniformMatrix4fv(PP.u.vp, false, vp);
      for (const c of clouds.values()) { gl.uniform2f(PP.u.sz, H * (only ? .2 : .1) * c.sz, (only ? 1.7 : 1.4) * dpr); gl.uniform3f(PP.u.org, c.lo[0] - cam[0], c.lo[1] - cam[1], c.lo[2] - cam[2]); gl.bindVertexArray(c.a); gl.drawArrays(gl.POINTS, 0, c.n); } gl.bindVertexArray(null);
    }
  } else if (parts && parts.cur) {
    const m = parts.h.parts[st.part], R = m.dist * st.od, yaw = st.oy, pitch = -st.op, c = m.c, f = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    drawList([{ org: [0, 0, 0], draws: parts.cur }], [c[0] - f[0] * R, c[1] - f[1] * R, c[2] - f[2] * R], mul(persp(38 * Math.PI / 180 * (asp < 1 ? 1.5 : 1), asp, R * .02, R * 40), rot(yaw, pitch)), [1e8, 2e8]);
  }
  if (st.play) redraw();
}

// ---------------------------------------------------------------- 操作
function clampS() { st.s = Math.max(5, Math.min(sMax() - 5, st.s)); }
function setPlay(on) { st.play = on; $("v-play").textContent = on ? "止める" : "走る"; $("v-play").setAttribute("aria-pressed", on); if (on) { last = performance.now(); redraw(); } }
function syncUI() { $("v-s").value = st.s; $("v-kilo").textContent = kiloText(st.s); $("v-s").setAttribute("aria-valuetext", kiloText(st.s)); }
function go(s) { st.s = s; clampS(); syncUI(); redraw(); pump(); }
function press(sel, on) { for (const b of document.querySelectorAll(sel)) b.setAttribute("aria-pressed", String(on(b))); }
async function setPart(i) {
  st.part = i; st.oy = .7; st.op = .28; st.od = 1; press("[data-part]", b => +b.dataset.part === i); const m = parts.h.parts[i];
  $("v-part-note").textContent = m.name + "：" + m.note + "。幅 " + m.size[0].toFixed(1) + "m・高さ " + m.size[1].toFixed(1) + "m・奥行き " + m.size[2].toFixed(1) + "m、三角形 " + m.tri.toLocaleString("ja-JP") + " 個";
  const old = parts.cur; parts.cur = null; const d = await build(parts, m.place); if (st.part !== i) { free(d); return; } if (old) free(old); parts.cur = d; redraw();
}
async function setMode(m) {
  st.mode = m; setPlay(false); press("[data-mode]", b => b.dataset.mode === m); $("v-route").hidden = m !== "route"; $("v-parts").hidden = m !== "part";
  if (m === "part") {
    if (!parts) { say("読み込み中…"); try { parts = await unzip(V + "parts.bin"); } catch (e) { say("読み込めませんでした。"); return; } say("");
      parts.h.parts.forEach((p, i) => { const b = document.createElement("button"); b.type = "button"; b.dataset.part = i; b.textContent = p.name; b.addEventListener("click", () => setPart(i)); $("v-part-list").appendChild(b); }); }
    if (!parts.cur) setPart(st.part);
  } else pump();
  redraw();
}
const fingers = new Map(); let pinch = 0;
cv.addEventListener("pointerdown", e => { cv.setPointerCapture(e.pointerId); fingers.set(e.pointerId, [e.clientX, e.clientY]); pinch = 0; });
cv.addEventListener("pointermove", e => {
  const f = fingers.get(e.pointerId); if (!f) return; const dx = e.clientX - f[0], dy = e.clientY - f[1]; f[0] = e.clientX; f[1] = e.clientY;
  if (fingers.size === 2) { const [a, b] = [...fingers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom(pinch / d); pinch = d; return; }
  const k = .0042; if (st.mode === "route") { st.yaw -= dx * k * st.fov / 58; st.pitch = Math.max(-1.45, Math.min(1.2, st.pitch + dy * k * st.fov / 58)); }
  else { st.oy += dx * .008; st.op = Math.max(-.2, Math.min(1.5, st.op + dy * .008)); } redraw();
});
for (const n of ["pointerup", "pointercancel"]) cv.addEventListener(n, e => { fingers.delete(e.pointerId); pinch = 0; });
function zoom(f) { if (st.mode === "route") st.fov = Math.max(12, Math.min(80, st.fov * f)); else st.od = Math.max(.25, Math.min(4, st.od * f)); redraw(); }
cv.addEventListener("wheel", e => { e.preventDefault(); if (st.mode === "route" && !e.ctrlKey) go(st.s - Math.sign(e.deltaY) * (st.track === "上り" ? -1 : 1) * (e.shiftKey ? 25 : 5)); else zoom(Math.exp(e.deltaY * .001)); }, { passive: false });
cv.addEventListener("keydown", e => {
  const f = st.track === "上り" ? -1 : 1, d = { ArrowUp: 5, w: 5, ArrowDown: -5, s: -5, PageUp: 50, PageDown: -50 }[e.key];
  if (st.mode === "route" && d) go(st.s + d * f); else if (e.key === "ArrowLeft") { st.mode === "route" ? st.yaw -= .06 : st.oy += .1; } else if (e.key === "ArrowRight") { st.mode === "route" ? st.yaw += .06 : st.oy -= .1; }
  else if (e.key === "+") zoom(.9); else if (e.key === "-") zoom(1.1); else if (e.key === " " && st.mode === "route") setPlay(!st.play); else return; e.preventDefault(); redraw();
});
$("v-s").addEventListener("input", e => { setPlay(false); go(+e.target.value); });
$("v-play").addEventListener("click", () => setPlay(!st.play));
$("v-speed").addEventListener("change", e => { st.speed = +e.target.value; });
$("v-front").addEventListener("click", () => { st.yaw = 0; st.pitch = st.h > 6 ? -.45 : 0; st.fov = fov0(); redraw(); });
for (const b of document.querySelectorAll("[data-mode]")) b.addEventListener("click", () => setMode(b.dataset.mode));
for (const b of document.querySelectorAll("[data-track]")) b.addEventListener("click", () => { st.track = b.dataset.track; st.yaw = 0; press("[data-track]", x => x === b); redraw(); pump(); });
for (const b of document.querySelectorAll("[data-h]")) b.addEventListener("click", () => { st.h = +b.dataset.h; st.pitch = st.h > 6 ? -.45 : 0; st.fov = fov0(); press("[data-h]", x => x === b); redraw(); });
$("v-str").addEventListener("change", e => { st.str = e.target.checked; redraw(); pump(); });
$("v-pts").addEventListener("change", e => { st.pts = e.target.checked; redraw(); pump(); });
for (const b of document.querySelectorAll("[data-jump]")) b.addEventListener("click", () => {
  setPlay(false); if (b.dataset.yaw && st.track === "上り") { st.track = "下り"; press("[data-track]", x => x.dataset.track === "下り"); } // 向きの付いた場所は下り線から見る
  st.yaw = +(b.dataset.yaw || 0); st.pitch = +(b.dataset.pitch || (st.h > 6 ? -.45 : 0)); st.fov = fov0();
  if (b.dataset.pts) { st.pts = $("v-pts").checked = true; st.str = $("v-str").checked = false; st.h = +(b.dataset.eye || 9); st.pitch = +(b.dataset.pitch || -.3); st.fov = 58; press("[data-h]", x => +x.dataset.h === st.h); }
  else if (!st.str) { st.str = $("v-str").checked = true; st.pts = $("v-pts").checked = false; st.h = 2.6; st.pitch = 0; st.fov = CAB; press("[data-h]", x => +x.dataset.h === 2.6); }
  go(+b.dataset.jump + route.ys);
});
new ResizeObserver(redraw).observe(cv);
cv.addEventListener("webglcontextlost", e => { e.preventDefault(); say("表示が止まりました。ページを開き直してください。"); });

(async () => {
  try {
    const get = f => fetch(V + f, { cache: "no-cache" }).then(x => x.json());
    const r = await get("route.json"); ver = r.v || ""; const [p, c] = await Promise.all([get("points.json"), unzip(V + "common.bin")]);
    common = c; route = r; points = p; $("v-s").max = Math.floor(sMax()); $("v-s").min = 5;
    const h = new URLSearchParams(location.hash.slice(1)), k = parseFloat(h.get("k")); go(isFinite(k) ? k + r.ys : 60 + r.ys);
    if (h.get("mode") === "part") setMode("part");
  } catch (e) { say("データを読み込めませんでした。"); console.error(e); }
})();
window.bveView = { st, redraw, pump, chunks, tex, go, draw: () => frame(performance.now()), get busy() { return busy; } }; // 確認用
})();
