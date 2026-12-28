const { test } = require('node:test'); const assert = require('node:assert/strict');
const pb = require('../src/bot/path-budget');
const flags = { core_path_budget: 'off', core_path_block_memo: 'off' };
const setFlags = f => { Object.assign(flags, f); pb.install({ readFlag: k => flags[k] }); };

test('best tool: once per block type while a slice runs, asked as before outside one (rc.93)', () => {
  let asked = 0;
  const bot = { pathfinder: { bestHarvestTool: b => { asked++; return b.type === 1 ? { type: 900 } : null; } } };
  assert.equal(pb.wrapBestTool(bot), true);
  assert.equal(pb.wrapBestTool(bot), false, 'wrapped once');
  const bt = bot.pathfinder.bestHarvestTool;
  bt({ type: 1 }); bt({ type: 1 });
  assert.equal(asked, 2, 'no memo outside a slice');
  bot.torikToolMemo = new Map();
  const a = bt({ type: 1 }), b = bt({ type: 1 }), c = bt({ type: 2 }), d = bt({ type: 2 });
  assert.equal(a, b); assert.equal(a.type, 900); assert.equal(c, null); assert.equal(d, null);
  assert.equal(asked, 4, 'once per type, a null answer kept too');
  bt({}); bt({});
  assert.equal(asked, 6, 'a block without a type is asked each time');
  bot.torikToolMemo = null; bt({ type: 1 });
  assert.equal(asked, 7, 'memo gone after the slice');
});

// A real search that has to dig through a stone wall around the goal, with mineflayer-pathfinder's
// own bestHarvestTool code over a small inventory: same path and cost, far fewer tool lookups.
function world() {
  const registry = require('prismarine-registry')('26.1');
  const Block = require('prismarine-block')(registry);
  const { Vec3 } = require('vec3');
  const state = n => registry.blocksByName[n].defaultState;
  const wall = (x, z) => (x === 20 || x === 30) && z >= 20 && z <= 30 || (z === 20 || z === 30) && x >= 20 && x <= 30;
  const name = (x, y, z) => y < 64 ? (y === 63 && (x + z) % 3 === 0 ? 'dirt' : 'stone') : (y <= 66 && wall(x, z) ? (y === 65 ? 'deepslate' : 'stone') : 'air');
  const item = n => ({ type: registry.itemsByName[n].id, name: n, count: 1 });
  const items = ['stick', 'cobblestone', 'wooden_shovel', 'stone_axe', 'iron_pickaxe', 'diamond_pickaxe', 'torch', 'bread'].map(item);
  let calls = 0;
  const bot = { registry, version: '26.1', game: { minY: -64, height: 384, dimension: 'overworld' }, entities: {}, entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, effects: {} },
    inventory: { items: () => items, slots: [] },
    blockAt(pos) { const p = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)); const b = Block.fromStateId(state(name(p.x, p.y, p.z)), 1); b.position = p; return b; } };
  // mineflayer-pathfinder 2.4.5's bestHarvestTool (index.js), with a call count.
  bot.pathfinder = { bestHarvestTool: block => {
    calls++;
    let fastest = Number.MAX_VALUE, bestTool = null;
    for (const tool of bot.inventory.items()) {
      const digTime = block.digTime(tool ? tool.type : null, false, false, false, [], bot.entity.effects);
      if (digTime < fastest) { fastest = digTime; bestTool = tool; }
    }
    return bestTool;
  } };
  return { bot, calls: () => calls };
}
function search(w) {
  const { Movements, goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
  const m = new Movements(w.bot); m.canDig = true; m.allow1by1towers = false; m.allowParkour = false;
  const a = new AStar(new Move(1, 64, 1, 0, 0), m, new goals.GoalBlock(25, 64, 25), 20000, 10000);
  let r = a.compute(); while (r.status === 'partial') r = a.compute();
  return { status: r.status, cost: r.cost, path: r.path.map(p => `${p.x},${p.y},${p.z}:${p.toBreak.length}`).join(' ') };
}
test('a real search that digs finds the same path and cost with the tool memo, with far fewer tool lookups (rc.93)', () => {
  setFlags({ core_path_budget: 'off', core_path_block_memo: 'off' });
  const w1 = world(); const plain = search(w1);
  setFlags({ core_path_block_memo: 'on' });
  const reads = pb.stats.toolReads;
  const w2 = world(); const memo = search(w2);
  assert.equal(plain.status, 'success');
  assert.ok(/:[1-9]/.test(plain.path), 'the route digs');
  assert.deepEqual(memo, plain);
  console.log(`# tool lookups: plain ${w1.calls()}, with memo ${w2.calls()} (${pb.stats.toolReads - reads} answered)`);
  assert.ok(w1.calls() > 20, `plain search asked ${w1.calls()} times`);
  assert.ok(w2.calls() * 5 < w1.calls(), `memo ${w2.calls()} vs plain ${w1.calls()}`);
  assert.ok(!w2.bot.torikToolMemo, 'memo dropped after each slice');
  assert.equal(w2.bot.pathfinder.bestHarvestTool.torikMemo, true);
  assert.equal(w1.bot.pathfinder.bestHarvestTool.torikMemo, undefined, 'not wrapped while the memo is off');
});

test("a slice inside another keeps the outer slice's memo (rc.93)", () => {
  setFlags({ core_path_block_memo: 'on' });
  const w = world(), outer = new Map();
  w.bot.torikToolMemo = outer;
  const r = search(w);
  assert.equal(r.status, 'success');
  assert.equal(w.bot.torikToolMemo, outer);
  setFlags({ core_path_block_memo: 'off' });
});
