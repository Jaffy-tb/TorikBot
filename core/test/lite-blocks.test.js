// rc.95: light blocks for the route search: the same answers as whole blocks, without the chunk reads it never uses.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const pb = require('../src/bot/path-budget');
const flags = { core_path_budget: 'off', core_path_block_memo: 'on' };
const setFlags = f => { Object.assign(flags, f); pb.install({ readFlag: k => flags[k] }); };
setFlags({});

const registry = require('prismarine-registry')('26.1');
const Chunk = require('prismarine-chunk')(registry);
const state = (name, props) => {
  const b = registry.blocksByName[name];
  if (!props) return b.defaultState;
  for (let s = b.minStateId; s <= b.maxStateId; s++) {
    const Block = require('prismarine-block')(registry), blk = Block.fromStateId(s, 0), p = blk.getProperties();
    if (Object.entries(props).every(([k, v]) => String(p[k]) === String(v))) return s;
  }
  throw new Error(`no state ${name} ${JSON.stringify(props)}`);
};
// A world of real chunk columns, read the way mineflayer reads it (WorldSync.getBlock).
function world(fill, events = true) {
  const cols = new Map(), key = (cx, cz) => `${cx},${cz}`;
  const col = (cx, cz) => { let c = cols.get(key(cx, cz)); if (!c) { c = new Chunk({ minY: -64, worldHeight: 384 }); cols.set(key(cx, cz), c); } return c; };
  const set = (x, y, z, sid) => col(x >> 4, z >> 4).setBlockStateId(new Vec3(x & 15, y, z & 15), sid);
  fill(set, col);
  let built = 0;
  const w = { getColumn: (cx, cz) => cols.get(key(cx, cz)) || null,
    getBlock(pos) { const c = this.getColumn(Math.floor(pos.x) >> 4, Math.floor(pos.z) >> 4); if (!c) return null; built++;
      const b = c.getBlock(new Vec3(Math.floor(pos.x) & 15, Math.floor(pos.y), Math.floor(pos.z) & 15)); b.position = pos.floored(); return b; } };
  const bot = Object.assign(events ? new EventEmitter() : {}, { registry, version: '26.1', world: w, game: { minY: -64, height: 384, dimension: 'overworld' }, entities: {},
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, effects: {} }, inventory: { items: () => [], slots: [] }, pathfinder: { bestHarvestTool: () => null },
    blockAt(p) { return w.getBlock(new Vec3(p.x, p.y, p.z)); } });
  return { bot, set, built: () => built };
}
const SAMPLES = [
  ['stone'], ['air'], ['water'], ['lava'], ['oak_fence'], ['oak_fence_gate', { open: false, facing: 'north' }], ['oak_fence_gate', { open: true, facing: 'east' }],
  ['oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight' }], ['oak_stairs', { facing: 'east', half: 'top', shape: 'outer_left' }],
  ['oak_slab', { type: 'bottom' }], ['oak_slab', { type: 'top' }], ['ladder', { facing: 'south' }], ['vine'], ['white_carpet'], ['snow', { layers: 3 }],
  ['sand'], ['gravel'], ['chest', { facing: 'west' }], ['oak_leaves'], ['cobweb'], ['soul_sand'], ['iron_bars'], ['glass_pane'], ['torch'], ['farmland'],
  ['dirt_path'], ['cactus'], ['deepslate_diamond_ore'], ['bedrock'], ['short_grass'], ['sugar_cane'], ['oak_door', { half: 'lower', open: false }], ['scaffolding']
].filter(([n]) => registry.blocksByName[n]);

test('every kind of block: the same type, shape, dig time and pathfinder flags as a whole block (rc.95)', () => {
  const { Movements } = require('mineflayer-pathfinder');
  assert.equal(Movements.prototype.getBlock.liteOk, true, 'the pathfinder getBlock is the one the light read copies');
  const w = world(set => { SAMPLES.forEach(([n, p], i) => set(i * 3, 64, 5, state(n, p))); set(0, 64, -3, state('stone')); });
  const m = new Movements(w.bot); m.blocksToAvoid.add(registry.blocksByName.cactus.id);
  const orig = Movements.prototype.getBlock.original;
  const before = pb.stats.liteBuilt;
  const toolTypes = [null, registry.itemsByName.diamond_pickaxe.id, registry.itemsByName.iron_shovel.id, registry.itemsByName.diamond_axe.id];
  SAMPLES.forEach(([n], i) => {
    const node = { x: i * 3 - 1, y: 63, z: 5 };
    const full = orig.call(m, node, 1, 1, 0);
    m.torikBlockMemo = { map: new Map(), x: undefined, z: undefined };
    const lite = m.getBlock(node, 1, 1, 0);
    m.torikBlockMemo = null;
    assert.notEqual(lite, full);
    for (const k of ['type', 'name', 'stateId', 'metadata', 'boundingBox', 'hardness', 'diggable', 'material', 'transparent', 'climbable', 'safe', 'physical', 'replaceable', 'liquid', 'height', 'canFall', 'openable'])
      assert.deepEqual(lite[k], full[k], `${n}: ${k}`);
    assert.deepEqual(lite.shapes, full.shapes, `${n}: shapes`);
    assert.deepEqual(lite.harvestTools, full.harvestTools, `${n}: harvestTools`);
    assert.deepEqual(lite.position, full.position, `${n}: position`); assert.ok(lite.position instanceof Vec3);
    assert.deepEqual(lite.getProperties(), full.getProperties(), `${n}: properties`);
    assert.deepEqual(Object.keys(lite).filter(k => k !== "torikHeight"), Object.keys(full), `${n}: the same fields in the same order`);
    for (const t of toolTypes) assert.equal(lite.digTime(t, false, false, false, [], {}), full.digTime(t, false, false, false, [], {}), `${n}: dig time with ${t}`);
  });
  assert.equal(pb.stats.liteBuilt - before, SAMPLES.length, 'every one made light');
  // Not loaded: the pathfinder's own answer (no position, height = dy), not kept.
  m.torikBlockMemo = { map: new Map(), x: undefined, z: undefined };
  const far = m.getBlock({ x: 5000, y: 64, z: 5000 }, 0, 2, 0);
  assert.equal(far.position, undefined); assert.equal(far.height, 2); assert.equal(far.safe, false);
  m.torikBlockMemo = null;
});

test('the same paths and costs with light blocks, and fewer chunk reads (rc.95)', () => {
  const { Movements, goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
  const fill = set => {
    const stone = state('stone'), water = state('water'), slab = state('oak_slab', { type: 'bottom' }), fence = state('oak_fence');
    for (let x = -4; x <= 44; x++) for (let z = -4; z <= 44; z++) {
      for (let y = 58; y <= 63; y++) set(x, y, z, stone);
      if ((x % 6 === 0 && z % 9 !== 4) || (z % 7 === 0 && x % 5 === 2)) { set(x, 64, z, stone); set(x, 65, z, stone); }
      else if (x % 11 === 3 && z % 3 === 1) set(x, 64, z, slab);
      else if (x % 13 === 7 && z % 4 === 2) set(x, 64, z, fence);
      else if (x % 17 === 9 && z % 5 === 0) set(x, 63, z, water);
    }
  };
  const run = lite => {
    setFlags({ core_path_lite_blocks: lite ? 'on' : 'off', core_path_memo_keep: 'off' });
    const w = world(fill), m = new Movements(w.bot); m.canDig = true; m.allow1by1towers = false; m.allowParkour = true;
    const out = [];
    for (const goal of [[29, 64, 33], [40, 64, 2], [3, 64, 41]]) {
      const a = new AStar(new Move(1, 64, 1, 0, 0), m, new goals.GoalBlock(...goal), 10000, 5);
      let r = a.compute(); while (r.status === 'partial') r = a.compute();
      out.push({ status: r.status, cost: r.cost, path: r.path.map(p => `${p.x},${p.y},${p.z}`).join(' ') });
    }
    return { out, built: w.built() };
  };
  const whole = run(false), lite = run(true);
  assert.equal(whole.out[0].status, 'success');
  assert.deepEqual(lite.out, whole.out);
  console.log(`# whole blocks read from the chunks: ${whole.built}, with light blocks: ${lite.built}`);
  assert.ok(lite.built * 10 < whole.built, `${lite.built} vs ${whole.built}`);
  delete flags.core_path_lite_blocks; delete flags.core_path_memo_keep; setFlags({});
});

test('a pathfinder whose getBlock is different keeps whole blocks (rc.95)', () => {
  class M { constructor() { this.bot = world(() => {}).bot; } getBlock(pos, dx, dy, dz) { return { position: { x: pos.x + dx, y: pos.y + dy, z: pos.z + dz }, height: 0, shapes: [] }; } }
  assert.equal(pb.patchMovements(M), true);
  assert.equal(M.prototype.getBlock.liteOk, false);
  const m = new M(); m.torikBlockMemo = { map: new Map(), x: undefined, z: undefined };
  const b = m.getBlock({ x: 1, y: 64, z: 1 }, 0, 0, 0);
  assert.deepEqual(b.position, { x: 1, y: 64, z: 1 }); assert.equal(Object.getPrototypeOf(b), Object.prototype);
});

test('core_path_lite_blocks = "off" reads whole blocks again (rc.95)', () => {
  const { Movements, goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
  setFlags({ core_path_lite_blocks: 'off' });
  const w = world(set => { for (let x = -2; x <= 12; x++) for (let z = -2; z <= 12; z++) set(x, 63, z, state('stone')); });
  const m = new Movements(w.bot);
  const a = new AStar(new Move(1, 64, 1, 0, 0), m, new goals.GoalBlock(9, 64, 9), 10000, 5);
  const before = pb.stats.liteBuilt; let r = a.compute(); while (r.status === 'partial') r = a.compute();
  assert.equal(r.status, 'success'); assert.equal(pb.flags().lite, false);
  assert.equal(pb.stats.liteBuilt, before, 'no light blocks');
  delete flags.core_path_lite_blocks; setFlags({});
});
