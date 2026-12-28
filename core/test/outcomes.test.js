// rc.95: where route-planning time goes (search outcomes) and the slice number plugins can key on.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const pb = require('../src/bot/path-budget');
pb.install({ readFlag: k => ({ core_path_budget: 'off', core_path_block_memo: 'on' })[k] });
const registry = require('prismarine-registry')('26.1');
const Chunk = require('prismarine-chunk')(registry);
function world(fill, name = 'Tester') {
  const cols = new Map(), key = (cx, cz) => `${cx},${cz}`;
  const col = (cx, cz) => { let c = cols.get(key(cx, cz)); if (!c) { c = new Chunk({ minY: -64, worldHeight: 384 }); cols.set(key(cx, cz), c); } return c; };
  fill((x, y, z, sid) => col(x >> 4, z >> 4).setBlockStateId(new Vec3(x & 15, y, z & 15), sid));
  const w = { getColumn: (cx, cz) => cols.get(key(cx, cz)) || null,
    getBlock(pos) { const c = this.getColumn(Math.floor(pos.x) >> 4, Math.floor(pos.z) >> 4); if (!c) return null;
      const b = c.getBlock(new Vec3(Math.floor(pos.x) & 15, Math.floor(pos.y), Math.floor(pos.z) & 15)); b.position = pos.floored(); return b; } };
  return Object.assign(new EventEmitter(), { username: name, registry, version: '26.1', world: w, game: { minY: -64, height: 384, dimension: 'overworld' }, entities: {},
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, effects: {} }, inventory: { items: () => [], slots: [] }, pathfinder: { bestHarvestTool: () => null },
    blockAt(p) { return w.getBlock(new Vec3(p.x, p.y, p.z)); } });
}
const stone = registry.blocksByName.stone.defaultState;
const floor = (set, n) => { for (let x = -2; x <= n; x++) for (let z = -2; z <= n; z++) set(x, 63, z, stone); };
const run = (bot, goal, timeout = 10000) => {
  const { Movements, goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
  const m = new Movements(bot);
  const a = new AStar(new Move(1, 64, 1, 0, 0), m, new goals.GoalBlock(...goal), timeout, 5);
  let r = a.compute(); while (r.status === 'partial') r = a.compute();
  return { r, m, a };
};

test('each finished search is counted by its result, CPU time, nodes and bot (rc.95)', () => {
  const before = JSON.parse(JSON.stringify(pb.stats.outcomes));
  const { r } = run(world(set => floor(set, 20), 'Alpha'), [15, 64, 15]);
  assert.equal(r.status, 'success');
  const o = pb.stats.outcomes.success;
  assert.equal(o.n, ((before.success || {}).n || 0) + 1);
  assert.ok(o.ms > 0 && o.nodes >= r.visitedNodes && o.dist > 0);
  assert.equal(pb.stats.byBot.Alpha.success, 1); assert.equal(pb.stats.byBot.Alpha.n, 1);
  // A goal off the floor, in the air: no path.
  const { r: r2 } = run(world(set => floor(set, 6), 'Alpha'), [40, 80, 40]);
  assert.ok(r2.status === 'noPath' || r2.status === 'timeout', r2.status);
  assert.equal(pb.stats.byBot.Alpha.n, 2);
  assert.equal(pb.stats.byBot.Alpha[r2.status], 1);
});

test('a search nobody asks about for 10 s counts as dropped, once (rc.95)', () => {
  const { Movements, goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
  const bot = world(set => floor(set, 60), 'Bravo'), m = new Movements(bot);
  const a = new AStar(new Move(1, 64, 1, 0, 0), m, new goals.GoalBlock(55, 64, 55), 10000, 0.01);
  const r = a.compute();
  assert.equal(r.status, 'partial');
  const { performance } = require('perf_hooks');
  pb.sweepSearches(performance.now() + 60000);
  assert.equal(pb.stats.byBot.Bravo.dropped, 1);
  pb.sweepSearches(performance.now() + 120000);
  assert.equal(pb.stats.byBot.Bravo.dropped, 1, 'counted once');
  assert.equal(pb.stats.byBot.Bravo.n, 1);
});

test('movements.torikSlice is a new number during each slice and 0 between slices (rc.95)', () => {
  const bot = world(set => floor(set, 30), 'Charlie');
  const { Movements, goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
  const m = new Movements(bot), seen = new Set();
  m.exclusionAreasStep.push(() => { seen.add(m.torikSlice); return 0; });
  const a = new AStar(new Move(1, 64, 1, 0, 0), m, new goals.GoalBlock(28, 64, 28), 10000, 0.05);
  let r = a.compute(), slices = 1;
  assert.equal(m.torikSlice, 0);
  while (r.status === 'partial') { r = a.compute(); slices++; assert.equal(m.torikSlice, 0); }
  assert.equal(r.status, 'success');
  assert.ok(!seen.has(0) && !seen.has(undefined), [...seen].slice(0, 5).join());
  assert.ok(seen.size > 1 && seen.size <= slices, `${seen.size} numbers over ${slices} slices`);
});
