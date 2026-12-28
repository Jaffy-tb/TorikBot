// rc.96: what ends each route search (stats.dropReasons, stats.resets, stats.afterGoal).
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const { performance } = require('perf_hooks');
const pb = require('../src/bot/path-budget');
pb.install({ readFlag: k => ({ core_path_budget: 'off', core_path_block_memo: 'on' })[k] });
const registry = require('prismarine-registry')('26.1');
const Chunk = require('prismarine-chunk')(registry);
const { Movements, goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
const stone = registry.blocksByName.stone.defaultState;
function bot(name) {
  const cols = new Map(), key = (cx, cz) => `${cx},${cz}`;
  const col = (cx, cz) => { let c = cols.get(key(cx, cz)); if (!c) { c = new Chunk({ minY: -64, worldHeight: 384 }); cols.set(key(cx, cz), c); } return c; };
  for (let x = -2; x <= 70; x++) for (let z = -2; z <= 70; z++) col(x >> 4, z >> 4).setBlockStateId(new Vec3(x & 15, 63, z & 15), stone);
  const w = { getColumn: (cx, cz) => cols.get(key(cx, cz)) || null,
    getBlock(pos) { const c = this.getColumn(Math.floor(pos.x) >> 4, Math.floor(pos.z) >> 4); if (!c) return null;
      const b = c.getBlock(new Vec3(Math.floor(pos.x) & 15, Math.floor(pos.y), Math.floor(pos.z) & 15)); b.position = pos.floored(); return b; } };
  const calls = [];
  return Object.assign(new EventEmitter(), { username: name, registry, version: '26.1', world: w, game: { minY: -64, height: 384, dimension: 'overworld' }, entities: {},
    entity: { position: new Vec3(1.5, 64, 1.5), onGround: true, effects: {} }, inventory: { items: () => [], slots: [] }, calls,
    pathfinder: { bestHarvestTool: () => null, setGoal(g) { calls.push(['setGoal', g]); }, setMovements(m) { calls.push(['setMovements', m]); } },
    blockAt(p) { return w.getBlock(new Vec3(p.x, p.y, p.z)); } });
}
const start = (b, goal = [60, 64, 60], tick = 0.01) => { const m = new Movements(b); const a = new AStar(new Move(1, 64, 1, 0, 0), m, new goals.GoalBlock(...goal), 10000, tick); return { a, m, r: a.compute() }; };
let clock = performance.now() + 60000;
const sweep = () => { clock += 60000; pb.sweepSearches(clock); };
const reason = prefix => Object.keys(pb.stats.dropReasons).find(k => k.startsWith(prefix));

test('setGoal(null) while a search runs: the drop is counted under it and who called it; the real setGoal still runs (rc.96)', () => {
  const b = bot('Delta');
  const { r } = start(b, [60, 64, 60], 2);
  assert.equal(r.status, 'partial');
  assert.ok(b.torikRoute, 'the route is watched from the first search');
  b.pathfinder.setGoal(null);
  b.pathfinder.setGoal(null);
  assert.deepEqual(b.calls, [['setGoal', null], ['setGoal', null]], 'the pathfinder setGoal ran both times');
  sweep();
  const key = reason('setGoal(null) <- core/test/route-reasons.test.js:');
  assert.ok(key, Object.keys(pb.stats.dropReasons).join(' | '));
  assert.equal(pb.stats.dropReasons[key].n, 1);
  assert.ok(pb.stats.dropReasons[key].ms > 0 && pb.stats.dropReasons[key].nodes > 0);
  assert.equal(pb.stats.resets['setGoal(null)'], 1, 'only the first reset of a search counts');
});

test('the pathfinder\'s own resets: path_reset reasons and chunk_loaded next to a visited chunk (rc.96)', () => {
  const b = bot('Echo');
  start(b);
  b.emit('path_reset', 'block_updated');
  sweep();
  assert.equal(pb.stats.dropReasons.block_updated.n, 1);
  const b2 = bot('Foxtrot');
  const { a } = start(b2);
  assert.ok(a.visitedChunks.has('0,0'));
  b2.emit('chunkColumnLoad', new Vec3(-16 * 9, 0, 0));   // far away: not next to a visited chunk
  assert.equal(a.torikPace.why, undefined);
  b2.emit('chunkColumnLoad', new Vec3(-16, 0, 0));       // chunk -1,0 is next to 0,0
  sweep();
  assert.equal(pb.stats.dropReasons.chunk_loaded.n, 1);
  assert.equal(pb.stats.resets.chunk_loaded, 1);
});

test('a search nobody asks about with no reset is "not asked again"; resets with no running search are not counted (rc.96)', () => {
  const b = bot('Golf');
  start(b);
  sweep();
  assert.equal(pb.stats.dropReasons['not asked again'].n, 1);
  const b2 = bot('Hotel');
  const { a, r } = start(b2, [6, 64, 6], 1000);
  assert.equal(r.status, 'success');
  assert.equal(a.torikPace.done, true);
  const resets = JSON.stringify(pb.stats.resets);
  b2.pathfinder.setMovements({});
  b2.pathfinder.setGoal(null);
  b2.emit('path_reset', 'stuck');
  assert.equal(JSON.stringify(pb.stats.resets), resets, 'nothing was running');
  assert.equal(a.torikPace.why, undefined);
  assert.equal(b2.calls.length, 2, 'both still reached the pathfinder');
});

test('goal reached while the search still runs: its slices count in afterGoal and the drop says so; the bot leaving is a reason (rc.96)', () => {
  const b = bot('India');
  const { a } = start(b);
  const before = { ...pb.stats.afterGoal };
  b.emit('goal_reached', {});
  assert.equal(pb.stats.afterGoal.searches, before.searches + 1);
  assert.equal(a.compute().status, 'partial');
  assert.equal(pb.stats.afterGoal.slices, before.slices + 1);
  assert.ok(pb.stats.afterGoal.ms > before.ms);
  b.pathfinder.setGoal(null);
  sweep();
  const key = reason('goal reached, then setGoal(null) <- core/test/route-reasons.test.js:');
  assert.ok(key, Object.keys(pb.stats.dropReasons).join(' | '));
  const b2 = bot('Juliet');
  start(b2);
  b2.emit('end');
  sweep();
  assert.equal(pb.stats.dropReasons['bot left'].n, 1);
});

test('each search keeps its own reason: a reset search replaced by another before the sweep still counts under its reason (rc.97)', () => {
  const b = bot('Kilo');
  const first = start(b, [60, 64, 60], 2).a;
  b.pathfinder.setGoal(null);
  const second = start(b, [50, 64, 50], 2).a;
  assert.equal(b.torikRoute.search, second);
  b.emit('path_reset', 'stuck');
  assert.ok(first.torikPace.why.startsWith('setGoal(null) <- core/test/route-reasons.test.js:'), first.torikPace.why);
  assert.equal(second.torikPace.why, 'stuck');
  const before = (pb.stats.dropReasons.stuck || { n: 0 }).n;
  sweep();
  assert.equal(pb.stats.dropReasons.stuck.n, before + 1);
  assert.ok(pb.stats.dropReasons[first.torikPace.why].n >= 1);
});
