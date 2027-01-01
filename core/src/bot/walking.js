"use strict";
// Walking that every plugin gets without asking for it (rc.128). mineflayer-pathfinder 2.4.5 plans
// good routes, but some of what it does with them fails again and again on a real server. The fixes
// were in single plugins; here they hold for every walk of every bot:
//  - arrived means arrived. With its route used up, the pathfinder also counts the place one block
//    ABOVE the bot, so it stopped below a high spot it couldn't reach. Only half a block (a slab,
//    snow) is fine.
//  - searches that take several moments. The pathfinder moves the places of a half-found route to
//    the middle of their blocks (7 becomes 7.5) and then goes on searching from those: the same
//    places are looked at twice under two names, and a place out of range counts as arrived.
//  - building straight up. It places the block under the bot as soon as the bot leaves the ground;
//    the server finds the bot in the way and refuses, over and over. Here it waits until the bot is
//    above the new block and the server has heard so.
//  - the same step failing. A step the server keeps taking back, or a block it keeps refusing, was
//    planned again forever. After two failures the way leads around it for a while.
//  - standing still. When a route ends before the goal, the pathfinder never looks for the rest.
//    Here it plans again from where the bot stands, a few times.
//  - long ways. A search that runs out of time, or out of loaded world, is walked as far as it got
//    and then goes on from there, as long as that brings the bot closer.
//  - edges. With a long fall ahead the bot sneaks before the last bit of floor is gone from under
//    it, doesn't jump where it wouldn't land, and isn't moved to the middle of a block that has no
//    floor when a walk stops.
//  - corners. A bot pressed against a block stands a hair inside it once its place is rounded (by a
//    few billionths, more the further out it is), and the physics then let it walk right into the
//    block; the server took it back, every tick, until the bot gave up on the way. Here, as in the
//    game itself, a ten-millionth of a block still counts as outside.
//  - jumps (rc.180). A route that changed or ended while the bot was in the air made it turn round or let go of the
//    keys over the gap. Now it first lands where it jumped to.
//    When that is out of reach it steers to any other floor it can still reach.
//  - the step too many (rc.180). A step that took the bot past the last bit of floor, on the way, at a landing or
//    because the walk ended just then, is taken back before the server hears of it. What counts as a floor is the
//    real shape of the block: beside a lantern or a wall there is none.
//  - sneaking (rc.180). In the game a sneaking player never walks off an edge. The bot's own physics looked for
//    any block in the cells beside it, whether it carried the bot or not: with a chest, a wall, a ladder or a
//    slab next to the edge, a sneaking bot walked right off it. This holds for every step, not only for walks.
// Steps the pathfinder doesn't know at all (down ladders, doors, water, ...) are in ways.js (rc.131).
// Keeping clear of lava and fire, and getting out of lava, is in heat.js (rc.135).
// Nothing here digs or places anything the pathfinder didn't plan, and the walking rules of the
// plugins (zones, farms, no digging at the base) hold as they are. Setting core_walking = "off"
// gives the old walking back without a restart.
const { Vec3 } = require("vec3");
const switches = require("../utils/core-switches"), heat = require("./heat");

const FAILS = 2, FORGET_MS = 120000, STUCK_MS = 45000, PLACE_MS = 60000, LEDGE_MS = 600000, LEDGE_REACH = 24;   // a step that failed this often is left out this long
const STILL_MS = 3000, SAME_STEP_MS = 7000;   // stuck: no 0.7 blocks further in this time, or on the same step this long
const IDLE_TICKS = 8, REPLANS = 3, GO_ON = 24;
const KEYS_UP = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
const LEAP_MS = 1500;   // longer than any jump
const AVOID = 50, LEAVING = 10;   // what a keep-out zone asks for a step, at least (as in shared/open.js), and what it costs a bot that stands in one
const DEEP = 4;   // a fall from here on is one to keep away from
const stats = { installed: 0, notArrived: 0, wholePlaces: 0, waitedToPlace: 0, avoided: 0, leftOut: 0, replans: 0, wentOn: 0, edges: 0, jumpsHeld: 0, landing: 0, held: 0, caught: 0, leaps: 0, lost: 0, notStuck: 0, middled: 0, leaning: 0, looser: 0, waysFailed: 0, ledges: 0 };
try { require("./path-budget").stats.walking = stats; } catch {}
// Once an hour a log line with how often the edge protection stepped in (rc.181), when it did: numbers only, no places.
// One line for all bots of this thread.
const HOUR_MS = 3600000, TOLD = { edges: "sneaked up to an edge", held: "ticks held at an edge while sneaking", caught: "steps over an edge taken back", jumpsHeld: "jumps without a landing not made", leaps: "jumps steered to a landing", landing: "routes planned from the landing" };
let told = {}, hourly = null;
function hourText() {
  const parts = []; for (const [k, text] of Object.entries(TOLD)) { const n = stats[k] - (told[k] || 0); if (n > 0) parts.push(`${n} ${text}`); told[k] = stats[k]; }
  try { const all = require("./leaps").stats; for (const [k, text] of [["landed", "longer jumps landed"], ["missed", "longer jumps missed"], ["stopped", "longer jumps given up in the run-up"]]) { const n = all[k] - (told[`+${k}`] || 0); if (n > 0) parts.push(`${n} ${text}`); told[`+${k}`] = all[k]; } } catch {}
  return parts.length ? `Walking near edges in the last hour: ${parts.join(", ")}` : "";
}
function tellHourly(log = (...a) => require("../utils/logger").log(...a)) {
  if (hourly) return;
  let who = ""; try { const n = require("worker_threads").workerData?.name; if (n) who = `Bots of ${n}: `; } catch {}
  hourly = setInterval(() => { try { const t = hourText(); if (t) log("info", who + t); } catch {} }, HOUR_MS); hourly.unref?.();
}
const isOn = () => switches.on.walking !== false;
const key = (x, y, z) => `${x},${y},${z}`;

// The place a route's step was planned for: its hash keeps the whole numbers.
let Move = null;
function cellOf(n) {
  if (Number.isInteger(n.x) && Number.isInteger(n.y) && Number.isInteger(n.z)) return n;
  if (typeof n.hash !== "string") return n;
  if (n.torikCell) return n.torikCell;
  const [x, y, z] = n.hash.split(",").map(Number); if (![x, y, z].every(Number.isInteger)) return n;
  Move ||= require("mineflayer-pathfinder/lib/move");
  stats.wholePlaces++;
  return n.torikCell = Object.assign(new Move(x, y, z, n.remainingBlocks, n.cost, n.toBreak, n.toPlace, n.parkour), { torikAir: n.torikAir });
}
// Each time a half-found route is handed out, the pathfinder moves its places to where the bot will stand:
// the middle of the block, on a ladder the next rung. The search goes on with those same places. On a busy
// computer, with many halves, a way led higher and higher past its ladder, or missed its goal. So a route
// gets copies, and the search keeps its own. What there is to dig and place stays shared: done is done.
function patchRoutes(AStar) {
  const proto = AStar?.prototype, make = proto?.makeResult;
  if (typeof make !== "function" || make.torikWalking) return false;
  proto.makeResult = function walkingResult(...a) {
    const r = make.apply(this, a);
    if (isOn() && Array.isArray(r.path)) r.path = r.path.map(n => typeof n?.hash === "string" ? Object.assign(Object.create(Object.getPrototypeOf(n)), n) : n);
    if (isOn() && r.path?.some(n => n.torik?.kind === "leap")) r.torikAll = r.path.slice();
    return r;
  };
  proto.makeResult.torikWalking = true;
  return true;
}
// Once per process: every set of walking rules asks here for the steps from a place.
function patchMovements(Movements) {
  const proto = Movements?.prototype, neighbors = proto?.getNeighbors, dear = proto?.exclusionStep;
  if (typeof neighbors !== "function" || neighbors.torikWalking) return false;
  // The pathfinder counts what a keep-out zone asks for a step three times (the feet twice, the head once), and a step over
  // 100 is none. So the 60 of a zone are a wall. From outside that is fine, but a bot inside one, such as on a roof, could not
  // take a single step: its walks ended at once where it stood. While it stands in one, a step there is only dearer.
  if (typeof dear === "function") {
    proto.exclusionStep = function walkingExclusion(block) {
      if (!this.bot?.torikWalking?.soft) return dear.call(this, block);
      let cost = 0; for (const rule of this.exclusionAreasStep) { const c = rule(block); cost += c >= AVOID && c < 100 ? LEAVING : c; } return cost;
    };
    proto.exclusionStep.hard = dear;
  }
  proto.getNeighbors = function walkingNeighbors(node) {
    const w = this.bot?.torikWalking;
    if (!w || !isOn()) return neighbors.call(this, node);
    const cell = cellOf(node); let out; w.soft = w.leaving(this);
    try {
      out = neighbors.call(this, cell);
      if (switches.on.ways !== false && w.ways) { try { out = w.ways.add(this, cell, out); } catch { stats.waysFailed++; } }
    } finally { w.soft = false; }
    if (switches.on.lava !== false) { try { out = heat.spare(this, cell, out); } catch { stats.waysFailed++; } }
    return w.failed.size || w.ledges.length ? w.without(out, cell) : out;
  };
  proto.getNeighbors.torikWalking = true;
  return true;
}

// Once per process: the boxes of the bot's own physics (prismarine-physics lib/aabb.js).
const HAIR = 1e-7;
function patchBoxes(AABB) {
  const proto = AABB?.prototype;
  if (!proto || proto.torikWalking || !["X", "Y", "Z"].every(a => typeof proto[`computeOffset${a}`] === "function")) return false;
  const old = { X: proto.computeOffsetX, Y: proto.computeOffsetY, Z: proto.computeOffsetZ };
  proto.computeOffsetX = function (o, d) {
    if (!isOn()) return old.X.call(this, o, d);
    if (o.maxY > this.minY + HAIR && o.minY < this.maxY - HAIR && o.maxZ > this.minZ + HAIR && o.minZ < this.maxZ - HAIR) {
      if (d > 0 && o.maxX <= this.minX + HAIR) d = Math.min(Math.max(0, this.minX - o.maxX), d);
      else if (d < 0 && o.minX >= this.maxX - HAIR) d = Math.max(Math.min(0, this.maxX - o.minX), d);
    }
    return d;
  };
  proto.computeOffsetY = function (o, d) {
    if (!isOn()) return old.Y.call(this, o, d);
    if (o.maxX > this.minX + HAIR && o.minX < this.maxX - HAIR && o.maxZ > this.minZ + HAIR && o.minZ < this.maxZ - HAIR) {
      if (d > 0 && o.maxY <= this.minY + HAIR) d = Math.min(Math.max(0, this.minY - o.maxY), d);
      else if (d < 0 && o.minY >= this.maxY - HAIR) d = Math.max(Math.min(0, this.maxY - o.minY), d);
    }
    return d;
  };
  proto.computeOffsetZ = function (o, d) {
    if (!isOn()) return old.Z.call(this, o, d);
    if (o.maxX > this.minX + HAIR && o.minX < this.maxX - HAIR && o.maxY > this.minY + HAIR && o.minY < this.maxY - HAIR) {
      if (d > 0 && o.maxZ <= this.minZ + HAIR) d = Math.min(Math.max(0, this.minZ - o.maxZ), d);
      else if (d < 0 && o.minZ >= this.maxZ - HAIR) d = Math.max(Math.min(0, this.maxZ - o.minZ), d);
    }
    return d;
  };
  proto.torikWalking = true;
  return true;
}

let otherWay = Promise.resolve();   // the search for another way that is on, of any bot
// A sneaking bot that would be past the last bit of floor after this tick is taken back to it, as in the game: what
// counts is whether anything at most 0.6 below carries its box. Also on the way down from one floor to a slab beside it.
// In water, in the air and going up it moves as before. The pathfinder tries steps out in the same physics (patchTries),
// and on a try a bot that sneaks because of this very edge has to be let go.
const STEP = 0.6, BACK = 0.05, HALF = 0.3;
let trying = 0;
function patchTries(PathPhysics) {
  const proto = PathPhysics?.prototype, until = proto?.simulateUntil; if (typeof until !== "function" || until.torikWalking) return false;
  proto.simulateUntil = function (...a) { trying++; try { return until.apply(this, a); } finally { trying--; } };
  proto.simulateUntil.torikWalking = true;
  return true;
}
function patchSneaking(physics) {
  const simulate = physics?.simulatePlayer; if (typeof simulate !== "function" || simulate.torikWalking) return false;
  let ground = NaN;   // the height it stood at last while sneaking
  physics.simulatePlayer = function sneakingHolds(state, world, ...rest) {
    if (trying || !state?.control?.sneak || !isOn()) return simulate.call(this, state, world, ...rest);
    if (state.onGround) ground = state.pos.y;
    const { x, y, z } = state.pos, deep = STEP - (ground - y); if (!(deep > 0 && deep <= STEP)) return simulate.call(this, state, world, ...rest);
    const out = simulate.call(this, state, world, ...rest), p = state.pos;
    try {
      if (p.x === x && p.z === z || p.y > y + 1e-6 || state.isInWater || state.isInLava) return out;
      const falls = (a, c) => !carries(world, a, y, c, deep);
      if (!falls(p.x, p.z) || falls(x, z)) return out;   // something is under it, or wasn't before either: pushed off, or on what it can't see
      let dx = p.x - x, dz = p.z - z; const less = d => Math.abs(d) <= BACK ? 0 : d - Math.sign(d) * BACK;
      while (dx && falls(x + dx, z)) dx = less(dx);
      while (dz && falls(x, z + dz)) dz = less(dz);
      while (dx && dz && falls(x + dx, z + dz)) { dx = less(dx); dz = less(dz); }
      p.x = x + dx; p.z = z + dz; stats.held++;
    } catch {}
    return out;
  };
  physics.simulatePlayer.torikWalking = true;
  return true;
}
// Does anything carry a bot at this place, or up to `deep` below it? A block that isn't loaded does: no answer, no edge.
function carries(world, x, y, z, deep = STEP) {
  const low = y - deep - HAIR, r = HALF - HAIR, at = new Vec3(0, 0, 0);
  for (at.y = Math.floor(low) - 1; at.y <= Math.floor(y); at.y++) for (at.x = Math.floor(x - r); at.x <= Math.floor(x + r); at.x++) for (at.z = Math.floor(z - r); at.z <= Math.floor(z + r); at.z++) {
    const b = world.getBlock(at); if (!b) return true;
    for (const [x0, y0, z0, x1, y1, z1] of b.shapes || []) if (at.x + x0 < x + r && at.x + x1 > x - r && at.z + z0 < z + r && at.z + z1 > z - r && at.y + y0 < y && at.y + y1 > low) return true;
  }
  return false;
}

function setup(bot, opts = {}) {
  const pf = bot.pathfinder;
  if (!pf || typeof pf.setGoal !== "function" || typeof pf.goto !== "function" || bot.torikWalking) return null;
  try { patchMovements(require("mineflayer-pathfinder").Movements); } catch {}
  try { patchRoutes(require("mineflayer-pathfinder/lib/astar")); } catch {}
  try { patchBoxes(require("prismarine-physics/lib/aabb")); } catch {}
  try { patchTries(require("mineflayer-pathfinder/lib/physics")); } catch {}
  try { patchSneaking(bot.physics); } catch {}
  const log = opts.log || (() => {}), now = opts.now || Date.now;
  const failed = new Map();   // "x,y,z" or "put x,y,z" -> { n, at, until }
  const ledges = [];          // where flying had to save it again and again: { x, y, z, reach, until }
  // Is this a place the rules keep bots out of: a keep-out zone (zones plugin), a fence, a trap?
  function zoned(p, moves = pf.movements) {
    const b = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y + 0.01), Math.floor(p.z)), false); if (!b?.position) return false;
    let cost = 0; try { for (const f of moves?.exclusionAreasStep || []) cost += Math.max(0, Number(f(b)) || 0); } catch { return false; }
    return cost >= AVOID;
  }
  let stood = { k: "", moves: null, at: 0, zoned: false };   // asked for every step of a search
  function leaving(moves) {
    const p = bot.entity?.position; if (!p || !moves.exclusionAreasStep?.length) return false;
    const k = `${Math.floor(p.x)},${Math.floor(p.y + 0.01)},${Math.floor(p.z)}`;
    if (stood.k !== k || stood.moves !== moves || now() - stood.at > 1000) stood = { k, moves, at: now(), zoned: zoned(p, moves) };
    return stood.zoned;
  }
  const w = bot.torikWalking = { soft: false, leaving, failed, ledges, without, fell, ahead: (n = 4) => route.slice(0, n).map(s => ({ hash: s.hash, x: s.x, y: s.y, z: s.z, kind: s.torik?.kind || "", digs: !!s.toBreak?.length, places: !!s.toPlace?.length })), replan: () => { if (goal && !bot.torikHold) again(); }, loose: false, leaping: false, thinking: false, searching: false };
  stats.installed++; tellHourly();

  // ---- steps that keep failing
  // What kind of step it was, for the log: never where.
  function kindOf(n) {
    try {
      const p = bot.entity.position, x = Math.floor(n.x), y = Math.floor(n.y + 0.01), z = Math.floor(n.z), name = (a, b, c) => bot.blockAt(new Vec3(Math.floor(a), Math.floor(b), Math.floor(c)), false)?.name || "nothing loaded";
      const far = [x - Math.floor(p.x), y - Math.floor(p.y + 0.01), z - Math.floor(p.z)].map(d => Math.abs(d) > 9 ? "far" : d), here = `${name(p.x, p.y + 0.01, p.z)} over ${name(p.x, p.y - 0.5, p.z)}`;
      return ` (${n.torik?.kind || (n.toPlace?.length ? "building" : n.toBreak?.length ? "digging" : "walking")}, ${far.join("/")} from ${here} to ${name(x, y, z)} over ${name(x, y - 1, z)}${bot.entity.isInWater ? ", in water" : bot.entity.onGround ? "" : ", in the air"})`;
    } catch { return ""; }
  }
  function noteFail(k, ms, n = null) {
    const t = now(); let f = failed.get(k);
    if (!f || t - f.at > FORGET_MS && t > f.until) failed.set(k, f = { n: 0, at: t, until: 0 });
    f.n++; f.at = t;
    if (f.n >= FAILS) { f.until = t + ms; stats.avoided++; log("info", k.startsWith("put ") ? "The server keeps refusing a block here; the way goes around it" : `A step keeps failing; the way goes around it${n ? kindOf(n) : ""}`); }
    if (failed.size > 200) failed.delete(failed.keys().next().value);
  }
  // Flying (flight/pilot.js) saved it from a fall off the same ledge again. The step that led over the edge is left out
  // for a moment, and every deep drop from around there for longer: else it takes the one a block further on. On loose
  // walks too. Flying calls replan() once the bot stands, or the route it has would still hold the drop.
  const dimension = () => String(bot.game?.dimension || "");
  function fell({ step = null, from, reach = LEDGE_REACH, ms = LEDGE_MS }) {
    const t = now(), world = dimension();
    for (let i = ledges.length - 1; i >= 0; i--) { const l = ledges[i]; if (t >= l.until || l.world === world && Math.hypot(l.x - from.x, l.y - from.y, l.z - from.z) <= 4) ledges.splice(i, 1); }
    ledges.push({ x: from.x, y: from.y, z: from.z, world, reach: Math.min(reach, LEDGE_REACH), until: t + ms }); if (ledges.length > 20) ledges.shift();
    if (step) failed.set(step.hash || key(Math.floor(step.x), Math.floor(step.y), Math.floor(step.z)), { n: FAILS, at: t, until: t + STUCK_MS });
    stats.ledges++;
  }
  const offLedge = (a, n, t) => a.y - n.y > 3 && ledges.some(l => t < l.until && Math.hypot(l.x - a.x, l.y - a.y, l.z - a.z) <= l.reach && l.world === dimension());
  function without(steps, at = null) {
    const t = now(), shut = k => { const f = failed.get(k); if (!f) return false; if (t < f.until) return true; if (t - f.at > FORGET_MS) failed.delete(k); return false; };
    while (ledges.length && t >= ledges[0].until) ledges.shift();
    const out = steps.filter(n => !shut(n.hash) && !(at && ledges.length && offLedge(at, n, t)) && !n.toPlace?.some(p => !p.useOne && shut(`put ${key(p.x + p.dx, p.y + p.dy, p.z + p.dz)}`)));
    stats.leftOut += steps.length - out.length;
    return out;
  }

  // ---- the route the pathfinder walks (it keeps and works through the array it hands out here)
  let route = [], status = null, idle = 0, replans = 0, goal = null, dynamic = false, seenGoal = 0;
  // It cuts off what lies before the place nearest to the bot. Of a longer jump that is often the far side, or the ladder
  // over it: the jump goes back in front, or the bot would wait below for good.
  function wholeJump(r) {
    const all = r?.torikAll, cut = all && r.path?.length ? all.indexOf(r.path[0]) : 0; if (!(cut > 0)) return;
    const p = bot.entity.position; let i = cut - 1; while (i >= 0 && all[i].torik?.kind !== "leap") i--;
    const t = all[i]?.torik, f = t?.from; if (!t) return;
    const off = q => Math.hypot(q.x + 0.5 - p.x, q.z + 0.5 - p.z); if (Math.abs(f.y - p.y) < 0.6 && off(f) < 1.5 && off(f) < off(t)) r.path.unshift(...all.slice(i, cut));   // still before it
  }
  bot.on("path_update", r => { try { wholeJump(r); } catch {} route = r?.path || []; status = r?.status; idle = 0; });
  // While a long search goes on, the pathfinder hands itself a new route every tick, already cut to where the
  // bot is, and so never sees it arrive at a step: after 3.5 seconds it calls a running bot stuck, throws the
  // search away and starts over. So whether it is stuck is measured here, by how far it gets.
  const NOT_STUCK = { torik: "not stuck" };
  let vetoes = false, spot = null, movedAt = 0, stepHash = null, stepAt = 0, tickAt = 0;
  function progress() {
    const t = now(), p = bot.entity.position, n = route[0], h = n?.hash;
    if (t - tickAt > 500 || !n || !spot || pf.isMining?.() || pf.isBuilding?.() || Math.hypot(p.x - spot.x, p.z - spot.z) > 0.7 || Math.abs(p.y - spot.y) > 1.5) { spot = p.clone(); movedAt = t; }
    if (t - tickAt > 500 || h !== stepHash || pf.isMining?.() || pf.isBuilding?.()) { stepHash = h; stepAt = t; }
    tickAt = t;
  }
  // The pathfinder moves the steps of a route to the middle of their blocks only up to the first one with something
  // to dig or place. The ones after it stayed at the corner of their block, and the bot ran into the wall beside it.
  function middle(n) {
    if (!n || n.torikMid || n.torik || n.toBreak?.length || n.toPlace?.length || !Number.isInteger(n.x) || !Number.isInteger(n.z)) return;
    const top = (y, b = bot.blockAt(new Vec3(n.x, y, n.z), false)) => b?.shapes?.length ? y + Math.max(...b.shapes.map(q => q[4])) : null, y = Math.floor(n.y);
    n.torikMid = true; n.y = top(y) ?? top(y - 1) ?? y; n.x += 0.5; n.z += 0.5; stats.middled++;
  }
  const isStuck = () => { const t = now(); return t - movedAt > STILL_MS || t - stepAt > SAME_STEP_MS; };
  if (typeof bot.prependListener === "function") bot.prependListener("path_reset", why => { if (vetoes && why === "stuck" && !isStuck()) { stats.notStuck++; throw NOT_STUCK; } });
  bot.on("path_reset", why => {
    if (isOn() && why === "stuck" && route.length && !bot.torikHold && !off(route[0])) { const n = route[0]; noteFail(n.hash || key(Math.floor(n.x), Math.floor(n.y), Math.floor(n.z)), STUCK_MS, n); }
    route = []; status = null;
  });
  bot.on("path_stop", () => { route = []; status = null; });

  // ---- steps of its own (ways.js), walked here while the pathfinder waits
  const again = () => { status = null; pf.setMovements(pf.movements); };   // plans again from here
  w.log = log;   // its log lines carry the bot's name; hike.js uses it too
  try { w.ways = require("./ways").create(bot, { loose: () => w.loose && (!w.thinking || w.searching), leaping: () => w.leaping && (!w.thinking || w.searching), dropping: () => w.dropping || 0, planning: () => w.searching, log, again, fail: n => { noteFail(n.hash, STUCK_MS, n); again(); } }); } catch (e) { log("warn", `The bot only walks the plain ways: ${e.message}`); }
  const hot = heat.create(bot);
  // The pathfinder stands still in lava, so it is walked out here first. The route starts anew after that.
  const inLava = () => { if (switches.on.lava === false || bot.torikHold || pf.isMining?.() || pf.isBuilding?.()) return false; const s = hot.step(); if (s === "out") again(); return s === "in"; };
  // Under water it watches its air, comes up while it has no route, and plans anew after somebody else had it.
  let was = false, floats = false;
  const inWater = () => {
    if (!w.ways || switches.on.ways === false || pf.isMining?.() || pf.isBuilding?.()) return false;
    if (bot.torikHold) { was = true; return false; }
    if (!bot.entity.isInWater) { was = false; if (floats) { floats = false; if (!route.length) set.call(bot, "jump", false); } return w.ways.breathe(route); }
    if (was) { was = false; if (route.length) again(); }
    if (w.ways.breathe(route)) return true;
    if (route.length) floats = false; else if (!bot.controlState.jump) { floats = true; set.call(bot, "jump", true); }
    return false;
  };
  if (typeof bot.rawListeners === "function") {
    const all = bot.rawListeners("physicsTick"), monitor = all.find(f => f.name === "monitorMovement");
    if (!monitor) w.ways = null;
    else {
      const mine_ = function monitorMovement() { if (w.ways?.leaps?.busy()) { try { if (w.ways.leaps.finish(pf.goal ? route[0]?.torik : null)) return; } catch {} } if (isOn() && w.ways) { try { if (w.ways.settle(route)) return; } catch {} } if (isOn() && pf.goal) { try { if (inLava()) return; } catch {} try { if (inWater()) return; } catch {} } if (isOn() && w.ways && pf.goal && route.length) { let held = false; try { held = w.ways.step(route); } catch (e) { held = false; } if (held) return; } if (!isOn() || !pf.goal) return monitor.apply(this, arguments); progress(); middle(route[0]); middle(route[1]); vetoes = true; try { return monitor.apply(this, arguments); } catch (e) { if (e !== NOT_STUCK) throw e; } finally { vetoes = false; } };
      bot.removeAllListeners("physicsTick"); for (const f of all) bot.on("physicsTick", f === monitor ? mine_ : f);
    }
  }

  // ---- goals
  const guarded = new WeakSet();
  function guard(g) {
    if (!g || typeof g.isEnd !== "function" || guarded.has(g)) return;
    guarded.add(g);
    const isEnd = g.isEnd;
    g.isEnd = function (n, ...rest) {
      if (!isOn()) return isEnd.call(this, n, ...rest);
      const me = !n.toBreak && bot.entity?.position;
      if (me && n.y > me.y + 0.6 && n.y === Math.floor(me.y) + 1 && n.x === Math.floor(me.x) && n.z === Math.floor(me.z)) { stats.notArrived++; return false; }
      return isEnd.call(this, n.toBreak ? cellOf(n) : n, ...rest);
    };
  }
  let mine = 0, outside = 0;   // setGoal from a goto here, and from anybody else
  const setGoal = pf.setGoal;
  pf.setGoal = function (g, isDynamic = false) {
    if (isOn()) { try { guard(g); } catch {} }
    if (!mine) { outside++; askEnds?.(err("GoalChanged", "The goal was changed before it could be completed!")); }
    if (g || goal && pf.goal) seenGoal = now();   // also at the end of a walk: it may lean over an edge just then
    goal = g || null; dynamic = !!isDynamic; idle = 0; replans = 0;
    return setGoal.apply(this, arguments);
  };

  // ---- goto: as the pathfinder's own, but it doesn't give up on a long way half planned
  const goto = pf.goto;
  const err = (name, text) => Object.assign(new Error(text), { name });
  const NO_PATH = "No path to the goal!", TIMEOUT = "Took to long to decide path to goal!";
  const measure = (g, p) => { try { const h = g.heuristic(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))); return Number.isFinite(h) ? h : null; } catch { return null; } };
  const loaded = (x, z) => { try { return !!bot.world.getColumn(Math.floor(x) >> 4, Math.floor(z) >> 4); } catch { return true; } };
  // Is the end of what was found at the edge of the loaded world? Then "no way" only means "not from here".
  function atRim(p) { for (const [a, b] of [[16, 0], [-16, 0], [0, 16], [0, -16]]) if (!loaded(p.x + a, p.z + b)) return true; return false; }
  const asked = new Map(), ASK_AGAIN_MS = 60000, ASK_MS = 3000, ASKS_A_MINUTE = 6, LEAP_ROUNDS = 12, OPEN_COUNTRY = 500, ROOM = 100;
  // The goal in words, to remember what was asked: a place, or several.
  const named = (g, deep = 0) => { const p = g && (g.x !== undefined ? g : g.pos); return p ? `${g.constructor?.name} ${p.x} ${p.y} ${p.z}` : Array.isArray(g?.goals) && deep < 2 ? g.goals.map(o => named(o, deep + 1)).join("|") : ""; };
  // One search in small slices.
  async function plan(start, g, ms, enough = Infinity) {   // enough: places looked at after which the answer doesn't matter any more
    const t0 = now(), noted = bot.torikRoute, search = noted?.search;
    try {
      const search_ = pf.getPathFromTo(pf.movements, start, g, { timeout: ms, tickTimeout: 8, optimizePath: false });
      for (;;) {
        let s; w.searching = true; try { s = search_.next(); } finally { w.searching = false; }   // meanwhile the bot walks by the everyday rules
        if (s.done) return null;
        const r = s.value.result; if (r.status !== "partial") return r;
        if (!w.loose) return null;   // nobody waits for it any more
        if (r.visitedNodes > enough || now() - t0 > ms * 3) return { status: "timeout", path: r.path, visitedNodes: r.visitedNodes };
        await new Promise(done => setTimeout(done, 5));
      }
    } finally { if (noted) noted.search = search; }
    return null;
  }
  // With longer jumps (leaps.js). Each jump on the way it finds is tried out first; one that doesn't work is left out and
  // it looks again. So is one that brings the bot, standing outside, into a keep-out zone: a jump is no way in there.
  async function byLeaps(start, g, rounds = LEAP_ROUNDS) {
    const t0 = now(), outside = !zoned(start);
    for (let i = 0; i < rounds && w.loose && now() - t0 < ASK_MS; i++) {
      const r = await plan(start, g, ASK_MS); if (r?.status !== "success") return r;
      let last = null; const into = outside && r.path.find(n => { if (n.torik?.kind === "leap") last = n.torik; return last && zoned(n); });
      if (into) { w.ways.leaps.refuse(last.from, last); continue; }
      if (await w.ways.leaps.check(r.path)) return r;
    }
    return null;
  }
  // How far a bot that is stuck up somewhere drops to get down, going by its health: 7 blocks cost 4.
  const dropsFrom = () => { const h = bot.health ?? 20; return h >= 14 ? 7 : h >= 10 ? 5 : 0; };
  // A way that drops the bot somewhere it can't get out of again (home if it has one near, else where
  // it came from, else simply a big enough piece of country) is no way. After a longer jump only a way back that was
  // found and tried out counts: bots jumped onto a roof, and from there none of their walks led anywhere.
  // When there is really no way, it looks once more with longer jumps, and a bot that is up on a roof or a pillar (in a
  // keep-out zone, or few places around it to go to) once more with deeper drops.
  async function anotherWay(g) {
    const from = bot.entity.position.clone(); let r = await plan(from, g, ASK_MS);
    const none = r?.status === "noPath", stranded = none && (zoned(from) || r.visitedNodes <= OPEN_COUNTRY);
    if (none && switches.on.leaps !== false && w.ways?.leaps) { w.leaping = true; r = await byLeaps(from, g); if (r?.status === "success" && await returns(r, from)) return true; w.leaping = false; }
    else if (r?.status === "success") return returns(r, from);
    if (!stranded || !(w.dropping = dropsFrom())) return false;
    r = await plan(from, g, ASK_MS); if (r?.status !== "success" || !await returns(r, from)) return false;
    log("info", "Gets down from where it was stuck with a deeper drop"); return true;
  }
  async function returns(r, from) {
    let y = Math.floor(from.y), drops = false, jumps = false; for (const n of r.path) { if (n.torik?.kind === "leap") jumps = true; else if (n.y < y - 1 && n.torik?.kind !== "down") drops = true; y = n.y; }
    if (!drops && !jumps || !r.path.length) return true;
    const { goals } = require("mineflayer-pathfinder"), end = r.path[r.path.length - 1], at = new Vec3(Math.floor(end.x) + 0.5, Math.floor(end.y), Math.floor(end.z) + 0.5);
    let home = null; const roof = zoned(from); try { home = require("../shared/home").homeOf(bot); } catch {}   // roof: nobody needs to get back to where it shouldn't be
    for (const p of [home && Math.hypot(home.x - at.x, home.z - at.z) < 320 ? home : null, from]) if (p) {
      const goal = new goals.GoalNear(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z), 3);
      if (jumps && !roof) { if ((await byLeaps(at, goal))?.status === "success") return true; continue; }
      const room = roof ? ROOM : OPEN_COUNTRY, back = await plan(at, goal, ASK_MS, room);
      if (back?.status !== "noPath" || back.visitedNodes > room) return true;
    }
    log("info", `There is a way ${jumps ? "with a longer jump" : "down"} to the goal but none back, so the bot doesn't take it`);
    return false;
  }
  let times = [], askEnds = null;   // when this bot asked lately; ends the asking of the goto that is on
  const stop = pf.stop;
  if (typeof stop === "function") pf.stop = function (...a) { if (askEnds) return askEnds(err("PathStopped", "Path was stopped before it could be completed! Thus, the desired goal was not reached.")); return stop.apply(this, a); };
  pf.goto = function (g) {
    askEnds?.(err("GoalChanged", "The goal was changed before it could be completed!"));
    if (!isOn() || !g) return goto.apply(this, arguments);
    return new Promise((resolve, reject) => {
      let best = null, rounds = 0, over = false, asking = false, rose = false;
      const heard = {
        goal_reached: () => { if (!asking) finish(); },
        path_stop: () => finish(err("PathStopped", "Path was stopped before it could be completed! Thus, the desired goal was not reached.")),
        goal_updated: other => { if (!asking && other !== g) finish(err("GoalChanged", "The goal was changed before it could be completed!")); },
        end: () => finish(err("PathStopped", "Path was stopped before it could be completed! The bot disconnected.")),
        path_update: r => {
          if (asking) return;
          if (r.path.length === 0) return r.status === "partial" ? undefined : r.status === "noPath" ? noWay(true) : finish();
          if (r.status !== "noPath" && r.status !== "timeout") return;
          const end = r.path[r.path.length - 1], h = measure(g, end), from = measure(g, bot.entity.position);
          // It goes on from the end of this stretch, if that is really closer to the goal.
          const closer = h != null && from != null && h < from - 2 && (best === null || h < best - 2);
          if (closer && rounds < GO_ON && (r.status === "timeout" || atRim(end))) { rounds++; best = h; stats.wentOn++; replans = 0; return; }
          if (r.status === "noPath") noWay(false, r.path); else finish(err("Timeout", TIMEOUT));
        }
      };
      // No way with the everyday steps: is there one with drops, shut doors and small jumps, and a way out again?
      // left: the stretch towards the goal that was found. Just told "no goal", the pathfinder walks on along it, but
      // without the care at edges and in front of doors that comes with one. So the end of it is the goal for as long as
      // the bot thinks, and stays that when there is no way: it goes as near as it can.
      const wait = left => {
        const l = left?.length ? left[left.length - 1] : null, end = l && new Vec3(Math.floor(l.x), Math.floor(l.y + 0.01), Math.floor(l.z)), nearer = end && measure(g, end) < measure(g, bot.entity.position) - 1;
        mine++; try { pf.setGoal(nearer ? new (require("mineflayer-pathfinder").goals.GoalBlock)(end.x, end.y, end.z) : null); } finally { mine--; }
        if (left?.length) left.length = 0;
      };
      function noWay(empty, left = null) {
        // On the bottom of a hole full of water: up first, and it looks again from there.
        if (!rose && !asking && !over && switches.on.ways !== false && w.ways && !bot.torikHold && bot.entity?.isInWater) {
          rose = true; asking = true; askEnds = finish; wait(null); if (left) left.length = 0;
          w.ways.surface().catch(() => false).then(up => { if (over) return; askEnds = null; if (!up) { asking = false; return noWay(empty); } best = null; mine++; try { pf.setGoal(g); } finally { mine--; } asking = false; });
          return;
        }
        const none = () => finish(empty ? null : err("NoPath", NO_PATH));   // an empty route has always counted as an answer, callers look where the bot is
        if (w.loose || switches.on.ways === false || !w.ways || asking || over || bot.torikHold) return none();
        const me = bot.entity.position, name = named(g), k = `${name} ${Math.floor(me.x / 4)} ${Math.floor(me.y)} ${Math.floor(me.z / 4)}`;
        times = times.filter(t => now() - t < 60000);
        if (!name || now() < (asked.get(k) || 0) || times.length >= (opts.asksAMinute || ASKS_A_MINUTE)) return none();
        times.push(now()); askEnds = finish;
        asking = w.thinking = true; wait(left);
        // One bot at a time, so that many asking at once don't slow each other's steps down.
        const turn = otherWay.then(() => { if (over) return false; w.loose = true; return anotherWay(g); }).catch(() => false);
        otherWay = turn;
        turn.then(ok => {
          if (over) return;
          askEnds = null;
          if (!ok) { asked.set(k, now() + ASK_AGAIN_MS); if (asked.size > 100) asked.delete(asked.keys().next().value); w.loose = w.leaping = w.dropping = false; asking = w.thinking = false; return none(); }
          stats.looser++; best = null; w.thinking = false; mine++; try { pf.setGoal(g); } finally { mine--; } asking = false;
        });
      }
      function finish(e) { if (over) return; over = true; w.loose = w.leaping = w.dropping = w.thinking = false; if (asking && e?.name === "PathStopped") { mine++; try { pf.setGoal(null); } finally { mine--; } } if (askEnds === finish) askEnds = null; if (w.short === short) w.short = null; for (const n in heard) bot.removeListener(n, heard[n]); setTimeout(() => e ? reject(e) : resolve(), 0); }
      const short = () => finish(err("NoPath", NO_PATH));
      for (const n in heard) bot.on(n, heard[n]);
      w.short = short;
      mine++; try { pf.setGoal(g); } finally { mine--; }
    });
  };

  // ---- blocks the pathfinder places
  // Mineflayer waits five seconds for a block that was refused. The server says when it has dealt
  // with the click: if there is still no block a moment later, it said no.
  const REFUSED_MS = 400;
  function answered(placing, at) {
    const client = bot._client; if (typeof client?.on !== "function") return placing;
    placing.catch(() => {});
    let ack, t;
    return Promise.race([placing, new Promise((_, no) => {
      ack = () => { t ||= setTimeout(() => { const b = bot.blockAt(at, false); if (b && !b.shapes?.length) no(new Error("the server refused the block")); }, REFUSED_MS); };
      client.on("acknowledge_player_digging", ack);
    })]).finally(() => { clearTimeout(t); client.removeListener("acknowledge_player_digging", ack); });
  }
  const place = bot.placeBlock;
  if (typeof place === "function") bot.placeBlock = async function (on, face, ...rest) {
    if (!isOn() || !pf.goal || !pf.isBuilding?.() || !on?.position || !face) return place.call(this, on, face, ...rest);
    const me = bot.entity.position, at = on.position.plus(face), up = face.y === 1 && Math.abs(at.x + 0.5 - me.x) < 0.8 && Math.abs(at.z + 0.5 - me.z) < 0.8;
    if (up) {
      const high = () => bot.entity.position.y >= at.y + 1, tick = () => new Promise(done => { const t = setTimeout(done, 150); bot.once("physicsTick", () => { clearTimeout(t); done(); }); });
      for (let i = 0; i < 12 && !high(); i++) await tick();
      if (!high()) { noteFail(`put ${key(at.x, at.y, at.z)}`, PLACE_MS); throw new Error("no room to jump"); }
      stats.waitedToPlace++; await tick();   // a height reaches the server at the end of its tick
    }
    try { const r = await answered(place.call(this, on, face, ...rest), at); failed.delete(`put ${key(at.x, at.y, at.z)}`); return r; }
    catch (e) { noteFail(`put ${key(at.x, at.y, at.z)}`, PLACE_MS); throw e; }
  };

  // ---- edges
  const blockAt = (x, y, z) => { const b = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), false); return b; };
  const solid = (x, y, z) => { const b = blockAt(x, y, z); return !b || (b.shapes?.length > 0) || /^(water|lava|bubble_column)$/.test(b.name); };   // not loaded: no answer, no edge
  const FEET = [[-0.12, -0.12], [-0.12, 0.12], [0.12, -0.12], [0.12, 0.12]], BODY = [[-0.299, -0.299], [-0.299, 0.299], [0.299, -0.299], [0.299, 0.299]], TIPS = [[-0.25, -0.25], [-0.25, 0.25], [0.25, -0.25], [0.25, 0.25]];
  // Does the bot stand on something at this height, with this much of itself (corners as above)? What counts is the shape
  // of the block: a lantern, a wall or a chest doesn't fill its place, and beside it there is nothing.
  function held(list, x, y, z, onlyX = null, onlyZ = null) {
    const r = list[3][0], at = new Vec3(0, 0, 0);
    for (at.x = Math.floor(x - r); at.x <= Math.floor(x + r); at.x++) for (at.z = Math.floor(z - r); at.z <= Math.floor(z + r); at.z++) for (at.y = Math.floor(y); at.y >= Math.floor(y) - 1; at.y--) {
      if (onlyX !== null && (at.x !== onlyX || at.z !== onlyZ)) continue;
      const b = bot.blockAt(at, false), own = at.y === Math.floor(y);
      if (own && (!b || /^(water|lava|bubble_column)$/.test(b.name))) return true;
      for (const q of b?.shapes || []) if (at.x + q[0] < x + r && at.x + q[3] > x - r && at.z + q[2] < z + r && at.z + q[5] > z - r && at.y + q[1] <= y && at.y + q[4] >= y) return true;
    }
    return false;
  }
  const walking = () => isOn() && !!bot.entity?.position && (!!goal && pf.goal === goal || now() - seenGoal < 600);
  // A long way down or a jump the route itself planned.
  const meant = () => { const n = route[0], y = bot.entity.position.y; return !!n && (n.parkour || n.torik || n.y < y - 3); };
  // On something after the next step, or at most DEEP blocks down with the speed it has now?
  function safe(p, v) {
    let x = p.x + v.x, y = p.y, z = p.z + v.z, vx = v.x * 1.8, vz = v.z * 1.8, vy = 0;
    if (held(FEET, x, y - 0.01, z)) return true;
    const down = comesDown(); if (down !== null) return down && comesDown(true) !== false;
    while (y > p.y - DEEP) { vy = (vy - 0.08) * 0.98; vx *= 0.93; vz *= 0.93; if (!solid(x + vx, y + 0.1, z + vz)) { x += vx; z += vz; } y += vy; if (held(FEET, x, y, z)) return true; }
    return false;
  }
  // The same with the bot's own physics and the keys as they are: bumping into the side of the next block isn't
  // landing on it. letGo: the keys come up once it is over the edge, as the route may change. null: can't be told.
  const PlayerState = (() => { try { return require("prismarine-physics").PlayerState; } catch { return null; } })(), around = { getBlock: q => bot.blockAt(q, false) };
  function comesDown(letGo = false, from = bot.entity.position.y, other = null) {   // other: { yaw, forward, sprint, jump } instead of what it does now
    if (!PlayerState || typeof bot.physics?.simulatePlayer !== "function") return null;
    trying++;
    try {
      const s = new PlayerState(bot, { ...KEYS_UP, forward: !!bot.controlState.forward, back: !!bot.controlState.back, left: !!bot.controlState.left, right: !!bot.controlState.right, sprint: !!bot.controlState.sprint, ...other?.keys }); if (other?.yaw !== undefined) s.yaw = other.yaw; let left = !s.onGround;
      for (let i = 0; i < 40; i++) {
        bot.physics.simulatePlayer(s, around);
        if (s.isInWater || s.isInLava || left && s.onGround) return s.pos.y > from - DEEP;
        if (!s.onGround) { left = true; if (letGo) Object.assign(s.control, KEYS_UP); } if (s.pos.y <= from - DEEP) return false;
      }
      return true;
    } catch { return null; } finally { trying--; }
  }
  const edge = () => { const e = bot.entity; return e.onGround && !safe(e.position, e.velocity) && !meant(); };
  const lands = () => meant() || (flies(1) && flies(0) && comesDown(false, bot.entity.position.y, { keys: { jump: true } }) !== false);   // with a good run-up and with hardly any
  function flies(run) {
    const { position: p, velocity: v, yaw } = bot.entity, go = (run ? 0.02 : 0.006) * (bot.controlState.forward - bot.controlState.back), ax = -Math.sin(yaw) * go, az = -Math.cos(yaw) * go;
    let { x, y, z } = p, vx = run ? v.x * 1.8 + ax * 5 : v.x + ax, vz = run ? v.z * 1.8 + az * 5 : v.z + az, vy = 0.42; const free = (a, b, c) => !solid(a, b + 0.1, c) && !solid(a, b + 1.1, c);
    while (y > p.y - DEEP) {
      if (free(x + vx + Math.sign(vx) * 0.28, y, z)) x += vx; else vx = 0;
      if (free(x, y, z + vz + Math.sign(vz) * 0.28)) z += vz; else vz = 0;
      y += vy; vy = (vy - 0.08) * 0.98; vx = vx * 0.91 + ax; vz = vz * 0.91 + az;
      if (vy < 0 && held(FEET, x, y, z)) return true;
    }
    return false;
  }
  // Leaning over an edge, the bot is in a cell without a floor, and a route planned from there starts
  // with steps nobody can take. It is planned from the block that carries the bot.
  // In the middle of a jump or a fall it is planned from where the bot comes down: from the height it has at that
  // moment the first step led a block too high, out of reach once the bot stood again.
  function landing() {
    const { position: p, onGround } = bot.entity; if (onGround || bot.entity.isInWater || bot.entity.isInLava || pf.isBuilding?.()) return null;
    if (/^(ladder|vine|scaffolding|twisting_vines|twisting_vines_plant|weeping_vines|weeping_vines_plant|cave_vines|cave_vines_plant)$/.test(blockAt(p.x, p.y, p.z)?.name || "")) return null;
    for (let y = Math.floor(p.y + 0.01); y > p.y - 6; y--) {
      const b = blockAt(p.x, y, p.z); if (!b) return null; if (/^(water|bubble_column|lava)$/.test(b.name)) return new Vec3(p.x, y, p.z);
      const top = held(BODY, p.x, y - 0.01, p.z) || b.shapes?.length ? Math.max(y, ...(b.shapes || []).map(s => y + s[4])) : null;
      if (top !== null && top <= p.y + 0.01) return top < p.y - 0.4 || Math.floor(top) < Math.floor(p.y) ? new Vec3(p.x, top, p.z) : null;
    }
    return null;
  }
  const from = pf.getPathFromTo;
  if (typeof from === "function") pf.getPathFromTo = function (moves, start, ...rest) {
    try {
      unmoved();
      const lands = isOn() && start === bot.entity?.position && landing(); if (lands) { stats.landing++; return from.call(this, moves, lands, ...rest); }
      const dry = isOn() && switches.on.lava !== false && start === bot.entity?.position && hot.start();
      if (dry) start = dry;
      else if (isOn() && start === bot.entity?.position && (bot.entity.onGround || start.y % 1 < 0.02) && !solid(start.x, start.y - 0.01, start.z)) {
        const by = BODY.map(([a, c]) => [Math.floor(start.x + a), Math.floor(start.z + c)]).filter(([x, z]) => solid(x, start.y - 0.01, z) && !solid(x, start.y + 0.6, z));
        const far = ([x, z]) => Math.hypot(x + 0.5 - start.x, z + 0.5 - start.z);
        if (by.length) { const [x, z] = by.sort((a, b) => far(a) - far(b))[0]; stats.leaning++; start = new Vec3(x + 0.5, start.y, z + 0.5); }
      }
    } catch {}
    return from.call(this, moves, start, ...rest);
  };
  const LEAN_BACK = 0.03;
  let low = false;   // sneaking because of an edge, not because somebody asked
  const set = bot.setControlState, clear = bot.clearControlStates;
  if (typeof set === "function") {
    bot.setControlState = function (k, on) {
      if ((k === "sneak" || k === "jump") && walking()) {
        try {
          if (k === "jump" && on && route[0]?.torik?.kind === "leap" && w.ways?.leaps && !w.ways.leaps.ours()) on = false;   // the pathfinder would jump at once, without looking: leaps.js does it
          else if (k === "sneak") { if (on) low = false; else if (bot.controlState.sneak && edge()) { low = true; return; } }
          else if (on && bot.entity.onGround && !bot.entity.isInWater && !lands()) { stats.jumpsHeld++; on = false; }
        } catch {}
      }
      return set.call(this, k, on);
    };
  }
  // Stopping, the pathfinder moves the bot to the middle of the block it is in, also when that block
  // has no floor and the bot only leaned over the edge. That is undone before anything else happens:
  // a busy computer runs several ticks in one go, and in the next one the bot would already fall.
  let stopped = null;
  function unmoved() {
    const s = stopped, p = bot.entity?.position; stopped = null;
    if (s?.v && p === s.p) { bot.entity.velocity.x = s.v.x; bot.entity.velocity.z = s.v.z; }   // in the middle of a longer jump it keeps its speed, and finishes it (leaps.js)
    if (!s || p !== s.p || p.x === s.x && p.z === s.z || p.y !== s.y) return;
    if (!s.ground || !held(BODY, p.x, s.y - 0.01, p.z)) { p.x = s.x; p.z = s.z; }
  }
  let firm = null, grounded = false;   // the last place with floor under it, in the air where it was a tick ago; and whether it was on the ground then
  function back() {
    const e = bot.entity, p = e.position, y = e.onGround ? p.y : firm.y;
    if (Math.hypot(firm.x - p.x, firm.z - p.z) > 0.6 || !held(BODY, firm.x, y - 0.01, firm.z)) return false;
    p.x = firm.x; p.y = y; p.z = firm.z; e.onGround = grounded = true; e.velocity.x = e.velocity.y = e.velocity.z = 0; stats.caught++;
    for (const k of ["forward", "back", "left", "right", "jump"]) if (bot.controlState[k]) set.call(bot, k, false);
    return true;
  }
  if (typeof clear === "function") bot.clearControlStates = function (...a) {
    try { unmoved(); } catch {}
    const p = walking() && bot.entity.position;
    // Told to stop in the very moment it steps off: without its speed it would drop beside the edge.
    try { if (p && firm && bot.entity.onGround && !bot.torikHold && !bot.torikSaving && !held(BODY, p.x, p.y - 0.01, p.z)) back(); } catch {}
    if (p) { stopped = { p, x: p.x, y: p.y, z: p.z, ground: bot.entity.onGround, v: w.ways?.leaps?.busy() ? bot.entity.velocity.clone() : null }; queueMicrotask(() => { try { unmoved(); } catch {} }); }
    if (p && w.ways?.leaps?.busy()) return;   // in the middle of a longer jump the keys stay as they are until it lands
    const r = clear.apply(this, a);
    // The walk ends at an edge, with some speed left: it holds on. Once it has leaned back, it stands up again.
    try { if (p && bot.entity.onGround && !bot.controlState.sneak && edge()) { set.call(bot, "sneak", true); low = true; } } catch {}
    return r;
  };
  // On a ladder or a vine that ends over a long drop, with no step to take: it holds on, or it slides off the lower end.
  let hung = false;
  function hang() {
    const e = bot.entity, p = e.position, c = bot.controlState, idle = !e.onGround && !(pf.goal && route.length) && !bot.torikHold && !bot.torikSaving && !bot.torikFlying && !bot.vehicle && !c.forward && !c.back && !c.left && !c.right && !c.jump && !w.ways?.leaps?.busy();
    const on = idle && overDrop(p); if (on === hung && (!on || c.sneak)) return;
    if (on && !c.sneak) { hung = true; set.call(bot, "sneak", true); } else if (!on) { hung = false; if (!low) set.call(bot, "sneak", false); }
  }
  function overDrop(p) {
    const x = Math.floor(p.x), z = Math.floor(p.z); let y = Math.floor(p.y); const climb = () => /^(ladder|vine)$/.test(blockAt(x, y, z)?.name || ""); if (!climb()) return false;
    while (climb()) y--;
    for (let d = 0; d < DEEP; d++) { const b = blockAt(x, y - d, z); if (!b || b.shapes?.length || /water/.test(b.name)) return false; }
    return true;
  }
  function watchEdge() {
    const e = bot.entity, p = e.position, wet = e.isInWater || e.isInLava, down = !e.onGround && grounded && e.velocity.y <= 0 && !wet;
    grounded = e.onGround;
    // This very step, or the landing, took it past the last bit of floor. The server hasn't heard of it yet: back.
    if (firm && !bot.torikHold && !bot.torikSaving && !bot.vehicle && walking() && (down ? !meant() && comesDown(false, firm.y) === false : e.onGround && !held(BODY, p.x, p.y - 0.01, p.z) && edge())) back();
    if (e.onGround && held(BODY, p.x, p.y - 0.01, p.z)) firm = { x: p.x, y: p.y, z: p.z }; else if (wet) firm = null; else if (!e.onGround) firm = { x: p.x, y: p.y, z: p.z };
    hang();
    if (!e.onGround) return;
    if (!walking()) { if (low) { low = false; if (edge()) bot.entity.velocity.x = bot.entity.velocity.z = 0; set.call(bot, "sneak", false); } return; }
    const over = edge();
    if (bot.controlState.jump && !lands()) set.call(bot, "jump", false);
    if (over && !bot.controlState.sneak) { set.call(bot, "sneak", true); low = true; stats.edges++; }
    else if (!over && low) { low = false; set.call(bot, "sneak", false); }
    // Sneaking doesn't hold it when a block close by is at another height: with the very last bit of floor
    // it stops, slides on along the edge if that is the way, and leans back a little so it can go on.
    if (over) {
      const { position: p, velocity: v, yaw } = bot.entity, go = 0.04 * (bot.controlState.forward - bot.controlState.back), vx = v.x - Math.sin(yaw) * go, vz = v.z - Math.cos(yaw) * go, on = (x, z) => held(TIPS, p.x + x, p.y - 0.01, p.z + z);
      if (!on(vx, vz)) {
        const under = BODY.map(([a, c]) => [Math.floor(p.x + a) + 0.5 - p.x, Math.floor(p.z + c) + 0.5 - p.z]).filter(([a, c]) => held(BODY, p.x, p.y - 0.01, p.z, Math.floor(p.x + a), Math.floor(p.z + c))).sort((a, b) => Math.hypot(...a) - Math.hypot(...b))[0] || [0, 0];
        const back = d => Math.sign(d) * Math.min(LEAN_BACK, Math.abs(d));
        if (on(0, vz)) { v.x = back(under[0]); v.z = vz; } else if (on(vx, 0)) { v.x = vx; v.z = back(under[1]); } else { v.x = back(under[0]); v.z = back(under[1]); }
        for (const k of ["forward", "back", "left", "right", "jump"]) if (bot.controlState[k]) set.call(bot, k, false);
      }
    }
  }

  // ---- in the air it goes on to where it jumped or stepped down to, whatever became of the route meanwhile
  let next = null, leap = null;   // { x, y, z, hash, sprint, until }: the step it is about to take, and the one it is in the air for
  const letGo = () => { if (leap?.kept && !pf.goal && !bot.torikHold && !bot.torikSaving) { set.call(bot, "forward", false); set.call(bot, "sprint", false); } leap = null; };
  function watchLeap() {
    const e = bot.entity, p = e.position;
    if (e.onGround || e.isInWater || e.isInLava || bot.torikHold || bot.torikSaving || bot.vehicle || e.elytraFlying) {
      letGo(); const n = route[0];
      next = e.onGround && n && !n.torik && bot.controlState.forward && walking() ? { x: Number.isInteger(n.x) ? n.x + 0.5 : n.x, y: p.y, z: Number.isInteger(n.z) ? n.z + 0.5 : n.z, hash: n.hash, sprint: bot.controlState.sprint, until: now() + LEAP_MS } : null;
      return;
    }
    if (next) { leap = next; next = null; }
    if (!leap) return;
    if (now() > leap.until) return letGo();
    // Where it lands with the keys as they are is fine: the pathfinder goes on. Else it steers to that step itself,
    // and when it can't get there any more, to whatever else is in reach.
    const well = comesDown(false, leap.y) !== false;
    if (well && !leap.kept && pf.goal && route.length) return;
    leap.kept = true; if (!well && !leap.told) { leap.told = true; stats.leaps++; }   // told: only the jumps that would have missed; a route that ends in mid-air is an everyday thing for bots that dig
    const dx = leap.x - p.x - e.velocity.x * 4, dz = leap.z - p.z - e.velocity.z * 4, far = Math.hypot(dx, dz) > 0.15, to = Math.atan2(-dx, -dz);   // with the speed it has: it brakes in time
    const tries = [{ yaw: to, keys: { forward: far, sprint: far && leap.sprint } }];
    if (!meant()) { if (far) tries.push({ yaw: e.yaw, keys: { forward: false, sprint: false } }); for (const a of [0, 1, -1, 2, -2, 3, -3, 4]) tries.push({ yaw: to + a * Math.PI / 4, keys: { forward: true, sprint: true } }); }
    const go = tries.find(t => comesDown(false, leap.y, t) !== false) || tries[0];
    if (go.keys.forward) bot.look(go.yaw, 0, true)?.catch?.(() => {}); set.call(bot, "forward", go.keys.forward); set.call(bot, "sprint", go.keys.sprint);
  }

  // ---- a bot that isn't where its route goes: moved by somebody, fallen, washed away. Nothing is wrong with
  // the step then. The way is planned anew from where it is, after a moment.
  let lost = 0;
  function off(n) {
    const p = bot.entity?.position; if (!p || !n || n.parkour || n.torik?.kind === "door") return false;
    return Math.hypot((Number.isInteger(n.x) ? n.x + 0.5 : n.x) - p.x, (Number.isInteger(n.z) ? n.z + 0.5 : n.z) - p.z) > 2.6 || n.y - p.y > 1.6 + (bot.entity.isInWater ? 1 : 0) && !n.toPlace?.length || !!bot.entity.isInWater && !n.torik && n.y < p.y - 1.6;
  }
  function watchLost() {
    if (!goal || !route.length || bot.torikHold || pf.isMining?.() || pf.isBuilding?.() || !(bot.entity.onGround || bot.entity.isInWater) || !off(route[0])) { lost = 0; return; }
    if (++lost < 12) return;
    lost = 0; stats.lost++; again();
  }

  // ---- a route that ended before the goal
  function watchIdle() {
    if (!goal || dynamic || pf.goal !== goal || bot.torikHold || route.length || status === null || status === "partial" || pf.isMoving?.()) { idle = 0; return; }
    if (++idle < IDLE_TICKS) return;
    idle = 0;
    if (goal.isEnd(bot.entity.position.floored())) return;
    if (replans++ < REPLANS) { stats.replans++; again(); }
    else if (replans === REPLANS + 1) w.short?.();
  }
  bot.on("physicsTick", () => { if (!isOn() || !bot.entity?.position) return; if (goal && pf.goal === goal) seenGoal = now(); try { unmoved(); } catch {} try { watchEdge(); } catch {} try { watchLeap(); } catch {} try { watchIdle(); } catch {} try { watchLost(); } catch {} });
  w.surface = async () => isOn() && switches.on.ways !== false && !!w.ways && !bot.torikHold && await w.ways.surface();
  return w;
}
// After bot.loadPlugin(pathfinder): Mineflayer adds plugins once it may ("inject_allowed").
function install(bot, opts) {
  if (!bot) return null;
  if (bot.pathfinder) return setup(bot, opts);
  if (typeof bot.once === "function") bot.once("inject_allowed", () => { try { setup(bot, opts); } catch (e) { opts?.log?.("warn", `The better walking wasn't installed: ${e.message}`); } });
  return null;
}
module.exports = { install, cellOf, patchMovements, patchRoutes, patchBoxes, patchSneaking, patchTries, hourText, stats, FAILS, STUCK_MS, PLACE_MS };
