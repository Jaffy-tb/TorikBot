// The shape of a villager spot: which way a villager could walk out, where its lectern goes, and
// where the bot stands to reach both. Only looks at blocks; nothing here talks to a server.
const { Vec3 } = require("vec3");
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const EYE = 1.62, REACH = 4.2, TALK = 2.9;
const BAD_FLOOR = /lava|fire|magma|cactus|powder_snow|campfire|wither_rose|sweet_berry/;
const key = p => `${p.x},${p.y},${p.z}`;

// at(x, y, z) -> { name, boxes, props } or null (not loaded), remembering what it looked up.
function looker(bot) {
  const seen = new Map();
  return (x, y, z) => {
    const k = `${x},${y},${z}`; if (seen.has(k)) return seen.get(k);
    const b = bot.blockAt(new Vec3(x, y, z), false); const v = b ? { name: b.name, boxes: b.shapes || [], get props() { return b.getProperties?.() || {}; } } : null;
    seen.set(k, v); return v;
  };
}
// The same place as plain numbers: (x, y, z) -> block state id, or null (not loaded). Makes no block
// objects, so a whole hall can be compared with how it was in about a millisecond.
function states(bot) {
  const col = bot.world?.getColumnAt ? new Map() : null;
  return (x, y, z) => {
    if (!col) { const b = bot.blockAt(new Vec3(x, y, z), false); return b ? b.stateId : null; }
    const k = (x >> 4) * 4194304 + (z >> 4); let c = col.get(k); if (c === undefined) col.set(k, c = bot.world.getColumnAt(new Vec3(x, y, z)) || null);
    return c ? c.getBlockStateId(new Vec3(x & 15, y, z & 15)) : null;
  };
}
// Everything beside a cell that decides whether it is closed and where its lectern goes. null: not loaded.
function around(state, c) {
  let out = ""; if (state(c.x, c.y, c.z) === null) return null;
  for (const [dx, dz] of [[0, 0], ...SIDES]) for (let dy = -1; dy <= 1; dy++) out += `${state(c.x + dx, c.y + dy, c.z + dz)},`;
  return out;
}
const without = (at, p) => (x, y, z) => x === p.x && y === p.y && z === p.z ? { name: "air", boxes: [], props: {} } : at(x, y, z);

// Could a grown villager (0.6 wide, 1.95 high) stand in the middle of this cell?
function passable(at, x, y, z) {
  for (let dy = -1; dy <= 1; dy++) {
    const b = at(x, y + dy, z); if (!b) return false;
    if (b.boxes.some(k => k[0] < 0.79 && k[3] > 0.21 && k[2] < 0.79 && k[5] > 0.21 && k[4] + dy > 0.6 && k[1] + dy < 1.94)) return false;
  }
  return true;
}
// The straight line between two points, clear of every block shape but those in `skip` (keys).
function clear(at, a, b, skip = []) {
  const d = b.minus(a), n = Math.ceil(d.norm() / 0.04);
  for (let i = 1; i < n; i++) {
    const p = a.plus(d.scaled(i / n)), c = p.floored(); if (skip.includes(key(c))) continue;
    const w = at(c.x, c.y, c.z); if (!w) return false;
    if (w.boxes.some(k => p.x - c.x >= k[0] && p.x - c.x <= k[3] && p.y - c.y >= k[1] && p.y - c.y <= k[4] && p.z - c.z >= k[2] && p.z - c.z <= k[5])) return false;
  }
  return true;
}
// How high the feet are in this cell (0, or up to half a block on a slab or carpet), or null when nothing can stand there.
function standable(at, x, y, z) {
  const f = at(x, y - 1, z), a = at(x, y, z), b = at(x, y + 1, z);
  if (!f || !a || !b || b.boxes.length || BAD_FLOOR.test(f.name + a.name) || /water|lava|fire|powder_snow/.test(a.name + b.name)) return null;
  const h = Math.max(0, ...a.boxes.map(k => k[4])); if (h > 0.51) return null;
  if (h > 0.19 && at(x, y + 2, z)?.boxes.length !== 0) return null;
  return h > 0 || f.boxes.some(k => k[4] > 0.99 && k[4] < 1.01) ? h : null;
}
// Cells to stand in, best first: near the lectern, straight in front of it, seeing the villager over it,
// and the lectern and its floor once it is gone.
function standsFor(at, villager, lectern) {
  const out = [], open = without(at, lectern), v = new Vec3(villager.x, villager.y, villager.z), l = new Vec3(lectern.x, lectern.y, lectern.z), front = l.plus(l.minus(v));
  for (let dy = -1; dy <= 1; dy++) for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
    const c = l.offset(dx, dy, dz); if (c.equals(v) || (c.x === l.x && c.z === l.z) || (c.x === v.x && c.z === v.z)) continue;
    const h = standable(at, c.x, c.y, c.z); if (h === null) continue;
    const eye = c.offset(0.5, h + EYE, 0.5), side = Math.abs(eye.x - l.x - 0.5) > Math.abs(eye.z - l.z - 0.5) ? new Vec3(Math.sign(dx) * 0.45, 0, 0) : new Vec3(0, 0, Math.sign(dz) * 0.45);
    if (eye.distanceTo(l.offset(0.5, 0.5, 0.5)) > REACH || !clear(at, eye, l.offset(0.5, 0.5, 0.5).plus(side), [key(l)])) continue;
    if (![1.8, 1.6, 1.4].some(h => { const p = v.offset(0.5, h, 0.5); return eye.distanceTo(p) <= TALK && clear(at, eye, p); })) continue;
    if (!clear(open, eye, l.offset(0.5, 0.02, 0.5))) continue;
    out.push({ pos: c, score: c.distanceTo(l) + (c.equals(front) ? 0 : 1) });
  }
  return out.sort((a, b) => a.score - b.score).slice(0, 4).map(s => ({ x: s.pos.x, y: s.pos.y, z: s.pos.z }));
}
// The spot of a villager in this cell. { spot: { villager, lectern, stands, open } } or { why }.
// open: with the lectern gone the villager could walk out there.
function spotOf(at, cell) {
  const side = ([dx, dz]) => ({ x: cell.x + dx, y: cell.y, z: cell.z + dz }), all = SIDES.map(side);
  const walkable = all.filter(p => passable(at, p.x, p.y, p.z)), lecterns = all.filter(p => at(p.x, p.y, p.z)?.name === "lectern");
  const build = p => { const stands = standsFor(at, cell, p); return stands.length ? { villager: cell, lectern: p, stands, open: passable(without(at, p), p.x, p.y, p.z) } : null; };
  if (lecterns.length) {
    if (walkable.length) return { why: "not in a closed cell" };
    for (const p of lecterns) { const s = build(p); if (s) return { spot: s }; }
    return { why: "the bot can't stand where it reaches both the villager and its lectern" };
  }
  // No lectern yet: it goes where the cell is open at foot height, if that is the only way out.
  const free = all.filter(p => { const b = at(p.x, p.y, p.z), f = at(p.x, p.y - 1, p.z); return b && !b.boxes.length && !/water|lava/.test(b.name) && f?.boxes.length; });
  if (walkable.length > 1 || walkable.some(w => !free.some(f => key(f) === key(w)))) return { why: "not in a closed cell" };
  for (const p of walkable.length ? walkable : free) { const s = build(p); if (s) return { spot: s }; }
  return { why: free.length ? "the bot can't stand where it reaches both the villager and its lectern" : "no room for a lectern beside it" };
}
module.exports = { looker, states, around, passable, clear, standsFor, spotOf, key, SIDES };
