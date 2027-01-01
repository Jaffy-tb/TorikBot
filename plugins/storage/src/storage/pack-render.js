// Draws a resource pack's item the way the game shows it in a slot. Many custom items are 3D models
// or animated pictures: their picture file is an unfolded sheet or a strip of frames, which means
// nothing on its own. No dependencies: PNGs are read and written here.
const zlib = require('node:zlib');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PIXELS = 4096 * 2048, SIZE = 64, OVER = 2, MAX_ELEMENTS = 1500;

const CRC = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

// PNG -> { w, h, px: RGBA bytes }, or null for one it can't read (interlaced, broken).
function decode(buf) {
  try {
    if (!buf || !buf.subarray(0, 8).equals(SIG)) return null;
    let w = 0, h = 0, depth = 0, type = 0, plte = null, trns = null; const data = [];
    for (let p = 8; p + 12 <= buf.length;) {
      const len = buf.readUInt32BE(p), name = buf.toString('latin1', p + 4, p + 8), body = buf.subarray(p + 8, p + 8 + len);
      if (name === 'IHDR') {
        w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; type = body[9];
        if (body[12] || !w || !h || w * h > MAX_PIXELS) return null;
      } else if (name === 'PLTE') plte = body;
      else if (name === 'tRNS') trns = body;
      else if (name === 'IDAT') data.push(body);
      else if (name === 'IEND') break;
      p += 12 + len;
    }
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
    if (!channels || (type === 3 && !plte)) return null;
    const line = Math.ceil(w * channels * depth / 8), bpp = Math.max(1, channels * depth >> 3);
    const raw = zlib.inflateSync(Buffer.concat(data), { maxOutputLength: (line + 1) * h + 1024 });
    if (raw.length < (line + 1) * h) return null;
    const px = new Uint8Array(w * h * 4), max = (1 << Math.min(depth, 8)) - 1;
    let prev = new Uint8Array(line);
    for (let y = 0; y < h; y++) {
      const at = y * (line + 1), f = raw[at], cur = Uint8Array.from(raw.subarray(at + 1, at + 1 + line));
      for (let i = 0; i < line; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        if (f === 1) cur[i] += a; else if (f === 2) cur[i] += b; else if (f === 3) cur[i] += (a + b) >> 1;
        else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); cur[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      }
      const sample = i => depth === 8 ? cur[i] : depth === 16 ? cur[i * 2] : (cur[i * depth >> 3] >> (8 - depth - (i * depth & 7))) & max;
      const key = i => depth === 16 ? cur[i * 2] << 8 | cur[i * 2 + 1] : sample(i);
      const grey = v => depth < 8 ? Math.round(v * 255 / max) : v;
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4, i = x * channels;
        let r, g, b, a = 255;
        if (type === 3) { const n = sample(i); r = plte[n * 3]; g = plte[n * 3 + 1]; b = plte[n * 3 + 2]; if (trns && n < trns.length) a = trns[n]; }
        else if (channels < 3) { r = g = b = grey(sample(i)); if (channels === 2) a = sample(i + 1); else if (trns && key(i) === trns.readUInt16BE(0)) a = 0; }
        else { r = sample(i); g = sample(i + 1); b = sample(i + 2); if (channels === 4) a = sample(i + 3); else if (trns && [0, 1, 2].every(k => key(i + k) === trns.readUInt16BE(k * 2))) a = 0; }
        px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = a;
      }
      prev = cur;
    }
    return { w, h, px };
  } catch { return null; }
}
function encode({ w, h, px }) {
  const chunk = (name, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0); out.write(name, 4, 'latin1'); body.copy(out, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) raw.set(px.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  return Buffer.concat([SIG, chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// The first frame of an animated picture (its .png.mcmeta says how the strip is cut).
function firstFrame(img, meta) {
  const a = meta?.animation;
  if (!img || !a) return img;
  const size = v => Number.isInteger(v) && v > 0 ? v : 0, side = Math.min(img.w, img.h);
  const w = Math.min(img.w, size(a.width) || (size(a.height) ? img.w : side)), h = Math.min(img.h, size(a.height) || (size(a.width) ? img.h : side));
  const first = Array.isArray(a.frames) ? a.frames[0]?.index ?? a.frames[0] : 0, n = Number.isInteger(first) && first >= 0 ? first : 0;
  const cols = Math.floor(img.w / w), rows = Math.floor(img.h / h), at = n < cols * rows ? n : 0;
  const x0 = (at % cols) * w, y0 = Math.floor(at / cols) * h, px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) px.set(img.px.subarray(((y0 + y) * img.w + x0) * 4, ((y0 + y) * img.w + x0 + w) * 4), y * w * 4);
  return { w, h, px };
}

// Flat items: the layers on top of each other.
function layers(images) {
  const w = Math.max(...images.map(i => i.w)), h = Math.max(...images.map(i => i.h)), px = new Uint8Array(w * h * 4);
  for (const img of images) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    blend(px, (y * w + x) * 4, img.px, (Math.floor(y * img.h / h) * img.w + Math.floor(x * img.w / w)) * 4, 1);
  return { w, h, px };
}
function blend(to, o, from, i, shade) {
  const a = from[i + 3] / 255, b = to[o + 3] / 255, out = a + b * (1 - a);
  if (!out) return;
  for (let k = 0; k < 3; k++) to[o + k] = Math.round((from[i + k] * shade * a + to[o + k] * b * (1 - a)) / out);
  to[o + 3] = Math.round(out * 255);
}

const vec = (v, d) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v : d;
function turn(p, axis, deg) {
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), [x, y, z] = p;
  return axis === 'x' ? [x, y * c - z * s, y * s + z * c] : axis === 'y' ? [x * c + z * s, y, z * c - x * s] : [x * c - y * s, x * s + y * c, z];
}
// Corners as seen from outside, top left first, then down, right, up; with the default part of the picture.
const FACES = {
  north: { c: (a, b) => [[b[0], b[1], a[2]], [b[0], a[1], a[2]], [a[0], a[1], a[2]], [a[0], b[1], a[2]]], uv: (a, b) => [16 - b[0], 16 - b[1], 16 - a[0], 16 - a[1]] },
  south: { c: (a, b) => [[a[0], b[1], b[2]], [a[0], a[1], b[2]], [b[0], a[1], b[2]], [b[0], b[1], b[2]]], uv: (a, b) => [a[0], 16 - b[1], b[0], 16 - a[1]] },
  west: { c: (a, b) => [[a[0], b[1], a[2]], [a[0], a[1], a[2]], [a[0], a[1], b[2]], [a[0], b[1], b[2]]], uv: (a, b) => [a[2], 16 - b[1], b[2], 16 - a[1]] },
  east: { c: (a, b) => [[b[0], b[1], b[2]], [b[0], a[1], b[2]], [b[0], a[1], a[2]], [b[0], b[1], a[2]]], uv: (a, b) => [16 - b[2], 16 - b[1], 16 - a[2], 16 - a[1]] },
  up: { c: (a, b) => [[a[0], b[1], a[2]], [a[0], b[1], b[2]], [b[0], b[1], b[2]], [b[0], b[1], a[2]]], uv: (a, b) => [a[0], a[2], b[0], b[2]] },
  down: { c: (a, b) => [[a[0], a[1], b[2]], [a[0], a[1], a[2]], [b[0], a[1], a[2]], [b[0], a[1], b[2]]], uv: (a, b) => [a[0], 16 - b[2], b[0], 16 - a[2]] }
};
// How bright a face is: lit from above and in front, a little from the left, like a block in a slot.
function light([o, a, , b]) {
  const u = [a[0] - o[0], o[1] - a[1], a[2] - o[2]], v = [b[0] - o[0], o[1] - b[1], b[2] - o[2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], len = Math.hypot(...n) || 1;
  return Math.max(0.45, Math.min(1, 0.55 + 0.45 * Math.max(0, n[1] / len) + 0.45 * Math.max(0, n[2] / len) - 0.15 * n[0] / len));
}
// { elements, gui (display.gui), front (gui_light front), image(ref) -> picture } -> 64x64 picture, or null.
function model({ elements, gui, front, image }) {
  if (!Array.isArray(elements) || !elements.length || elements.length > MAX_ELEMENTS) return null;
  const N = SIZE * OVER, rot = vec(gui?.rotation, [0, 0, 0]), move = vec(gui?.translation, [0, 0, 0]), scale = vec(gui?.scale, [1, 1, 1]);
  const place = p => {
    let v = p.map((x, i) => (x - 8) * Math.max(-4, Math.min(4, scale[i])));
    v = turn(turn(turn(v, 'z', rot[2]), 'y', rot[1]), 'x', rot[0]);
    return [(v[0] + move[0] + 8) * N / 16, (8 - v[1] - move[1]) * N / 16, (v[2] + move[2]) * N / 16];   // one scale, for light()
  };
  const quads = [];
  for (const el of elements) {
    const from = vec(el?.from, null), to = vec(el?.to, null); if (!from || !to) continue;
    const r = el.rotation, origin = vec(r?.origin, [8, 8, 8]);
    const spin = p => {
      if (!r) return p;
      let v = p.map((x, i) => x - origin[i]);
      if (Number.isFinite(r.angle) && /^[xyz]$/.test(r.axis)) {
        v = turn(v, r.axis, r.angle);
        if (r.rescale) { const f = 1 / Math.cos(r.angle * Math.PI / 180); v = v.map((x, i) => i === 'xyz'.indexOf(r.axis) ? x : x * f); }
      } else for (const ax of ['x', 'y', 'z']) if (Number.isFinite(r[ax])) v = turn(v, ax, r[ax]);
      return v.map((x, i) => x + origin[i]);
    };
    for (const [side, f] of Object.entries(el.faces || {})) {
      const def = FACES[side], img = def && image(f?.texture); if (!img) continue;
      const c = def.c(from, to).map(p => place(spin(p))), uv = Array.isArray(f.uv) && f.uv.length === 4 ? f.uv : def.uv(from, to);
      const q = ((Math.round((Number(f.rotation) || 0) / 90) % 4) + 4) % 4;
      const at = i => { const n = (i + q) % 4; return [n > 1 ? uv[2] : uv[0], n === 1 || n === 2 ? uv[3] : uv[1]]; };
      quads.push({ c, t: [at(0), at(1), at(3)], img, light: front ? 1 : light(c), z: (c[0][2] + c[2][2]) / 2 });
    }
  }
  const px = new Uint8Array(N * N * 4), depth = new Float32Array(N * N).fill(-Infinity);
  let drawn = false;
  // Solid pixels first, then see-through ones from back to front.
  quads.sort((a, b) => a.z - b.z);
  for (const solid of [true, false]) for (const { c, t, img, light } of quads) {
    const o = c[0], e1 = [c[1][0] - o[0], c[1][1] - o[1], c[1][2] - o[2]], e2 = [c[3][0] - o[0], c[3][1] - o[1], c[3][2] - o[2]];
    const det = e1[0] * e2[1] - e1[1] * e2[0];
    if (det > -1e-6) continue;   // seen from behind, or edge on
    const xs = c.map(p => p[0]), ys = c.map(p => p[1]);
    const x1 = Math.min(N - 1, Math.ceil(Math.max(...xs))), y1 = Math.min(N - 1, Math.ceil(Math.max(...ys)));
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= y1; y++) for (let x = Math.max(0, Math.floor(Math.min(...xs))); x <= x1; x++) {
      const dx = x + 0.5 - o[0], dy = y + 0.5 - o[1], a = (dx * e2[1] - dy * e2[0]) / det, b = (e1[0] * dy - e1[1] * dx) / det;
      if (a < 0 || a > 1 || b < 0 || b > 1) continue;
      const z = o[2] + a * e1[2] + b * e2[2], i = y * N + x;
      if (z < depth[i]) continue;
      const u = (t[0][0] + a * (t[1][0] - t[0][0]) + b * (t[2][0] - t[0][0])) / 16, v = (t[0][1] + a * (t[1][1] - t[0][1]) + b * (t[2][1] - t[0][1])) / 16;
      const tx = Math.max(0, Math.min(img.w - 1, Math.floor(u * img.w))), ty = Math.max(0, Math.min(img.h - 1, Math.floor(v * img.h))), s = (ty * img.w + tx) * 4, alpha = img.px[s + 3];
      if (alpha < 26 || (alpha >= 250) !== solid) continue;
      if (solid) { depth[i] = z; px[i * 4 + 3] = 0; }
      blend(px, i * 4, img.px, s, light);
      drawn = true;
    }
  }
  if (!drawn) return null;
  // Down to the final size, colours weighted by how solid each pixel is.
  const out = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < OVER; j++) for (let k = 0; k < OVER; k++) { const i = ((y * OVER + j) * N + x * OVER + k) * 4, w = px[i + 3]; r += px[i] * w; g += px[i + 1] * w; b += px[i + 2] * w; a += w; }
    if (a) out.set([r / a, g / a, b / a, a / (OVER * OVER)].map(Math.round), (y * SIZE + x) * 4);
  }
  return { w: SIZE, h: SIZE, px: out };
}

module.exports = { decode, encode, firstFrame, layers, model };
