"use strict";
// The land from above: how high it reaches, and where a bot can come down and walk on.
const { CLEAR, FLOOR, LAVA, UNLOADED } = require("../flight/air");
const { Vec3 } = require("vec3");
const FOR_MS = 60000, MANY = 60000, SLICE_MS = 4;
// Nothing anybody built: no roofs, no fields, no paths. Trees count as in the way.
const GROUND = /^(stone|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|grass_block|sand|red_sand|gravel|clay|mud|snow_block|andesite|diorite|granite|tuff|calcite|deepslate|sandstone|red_sandstone|.*terracotta|moss_block|pale_moss_block|end_stone|packed_ice|ice)$/;
const DISC = []; for (let x = -5; x <= 5; x++) for (let z = -5; z <= 5; z++) { const r = Math.hypot(x, z); if (r <= 5) DISC.push([x, z, r]); } DISC.sort((a, b) => a[2] - b[2]);

function createLand(bot, air, { kept = () => 0, now = Date.now } = {}) {
  let tops = new Map(), since = now();
  const bottom = () => air.bottom();
  // { y: the height of the top of whatever is highest there, kind } · null: not shown · y -Infinity: the void
  function top(x, z) {
    x = Math.floor(x); z = Math.floor(z);
    const k = (x + 33554432) * 67108864 + z, t = now(); if (t - since > FOR_MS || tops.size > MANY) { tops = new Map(); since = t; }
    const had = tops.get(k); if (had) return had;
    const col = bot.world?.getColumn?.(x >> 4, z >> 4); if (!col) return null;
    for (let y = air.top() - 1; y >= bottom(); y--) {
      const s = col.sections?.[(y - bottom()) >> 4]; if (s === null || s?.solidBlockCount === 0) { y -= (y - bottom()) & 15; continue; }
      const kind = air.kind(x, y, z); if (kind === UNLOADED) return null;
      if (kind !== CLEAR) { const r = { y: y + 1, kind }; tops.set(k, r); return r; }
    }
    const r = { y: -Infinity, kind: CLEAR }; tops.set(k, r); return r;
  }
  // A good place to come down at: { x, y, z } or null.
  function spot(x, z) {
    x = Math.floor(x); z = Math.floor(z);
    const t = top(x, z); if (!t || t.kind !== FLOOR) return null;
    for (const [a, b, r] of DISC) {
      const o = top(x + a, z + b); if (!o || o.kind === LAVA || o.y === -Infinity) return null;
      if (r <= 2.3 && (o.kind !== FLOOR || Math.abs(o.y - t.y) > 2) || o.y > t.y + (r <= 3.7 ? 2 : 7)) return null;
      if (r <= 1.5 && !GROUND.test(bot.blockAt(new Vec3(x + a, o.y - 1, z + b), false)?.name || "")) return null;
    }
    return kept(x, t.y, z) < 40 ? { x, y: t.y, z } : null;
  }
  // How high the land reaches ahead, in a strip, as far as it is shown. shown: how far that is.
  function ahead(p, yaw, far) {
    const dx = -Math.sin(yaw), dz = -Math.cos(yaw); let high = -Infinity, shown = far;
    for (let d = 0; d <= far; d += 6) for (const side of [0, -9, 9]) {
      const t = top(p.x + dx * d - dz * side, p.z + dz * d + dx * side);
      if (!t) { if (!side) return { high, shown: d }; continue; }
      if (t.y > high) high = t.y;
    }
    return { high, shown };
  }
  // Places around (x, z), the nearest first, at least `from` and at most `to` blocks away.
  async function near(x, z, { from = 0, to = 64, max = 4, stop = () => false } = {}) {
    const out = []; let slice = performance.now();
    for (let r = from; r <= to && out.length < max; r += 4) {
      const n = Math.max(1, Math.round(r * 2 * Math.PI / 5));
      for (let i = 0; i < n && out.length < max; i++) {
        if (performance.now() - slice > SLICE_MS) { await new Promise(r => setTimeout(r, 5)); if (stop()) return out; air.fresh(); slice = performance.now(); }
        const a = i / n * 2 * Math.PI, s = spot(x + Math.cos(a) * r, z + Math.sin(a) * r);
        if (s && !out.some(o => Math.hypot(o.x - s.x, o.z - s.z) < 8)) out.push(s);
      }
    }
    return out;
  }
  return { top, spot, ahead, near };
}
module.exports = { createLand, GROUND };
