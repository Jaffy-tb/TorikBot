// rc.104: the pathfinder keeps its route when a block beside it only opens up, or when it digs a
// block the route planned to dig. Walks a bot with the real pathfinder and player physics.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const registry = require('prismarine-registry')('26.1');
const Block = require('prismarine-block')(registry);
const { Physics, PlayerState } = require('prismarine-physics');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder');
const Move = require('mineflayer-pathfinder/lib/move');
const rr = require('../src/bot/route-resets');
const sw = require('../src/utils/core-switches');
const pb = require('../src/bot/path-budget');

const S = n => registry.blocksByName[n].defaultState;
const blk = (name, x, y, z, props) => { const b = props ? Block.fromProperties(registry.blocksByName[name].id, props, 0) : Block.fromStateId(S(name), 0); b.position = new Vec3(x, y, z); return b; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// A world given by base(x, y, z) -> block name, with changes on top. set() sends blockUpdate and
// blockUpdate:(x, y, z) to the bot like Mineflayer's world. dig() works like Mineflayer's: the block
// turns to air when the dig time is up, and the dig ends after that. That time counts in physics ticks, so a busy
// computer changes nothing.
function rig(base, { start = [0.5, 64, 0.5], filter = true } = {}) {
  const changed = new Map(), key = (x, y, z) => `${x},${y},${z}`;
  const nameAt = (x, y, z) => changed.get(key(x, y, z)) ?? base(x, y, z);
  const at = p => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return blk(nameAt(x, y, z), x, y, z); };
  const bot = new EventEmitter(); bot.setMaxListeners(80);
  Object.assign(bot, { registry, version: '26.1', username: 'Tester', entities: {}, game: { minY: -64, gameMode: 'survival' }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    inventory: { items: () => [], slots: [] }, heldItem: null, targetDigBlock: null,
    controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
    entity: { position: new Vec3(...start), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0, effects: {}, attributes: {}, eyeHeight: 1.62, height: 1.8, width: 0.6 },
    blockAt: at, supportFeature: f => registry.supportFeature(f), stopDigging() {} });
  bot.setControlState = (k, v) => { bot.controlState[k] = v; };
  bot.getControlState = k => bot.controlState[k];
  bot.clearControlStates = () => { for (const k in bot.controlState) bot.controlState[k] = false; };
  bot.look = async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
  bot.lookAt = async p => { const d = p.minus(bot.entity.position); bot.entity.yaw = Math.atan2(-d.x, -d.z); };
  const set = (x, y, z, name) => {
    const pos = new Vec3(x, y, z), before = at(pos);
    changed.set(key(x, y, z), name);
    const after = at(pos);
    bot.emit('blockUpdate', before, after); bot.emit(`blockUpdate:${pos}`, before, after);
  };
  const dug = []; let ticks = 0; bot.on('physicsTick', () => { ticks++; });
  bot.dig = async block => { const done = ticks + 10; while (ticks < done) await sleep(1); const p = block.position; dug.push(key(p.x, p.y, p.z)); set(p.x, p.y, p.z, 'air'); };
  const world = { getBlock: at };
  bot.physics = Physics(registry, world);
  pathfinder(bot);
  if (filter) assert.equal(rr.install(bot), true, 'the pathfinder listener was found and wrapped');
  const resets = [], updates = [], arrivedAt = [], searches = { n: 0 };
  const getPathTo = bot.pathfinder.getPathTo;   // each new search starts here
  bot.pathfinder.getPathTo = function () { searches.n++; return getPathTo.apply(this, arguments); };
  bot.on('path_reset', r => resets.push(r));
  bot.on('path_update', r => updates.push(r));
  const timer = setInterval(() => { for (let i = 0; i < 4; i++) { bot.emit('physicsTick'); const s = new PlayerState(bot, bot.controlState); bot.physics.simulatePlayer(s, world); s.apply(bot); } }, 2);
  return { bot, set, dug, resets, updates, arrivedAt, searches, nameAt, end: () => clearInterval(timer) };
}
const digging = bot => { const m = new Movements(bot); m.canDig = true; m.allow1by1towers = false; m.allowParkour = false; m.allowSprinting = false; m.scafoldingBlocks = []; return m; };
const walking = bot => { const m = digging(bot); m.canDig = false; return m; };
const go = (bot, goal, ms = 15000) => { let t; return Promise.race([bot.pathfinder.goto(goal), new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`stuck at ${bot.entity.position}`)), ms); })]).finally(() => clearTimeout(t)); };
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await sleep(2); } };
// Solid stone but a 2x2 pocket to start in: every way on is dug.
const rock = (x, y, z) => (y >= 64 && y <= 65 && x >= 0 && x <= 1 && z >= 0 && z <= 1) ? 'air' : 'stone';

async function tunnel(filter) {
  const before = JSON.parse(JSON.stringify(rr.stats));
  const r = rig(rock, { filter });
  try {
    r.bot.pathfinder.setMovements(digging(r.bot));
    r.bot.pathfinder.tickTimeout = 5000;   // the whole search in one go: on a busy computer it would walk off on half a route first
    await go(r.bot, new goals.GoalBlock(7, 64, 0));
    const p = r.bot.entity.position.floored();
    return { r, at: [p.x, p.y, p.z], dug: r.dug.length, blockResets: r.resets.filter(x => x === 'block_updated').length, stuck: r.resets.filter(x => x === 'stuck').length,
      searches: r.searches.n, skipped: rr.stats.skipped.ownDig - before.skipped.ownDig, finished: rr.stats.finished - before.finished };
  } finally { r.end(); }
}

test('rc.104: digging its way along the route, the route is kept from block to block, and the bot gets there just the same', async t => {
  let t0 = Date.now();
  const on = await tunnel(true);
  on.ms = Date.now() - t0;
  assert.deepEqual(on.at, [7, 64, 0], 'arrived');
  assert.ok(on.dug >= 12, `dug ${on.dug}`);
  assert.equal(on.blockResets, 0, 'no route thrown away for its own digs');
  assert.equal(on.stuck, 0, 'never stuck on the kept route');
  assert.equal(on.skipped, on.dug, 'each dug block kept the route');
  assert.ok(on.finished >= 6, `steps finished like a new route: ${on.finished}`);
  assert.equal(on.searches, 1, 'one search for the whole tunnel');
  t0 = Date.now();
  const off = await tunnel(false);   // the pathfinder as it is: a new search after every dug block
  off.ms = Date.now() - t0;
  t.diagnostic(`kept: ${on.searches} search, ${on.dug} dug, ${on.ms} ms; as it was: ${off.searches} searches, ${off.blockResets} resets, ${off.ms} ms`);
  assert.deepEqual(off.at, [7, 64, 0]);
  assert.ok(off.blockResets >= off.dug - 1, `resets ${off.blockResets} for ${off.dug} dug`);
  assert.ok(off.searches > on.searches * 4, `searches: ${off.searches} as it was, ${on.searches} now`);
});

test('rc.104: the setting off: every reset as before, counted as what it would have kept', async () => {
  sw.on.routeResetFilter = false;
  try {
    const before = rr.stats.would.ownDig;
    const off = await tunnel(true);
    assert.deepEqual(off.at, [7, 64, 0]);
    assert.ok(off.blockResets >= off.dug - 1, `resets ${off.blockResets} for ${off.dug} dug`);
    assert.equal(off.skipped, 0);
    assert.ok(rr.stats.would.ownDig - before >= off.dug - 1);
  } finally { sw.on.routeResetFilter = true; }
});

// Open ground, a stone post beside the route.
const field = (x, y, z) => y < 64 ? 'stone' : (x === 5 && z === 1 && y === 64 ? 'stone' : 'air');
test('rc.104: a block beside the route opening up keeps it; its floor going, or a block appearing, resets it as before', async () => {
  const r = rig(field);
  try {
    r.bot.pathfinder.setMovements(walking(r.bot));
    r.bot.pathfinder.setGoal(new goals.GoalBlock(12, 64, 0));
    await until(() => r.updates.length > 0);
    const route = r.updates[0].path;
    assert.ok(route.some(n => Math.floor(n.x) === 5 && Math.floor(n.z) === 0), 'the route passes the post');
    r.set(5, 64, 1, 'air');
    assert.deepEqual(r.resets, [], 'the post beside it went: route kept');
    r.set(9, 63, 0, 'air');
    assert.deepEqual(r.resets, ['block_updated'], 'the floor under it went: reset');
    await until(() => r.updates.length > 1);
    r.set(6, 64, 1, 'cobblestone');
    assert.deepEqual(r.resets, ['block_updated', 'block_updated'], 'a block appeared beside it: reset');
    await until(() => r.bot.pathfinder.goal === null && !r.bot.pathfinder.isMoving(), 10000);
    assert.deepEqual(r.bot.entity.position.floored().toArray(), [12, 64, 0], 'and it got there');
  } finally { r.end(); }
});

test('rc.104: without the filter the post opening up resets the route (the pathfinder as it is)', async () => {
  const r = rig(field, { filter: false });
  try {
    r.bot.pathfinder.setMovements(walking(r.bot));
    r.bot.pathfinder.setGoal(new goals.GoalBlock(12, 64, 0));
    await until(() => r.updates.length > 0);
    r.set(5, 64, 1, 'air');
    assert.deepEqual(r.resets, ['block_updated']);
  } finally { r.bot.pathfinder.setGoal(null); r.end(); }
});

// judge(): which changes keep the route.
function route(...nodes) { return nodes.map(([x, y, z, br = [], pl = []]) => new Move(x, y, z, 0, 0, br.map(p => new Vec3(...p)), pl)); }
function state(r) {
  const st = { route: r, breaks: new Set(), places: new Set() };
  for (const n of r) { for (const b of n.toBreak) st.breaks.add(`${b.x},${b.y},${b.z}`); for (const q of n.toPlace) { st.places.add(`${q.x},${q.y},${q.z}`); st.places.add(`${q.x + q.dx},${q.y + q.dy},${q.z + q.dz}`); } }
  return st;
}
const me = { registry, entity: { position: new Vec3(0.5, 64, 0.5) } };
const judged = (st, before, after) => rr.judge(me, st, before, after);

test('rc.104: judge keeps the route only for air beside it, or its own dig; water, ladders, floors, placings and blocks appearing reset', () => {
  const r = route([1, 64, 0], [2, 64, 0], [3, 64, 0], [4, 64, 0, [[4, 64, 0], [4, 65, 0]]], [5, 64, 0, [], [{ x: 5, y: 63, z: -1, dx: 0, dy: 1, dz: 0 }]], [6, 64, 0]);
  const st = state(r);
  const seen = rr.stats.seen;
  assert.equal(judged(st, blk('stone', 2, 64, 1), blk('air', 2, 64, 1)), null, 'the far side of a step as the search left it: the pathfinder ignores it too');
  assert.equal(judged(st, blk('stone', 2, 64, -1), blk('air', 2, 64, -1)), 'opened');
  assert.equal(judged(st, blk('oak_leaves', 3, 65, -1), blk('air', 3, 65, -1)), 'opened', 'a leaf decaying');
  assert.equal(judged(st, blk('stone', 2, 64, -1), blk('cave_air', 2, 64, -1)), 'opened');
  assert.equal(judged(st, blk('air', 2, 64, -1), blk('stone', 2, 64, -1)), null, 'a block appearing');
  assert.equal(judged(st, blk('stone', 2, 64, -1), blk('water', 2, 64, -1)), null, 'water flowing in');
  assert.equal(judged(st, blk('water', 2, 64, -1), blk('air', 2, 64, -1)), null, 'water going');
  assert.equal(judged(st, blk('lava', 2, 64, -1), blk('air', 2, 64, -1)), null);
  assert.equal(judged(st, blk('ladder', 2, 64, -1), blk('air', 2, 64, -1)), null, 'a ladder');
  assert.equal(judged(st, blk('twisting_vines_plant', 2, 64, -1), blk('air', 2, 64, -1)), null);
  assert.equal(judged(st, blk('oak_slab', 2, 64, -1, { type: 'bottom', waterlogged: true }), blk('air', 2, 64, -1)), null, 'waterlogged');
  assert.equal(judged(st, blk('stone', 2, 63, 0), blk('air', 2, 63, 0)), null, 'the floor of a step');
  assert.equal(judged(st, blk('stone', 3, 63, -1), blk('air', 3, 63, -1)), null, 'the floor one block beside a step');
  assert.equal(judged(st, blk('stone', 0, 63, 0), blk('air', 0, 63, 0)), null, 'the bot\'s own floor');
  assert.equal(judged(st, blk('stone', 5, 63, -1), blk('air', 5, 63, -1)), null, 'a block the route places against');
  assert.equal(judged(st, blk('stone', 4, 64, 0), blk('air', 4, 64, 0)), null, 'planned, not started yet');
  const seenNow = rr.stats.seen;
  assert.equal(judged(st, blk('stone', 40, 64, -1), blk('air', 40, 64, -1)), null, 'far from the route');
  assert.equal(rr.stats.seen, seenNow, 'not counted: the pathfinder ignores it too');
  assert.ok(seenNow - seen >= 14);
  // The pathfinder takes a block off its step when it starts digging it.
  r[3].toBreak.shift();
  assert.equal(judged(st, blk('stone', 4, 64, 0), blk('air', 4, 64, 0)), 'ownDig');
  assert.equal(judged(st, blk('stone', 4, 65, 0), blk('air', 4, 65, 0)), null, 'the other block, not started yet');
  const r2 = route([1, 64, 0, [[1, 64, 0]]], [2, 64, 0], [2, 65, 0]);
  const st2 = state(r2); r2[0].toBreak.shift();
  assert.equal(judged(st2, blk('stone', 1, 64, 0), blk('air', 1, 64, 0)), 'ownDig');
  const r3 = route([1, 64, 0, [[1, 64, 0]]], [1, 65, 0]);
  const st3 = state(r3); r3[0].toBreak.shift();
  assert.equal(judged(st3, blk('stone', 1, 64, 0), blk('air', 1, 64, 0)), null, 'dug, but a later step stands on it');
});

test('rc.104: finish() sets the steps up to the next block to break the way a new route has them', () => {
  const floor = { 63: 'stone' };
  const bot = { registry, blockAt: p => blk(Math.floor(p.y) === 63 ? 'stone' : (Math.floor(p.x) === 6 && Math.floor(p.y) === 64 ? 'oak_slab' : 'air'), Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) };
  void floor;
  const r = route([2, 64, 0], [3, 64, 0], [4, 64, 0, [[4, 64, 0]]], [5, 64, 0]);
  assert.equal(rr.finish(bot, r), 2);
  assert.deepEqual(r.map(n => [n.x, n.y, n.z]), [[2.5, 64, 0.5], [3.5, 64, 0.5], [4, 64, 0], [5, 64, 0]]);
  assert.equal(rr.finish(bot, r), 0, 'finished steps are left alone');
  const r2 = route([6, 64, 0], [7, 64, 0]);
  rr.finish(bot, r2);
  assert.deepEqual(r2.map(n => [n.x, n.y, n.z]), [[6.5, 64.5, 0.5], [7.5, 64, 0.5]], 'on a slab: standing on top of it');
});

test('rc.104: only the pathfinder 2.4.5 listener is wrapped, in its own place; a bot without the pathfinder yet is wrapped once Mineflayer injects it', () => {
  const r = rig(field, { filter: false });
  try {
    const list = r.bot.rawListeners('blockUpdate'), i = list.findIndex(fn => require('../src/bot/fast-blocks').fingerprint(fn) === rr.PF_LISTENER_SHA1);
    assert.ok(i >= 0);
    r.bot.on('blockUpdate', () => {});   // a later listener stays after it
    const n = r.bot.listenerCount('blockUpdate');
    assert.equal(rr.wrap(r.bot), true);
    const now = r.bot.rawListeners('blockUpdate');
    assert.equal(now.length, n);
    assert.equal(now[i].torikRouteFilter, true, 'in the same place');
    assert.equal(now[i].torikOriginal, list[i]);
    assert.equal(rr.wrap(r.bot), false, 'once only');
  } finally { r.end(); }
  const other = new EventEmitter(); other.pathfinder = {}; other.on('blockUpdate', (a, b) => a !== b);
  const nf = rr.stats.notFound;
  assert.equal(rr.wrap(other), false, 'someone else\'s listener: left alone');
  assert.equal(rr.stats.notFound, nf + 1);
  const later = rig(field, { filter: false });
  try {
    const b = new EventEmitter(); Object.assign(b, later.bot); // a bot that gets its pathfinder later
    const fresh = new EventEmitter();
    for (const k of Object.keys(later.bot)) if (!(k in fresh) && k !== 'pathfinder' && !k.startsWith('_')) fresh[k] = later.bot[k];
    assert.equal(rr.install(fresh), true);
    assert.equal(fresh.torikRouteResets, undefined);
    pathfinder(fresh);
    fresh.emit('inject_allowed');
    assert.ok(fresh.torikRouteResets, 'wrapped after inject_allowed');
    assert.ok(fresh.listeners('blockUpdate').some(fn => fn.torikRouteFilter === true));
    fresh.pathfinder.setGoal(null);
    void b;
  } finally { later.end(); }
});

test('rc.104: the counts are where the probe reads them (path-budget stats)', () => {
  assert.equal(pb.stats.routeResets, rr.stats);
  assert.ok(rr.stats.installed >= 1);
  assert.equal(sw.KEYS.routeResetFilter, 'core_route_reset_filter');
  assert.equal(sw.states().core_route_reset_filter, 'on');
});

// rc.104: a route that doesn't reach the goal ("partial", "noPath", "timeout") stops before a drop of more than 3 blocks.
test('rc.104: an unfinished route stops before a drop of more than 3 blocks; goto still answers as before', async () => {
  const bot = new EventEmitter(); bot.entity = { position: new Vec3(0.5, 70, 0.5) };
  bot.pathfinder = { setGoal() {} };
  assert.equal(rr.guardDrops(bot), true); assert.equal(rr.guardDrops(bot), false, 'only once per bot');
  const node = (x, y) => ({ x: x + .5, y, z: .5, toBreak: [], toPlace: [], parkour: false, remainingBlocks: 0, cost: 1, hash: `${x},${y},0` });
  const before = { ...rr.stats.dropCuts };
  let r = { status: 'partial', path: [node(1, 70), node(2, 70), node(3, 69), node(4, 64), node(5, 64)] };
  bot.emit('path_update', r);
  assert.deepEqual(r.path.map(n => n.y), [70, 70, 69], 'ends before the 5-block drop');
  r = { status: 'partial', path: [node(1, 70), node(2, 67), node(3, 64)] }; bot.emit('path_update', r);
  assert.equal(r.path.length, 3, 'drops of 3 blocks are walked as before');
  r = { status: 'success', path: [node(1, 70), node(2, 52)] }; bot.emit('path_update', r); assert.equal(r.path.length, 2, 'a whole route to the goal drops as before');
  r = { status: 'timeout', path: [node(1, 70), node(2, 52)] }; bot.emit('path_update', r); assert.equal(r.path.length, 1, 'out of time: ends before the drop');
  assert.equal(rr.stats.dropCuts.partial - before.partial, 1); assert.equal(rr.stats.dropCuts.timeout - before.timeout, 1);
  const goto = require('mineflayer-pathfinder/lib/goto');
  // No way at all, and the first step is the drop: the route is the bot's own spot, goto still says NoPath.
  const p1 = goto(bot, {});
  r = { status: 'noPath', path: [node(1, 52), node(2, 52)] }; bot.emit('path_update', r);
  assert.equal(r.path.length, 1); assert.deepEqual([r.path[0].x, r.path[0].y, r.path[0].z], [0.5, 70, 0.5]);
  assert.deepEqual([r.path[0].toBreak, r.path[0].toPlace], [[], []]);
  await assert.rejects(p1, e => e.name === 'NoPath');
  assert.equal(rr.stats.dropCuts.noPath - before.noPath, 1);
  // Still planning, first step the drop: goto keeps waiting (an empty route would have counted as arrived).
  let settled = false; const p2 = goto(bot, {}).then(() => { settled = 'resolved'; }, e => { settled = e.name; });
  r = { status: 'partial', path: [node(1, 52)] }; bot.emit('path_update', r);
  await sleep(20); assert.equal(settled, false, 'still waiting for the search');
  bot.emit('goal_reached'); await p2; assert.equal(settled, 'resolved');
  sw.on.partialDropGuard = false;
  try {
    r = { status: 'partial', path: [node(1, 70), node(2, 60)] }; bot.emit('path_update', r);
    assert.equal(r.path.length, 2, 'the setting off: walked as before'); assert.equal(rr.stats.dropCuts.would - before.would, 1, 'and counted');
  } finally { sw.on.partialDropGuard = true; }
});

// A ledge (feet at y 70, x 0..3, z -1..1) in the air above the west end of a walled pool (water at
// y 64, x 4..120, z -30..30, walls 2 high). The goal, on a pillar 7 above the water, can't be reached;
// the planner's nearest nodes are in the pool, and every way off the ledge is a drop of 4 or more.
const pool = (x, y, z) => {
  if (x >= 0 && x <= 3 && z >= -1 && z <= 1 && y === 69) return 'stone';
  if (x === 118 && z === 0 && y >= 65 && y <= 70) return 'stone';
  if (x < 3 || x > 121 || z < -31 || z > 31) return 'air';
  if (y === 63) return 'stone';
  const inside = x >= 4 && x <= 120 && z >= -30 && z <= 30;
  if (inside) return y === 64 ? 'water' : 'air';
  return y === 64 || y === 65 ? 'stone' : 'air';
};
// Walks with setGoal (as gathering and combat do) until the planner says there is no way.
async function ledgeWalk(guard) {
  const before = { ...rr.stats.dropCuts };
  sw.on.partialDropGuard = guard;
  const r = rig(pool, { start: [0.5, 70, 0.5] });
  try {
    r.bot.pathfinder.setMovements(walking(r.bot));
    r.bot.pathfinder.thinkTimeout = 120000; r.bot.pathfinder.tickTimeout = 0.2;   // a slow search: many "partial" answers
    r.bot.pathfinder.setGoal(new goals.GoalBlock(118, 71, 0));
    let ended = true;
    await until(() => r.updates.some(u => u.status === 'noPath'), 100000).catch(() => { ended = false; });
    r.bot.pathfinder.setGoal(null); r.bot.clearControlStates();
    await sleep(150);
    const ys = r.updates.flatMap(u => u.path.map(n => n.y));
    return { ended, y: r.bot.entity.position.y, partials: r.updates.filter(u => u.status === 'partial').length, minY: ys.length ? Math.min(...ys) : 200,
      cuts: rr.stats.dropCuts.partial + rr.stats.dropCuts.noPath + rr.stats.dropCuts.timeout - before.partial - before.noPath - before.timeout, would: rr.stats.dropCuts.would - before.would };
  } finally { r.end(); sw.on.partialDropGuard = true; }
}
test('rc.104: on a ledge with no way to the goal, the bot no longer drops into the water below while the planner searches', async t => {
  const on = await ledgeWalk(true);
  assert.ok(on.ended, 'the planner said there is no way');
  assert.ok(on.partials > 3, `the search answered "partial" ${on.partials} times`);
  assert.ok(on.y >= 69.9, `still on the ledge (y ${on.y.toFixed(2)})`);
  assert.ok(on.minY >= 69, `no route it was given went below the ledge (lowest step ${on.minY})`);
  assert.ok(on.cuts > 0, 'routes were cut');
  const off = await ledgeWalk(false);
  t.diagnostic(`guard on: y ${on.y.toFixed(1)} after ${on.partials} partial answers, ${on.cuts} routes cut; off: y ${off.y.toFixed(1)}, ${off.would} would have been cut`);
  assert.ok(off.y < 67, `the pathfinder as it is: dropped off the ledge (y ${off.y.toFixed(2)})`);
  assert.ok(off.would > 0);
});

// Last, because it changes the pathfinder for the whole process: as it runs live, with path-budget's
// pacing, block memo and light blocks on.
test('rc.104: with path-budget on as live (pacing, block memo, light blocks), the tunnel works the same way', async t => {
  pb.install({ readFlag: k => ({ core_path_budget: 'on', core_path_block_memo: 'on' })[k] });
  const on = await tunnel(true);
  assert.deepEqual(on.at, [7, 64, 0], 'arrived');
  assert.equal(on.blockResets, 0);
  assert.equal(on.stuck, 0);
  assert.equal(on.searches, 1);
  const off = await tunnel(false);
  assert.deepEqual(off.at, [7, 64, 0]);
  assert.ok(off.searches >= off.dug, `searches ${off.searches} for ${off.dug} dug`);
  t.diagnostic(`with path-budget: kept ${on.searches} search for ${on.dug} dug; as it was ${off.searches} searches`);
});
