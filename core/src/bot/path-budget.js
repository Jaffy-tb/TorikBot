"use strict";
// rc.84 (2026-12-26): route planning (mineflayer-pathfinder's A* search) was about 30% of all CPU,
// and the way it was driven stalled the whole bot process for up to 3 s at a time:
//  - every searching bot searched for up to 40 ms on every physics step, and a bot whose timer ran
//    late runs up to 4 steps at once to catch up: 160 ms of searching per bot per late timer, which
//    made every timer later still;
//  - every search step looked at the same blocks again and again (each block near a route is read
//    20-50 times per search, and every read built a new Block object).
// This changes how much is searched per moment, never what a search finds:
//  - block memo: within one search slice each block position is built once and reused (the world
//    can't change in the middle of a slice);
//  - pacing: a search runs once per physics timer turn per bot (the catch-up steps of a late timer
//    reuse its last result), and the bots that are searching share 20 ms of every 50 between them
//    (at least 2 ms each).
//    The first slice of a new search keeps its full 40 ms, so one-shot plans are unchanged;
//  - the think timeout counts searching time at mineflayer's own rate (40 of every 50 ms), so a
//    bot isn't failed for waiting its turn; a search still ends by 3x its timeout in real time.
// rc.87: the same block memo for the pathfinder's straight-line checks (canStraightLine and the
// jump checks), which simulate the bot's movement for up to 200 ticks and read the ~30 blocks
// around it again every tick (7% of all CPU in the 12-26 profile). Within one check each block is
// built once; a check runs in one go, so the world can't change in the middle of it. It follows
// core_path_block_memo.
// rc.93: the same memo for the best tool. Every block a route would dig asked the pathfinder for
// the fastest tool, which works out the dig time with every item in the inventory (up to 36, each
// with its enchantments): about 4% of all CPU in the 12-27 profiles. The answer depends only on the
// block's type, the inventory and the bot's effects, and within one search slice the inventory and
// effects can't change, so it is worked out once per block type per slice (bot.torikToolMemo).
// Outside a search the pathfinder is asked as before. It follows core_path_block_memo.
// rc.94: the block memo is kept with each Movements object between search slices and between
// searches, instead of starting empty every slice (each slice built ~1,200 blocks, many of them
// the same ones as the slice before; building blocks was about 13% of all CPU in the 12-27
// profile). A kept block is forgotten as soon as the world changes it: a blockUpdate at its
// position, its chunk column loading or unloading, a respawn, or the connection ending. It also
// follows the bot (a block outside the 1024-block window starts the memo again there), holds at
// most MEMO_CAP blocks, and is emptied after a minute unused. Bots without events (tests) keep
// the old one-slice memo. Also rc.94: the pathfinder's entity check (getNumEntitiesAt, every
// step of every search) looked up an "x,y,z" text key; it now uses a number-keyed index built
// from the same table whenever the pathfinder rebuilds it.
// rc.95: a block the route search has to build is made light: the block state's fields (type,
// name, shapes, hardness, tools: everything the search and its dig costs read) copied from one
// Block made per block state, with the block's own position and the search's flags, instead of a
// whole Block read from the chunk (a new Biome, block light, sky light and block entity), which
// the search never reads. Every light block has the same fields in the same order, so the search
// reads them as fast as whole blocks, and a kept one takes a third of the memory. Only for
// mineflayer-pathfinder's own getBlock (checked by its source's fingerprint); unloaded columns
// and block states with extra fields (signs) are read the old way.
// Setting core_path_lite_blocks = "off" goes back to whole blocks (on when not set).
// Each is switched on and off without a restart: settings core_path_budget / core_path_block_memo
// set to "on" or "off" (read every 2 s). Both started off in rc.84, so the first run could be measured
// both ways. Since rc.165 the budget, and since rc.166 the memo, is on unless set to "off".
// Keeping the memo between slices (rc.94) follows core_path_block_memo and can
// be turned off by itself with core_path_memo_keep = "off" (on when not set).
// rc.96: why searches end without an answer (stats.dropReasons, stats.resets, stats.afterGoal; see
// watchRoute below), and weighted search: setting core_path_weight = W (1 to 5; 1 when not set)
// orders the search by g + W*h instead of g + h. Digging and the plugins' route costs make a block
// of travel cost 3 or 4 while the estimate counts 1, so a plain search (W = 1) looks through a wide
// blob around the start before it reaches a goal 7 blocks away, and the bot usually walks there on
// the half-finished route first. W > 1 heads for the goal; a route then costs at most W times the
// best one. Only routes that may dig are weighted (gathering's): every other route is planned with
// digging off, where a step costs about what the estimate counts, and keep-out zones (the farm)
// are a cost per step that a weighted search could cut through. W = 1 runs mineflayer-pathfinder's
// own loop; W > 1 runs the same loop copied below
// (only for the A* source it was copied from, checked by its fingerprint).
// rc.97: the reason a search ended is kept on the search itself. rc.96 kept only each bot's latest
// one, so a search that was reset and replaced by another reset search before the 10 s sweep lost
// its reason (live: 164 of 173 drops showed "not asked again" while 183 resets had been counted).
// rc.164: with bots in several threads (threads/hub.js) the 20 of every 50 ms are for all threads
// together (setting core_path_budget_shared, on when not set). Each thread had its own at first, so the
// bots of two threads searched up to twice as long, which cost a good part of the core that was won and
// didn't bring them anywhere sooner.
const { performance } = require("perf_hooks");
const crypto = require("crypto");
const meter = require("../system/load/meter");
const { Vec3 } = require("vec3");

const WINDOW_MS = 50, SHARED_MS = 20, MIN_SLICE_MS = 2, MAX_SKIPS = 8, WALL_STRETCH = 3;
const stats = { searches: 0, slices: 0, skipped: 0, sliceMs: 0, blockReads: 0, blocksBuilt: 0, physReads: 0, physBuilt: 0, toolReads: 0, toolsBuilt: 0, memoForgets: 0, memoClears: 0, keptMemos: 0, entityIndexes: 0, liteBuilt: 0, liteStates: 0, keptBlocks: 0, outcomes: {}, byBot: {}, dropReasons: {}, resets: {}, afterGoal: { searches: 0, slices: 0, ms: 0 }, weightedSlices: 0, blockChangesFull: 0, blockChangesLite: 0, blockChangesSame: 0, since: Date.now() };
// How many bots search in each thread: [how many, when it said so] per thread, in shared memory.
let crowd = null, seat = 0;
function shareWith(list, n) { crowd = list; seat = 2 * n; }
const clock = () => Date.now() & 0x7fffffff;
function sayCrowd(n) { if (crowd) { Atomics.store(crowd, seat, n); Atomics.store(crowd, seat + 1, clock()); } }
function searchingElsewhere() {
  if (!crowd || !flags.shared) return 0;
  let n = 0; const now = clock();
  // One that said nothing for a while has no search running, or has stopped.
  for (let i = 0; i < crowd.length; i += 2) if (i !== seat && Math.abs(now - Atomics.load(crowd, i + 1)) < 2 * WINDOW_MS) n += Atomics.load(crowd, i);
  return n;
}
const MEMO_CAP = 12000, MEMO_STALE_MS = 60000, MEMO_SWEEP_MS = 30000;

// rc.94: kept memos. moves.torikMemo = { map, x, z, persist, cols, used, bot }; key as in
// getBlockMemo below; cols = the chunk columns it holds blocks in (number keys).
const live = new Set(), watchers = new WeakMap();
let sweeper = null;
const colKey = (cx, cz) => cx * 4194304 + cz;
function clearMemo(memo) { if (memo.map.size) stats.memoClears++; memo.map.clear(); if (memo.cols) memo.cols.clear(); }
function forget(memo, x, y, z) {
  if (memo.x === undefined || !memo.map.size) return;
  const ox = Math.floor(x) - memo.x + 512, oz = Math.floor(z) - memo.z + 512, oy = Math.floor(y) + 64;
  if (ox < 0 || ox > 1023 || oz < 0 || oz > 1023 || oy < 0 || oy > 511) return;
  if (memo.map.delete((ox << 19) | (oz << 9) | oy)) stats.memoForgets++;
}
function forgetColumn(memo, cx, cz) {
  const k = colKey(cx, cz);
  if (!memo.cols || !memo.cols.has(k)) return;
  memo.cols.delete(k);
  for (const key of memo.map.keys()) {
    const x = (key >>> 19) - 512 + memo.x, z = ((key >>> 9) & 1023) - 512 + memo.z;
    if ((x >> 4) === cx && (z >> 4) === cz && memo.map.delete(key)) stats.memoForgets++;
  }
}
// rc.103: fast-blocks.js puts a block change that keeps the block's type straight into the chunk,
// with no blockUpdate event, and calls this instead, so the kept block there is still forgotten.
function forgetAt(bot, x, y, z) {
  const set = watchers.get(bot);
  if (set && set.size) for (const m of set) forget(m, x, y, z);
}
function watch(bot) {
  let set = watchers.get(bot);
  if (set) return set;
  set = new Set(); watchers.set(bot, set);
  const onChange = (before, after) => {
    const p = (after && after.position) || (before && before.position);
    if (p && set.size) for (const m of set) forget(m, p.x, p.y, p.z);
  };
  onChange.torikMemoForget = true;   // rc.103: fast-blocks.js knows this one and calls forgetAt instead
  bot.on("blockUpdate", onChange);
  const column = corner => {
    if (!corner || !set.size) return;
    const cx = Math.floor(corner.x / 16), cz = Math.floor(corner.z / 16);
    for (const m of set) forgetColumn(m, cx, cz);
  };
  bot.on("chunkColumnLoad", column);
  bot.on("chunkColumnUnload", column);
  bot.on("respawn", () => { for (const m of set) clearMemo(m); });
  bot.once("end", () => { for (const m of set) { clearMemo(m); live.delete(m); } set.clear(); });
  return set;
}
function sweep(now = Date.now()) {
  for (const m of live) {
    if (now - m.used <= MEMO_STALE_MS) continue;
    clearMemo(m); live.delete(m);
    const set = watchers.get(m.bot); if (set) set.delete(m);
  }
  stats.keptMemos = live.size;
  let kept = 0; for (const m of live) kept += m.map.size;
  stats.keptBlocks = kept;   // rc.95: blocks held by all kept memos (memory check), every 30 s
}
// The memo for one search slice of these movements: kept (rc.94) when the bot has events.
function memoFor(moves) {
  const bot = moves.bot;
  if (!bot || typeof bot.on !== "function") return { map: new Map(), x: undefined, z: undefined };
  let memo = moves.torikMemo;
  if (!memo) memo = moves.torikMemo = { map: new Map(), x: undefined, z: undefined, persist: true, cols: new Set(), used: 0, bot };
  if (!live.has(memo)) {
    live.add(memo); watch(bot).add(memo); stats.keptMemos = live.size;
    if (!sweeper) { sweeper = setInterval(() => sweep(), MEMO_SWEEP_MS); if (sweeper.unref) sweeper.unref(); }
  }
  memo.used = Date.now();
  return memo;
}

let flags = { budget: false, shared: true, memo: false, keep: true, lite: true, weight: 1 }, flagsAt = -Infinity, readFlag = null;
const isOff = v => v != null && /^(off|false|0|no)$/i.test(String(v).replace(/"/g, "").trim());
function weightOf(v) {
  const w = v == null ? NaN : Number(String(v).replace(/"/g, "").trim());
  return Number.isFinite(w) && w > 1 ? Math.min(5, w) : 1;
}
function refreshFlags(now) {
  if (!readFlag || now - flagsAt < 2000) return;
  flagsAt = now;
  try { flags = { budget: !isOff(readFlag("core_path_budget")), shared: !isOff(readFlag("core_path_budget_shared")), memo: !isOff(readFlag("core_path_block_memo")), keep: !isOff(readFlag("core_path_memo_keep")), lite: !isOff(readFlag("core_path_lite_blocks")), weight: weightOf(readFlag("core_path_weight")) }; } catch {}
}

// rc.95: light blocks for the route search. The source of mineflayer-pathfinder 2.4.5's
// Movements.getBlock, which liteGetBlock below does the same as.
const GETBLOCK_SHA1 = "c58381d4c391a4632b56cfc6deee17b6bcb5c139";
// The fields prismarine-block 1.23 gives a Block of a block state, in its constructor's order.
// A state whose Block has others (signs add their text methods) is read the old way.
const BLOCK_KEYS = "type,metadata,light,skyLight,biome,position,stateId,computedStates,name,hardness,displayName,shapes,boundingBox,transparent,diggable,material,harvestTools,drops,_properties,isWaterlogged";
const liteKinds = new Map();   // game version -> { Lite, byState } (null when it can't be made)
function liteKind(registry) {
  const v = (registry && registry.version) || {};
  const key = `${v.type}:${v.minecraftVersion}:${v.dataVersion}`;
  let k = liteKinds.get(key);
  if (k !== undefined) return k;
  k = null;
  try {
    const Block = require("prismarine-block")(registry);
    // The same fields as a whole Block read from a chunk (light, sky light, entity) in the same
    // order, then the search's own; methods (digTime, canHarvest, ...) from Block.prototype.
    const Lite = function LiteBlock(t, x, y, z) {
      this.type = t.type; this.metadata = t.metadata; this.light = 0; this.skyLight = 0; this.biome = t.biome;
      this.position = new Vec3(x, y, z); this.stateId = t.stateId; this.computedStates = t.computedStates;
      this.name = t.name; this.hardness = t.hardness; this.displayName = t.displayName; this.shapes = t.shapes;
      this.boundingBox = t.boundingBox; this.transparent = t.transparent; this.diggable = t.diggable;
      this.material = t.material; this.harvestTools = t.harvestTools; this.drops = t.drops;
      this._properties = t._properties; this.isWaterlogged = t.isWaterlogged; this.entity = undefined;
      this.climbable = false; this.safe = false; this.physical = false; this.replaceable = false;
      this.liquid = false; this.height = 0; this.canFall = false; this.openable = false; this.torikHeight = 0; this.torikPhysical = false;
    };
    Lite.prototype = Block.prototype;
    k = { Block, Lite, byState: [] };
  } catch {}
  liteKinds.set(key, k);
  return k;
}
function liteState(kind, sid) {
  let t = null;
  try { t = kind.Block.fromStateId(sid, 0); } catch {}
  if (t && Object.keys(t).join(",") !== BLOCK_KEYS) t = null;
  if (t) stats.liteStates++;
  kind.byState[sid] = t;
  return t;
}
const SP = { x: 0, y: 0, z: 0 };

// rc.95: where route-planning time goes. Each search, when it ends: success, timeout, noPath, or
// dropped (nobody asked for it for 10 s: the bot got a new goal or stopped), with the CPU time and
// nodes it took and its start's distance estimate; by bot too (at most 64 names).
const pending = new Map();   // search -> when it last asked
let pendingSweptAt = 0, sliceSeq = 0;
function outcome(search, st, status, nodes, reason) {
  if (!st || st.done) return;
  st.done = true; pending.delete(search);
  const o = stats.outcomes[status] || (stats.outcomes[status] = { n: 0, ms: 0, nodes: 0, dist: 0 });
  o.n++; o.ms += st.cpu; o.nodes += nodes || 0; o.dist += st.h0 || 0;
  if (status === "dropped") {
    let key = reason || "not asked again";
    if (!stats.dropReasons[key] && Object.keys(stats.dropReasons).length >= 48) key = "other";
    const d = stats.dropReasons[key] || (stats.dropReasons[key] = { n: 0, ms: 0, nodes: 0 });
    d.n++; d.ms += st.cpu; d.nodes += nodes || 0;
  }
  const bot = search.movements && search.movements.bot, name = (bot && bot.username) || "?";
  let b = stats.byBot[name];
  if (!b) { if (Object.keys(stats.byBot).length >= 64) return; b = stats.byBot[name] = { n: 0, ms: 0, success: 0, timeout: 0, noPath: 0, dropped: 0 }; }
  b.n++; b.ms += st.cpu; if (status in b) b[status]++;
}
function sweepSearches(now) {
  if (now - pendingSweptAt < 5000) return;
  pendingSweptAt = now;
  for (const [s, t] of pending) if (now - t > 10000) outcome(s, s.torikPace, "dropped", s.closedDataSet ? s.closedDataSet.size : 0, dropReason(s));
}

// rc.96: what ends each search. For each bot, the first thing that resets its route while a search
// is still running is noted against that search: setGoal / setMovements (noted before they run,
// with the first two callers outside the pathfinder and this file), the pathfinder's own resets
// (its path_reset event: block_updated, goal_moved, stuck, dig_error, ...), chunk_loaded (checked
// here the way the pathfinder checks it, since it sends no event while there is no path yet) and
// the bot leaving. "goal reached, then ..." when the pathfinder had reached the goal first, and a
// search still running after the goal was reached is counted in stats.afterGoal. A search not
// asked for 10 s is "dropped" under the reason noted for it, else "not asked again".
// stats.dropReasons: reason -> { n, ms, nodes } (48 reasons at most); stats.resets: reason ->
// searches it ended.
function dropReason(search) {
  const st = search.torikPace;
  return (st && st.why) || "";
}
const PF_FRAME = /path-budget\.js|mineflayer-pathfinder|node:internal|node:events|\(<anonymous>\)/;
function callers() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 16;
  const stack = String(new Error().stack || "");
  Error.stackTraceLimit = limit;
  const out = [];
  for (const line of stack.split("\n").slice(1)) {
    if (PF_FRAME.test(line)) continue;
    const m = line.match(/((?:[A-Za-z]:)?[\/\\][^():\s]+):(\d+):\d+\)?\s*$/);
    if (!m) continue;
    out.push(m[1].replace(/\\/g, "/").replace(/^.*\/(plugins|core)\//, "$1/") + ":" + m[2]);
    if (out.length >= 2) break;
  }
  return out.join(" <- ") || "?";
}
function noteReset(bot, reason, withCaller) {
  const r = bot.torikRoute, st = r && r.search && r.search.torikPace;
  if (!st || st.done || st.why) return;
  st.why = (st.reached ? "goal reached, then " : "") + (withCaller ? `${reason} <- ${callers()}` : reason);
  stats.resets[reason] = (stats.resets[reason] || 0) + 1;
}
function watchRoute(bot) {
  if (!bot || bot.torikRoute) return;
  bot.torikRoute = { search: null };
  const pf = bot.pathfinder;
  for (const name of ["setGoal", "setMovements"]) {
    const fn = pf && pf[name];
    if (typeof fn !== "function" || fn.torikRoute) continue;
    const wrapped = function routeNoted(arg) {
      noteReset(bot, name === "setGoal" && !arg ? "setGoal(null)" : name, true);
      return fn.apply(this, arguments);
    };
    wrapped.torikRoute = true;
    pf[name] = wrapped;
  }
  if (typeof bot.on !== "function") return;
  bot.on("path_reset", reason => noteReset(bot, String(reason), false));
  bot.on("end", () => noteReset(bot, "bot left", false));
  bot.on("goal_reached", () => {
    const st = bot.torikRoute.search && bot.torikRoute.search.torikPace;
    if (st && !st.done && !st.reached) { st.reached = true; stats.afterGoal.searches++; }
  });
  bot.on("chunkColumnLoad", corner => {
    const r = bot.torikRoute, s = r.search, v = s && s.visitedChunks;
    if (!corner || !v || typeof v.has !== "function") return;
    const cx = corner.x >> 4, cz = corner.z >> 4;
    if (v.has(`${cx - 1},${cz}`) || v.has(`${cx},${cz - 1}`) || v.has(`${cx + 1},${cz}`) || v.has(`${cx},${cz + 1}`)) noteReset(bot, "chunk_loaded", false);
  });
}

// rc.96: mineflayer-pathfinder 2.4.5's AStar.compute (lib/astar.js), with f = g + w*h. h itself is
// kept as it was, so the partial route still goes to the node nearest the goal.
const ASTAR_SHA1 = "e1e7931ccb64e6d8082b1d414030dbfe4dbcf56d";
function computeWeighted(w) {
  const computeStartTime = performance.now();
  const heap = this.openHeap, open = this.openDataMap, closed = this.closedDataSet, goal = this.goal, moves = this.movements;
  const PathNode = this.bestNode.constructor;
  while (!heap.isEmpty()) {
    const t = performance.now();
    if (t - computeStartTime > this.tickTimeout) return this.makeResult("partial", this.bestNode);
    if (t - this.startTime > this.timeout) return this.makeResult("timeout", this.bestNode);
    const node = heap.pop();
    if (goal.isEnd(node.data)) return this.makeResult("success", node);
    open.delete(node.data.hash);
    closed.add(node.data.hash);
    this.visitedChunks.add(`${node.data.x >> 4},${node.data.z >> 4}`);
    const neighbors = moves.getNeighbors(node.data);
    for (const neighborData of neighbors) {
      if (closed.has(neighborData.hash)) continue;
      const g = node.g + neighborData.cost;
      let neighborNode = open.get(neighborData.hash);
      let update = false;
      const heuristic = goal.heuristic(neighborData);
      if (this.maxCost > 0 && g + heuristic > this.maxCost) continue;
      if (neighborNode === undefined) {
        neighborNode = new PathNode();
        open.set(neighborData.hash, neighborNode);
      } else {
        if (neighborNode.g < g) continue;
        update = true;
      }
      neighborNode.set(neighborData, g, heuristic, node);
      neighborNode.f = g + w * heuristic;
      if (neighborNode.h < this.bestNode.h) this.bestNode = neighborNode;
      if (update) heap.update(neighborNode);
      else heap.push(neighborNode);
    }
  }
  return this.makeResult("noPath", this.bestNode);
}
// The block at x, y, z (whole numbers) for this search, or undefined to read it the old way. ctx
// (the memo) keeps the last chunk column for one search slice: the world can't change in one.
function liteGetBlock(moves, ctx, pos, dy, x, y, z) {
  const bot = moves.bot, world = bot && bot.world, reg = bot && bot.registry;
  if (ctx.reg !== reg) { ctx.reg = reg; ctx.kind = reg ? liteKind(reg) : null; }
  const kind = ctx.kind;
  if (kind === null || !world || typeof world.getColumn !== "function") return undefined;
  const cx = x >> 4, cz = z >> 4;
  let col;
  if (ctx.colWorld === world && ctx.cx === cx && ctx.cz === cz) col = ctx.col;
  else { col = world.getColumn(cx, cz); ctx.colWorld = world; ctx.cx = cx; ctx.cz = cz; ctx.col = col; }
  if (!col || typeof col.getBlockStateId !== "function") return undefined;
  SP.x = x & 15; SP.y = y; SP.z = z & 15;
  const sid = col.getBlockStateId(SP);
  let t = kind.byState[sid];
  if (t === undefined) t = liteState(kind, sid);
  if (t === null) return undefined;
  const b = new kind.Lite(t, x, y, z);
  // From here on exactly mineflayer-pathfinder 2.4.5's Movements.getBlock.
  b.climbable = moves.climbables.has(b.type);
  b.safe = (b.boundingBox === "empty" || b.climbable || moves.carpets.has(b.type)) && !moves.blocksToAvoid.has(b.type);
  b.physical = b.boundingBox === "block" && !moves.fences.has(b.type);
  b.replaceable = moves.replaceables.has(b.type) && !b.physical;
  b.liquid = moves.liquids.has(b.type);
  b.height = pos.y + dy;
  b.canFall = moves.gravityBlocks.has(b.type);
  b.openable = moves.openable.has(b.type);
  for (const shape of b.shapes) b.height = Math.max(b.height, pos.y + dy + shape[4]);
  stats.liteBuilt++;
  return b;
}

function patchMovements(Movements) {
  const proto = Movements && Movements.prototype, getBlock = proto && proto.getBlock;
  if (typeof getBlock !== "function" || getBlock.torikMemo) return false;
  let liteOk = false;
  try { liteOk = crypto.createHash("sha1").update(Function.prototype.toString.call(getBlock)).digest("hex") === GETBLOCK_SHA1; } catch {}
  const getBlockMemo = function getBlockMemo(pos, dx, dy, dz) {
    const memo = this.torikBlockMemo;
    if (!memo || !pos) return getBlock.call(this, pos, dx, dy, dz);
    const x = pos.x + dx, y = pos.y + dy, z = pos.z + dz;
    if ((x | 0) !== x || (y | 0) !== y || (z | 0) !== z) return getBlock.call(this, pos, dx, dy, dz);
    if (memo.x === undefined) { memo.x = x; memo.z = z; }
    let ox = x - memo.x + 512, oz = z - memo.z + 512;
    const oy = y + 64;
    if (oy < 0 || oy > 511) return getBlock.call(this, pos, dx, dy, dz);
    if (ox < 0 || ox > 1023 || oz < 0 || oz > 1023) {
      if (!memo.persist) return getBlock.call(this, pos, dx, dy, dz);
      clearMemo(memo); memo.x = x; memo.z = z; ox = 512; oz = 512;   // rc.94: a kept memo follows the bot
    }
    const key = (ox << 19) | (oz << 9) | oy;
    stats.blockReads++;
    let b = memo.map.get(key);
    // getMoveJumpUp raises one block's height for a block it would place there; every read
    // starts again from the block's own height, as a freshly built block would. rc.166: and from its own
    // "can be stood on", which Animal farming sets on a fence post for as long as it has a carpet.
    if (b !== undefined) { b.height = b.torikHeight; b.physical = b.torikPhysical; return b; }
    b = liteOk && flags.lite ? liteGetBlock(this, memo, pos, dy, x, y, z) : undefined;
    if (b === undefined) b = getBlock.call(this, pos, dx, dy, dz);
    stats.blocksBuilt++;
    if (b && b.position) {   // unloaded: not kept
      b.torikHeight = b.height; b.torikPhysical = b.physical;
      if (memo.persist) {
        if (memo.map.size >= MEMO_CAP) clearMemo(memo);
        memo.cols.add(colKey(x >> 4, z >> 4));
      }
      memo.map.set(key, b);
    }
    return b;
  };
  getBlockMemo.torikMemo = true;
  getBlockMemo.liteOk = liteOk;
  getBlockMemo.original = getBlock;
  proto.getBlock = getBlockMemo;
  return true;
}

// rc.93: the pathfinder's bestHarvestTool, remembered per block type while a search slice of this
// bot runs (bot.torikToolMemo, set by computePaced). Wrapped once per bot, at its first slice.
function wrapBestTool(bot) {
  const pf = bot && bot.pathfinder, bestTool = pf && pf.bestHarvestTool;
  if (typeof bestTool !== "function" || bestTool.torikMemo) return false;
  const bestToolMemo = function bestHarvestToolMemo(block) {
    const tools = bot.torikToolMemo;
    if (!tools || !block || block.type === undefined || block.type === null) return bestTool.call(this, block);
    stats.toolReads++;
    if (tools.has(block.type)) return tools.get(block.type);
    const tool = bestTool.call(this, block);
    stats.toolsBuilt++;
    tools.set(block.type, tool);
    return tool;
  };
  bestToolMemo.torikMemo = true;
  bestToolMemo.original = bestTool;
  pf.bestHarvestTool = bestToolMemo;
  return true;
}

function patchAStar(AStar) {
  const proto = AStar && AStar.prototype, compute = proto && proto.compute;
  if (typeof compute !== "function" || compute.torikPaced) return false;
  const active = new Map();   // search -> when it last asked
  let prunedAt = -Infinity;
  let weightedOk = false;
  try { weightedOk = crypto.createHash("sha1").update(compute.toString()).digest("hex") === ASTAR_SHA1; } catch {}
  const search = function searchPaced() {
    const now = performance.now();
    refreshFlags(now);
    let st = this.torikPace;
    if (!st) { st = this.torikPace = { start: this.startTime, cpu: 0, inTurn: false, skips: 0, slices: 0, done: false, h0: this.bestNode ? this.bestNode.h : 0 }; stats.searches++; }
    if (!st.done) pending.set(this, now);
    sweepSearches(now);
    const rbot = this.movements && this.movements.bot && this.movements.bot.pathfinder ? this.movements.bot : null;
    if (rbot) { if (!rbot.torikRoute) watchRoute(rbot); if (st.slices === 0) rbot.torikRoute.search = this; }
    const asked = this.tickTimeout;
    let slice = asked;
    if (flags.budget) {
      if (now - prunedAt > WINDOW_MS) { prunedAt = now; for (const [s, t] of active) if (now - t > 2 * WINDOW_MS) active.delete(s); }
      active.set(this, now); sayCrowd(active.size);
      if (st.slices > 0) {
        // Still the same synchronous turn as its last slice: a catch-up physics step.
        if (st.inTurn && st.skips < MAX_SKIPS) {
          st.skips++; stats.skipped++;
          return this.makeResult("partial", this.bestNode);
        }
        slice = Math.min(asked, Math.max(MIN_SLICE_MS, SHARED_MS / (active.size + searchingElsewhere())));
        const wall = now - st.start, searched = st.cpu * WINDOW_MS / Math.max(1, asked);
        this.startTime = now - Math.min(wall, Math.max(searched, wall / WALL_STRETCH));
      }
      if (!st.inTurn) { st.inTurn = true; queueMicrotask(() => { st.inTurn = false; }); }
    }
    st.skips = 0; st.slices++;
    const moves = this.movements;
    const memo = flags.memo && moves ? (flags.keep ? memoFor(moves) : { map: new Map(), x: undefined, z: undefined }) : null;
    if (memo) { memo.col = null; memo.colWorld = null; moves.torikBlockMemo = memo; }
    const tbot = memo && moves.bot && moves.bot.pathfinder ? moves.bot : null;
    let tools = null;
    if (tbot) { wrapBestTool(tbot); if (!tbot.torikToolMemo) tools = tbot.torikToolMemo = new Map(); }
    this.tickTimeout = slice;
    // rc.95: which slice is running, so plugins can keep answers for one slice (0 between slices).
    const outerSlice = moves ? moves.torikSlice : 0;
    if (moves) moves.torikSlice = ++sliceSeq;
    let result;
    const weighted = weightedOk && flags.weight !== 1 && !!moves && moves.canDig === true;
    if (weighted) stats.weightedSlices++;
    try { return (result = weighted ? computeWeighted.call(this, flags.weight) : compute.call(this)); }
    finally {
      if (moves) moves.torikSlice = outerSlice || 0;
      this.tickTimeout = asked;
      this.startTime = st.start;
      if (memo && moves.torikBlockMemo === memo) moves.torikBlockMemo = null;
      if (tools && tbot.torikToolMemo === tools) tbot.torikToolMemo = null;
      const ms = performance.now() - now;
      st.cpu += ms; stats.slices++; stats.sliceMs += ms;
      if (st.reached) { stats.afterGoal.slices++; stats.afterGoal.ms += ms; }
      if (result && result.status !== "partial") outcome(this, st, result.status, result.visitedNodes);
    }
  };
  // rc.148: counted as the bot's search for a way, or as the plugin's that asks for one directly.
  const measured = function computePaced() {
    const bot = this.movements && this.movements.bot;
    if (bot && bot.torikId !== undefined) meter.touch(bot.torikId);
    return meter.forCore(meter.PARTS.routes, () => search.call(this));
  };
  measured.torikPaced = true;
  measured.weightedOk = weightedOk;
  measured.original = compute;
  proto.compute = measured;
  return true;
}

const PHYSICS_CHECKS = ["canStraightLine", "canStraightLineBetween", "canSprintJump", "canWalkJump", "simulateUntil"];
function patchPhysics(Physics) {
  const proto = Physics && Physics.prototype;
  if (!proto || proto.torikMemo || !PHYSICS_CHECKS.some(n => typeof proto[n] === "function")) return false;
  for (const name of PHYSICS_CHECKS) {
    const check = proto[name];
    if (typeof check !== "function") continue;
    proto[name] = function physicsCheckMemo(...args) {
      refreshFlags(performance.now());
      const world = this.world;
      if (!flags.memo || this.torikPhysMemo || !world || typeof world.getBlock !== "function") return check.apply(this, args);
      const getBlock = world.getBlock, map = new Map();
      let x0, z0;
      world.getBlock = pos => {
        const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
        if (x0 === undefined) { x0 = x; z0 = z; }
        const ox = x - x0 + 512, oz = z - z0 + 512, oy = y + 64;
        if (!(ox >= 0 && ox <= 1023 && oz >= 0 && oz <= 1023 && oy >= 0 && oy <= 511)) return getBlock(pos);
        const key = (ox << 19) | (oz << 9) | oy;
        stats.physReads++;
        let b = map.get(key);
        if (b !== undefined) return b;
        b = getBlock(pos); stats.physBuilt++;
        if (b) map.set(key, b);   // unloaded: asked again
        return b;
      };
      this.torikPhysMemo = true;
      try { return check.apply(this, args); }
      finally { world.getBlock = getBlock; this.torikPhysMemo = false; }
    };
  }
  proto.torikMemo = true;
  return true;
}

// rc.94: getNumEntitiesAt from a number-keyed copy of entityIntersections (built each time the
// pathfinder rebuilds that table). Same answers: the table only ever holds whole "x,y,z" keys, so
// any other position (not whole, or not in it) gives 0 both ways. Anything unusual in the table
// (a key it can't read back exactly) and the pathfinder's own lookup is used.
function entityIndex(table) {
  const byX = new Map();
  let exact = true;
  for (const k in table) {
    const a = k.split(",");
    const x = Number(a[0]), y = Number(a[1]), z = Number(a[2]);
    if (a.length !== 3 || !Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z) || y < -4096 || y > 4095 || Math.abs(z) > 1e12 ||
        `${x},${y},${z}` !== k) { exact = false; break; }
    let row = byX.get(x);
    if (row === undefined) { row = new Map(); byX.set(x, row); }
    row.set(z * 8192 + y + 4096, table[k]);
  }
  stats.entityIndexes++;
  return { table, byX, exact };
}
function patchEntityIndex(Movements) {
  const proto = Movements && Movements.prototype;
  if (!proto || typeof proto.getNumEntitiesAt !== "function" || typeof proto.updateCollisionIndex !== "function" || proto.getNumEntitiesAt.torikFast) return false;
  const update = proto.updateCollisionIndex, get = proto.getNumEntitiesAt;
  proto.updateCollisionIndex = function updateCollisionIndexIndexed() {
    const r = update.apply(this, arguments);
    this.torikEntityIndex = entityIndex(this.entityIntersections);
    return r;
  };
  const fast = function getNumEntitiesAtIndexed(pos, dx, dy, dz) {
    const idx = this.torikEntityIndex;
    if (idx === undefined || idx === null || idx.table !== this.entityIntersections || !idx.exact) return get.call(this, pos, dx, dy, dz);
    if (this.allowEntityDetection === false) return 0;
    if (!pos) return 0;
    const row = idx.byX.get(pos.x + dx);
    if (row === undefined) return 0;
    const y = pos.y + dy, z = pos.z + dz;
    if (!Number.isInteger(y) || !Number.isInteger(z) || y < -4096 || y > 4095 || z > 1e12 || z < -1e12) return 0;
    const n = row.get(z * 8192 + y + 4096);
    return n ?? 0;
  };
  fast.torikFast = true;
  fast.original = get;
  proto.getNumEntitiesAt = fast;
  proto.updateCollisionIndex.original = update;
  return true;
}

// install() patches the pathfinder this process uses. options.readFlag(key) -> value replaces the
// settings lookup (tests).
function install(options = {}) {
  if (options.readFlag) readFlag = options.readFlag;
  else if (!readFlag) {
    try {
      const db = require("../database/database");
      readFlag = key => { const row = db.prepare("SELECT value FROM settings WHERE key=?").get(key); return row ? row.value : null; };
    } catch {}
  }
  flagsAt = -Infinity;
  let a = false, m = false, p = false;
  try { a = patchAStar(require("mineflayer-pathfinder/lib/astar")); } catch {}
  try { m = patchMovements(require("mineflayer-pathfinder").Movements); } catch {}
  try { p = patchPhysics(require("mineflayer-pathfinder/lib/physics")); } catch {}
  try { patchEntityIndex(require("mineflayer-pathfinder").Movements); } catch {}
  return { astar: a, movements: m, physics: p };
}

module.exports = { install, shareWith, forgetAt, patchAStar, patchMovements, patchPhysics, wrapBestTool, liteKind, liteState, patchEntityIndex, sweepSearches, watchRoute, computeWeighted, weightOf, memoFor, sweep, MEMO_CAP, MEMO_STALE_MS, stats, flags: () => ({ ...flags }), WINDOW_MS, SHARED_MS, MIN_SLICE_MS };
