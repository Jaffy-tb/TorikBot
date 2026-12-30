"use strict";
// Lava and fire on the way (rc.135), for every bot's walks. Two faults of mineflayer-pathfinder:
//  - it cuts corners. A diagonal step only needs one of the two corner cells free; with lava, fire or
//    a cactus in the other one the bot, 0.6 blocks wide, brushes it. And right along lava costs no more
//    than any other way.
//  - it stands still in lava. Before each step it plays through whether its keys would get the bot
//    there, and that play stops at once in lava, also when only an arm is in it. So it lets go of all keys and
//    the bot burns where it stands.
// spare() takes those corners out of the steps the pathfinder may take and makes places beside
// something hot cost a detour. create() walks a bot that is in lava to the nearest place outside, and
// only then lets the pathfinder go on; routes from inside lava are planned from that place.
// Only for a bot that is on a walk: nothing here starts one. Setting core_walking_lava = "off" turns it off.
const { Vec3 } = require("vec3");
const HOT = /^(lava|flowing_lava|fire|soul_fire|cactus|sweet_berry_bush|wither_rose)$/, LAVA = /^(flowing_)?lava$/, BAD_FLOOR = /^(magma_block|campfire|soul_campfire|cactus)$/;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]], CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]], AROUND = [...SIDES, ...CORNERS];
const BESIDE = 6, REACH = 10, CELLS = 600, PLAN_TICKS = 4;
const stats = { corners: 0, beside: 0, gotOut: 0, noWayOut: 0 };

const ids = new WeakMap();   // registry -> the types that burn or prick
function hotIds(reg) {
  let s = ids.get(reg);
  if (!s) ids.set(reg, s = new Set(reg.blocksArray.filter(b => HOT.test(b.name)).map(b => b.id)));
  return s;
}
// The steps from a place, without the corners past something hot. Changes `out`.
function spare(moves, node, out) {
  const hot = hotIds(moves.bot.registry), at = (x, y, z) => hot.has(moves.getBlock(node, x, y, z).type);
  // Where a step leads on the same height without digging, there is nothing hot: open country costs nothing here.
  let free = 0;
  for (const n of out) if (n.y === node.y && !n.toBreak.length) { const a = n.x - node.x, c = n.z - node.z; if (a >= -1 && a <= 1 && c >= -1 && c <= 1) free |= 1 << ((a + 1) * 3 + c + 1); }
  const body = (a, c) => !(free & 1 << ((a + 1) * 3 + c + 1)) && (at(a, 0, c) || at(a, 1, c));
  let beside = false; const sides = {};
  for (const [a, c] of SIDES) if (sides[`${a},${c}`] = body(a, c)) beside = true;
  for (let i = out.length - 1; i >= 0; i--) {
    const n = out[i], a = n.x - node.x, c = n.z - node.z; if (Math.abs(a) !== 1 || Math.abs(c) !== 1) continue;
    const dy = n.y - node.y;
    if (sides[`${a},0`] || sides[`0,${c}`] || dy && (at(a, dy > 0 ? 2 : -1, 0) || at(0, dy > 0 ? 2 : -1, c))) { out.splice(i, 1); stats.corners++; }
  }
  if (beside || CORNERS.some(([a, c]) => body(a, c))) { stats.beside++; for (const n of out) n.cost += BESIDE; }
  return out;
}

function create(bot) {
  const block = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
  const lava = b => !!b && LAVA.test(b.name);
  const goes = b => !!b && b.boundingBox === "empty" && !(HOT.test(b.name) && !lava(b)) && b.name !== "powder_snow";   // lava is what it wades through
  const dry = b => goes(b) && !lava(b);
  const stands = (x, y, z) => { const f = block(x, y - 1, z); return !!f && (f.boundingBox === "block" && !BAD_FLOOR.test(f.name) || f.name === "water") && dry(block(x, y, z)) && dry(block(x, y + 1, z)); };
  // The way out: the cells from here to the nearest place to stand, through lava and air.
  function wayOut() {
    const p = bot.entity.position, s = [Math.floor(p.x), Math.floor(p.y + 0.01), Math.floor(p.z)], key = c => c.join(), from = new Map([[key(s), null]]), queue = [s]; let second = null;
    const way = c => { const w = []; for (let k = c; k; k = from.get(key(k))) w.unshift(k); return w; };
    while (queue.length && from.size < CELLS) {
      const c = queue.shift(), [x, y, z] = c;
      if (stands(x, y, z)) {
        // Better one with nothing hot beside it, if that is no more than a step further.
        if (!AROUND.some(([a, d]) => lava(block(x + a, y, z + d)))) return way(second && way(c).length > way(second).length + 1 ? second : c);
        second ||= c;
      }
      if (second && way(c).length > way(second).length + 1) break;
      const next = (a, b, d) => { const n = [x + a, y + b, z + d], k = key(n); if (!from.has(k) && Math.abs(n[0] - s[0]) <= REACH && Math.abs(n[2] - s[2]) <= REACH && Math.abs(n[1] - s[1]) <= REACH) { from.set(k, c); queue.push(n); } };
      const wades = lava(block(x, y, z)), open = (a, b, d) => goes(block(x + a, y + b, z + d)) && goes(block(x + a, y + b + 1, z + d));
      for (const [a, d] of AROUND) {
        const flat = !a || !d || open(a, 0, 0) && open(0, 0, d); if (!flat) continue;
        if (open(a, 0, d)) next(a, 0, d);
        else if ((!a || !d) && goes(block(x, y + 2, z)) && open(a, 1, d)) next(a, 1, d);   // up onto the bank
      }
      if (wades && open(0, 1, 0)) next(0, 1, 0);
      if (open(0, -1, 0)) next(0, -1, 0);
    }
    return second ? way(second) : null;
  }
  let way = null, age = 0, dryTicks = 0;
  const press = on => { for (const k of ["forward", "back", "left", "right", "jump", "sprint", "sneak"]) bot.setControlState(k, !!on[k]); };
  // Each tick of a walk, before the pathfinder. "in": walked here; "out": it has just got out.
  function step() {
    const e = bot.entity, p = e.position;
    if (e.isInLava) {
      dryTicks = 0;
      if (!way || --age <= 0) { const had = way; way = wayOut(); age = PLAN_TICKS; if (!way) { if (had) return "out"; stats.noWayOut++; return null; } if (way.length > 1) way.shift(); }   // on from where it is, not back to the middle first
    } else {
      if (!way) return null;
      // Out of it: on to the middle of that place, clear of the lava, then the walk goes on.
      const [x, , z] = way[way.length - 1];
      if (e.onGround && Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) < 0.2 || ++dryTicks > 20) { way = null; stats.gotOut++; return "out"; }
    }
    while (way.length > 1 && Math.hypot(way[0][0] + 0.5 - p.x, way[0][2] + 0.5 - p.z) < 0.35 && p.y > way[1][1] - 0.6) way.shift();
    const [x, y, z] = way[0], dx = x + 0.5 - p.x, dz = z + 0.5 - p.z, far = Math.hypot(dx, dz) > 0.08;
    if (far) bot.look(Math.atan2(-dx, -dz), 0, true);
    press({ forward: far, jump: p.y < y - 0.05 || e.isInLava && !stands(x, y, z) });
    return "in";
  }
  // Where a route from inside lava starts.
  function start() { if (!bot.entity.isInLava) return null; const w = wayOut(), c = w && w[w.length - 1]; return c ? new Vec3(c[0] + 0.5, c[1], c[2] + 0.5) : null; }
  return { step, start, wayOut };
}
module.exports = { spare, create, stats };
