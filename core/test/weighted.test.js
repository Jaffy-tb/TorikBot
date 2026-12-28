// rc.96: weighted route search (setting core_path_weight).
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const pb = require('../src/bot/path-budget');
const cfg = { core_path_budget: 'off', core_path_block_memo: 'on' };
pb.install({ readFlag: k => cfg[k] });
const registry = require('prismarine-registry')('26.1');
const Chunk = require('prismarine-chunk')(registry);
const { Movements, goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
const stone = registry.blocksByName.stone.defaultState, pick = registry.itemsByName.netherite_pickaxe.id;
// Solid stone from y 40 to 80 with a 2-block air pocket for the bot at 1,64,1: every step digs.
function stoneBot(name, open = false) {
  const cols = new Map(), key = (cx, cz) => `${cx},${cz}`;
  const col = (cx, cz) => { let c = cols.get(key(cx, cz)); if (!c) { c = new Chunk({ minY: -64, worldHeight: 384 }); cols.set(key(cx, cz), c); } return c; };
  for (let x = -16; x < 48; x++) for (let z = -16; z < 48; z++) for (let y = 40; y <= (open ? 63 : 80); y++) col(x >> 4, z >> 4).setBlockStateId(new Vec3(x & 15, y, z & 15), stone);
  if (!open) for (const y of [64, 65]) col(0, 0).setBlockStateId(new Vec3(1, y, 1), 0);
  if (open) for (let z = -10; z <= 12; z++) for (const y of [64, 65, 66]) col(0, z >> 4).setBlockStateId(new Vec3(8, y, z & 15), stone);   // a wall to walk around
  const w = { getColumn: (cx, cz) => cols.get(key(cx, cz)) || null,
    getBlock(pos) { const c = this.getColumn(Math.floor(pos.x) >> 4, Math.floor(pos.z) >> 4); if (!c) return null;
      const b = c.getBlock(new Vec3(Math.floor(pos.x) & 15, Math.floor(pos.y), Math.floor(pos.z) & 15)); b.position = pos.floored(); return b; } };
  return Object.assign(new EventEmitter(), { username: name, registry, version: '26.1', world: w, game: { minY: -64, height: 384, dimension: 'overworld' }, entities: {},
    entity: { position: new Vec3(1.5, 64, 1.5), onGround: true, effects: {} }, inventory: { items: () => [], slots: [] },
    pathfinder: { bestHarvestTool: () => ({ type: pick, nbt: null }), setGoal() {}, setMovements() {} },
    blockAt(p) { return w.getBlock(new Vec3(p.x, p.y, p.z)); } });
}
const search = (b, goal, canDig = true) => { const m = new Movements(b); m.canDig = canDig; return new AStar(new Move(1, 64, 1, 0, 0), m, goal, 60000, 60000); };
const finish = (a, step) => { let r; do r = step(a); while (r.status === 'partial'); return r; };
const summary = r => ({ status: r.status, cost: r.cost, visited: r.visitedNodes, path: r.path.map(p => `${p.x},${p.y},${p.z}`).join(' ') });

test('the copied loop with weight 1 finds exactly what mineflayer-pathfinder\'s own loop finds (rc.96)', () => {
  assert.equal(AStar.prototype.compute.weightedOk, true, 'the A* source matches the one the loop was copied from');
  for (const [b, goal, dig] of [[stoneBot('Kilo'), new goals.GoalNear(9, 64, 1, 1), true], [stoneBot('Lima', true), new goals.GoalBlock(14, 64, 2), false]]) {
    const own = summary(finish(search(b, goal, dig), a => AStar.prototype.compute.original.call(a)));
    const copied = summary(finish(search(b, goal, dig), a => pb.computeWeighted.call(a, 1)));
    assert.equal(own.status, 'success');
    assert.deepEqual(copied, own);
  }
});

test('weight 2 looks at far fewer nodes digging through stone, and its route costs at most twice the best (rc.96)', () => {
  const b = stoneBot('Mike'), goal = new goals.GoalNear(9, 64, 1, 1);
  const best = finish(search(b, goal), a => AStar.prototype.compute.original.call(a));
  cfg.core_path_weight = '2'; pb.install({ readFlag: k => cfg[k] });
  const slices = pb.stats.weightedSlices;
  const w2 = finish(search(b, goal), a => a.compute());
  delete cfg.core_path_weight; pb.install({ readFlag: k => cfg[k] });
  assert.equal(pb.flags().weight, 2);
  assert.ok(pb.stats.weightedSlices > slices, 'ran the weighted loop');
  assert.equal(w2.status, 'success');
  assert.ok(w2.cost <= 2 * best.cost + 1e-9, `${w2.cost} vs best ${best.cost}`);
  console.log(`  stone, goal 8 away: weight 1 visited ${best.visitedNodes} nodes, cost ${best.cost.toFixed(1)}; weight 2 visited ${w2.visitedNodes}, cost ${w2.cost.toFixed(1)}`);
  assert.ok(w2.visitedNodes * 2 < best.visitedNodes, `weight 2 visited ${w2.visitedNodes}, weight 1 visited ${best.visitedNodes}`);
  const w1 = finish(search(b, goal), a => a.compute());
  assert.equal(pb.flags().weight, 1);
  assert.equal(w1.visitedNodes, best.visitedNodes, 'back to the plain search once the setting is gone');
});

test('the setting is read as a number from 1 to 5; anything else is 1 (rc.96)', () => {
  for (const [v, w] of [[undefined, 1], [null, 1], ['', 1], ['abc', 1], ['0.5', 1], ['1', 1], ['2', 2], ['"3"', 3], [' 1.5 ', 1.5], ['9', 5], ['off', 1]]) assert.equal(pb.weightOf(v), w, String(v));
});

test('routes that can\'t dig (everything but gathering) keep the plain search with the weight set (rc.96)', () => {
  const b = stoneBot('November', true), goal = new goals.GoalBlock(14, 64, 2);
  const plain = finish(search(b, goal, false), a => AStar.prototype.compute.original.call(a));
  cfg.core_path_weight = '3'; pb.install({ readFlag: k => cfg[k] });
  const slices = pb.stats.weightedSlices;
  const r = finish(search(b, goal, false), a => a.compute());
  delete cfg.core_path_weight; pb.install({ readFlag: k => cfg[k] });
  assert.equal(pb.stats.weightedSlices, slices, 'no weighted slice');
  assert.deepEqual(summary(r), summary(plain));
});
