const { test } = require('node:test'); const assert = require('node:assert/strict');
const { performance } = require('perf_hooks');
const pb = require('../src/bot/path-budget');
const flags = { core_path_budget: 'off', core_path_block_memo: 'off' };
const setFlags = f => { Object.assign(flags, f); pb.install({ readFlag: k => flags[k] }); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('the budget and the memo are on when nothing is set, and a set "off" stays off', async () => {
  let set = { core_path_budget: '"off"', core_path_block_memo: 'off' };
  assert.deepEqual(pb.install({ readFlag: k => set[k] ?? null }), { astar: true, movements: true, physics: true });
  const AStar = require('mineflayer-pathfinder/lib/astar');
  const node = (x, z) => ({ x, y: 0, z, hash: x + ',' + z, cost: 1 });
  const a = new AStar(node(0, 0), { getNeighbors: n => [node(n.x + 1, n.z), node(n.x, n.z + 1)] }, { isEnd: () => false, heuristic: () => 0 }, 5000, 5);
  a.compute(); a.compute();
  assert.deepEqual(pb.flags(), { budget: false, shared: true, memo: false, keep: true, lite: true, weight: 1 });
  assert.equal(pb.stats.skipped, 0, 'nothing skipped while off');
  set = {}; pb.install({ readFlag: k => set[k] ?? null }); a.compute(); a.compute();
  assert.deepEqual([pb.flags().budget, pb.flags().memo], [true, true]); assert.ok(pb.stats.skipped > 0, 'the second step of the same turn waits');
});

test('install patches the pathfinder once', () => {
  assert.deepEqual(pb.install({ readFlag: k => flags[k] }), { astar: false, movements: false, physics: false });
  assert.equal(require('mineflayer-pathfinder/lib/physics').prototype.torikMemo, true);
  assert.equal(require('mineflayer-pathfinder/lib/astar').prototype.compute.torikPaced, true);
  assert.equal(require('mineflayer-pathfinder').Movements.prototype.getBlock.torikMemo, true);
});

test('block memo: one build per position, height starts fresh each read, unloaded and odd positions not kept', () => {
  class M { constructor() { this.built = 0; }
    getBlock(pos, dx, dy, dz) {
      this.built++;
      const p = { x: pos.x + dx, y: pos.y + dy, z: pos.z + dz };
      if (p.y > 200) return { safe: false, physical: false, height: dy };   // unloaded: no position
      return { position: p, height: p.y + 1, shapes: [] };
    } }
  assert.equal(pb.patchMovements(M), true);
  const m = new M(), node = { x: 100, y: 64, z: -50 };
  m.getBlock(node, 1, 0, 0); m.getBlock(node, 1, 0, 0);
  assert.equal(m.built, 2, 'no memo outside a search slice');
  m.torikBlockMemo = { map: new Map(), x: undefined, z: undefined };
  const a = m.getBlock(node, 1, 0, 0), b = m.getBlock({ x: 101, y: 63, z: -50 }, 0, 1, 0);
  assert.equal(a, b, 'same position, same block'); assert.equal(m.built, 3);
  a.height += 1;
  assert.equal(m.getBlock(node, 1, 0, 0).height, 65, 'height back to the block\'s own');
  m.getBlock(node, 0, 300, 0); m.getBlock(node, 0, 300, 0); assert.equal(m.built, 5, 'unloaded blocks are not kept');
  m.getBlock({ x: 100.5, y: 64, z: -50 }, 0, 0, 0); m.getBlock({ x: 100.5, y: 64, z: -50 }, 0, 0, 0); assert.equal(m.built, 7, 'non-whole positions are not kept');
  m.getBlock(node, 900, 0, 0); m.getBlock(node, 900, 0, 0); assert.equal(m.built, 9, 'far from the first block: not kept');
  m.getBlock(node, -511, 0, 511); m.getBlock(node, -511, 0, 511); assert.equal(m.built, 10, 'edge of the window still kept');
});

// A real search on a small walled world: same path and cost with the memo, far fewer block builds.
function world() {
  const registry = require('prismarine-registry')('26.1');
  const Block = require('prismarine-block')(registry);
  const { Vec3 } = require('vec3');
  const state = n => registry.blocksByName[n].defaultState;
  const name = (x, y, z) => y < 64 ? 'stone' : (y <= 65 && ((x % 6 === 0 && z % 9 !== 4) || (z % 7 === 0 && x % 5 === 2)) ? 'stone' : 'air');
  let built = 0;
  const bot = { registry, version: '26.1', game: { minY: -64, height: 384, dimension: 'overworld' }, entities: {}, entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, effects: {} },
    inventory: { items: () => [], slots: [] }, pathfinder: { bestHarvestTool: () => null },
    blockAt(pos) { built++; const p = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)); const b = Block.fromStateId(state(name(p.x, p.y, p.z)), 1); b.position = p; return b; } };
  return { bot, built: () => built };
}
function search(w, budgetOff = true) {
  const { Movements, goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
  const m = new Movements(w.bot); m.canDig = false; m.allow1by1towers = false; m.allowParkour = false;
  const a = new AStar(new Move(1, 64, 1, 0, 0), m, new goals.GoalBlock(29, 64, 33), 10000, 5000);
  let r = a.compute(); while (r.status === 'partial') r = a.compute();
  return { status: r.status, cost: r.cost, path: r.path.map(p => `${p.x},${p.y},${p.z}`).join(' ') };
}
test('a real search finds the same path and cost with the block memo, building far fewer blocks', () => {
  setFlags({ core_path_budget: 'off', core_path_block_memo: 'off' });
  const w1 = world(); const plain = search(w1);
  setFlags({ core_path_block_memo: 'on' });
  const w2 = world(); const memo = search(w2);
  assert.equal(plain.status, 'success');
  assert.deepEqual(memo, plain);
  console.log(`# block builds: plain ${w1.built()}, with memo ${w2.built()}`);
  assert.ok(w2.built() * 3 < w1.built(), `memo ${w2.built()} vs plain ${w1.built()}`);
});

// Pacing, with a search that never ends (open grid, no goal).
function endless(timeout = 5000, tick = 40) {
  const AStar = require('mineflayer-pathfinder/lib/astar');
  const node = (x, z) => ({ x, y: 0, z, hash: x + ',' + z, cost: 1 });
  const movements = { getNeighbors: n => [node(n.x + 1, n.z), node(n.x - 1, n.z), node(n.x, n.z + 1), node(n.x, n.z - 1)] };
  return new AStar(node(0, 0), movements, { isEnd: () => false, heuristic: () => 0 }, timeout, tick);
}
const timed = a => { const t = performance.now(); const r = a.compute(); return { r, ms: performance.now() - t }; };

test('pacing off: every call searches its full slice, like before', () => {
  setFlags({ core_path_budget: 'off', core_path_block_memo: 'off' });
  const a = endless();
  assert.ok(timed(a).ms >= 39); assert.ok(timed(a).ms >= 39);
});

test('pacing on: catch-up steps reuse the last result; the next window gets a shared slice', async () => {
  setFlags({ core_path_budget: 'on', core_path_block_memo: 'on' });
  const a = endless();
  const first = timed(a);
  assert.ok(first.ms >= 39, `first slice keeps its 40 ms (${first.ms.toFixed(1)})`);
  assert.equal(first.r.status, 'partial');
  const skippedBefore = pb.stats.skipped;
  const again = timed(a);
  assert.ok(again.ms < 10, `catch-up step skipped (${again.ms.toFixed(1)} ms)`);
  assert.equal(again.r.status, 'partial'); assert.equal(pb.stats.skipped, skippedBefore + 1);
  for (let i = 0; i < 7; i++) a.compute();
  const forced = timed(a);
  assert.ok(forced.ms >= 1.5, 'after 8 skips in a row it searches anyway (no endless loop for a caller that loops)');
  await sleep(60);
  const paced = timed(a);
  assert.ok(paced.ms >= 18 && paced.ms < 36, `one searcher gets 20 ms (${paced.ms.toFixed(1)})`);
  assert.equal(a.tickTimeout, 40, 'tick timeout put back');
});

test('two searchers share the 20 ms', async () => {
  setFlags({ core_path_budget: 'on' });
  const a = endless(), b = endless();
  a.compute(); b.compute();
  await sleep(60);
  const ta = timed(a), tb = timed(b);
  assert.ok(ta.ms >= 8 && ta.ms < 26 && tb.ms >= 8 && tb.ms < 26, `${ta.ms.toFixed(1)} / ${tb.ms.toFixed(1)} ms`);
});

test('bots of several threads share the 20 ms: as long as the other thread says it is searching', async () => {
  setFlags({ core_path_budget: 'on' }); const list = new Int32Array(new SharedArrayBuffer(16)), other = n => { list[2] = n; list[3] = Date.now() & 0x7fffffff; };
  pb.shareWith(list, 0); await sleep(110); const a = endless(); a.compute(); assert.equal(list[0], 1, 'it says so itself'); await sleep(110);
  other(3); const shared = timed(a); assert.ok(shared.ms >= 4 && shared.ms < 14, `one of four gets 5 ms (${shared.ms.toFixed(1)})`); await sleep(110);
  const alone = timed(a); assert.ok(alone.ms >= 18 && alone.ms < 36, `the other thread is quiet again (${alone.ms.toFixed(1)})`); await sleep(60);
  setFlags({ core_path_budget: 'on', core_path_budget_shared: 'off' }); pb.install({ readFlag: k => flags[k] }); other(3); const off = timed(a); assert.ok(off.ms >= 18 && off.ms < 36, `switched off (${off.ms.toFixed(1)})`);
  delete flags.core_path_budget_shared; setFlags({}); pb.shareWith(null, 0);
});

test('waiting for a turn does not count toward the think timeout, up to 3x in real time', async () => {
  setFlags({ core_path_budget: 'off' });
  const plain = endless(300); plain.compute(); await sleep(400);
  assert.equal(plain.compute().status, 'timeout', 'before: real time counted');
  setFlags({ core_path_budget: 'on' });
  const a = endless(300); a.compute(); await sleep(400);
  assert.equal(a.compute().status, 'partial', 'paced: 40 ms searched, not timed out');
  assert.equal(a.startTime, a.torikPace.start, 'start time put back');
  const b = endless(100); b.compute(); await sleep(400);
  assert.equal(b.compute().status, 'timeout', 'more than 3x the timeout in real time still ends it');
});

test('straight-line checks: each block is built once per check while the memo is on', () => {
  class P {
    constructor() { this.built = 0; this.world = { getBlock: pos => { this.built++; return pos.y > 300 ? null : { name: 'stone', position: { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) } }; } }; }
    simulateUntil(n) { const out = []; for (let t = 0; t < n; t++) for (let x = 0; x < 3; x++) out.push(this.world.getBlock({ x: x + t * 0.1, y: 64.5, z: -3000000.2 })); return out; }
    canStraightLine(n) { return [this.simulateUntil(n), this.simulateUntil(n)]; }
    canStraightLineBetween() { return [this.world.getBlock({ x: 1, y: 301, z: 0 }), this.world.getBlock({ x: 1, y: 301, z: 0 })]; }
    canWalkJump() { this.world.getBlock({ x: 0, y: 64, z: 0 }); this.world.getBlock({ x: 5000, y: 64, z: 0 }); this.world.getBlock({ x: 5000, y: 64, z: 0 }); }
  }
  assert.equal(pb.patchPhysics(P), true); assert.equal(pb.patchPhysics(P), false, 'once');
  setFlags({ core_path_block_memo: 'off' });
  const p = new P(); p.canStraightLine(10); assert.equal(p.built, 60, 'off: every read builds a block, as before');
  setFlags({ core_path_block_memo: 'on' });
  const q = new P(), g = q.world.getBlock;
  const [a, b] = q.canStraightLine(10);
  assert.equal(q.built, 3, 'three cells, each built once, inside nested checks too');
  assert.equal(a[0], b[0]); assert.equal(a[0].position.z, -3000001);
  assert.equal(q.world.getBlock, g, 'the world reads blocks the normal way again afterwards');
  q.canStraightLine(1); assert.equal(q.built, 6, 'a new check starts a new memo');
  q.canStraightLineBetween(); assert.equal(q.built, 8, 'unloaded blocks are not kept');
  q.canWalkJump(); assert.equal(q.built, 11, 'blocks far from the first one are read the normal way');
  setFlags({ core_path_block_memo: 'off' });
});
