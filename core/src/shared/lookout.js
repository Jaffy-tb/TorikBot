"use strict";
// Looks ahead before a long walk. The pathfinder plans every step exactly, which is too slow for more than
// some 50 blocks, so hike() walks in legs. Without a view of the land those legs went straight at the goal, into
// every bay, and along a gorge the wrong way. This makes a rough plan first, over everything the server
// shows: only where the ground is, one step up, three down, water slower. Where the shown land ends, the rest
// counts as straight. The pathfinder then walks from one point of the rough way to the next.
//
// lookout(bot).plan(to, { within, from }) -> { way: [{ x, y, z }], whole } or null (no way on this ground, or no time)
// lookout(bot).avoid(p) : the exact walk didn't get past here; the next plan goes round it
//
// Ideas from others, none of their code: a simple picture of the land that is kept when the chunks are gone, and
// a dearer way back to where it didn't go on (Baritone, github.com/cabaletta/baritone); rough points first and
// exact steps between them (hierarchical search, as in mineflayer-baritone, github.com/miner-org/mineflayer-baritone).
const { Vec3 } = require("vec3");
const NEXT = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
const FREE = 0, FLOOR = 1, WATER = 2, BAD = 3, SHUT = 4, LOW = 5;   // LOW: under half a block, walked over without a step
const HARMFUL = /^(lava|fire|soul_fire|magma_block|campfire|soul_campfire|cactus|sweet_berry_bush|wither_rose|powder_snow|cobweb|end_portal|nether_portal|end_gateway)$/;
const WET = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/;
const SLICE_MS = 4, MAX_CELLS = 120000, WEIGHT = 1.15, UNSEEN = 1.25, UP = 0.6, DOWN = 0.3, SWIM = 2.2, STEEP = 3, AVOID = 40, KEEP = 400000, SHUT_AT = 10000;   // SHUT_AT + y: nothing to stand on for a bot that comes at height y

const kinds = new WeakMap();   // registry -> kind of each block state
function kindsOf(bot) {
  const reg = bot.registry; let t = kinds.get(reg); if (t) return t;
  const Block = require("prismarine-block")(reg), all = reg.blocksArray || Object.values(reg.blocksByName);
  t = new Uint8Array(1 + Math.max(...all.map(b => b.maxStateId ?? b.defaultState ?? 0)));
  for (const b of all) for (let s = b.minStateId; s <= b.maxStateId; s++) t[s] = kindOf(Block.fromStateId(s, 0));
  kinds.set(reg, t); return t;
}
function kindOf(b) {
  if (HARMFUL.test(b.name)) return BAD;
  if (WET.test(b.name)) return WATER;
  if (/_door$|_trapdoor$|_fence_gate$/.test(b.name)) return SHUT;
  const shapes = b.shapes || []; if (b.boundingBox === "empty" || !shapes.length) return FREE;
  const top = Math.max(...shapes.map(s => s[4]));
  if (top > 1) return SHUT;
  if (top <= 0.5) return LOW;
  return shapes.some(s => s[0] <= 0.01 && s[2] <= 0.01 && s[3] >= 0.99 && s[5] >= 0.99) ? FLOOR : SHUT;
}

// One slice at a time in the whole program, however many bots are planning.
let line = Promise.resolve();
const turn = run => { const mine = line.then(() => new Promise((ok, no) => setImmediate(() => { try { ok(run()); } catch (e) { no(e); } }))); line = mine.catch(() => {}).then(() => new Promise(r => setTimeout(r, SLICE_MS * 2))); return mine; };

function lookout(bot, { now = () => performance.now() } = {}) {
  const kind = kindsOf(bot), minY = bot.game?.minY ?? -64, topY = minY + (bot.game?.height ?? 384), avoided = [];
  const seen = new Map();   // column -> floors found there, for when its chunk is gone
  const stats = { plans: 0, cells: 0, ms: 0, longest: 0 };
  const P = { x: 0, y: 0, z: 0 };
  let cx = NaN, cz = NaN, col = null;
  const column = (x, z) => { const a = x >> 4, b = z >> 4; if (a !== cx || b !== cz) { cx = a; cz = b; col = bot.world.getColumn(a, b) || null; } return col; };
  const at = (c, x, y, z) => { if (y < minY || y >= topY) return BAD; P.x = x & 15; P.y = y; P.z = z & 15; return kind[c.getBlockStateId(P)] ?? SHUT; };
  // One number for a place: 25 bits x, 25 bits z would not fit with y, so they count from the start of the plan.
  let ox = 0, oz = 0; const SPAN = 4096;
  const key = (x, y, z) => ((x - ox + SPAN) * 8192 + (z - oz + SPAN)) * 4096 + (y - minY);

  // Where a bot with its feet at y stands after a step into this column: y, with 0.5 added when it swims. null: it can't.
  function floorAt(c, x, z, y) {
    const body = k => k === FREE || k === LOW || k === WATER;
    for (let f = y + 1; f >= y - STEEP; f--) {
      const feet = at(c, x, f, z);
      if (feet === BAD) return null;
      if (feet === WATER) { if (body(at(c, x, f + 1, z))) return at(c, x, f + 1, z) === WATER && f < y + 1 ? null : f + 0.5; if (f <= y) return null; continue; }
      const under = at(c, x, f - 1, z);
      if ((feet === LOW || feet === FREE && under === FLOOR) && body(at(c, x, f + 1, z))) return f;
      if (f <= y && !body(feet)) return null;   // something in the way of going lower
    }
    return null;
  }
  const headroom = (c, x, y, z) => { const k = at(c, x, y + 2, z); return k === FREE || k === LOW || k === WATER; };

  async function plan(to, { within = 4, stop = () => false, rules = [], from = null } = {}) {
    const p = from || bot.entity.position, sx = Math.floor(p.x), sz = Math.floor(p.z), gx = Math.floor(to.x), gz = Math.floor(to.z);
    ox = sx; oz = sz; cx = NaN; stats.plans++;
    if (seen.size > KEEP) seen.clear();
    const away = (x, z) => { const a = Math.abs(x - gx), b = Math.abs(z - gz); return a > b ? a + 0.414 * b : b + 0.414 * a; };
    const c0 = column(sx, sz); if (!c0) return null;
    let sy = Math.floor(p.y + 0.51); if (at(c0, sx, sy - 1, sz) !== FLOOR && at(c0, sx, sy, sz) !== WATER) { const f = floorAt(c0, sx, sz, sy); if (f === null) return null; sy = Math.floor(f); }
    const nodes = [{ x: sx, y: sy, z: sz, g: 0, from: -1, end: false, wet: false }], best = new Map([[key(sx, sy, sz), 0]]), heap = heapOf();
    heap.push(away(sx, sz) * WEIGHT, 0);
    let found = -1, count = 0, over = false;
    const near = avoided.filter(a => Math.abs(a.x - sx) < SPAN && Math.abs(a.z - sz) < SPAN);
    const dearer = (x, y, z) => { let n = 0; for (const a of near) if (Math.abs(a.x - x) <= 2 && Math.abs(a.z - z) <= 2 && Math.abs(a.y - y) <= 3) n += AVOID; return n; };
    const spot = { position: null }, asked = p => { let n = 0; for (const r of rules) { try { n += Number(r(p)) || 0; } catch {} } return n; };
    const ruled = (x, y, z) => { if (!rules.length) return 0; spot.position = new Vec3(x, y, z); return asked(spot); };
    function slice() {
      const t = now(); cx = NaN;   // the world may have changed since the last one
      while (heap.size) {
        if ((++count & 63) === 0) { if (now() - t > SLICE_MS) break; if (count > MAX_CELLS || stop()) { over = true; break; } }
        const i = heap.pop(), n = nodes[i];
        if (n.end) { found = i; break; }
        const k0 = key(n.x, n.y, n.z); if (n.g > best.get(k0) + 1e-6) continue;
        if (Math.hypot(n.x - gx, n.z - gz) <= within && (to.y == null || Math.abs(n.y - to.y) <= Math.max(2, within))) { found = i; break; }
        const here = column(n.x, n.z), clear = here ? headroom(here, n.x, n.y, n.z) : true;
        for (let d = 0; d < 8; d++) {
          const [dx, dz, len] = NEXT[d], x = n.x + dx, z = n.z + dz;
          if (Math.abs(x - ox) >= SPAN || Math.abs(z - oz) >= SPAN) continue;
          const f = step(n, x, z, dx, dz, clear);
          if (f === undefined) { add({ x, y: n.y, z, g: n.g + len + (UNSEEN - 1) * away(x, z), from: i, end: true, wet: false }); continue; }
          if (f === null) continue;
          const y = Math.floor(f), wet = f !== y, up = y - n.y, extra = ruled(x, y, z); if (extra >= 100) continue;
          add({ x, y, z, g: n.g + len * (wet ? SWIM : 1) + (up > 0 ? UP : up < 0 ? DOWN * -up : 0) + (near.length ? dearer(x, y, z) : 0) + extra, from: i, end: false, wet });
        }
      }
      const took = now() - t; stats.ms += took; stats.longest = Math.max(stats.longest, took);
    }
    function add(m) {
      const k = m.end ? -key(m.x, m.y, m.z) : key(m.x, m.y, m.z), old = best.get(k); if (old !== undefined && old <= m.g + 1e-6) return;
      best.set(k, m.g); nodes.push(m); heap.push(m.g + away(m.x, m.z) * WEIGHT, nodes.length - 1);
    }
    while (found < 0 && !over && heap.size) { await turn(slice); if (!bot.entity || stop()) return null; }
    stats.cells += count;
    if (found < 0) return null;
    const way = [], whole = !nodes[found].end; for (let i = whole ? found : nodes[found].from; i >= 0; i = nodes[i].from) way.push({ x: nodes[i].x, y: nodes[i].y, z: nodes[i].z, wet: nodes[i].wet });
    return { way: way.reverse(), whole };
  }
  // undefined: nobody has shown this place yet. null: no way there.
  function step(n, x, z, dx, dz, clear) {
    const c = column(x, z), id = (x - 0) * 67108864 + z;
    if (!c) {
      const known = seen.get(id); if (!known) return undefined;
      let f = null; for (const y of known) { const up = Math.floor(y) - n.y; if (y < SHUT_AT && up <= 1 && up >= -STEEP && (f === null || y > f)) f = y; }
      return f ?? (known.some(y => Math.abs(y - SHUT_AT - n.y) <= 1) ? null : undefined);
    }
    let f = floorAt(c, x, z, n.y);
    if (f !== null && Math.floor(f) > n.y && !clear) f = null;
    const note = f ?? n.y + SHUT_AT, known = seen.get(id); if (!known) seen.set(id, [note]); else if (!known.includes(note) && known.length < 12) known.push(note);
    // Round a corner only where both sides are open.
    if (f !== null && dx && dz) for (const [a, b] of [[n.x + dx, n.z], [n.x, n.z + dz]]) { const s = column(a, b); if (!s || floorAt(s, a, b, n.y) === null) return null; }
    return f;
  }
  return { plan, avoid(p) { avoided.push({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }); if (avoided.length > 64) avoided.shift(); }, stats };
}
function heapOf() {
  const cost = [], item = [];
  return {
    get size() { return item.length; },
    push(c, v) { let i = item.length; cost.push(c); item.push(v); while (i > 0) { const p = (i - 1) >> 1; if (cost[p] <= c) break; cost[i] = cost[p]; item[i] = item[p]; i = p; } cost[i] = c; item[i] = v; },
    pop() {
      const top = item[0], c = cost.pop(), v = item.pop(), n = item.length; if (!n) return top;
      let i = 0; for (;;) { let k = 2 * i + 1; if (k >= n) break; if (k + 1 < n && cost[k + 1] < cost[k]) k++; if (cost[k] >= c) break; cost[i] = cost[k]; item[i] = item[k]; i = k; }
      cost[i] = c; item[i] = v; return top;
    }
  };
}
module.exports = { lookout, kindOf };
