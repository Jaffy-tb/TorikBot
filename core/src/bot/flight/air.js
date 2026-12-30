"use strict";
// What the air around a bot is like, for flying: which places a body fits, what is under it.
// Blocks are read as state numbers and sorted once per game version, so a look is cheap.
// Above and below the world is open air. A chunk that isn't loaded counts as in the way.
const CLEAR = 0, FLOOR = 1, BLOCKED = 2, WATER = 3, LAVA = 4, HARM = 5, UNLOADED = 6;
const HARMFUL = /^(fire|soul_fire|cobweb|powder_snow|sweet_berry_bush|wither_rose|nether_portal|end_portal|end_gateway|bubble_column|tripwire|.*_pressure_plate)$/;
const NO_FLOOR = /^(magma_block|cactus|campfire|soul_campfire|slime_block|farmland|dirt_path|.*_bed|.*shulker_box|honey_block|pointed_dripstone|scaffolding)$/;
const HALF = 0.3, TALL = 1.8, EPS = 1e-6;
const REACH = [16, 48], HIGH = 40;   // how far spots() looks: close by first, and only if there is nothing further out
const tables = new Map();

function sort(b) {
  if (!b) return BLOCKED;
  if (b.name === "lava") return LAVA;
  if (b.name === "water" || b.isWaterlogged || /^(kelp|kelp_plant|seagrass|tall_seagrass)$/.test(b.name)) return WATER;
  if (HARMFUL.test(b.name)) return HARM;
  if (!b.shapes || !b.shapes.length || b.boundingBox === "empty") return CLEAR;
  const full = b.shapes.some(s => s[0] <= 0 && s[2] <= 0 && s[3] >= 1 && s[5] >= 1 && s[4] === 1) && b.shapes.every(s => s[4] <= 1);
  return full && !NO_FLOOR.test(b.name) ? FLOOR : BLOCKED;
}
function tableFor(registry) {
  const v = registry?.version || {}, key = `${v.type}:${v.minecraftVersion}:${v.dataVersion}`;
  let t = tables.get(key);
  if (!t) { t = { Block: require("prismarine-block")(registry), kinds: [] }; tables.set(key, t); }
  return t;
}

function createAir(bot) {
  let last = { cx: NaN, cz: NaN, col: null, at: 0 };
  const at = { x: 0, y: 0, z: 0 };
  const bottom = () => bot.game?.minY ?? 0, top = () => bottom() + (bot.game?.height ?? 256);
  // A planner reads thousands of blocks in one go: the column is kept until fresh() is called.
  const fresh = () => { last = { cx: NaN, cz: NaN, col: null }; };
  function kind(x, y, z) {
    const cx = x >> 4, cz = z >> 4;
    if (last.cx !== cx || last.cz !== cz) last = { cx, cz, col: bot.world?.getColumn?.(cx, cz) || null };
    if (!last.col) return UNLOADED;
    if (y < bottom() || y >= top()) return CLEAR;
    if (typeof last.col.getBlockStateId !== "function") return sort(bot.blockAt({ x, y, z, floored() { return this; } }));
    at.x = x & 15; at.y = y; at.z = z & 15;
    const sid = last.col.getBlockStateId(at), t = tableFor(bot.registry);
    let k = t.kinds[sid];
    if (k === undefined) { try { k = sort(t.Block.fromStateId(sid, 0)); } catch { k = BLOCKED; } t.kinds[sid] = k; }
    return k;
  }
  // Does the body fit with its feet at p? wet: water and lava don't count as in the way (getting out of them).
  function fits(p, { wet = false } = {}) {
    const x1 = Math.floor(p.x - HALF + EPS), x2 = Math.floor(p.x + HALF - EPS), z1 = Math.floor(p.z - HALF + EPS), z2 = Math.floor(p.z + HALF - EPS);
    const y1 = Math.floor(p.y + EPS), y2 = Math.floor(p.y + TALL - EPS);
    for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) for (let z = z1; z <= z2; z++) {
      const k = kind(x, y, z);
      if (k !== CLEAR && !(wet && (k === WATER || k === LAVA))) return false;
    }
    return true;
  }
  // The straight way from a to b, looked at every quarter block.
  function open(a, b, o) {
    const d = b.minus(a), n = Math.max(1, Math.ceil(d.norm() / 0.25));
    for (let i = 1; i <= n; i++) if (!fits(a.plus(d.scaled(i / n)), o)) return false;
    return true;
  }
  // The first thing under a point: { kind: "ground" | "water" | "lava" | "void" | "unloaded", y: the height of its top }.
  // A body stands on whatever is under any of its corners.
  function under(p) {
    const x1 = Math.floor(p.x - HALF + EPS), x2 = Math.floor(p.x + HALF - EPS), z1 = Math.floor(p.z - HALF + EPS), z2 = Math.floor(p.z + HALF - EPS);
    for (let y = Math.min(Math.floor(p.y + EPS), top()) - 1, low = bottom(); y >= low; y--) {
      let wet = null;
      for (let x = x1; x <= x2; x++) for (let z = z1; z <= z2; z++) {
        const k = kind(x, y, z);
        if (k === UNLOADED) return { kind: "unloaded", y };
        if (k === FLOOR || k === BLOCKED) return { kind: "ground", y: y + 1 };
        if (k === LAVA) wet = "lava"; else if (k === WATER && wet !== "lava") wet = "water";
      }
      if (wet) return { kind: wet, y: y + 1 };
    }
    return { kind: "void", y: -Infinity };
  }
  // Is it in water with its feet? The physics' own word for that is a tick old, a long way in a fast fall.
  function wades(p) {
    const y = Math.floor(p.y + EPS);
    for (const a of [-HALF + EPS, HALF - EPS]) for (const b of [-HALF + EPS, HALF - EPS]) if (kind(Math.floor(p.x + a), y, Math.floor(p.z + b)) === WATER) return true;
    return false;
  }
  // A whole block to stand on, with room for the body above it. x, y, z: the block of the feet.
  const landable = (x, y, z) => kind(x, y - 1, z) === FLOOR && kind(x, y, z) === CLEAR && kind(x, y + 1, z) === CLEAR;
  // Parts of a column with nothing but air in them needn't be looked at.
  const empty = (col, y) => { const s = col.sections?.[(y - bottom()) >> 4]; return s === null || s?.solidBlockCount === 0; };
  // The places to stand nearest to p, nearest first. ok(spot): may it be this one? Goes chunk by chunk
  // and lets the program breathe in between; stop(): no need any more.
  async function spots(p, max = 60, ok = null, stop = () => false) {
    const cx = Math.floor(p.x), cy = Math.floor(p.y), cz = Math.floor(p.z), lo = Math.max(bottom() + 1, cy - HIGH), hi = Math.min(top(), cy + HIGH);
    let done = -1, slice = Date.now();
    for (const reach of REACH) {
      const all = [];
      for (let a = (cx - reach) >> 4; a <= (cx + reach) >> 4; a++) for (let b = (cz - reach) >> 4; b <= (cz + reach) >> 4; b++) {
        if (Date.now() - slice > 6) { await new Promise(r => setTimeout(r, 0)); if (stop()) return []; slice = Date.now(); }
        fresh(); const col = bot.world?.getColumn?.(a, b); if (!col) continue;
        const x1 = Math.max(a << 4, cx - reach), x2 = Math.min((a << 4) + 15, cx + reach), z1 = Math.max(b << 4, cz - reach), z2 = Math.min((b << 4) + 15, cz + reach);
        // f: the floor.
        for (let f = hi - 1; f >= lo - 1; f--) {
          if (empty(col, f)) { f -= (f - bottom()) & 15; continue; }
          for (let x = x1; x <= x2; x++) for (let z = z1; z <= z2; z++) if (!(Math.abs(x - cx) <= done && Math.abs(z - cz) <= done) && landable(x, f + 1, z)) all.push({ x, y: f + 1, z, d: Math.hypot(x - cx, f + 1 - cy, z - cz) });
        }
      }
      done = reach; all.sort((m, n) => m.d - n.d);
      const out = []; for (const s of all) { if (!ok || ok(s)) out.push(s); if (out.length >= max) break; }
      if (out.length) return out;
    }
    return [];
  }
  return { kind, fits, open, under, wades, landable, spots, fresh, bottom, top };
}
module.exports = { createAir, sort, CLEAR, FLOOR, BLOCKED, WATER, LAVA, HARM, UNLOADED };
