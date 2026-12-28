"use strict";
// rc.104 (2026-12-27): mineflayer-pathfinder throws its route away, and the search it may still be
// running, whenever a block on or beside the route changes type (path_reset "block_updated"). On
// rc.103 that was a third of all route planning (306 searches, 80 of 241 s in 27 minutes), and
// Gathering 2.0.0 digs its way along its routes: every block a route planned to dig threw that
// route away the moment it was dug, and the next search started again from nothing. Two kinds of
// change now keep the route:
//  - own dig: a block the route planned to break (a toBreak of one of its steps), which the
//    pathfinder had already started on, becomes air. The route expected exactly that. Its steps
//    up to the next block to break or place are then finished the way the pathfinder finishes a
//    new route (postProcessPath: the middle of the block, standing height), as the new search
//    would have, so the bot walks the rest of the way just as before.
//  - opened up: a block beside the route becomes air (a leaf decaying, another bot digging, grass
//    broken) and it isn't under the route (the floor of any step, one block either side, the bot's
//    own floor included), the route doesn't place a block on or against it, the route hadn't
//    started on it yet if it planned to break it, and it wasn't water, lava, a bubble column, a
//    waterlogged block or something to climb (ladder, vines, scaffolding).
// Everything else resets as before: a change to anything but air, anything under the route, and
// any change while no route is known. Only mineflayer-pathfinder 2.4.5's own listener is wrapped
// (checked by the fingerprint of its source, as in fast-blocks.js); the setting
// core_route_reset_filter = "off" switches the filter off without a restart (it then only counts
// what it would have kept). Counts in path-budget's stats (routeResets), which the probe shows.
const { Vec3 } = require("vec3");
const switches = require("../utils/core-switches");
const fastBlocks = require("./fast-blocks");

const PF_LISTENER_SHA1 = "ce61809448150f1a430fe0492a7f3696279ef7fb";
const CLIMB = /^(?:ladder|vine|scaffolding|(?:twisting|weeping|cave)_vines(?:_plant)?)$/;
const WET = /^(?:water|lava|bubble_column)$/;
const stats = { installed: 0, notFound: 0, seen: 0, skipped: { ownDig: 0, opened: 0 }, would: { ownDig: 0, opened: 0 }, kept: {}, finished: 0,
  dropCuts: { partial: 0, noPath: 0, timeout: 0, would: 0, nodes: 0, maxDrop: 0 } };
try { require("./path-budget").stats.routeResets = stats; } catch {}

const idsByRegistry = new WeakMap();
function idsOf(registry) {
  let ids = idsByRegistry.get(registry);
  if (!ids) {
    const id = n => registry?.blocksByName?.[n]?.id;
    ids = { air: new Set(["air", "cave_air", "void_air"].map(id).filter(x => x !== undefined)), water: id("water"), ladder: id("ladder"), vine: id("vine") };
    if (registry && typeof registry === "object") idsByRegistry.set(registry, ids);
  }
  return ids;
}
const keyOf = p => `${p.x},${p.y},${p.z}`;
const feetOf = n => Math.ceil(n.y - 1e-6);

// mineflayer-pathfinder 2.4.5's isPositionNearPath and closestPointOnLineSegment (index.js): the
// changes its listener resets for.
function closest(point, a, b) {
  const len = b.minus(a).norm();
  if (len === 0) return a;
  let t = (point.minus(a)).dot(b.minus(a)) / len;
  t = Math.max(0, Math.min(1, t));
  return a.plus(b.minus(a).scaled(t));
}
function nearRoute(pos, path) {
  let prevNode = null;
  for (const node of path) {
    let cmp = null;
    if (prevNode === null || (Math.abs(prevNode.x - node.x) <= 2 && Math.abs(prevNode.y - node.y) <= 2 && Math.abs(prevNode.z - node.z) <= 2)) {
      cmp = node;
    } else {
      const minB = prevNode.min(node), maxB = prevNode.max(node);
      if (pos.x - 0.5 < minB.x - 1 || pos.x - 0.5 > maxB.x + 1 || pos.y - 0.5 < minB.y - 2 || pos.y - 0.5 > maxB.y + 2 || pos.z - 0.5 < minB.z - 1 || pos.z - 0.5 > maxB.z + 1) continue;
      cmp = closest(pos, prevNode, node);
    }
    if (Math.abs(cmp.x - pos.x - 0.5) <= 1 && Math.abs(cmp.y - pos.y - 0.5) <= 2 && Math.abs(cmp.z - pos.z - 0.5) <= 1) return true;
    prevNode = node;
  }
  return false;
}
// Under the route: below the standing height of two neighbouring steps (or the bot and the first
// step), within one block either side of both.
function under(pos, a, b) {
  const ax = Math.floor(a.x), az = Math.floor(a.z), bx = Math.floor(b.x), bz = Math.floor(b.z);
  return pos.x >= Math.min(ax, bx) - 1 && pos.x <= Math.max(ax, bx) + 1 && pos.z >= Math.min(az, bz) - 1 && pos.z <= Math.max(az, bz) + 1 && pos.y < Math.max(feetOf(a), feetOf(b));
}
function underRoute(pos, route, from) {
  let prev = from || null;
  for (const n of route) { if (under(pos, prev || n, n)) return true; prev = n; }
  return false;
}
// The floor right under a later step (not the one being dug into).
function laterFloor(pos, route) {
  for (let i = 1; i < route.length; i++) { const n = route[i]; if (Math.floor(n.x) === pos.x && Math.floor(n.z) === pos.z && feetOf(n) - 1 === pos.y) return true; }
  return false;
}
function pendingBreak(route, pos) {
  for (const n of route) if (n.toBreak && n.toBreak.length) for (const b of n.toBreak) if (b.x === pos.x && b.y === pos.y && b.z === pos.z) return true;
  return false;
}
function waterlogged(block) {
  try { return block.getProperties?.().waterlogged === true; } catch { return false; }
}

// mineflayer-pathfinder 2.4.5's getPositionOnTopOf and postProcessPath (index.js), for the steps
// still as the search left them (whole-number x and z), up to the next block to break or place.
function topOf(block) {
  if (!block || block.shapes.length === 0) return null;
  const p = new Vec3(0.5, 0, 0.5);
  let n = 1;
  for (const shape of block.shapes) {
    const h = shape[4];
    if (h === p.y) { p.x += (shape[0] + shape[3]) / 2; p.z += (shape[2] + shape[5]) / 2; n++; }
    else if (h > p.y) { n = 2; p.x = 0.5 + (shape[0] + shape[3]) / 2; p.y = h; p.z = 0.5 + (shape[2] + shape[5]) / 2; }
  }
  p.x /= n; p.z /= n;
  return block.position.plus(p);
}
function finish(bot, route) {
  const ids = idsOf(bot.registry);
  let done = 0;
  for (let i = 0; i < route.length; i++) {
    const cur = route[i];
    if (cur.toBreak.length > 0 || cur.toPlace.length > 0) break;
    if (!Number.isInteger(cur.x) || !Number.isInteger(cur.z)) continue;   // finished already
    const b = bot.blockAt(new Vec3(cur.x, cur.y, cur.z));
    if (b && (b.type === ids.water || ((b.type === ids.ladder || b.type === ids.vine) && i + 1 < route.length && route[i + 1].y < cur.y))) {
      cur.x = Math.floor(cur.x) + 0.5; cur.y = Math.floor(cur.y); cur.z = Math.floor(cur.z) + 0.5; done++;
      continue;
    }
    let np = topOf(b);
    if (np === null) np = topOf(bot.blockAt(new Vec3(cur.x, cur.y - 1, cur.z)));
    if (np) { cur.x = np.x; cur.y = np.y; cur.z = np.z; } else { cur.x = Math.floor(cur.x) + 0.5; cur.y = cur.y - 1; cur.z = Math.floor(cur.z) + 0.5; }
    done++;
  }
  return done;
}

function keep(reason) { stats.kept[reason] = (stats.kept[reason] || 0) + 1; return null; }
// "ownDig", "opened", or null (the pathfinder resets, as before).
function judge(bot, st, oldBlock, newBlock) {
  const route = st.route, pos = oldBlock.position;
  if (!pos || !nearRoute(pos, route)) return null;   // the pathfinder ignores it too
  stats.seen++;
  if (!idsOf(bot.registry).air.has(newBlock.type)) return keep("not air");
  const k = keyOf(pos);
  if (st.places && st.places.has(k)) return keep("a block the route places");
  if (st.breaks && st.breaks.has(k)) {
    if (pendingBreak(route, pos)) return keep("planned, not started");
    if (laterFloor(pos, route)) return keep("the floor of a later step");
    return "ownDig";
  }
  if (WET.test(oldBlock.name || "") || CLIMB.test(oldBlock.name || "") || waterlogged(oldBlock)) return keep("water, lava or something to climb");
  if (underRoute(pos, route, bot.entity && bot.entity.position)) return keep("under the route");
  return "opened";
}

// The route as the pathfinder follows it: path_update hands over the same array it then keeps
// and works through; a reset or stop empties it. The blocks it plans to break or place are noted
// when the route arrives, before the pathfinder starts taking them off its steps, and kept until
// the route is reset (a search still running sends a new route every moment).
function track(bot) {
  const st = { route: null, breaks: null, places: null };
  const clear = () => { st.route = null; st.breaks = null; st.places = null; };
  bot.on("path_update", r => {
    const p = r && r.path;
    if (!Array.isArray(p) || !p.length) { st.route = null; return; }
    st.route = p;
    for (const n of p) {
      if (n.toBreak && n.toBreak.length) for (const b of n.toBreak) (st.breaks || (st.breaks = new Set())).add(keyOf(b));
      if (n.toPlace && n.toPlace.length) for (const q of n.toPlace) {
        if (!st.places) st.places = new Set();
        st.places.add(keyOf(q)); st.places.add(`${q.x + (q.dx || 0)},${q.y + (q.dy || 0)},${q.z + (q.dz || 0)}`);
      }
    }
  });
  bot.on("path_reset", clear); bot.on("path_stop", clear); bot.on("goal_reached", clear);
  return st;
}
function filterFor(bot, original, st) {
  const filtered = function routeResetFilter(oldBlock, newBlock) {
    if (oldBlock && newBlock && oldBlock.type !== newBlock.type && st.route && st.route.length) {
      let kind = null;
      try { kind = judge(bot, st, oldBlock, newBlock); } catch { kind = null; }
      if (kind) {
        if (switches.on.routeResetFilter) {
          stats.skipped[kind]++;
          if (kind === "ownDig") { try { stats.finished += finish(bot, st.route); } catch {} }
          return;
        }
        stats.would[kind]++;
      }
    }
    return original.call(this, oldBlock, newBlock);
  };
  filtered.torikRouteFilter = true;   // fast-blocks.js: acts only when the block's type changes
  filtered.torikOriginal = original;
  return filtered;
}
// Puts `to` where `from` was among the event's listeners (the same order as before).
function swapListener(bot, event, from, to) {
  const raw = bot.rawListeners(event), i = raw.indexOf(from);
  if (i < 0) return false;
  for (const f of raw) bot.removeListener(event, f);
  for (const f of raw) bot.on(event, f === from ? to : f);
  return true;
}
function wrap(bot) {
  if (!bot || bot.torikRouteResets || !bot.pathfinder || typeof bot.listeners !== "function") return false;
  const original = bot.listeners("blockUpdate").find(fn => fastBlocks.fingerprint(fn) === PF_LISTENER_SHA1);
  if (!original) { stats.notFound++; return false; }
  const st = track(bot);
  if (!swapListener(bot, "blockUpdate", original, filterFor(bot, original, st))) { stats.notFound++; return false; }
  bot.torikRouteResets = st;
  stats.installed++;
  return true;
}
// rc.104 (12-27): no long drop on a route that doesn't reach the goal. While the planner is still
// working ("partial"), has found no way at all ("noPath") or ran out of time ("timeout"), the
// pathfinder walks the best part found so far, and that part may end with a long drop: a drop into
// water counts as safe from any height. A bot with no way up from a ledge twice dropped a long way
// into water like that. Such a route now ends just
// before its first drop of more than 3 blocks; a whole route to the goal ("success") may drop as
// before. When nothing would be left, the route becomes the spot the bot stands on: the
// pathfinder's goto counts an empty route as arrived, so it still answers as it did. Setting
// core_partial_drop_guard = "off" only counts.
const DROP_LIMIT = 3;
function stayNode(me, like) {
  return { x: me.x, y: me.y, z: me.z, remainingBlocks: (like && like.remainingBlocks) || 0, cost: 0, toBreak: [], toPlace: [], parkour: false,
    hash: `${Math.floor(me.x)},${Math.floor(me.y)},${Math.floor(me.z)}` };
}
function cutDrops(bot, results) {
  if (!results || (results.status !== "partial" && results.status !== "noPath" && results.status !== "timeout")) return 0;
  const path = results.path, me = bot && bot.entity && bot.entity.position;
  if (!Array.isArray(path) || !path.length || !me || !Number.isFinite(me.y)) return 0;
  let y = me.y;
  for (let i = 0; i < path.length; i++) {
    const n = path[i];
    if (!n || !Number.isFinite(n.y)) return 0;
    if (y - n.y > DROP_LIMIT) {
      const cut = path.length - i, c = stats.dropCuts;
      if (!switches.on.partialDropGuard) { c.would++; return 0; }
      c[results.status]++; c.nodes += cut; c.maxDrop = Math.max(c.maxDrop, Math.round(y - n.y));
      if (i > 0) path.length = i;
      else path.splice(0, path.length, stayNode(me, n));
      return cut;
    }
    y = n.y;
  }
  return 0;
}
// First on path_update (before any goto's own listener, which is added at each goto).
function guardDrops(bot) {
  if (!bot || bot.torikDropGuard || typeof bot.on !== "function") return false;
  bot.torikDropGuard = true;
  bot.on("path_update", r => { try { cutDrops(bot, r); } catch {} });
  return true;
}

// After bot.loadPlugin(pathfinder): Mineflayer injects plugins once it may ("inject_allowed").
function install(bot) {
  if (!bot) return false;
  const go = () => { try { guardDrops(bot); } catch {} return wrap(bot); };
  if (bot.pathfinder) return go();
  if (typeof bot.once === "function") bot.once("inject_allowed", () => { try { go(); } catch {} });
  return true;
}

module.exports = { install, wrap, judge, finish, nearRoute, underRoute, track, cutDrops, guardDrops, stayNode, stats, PF_LISTENER_SHA1, DROP_LIMIT };
