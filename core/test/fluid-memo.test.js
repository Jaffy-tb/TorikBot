const { test } = require('node:test'); const assert = require('node:assert/strict'); const path = require('node:path');
// rc.86: chunk sections remember which block states are fluids; the counts must not change.
const file = require.resolve('prismarine-chunk/src/pc/common/PaletteChunkSection', { paths: [path.dirname(require.resolve('mineflayer'))] });
const originalFactory = require(file);
const memo = require('../src/bot/fluid-memo');
let registry = null, Block = null; try { registry = require('minecraft-data')('26.1'); Block = require('prismarine-block')('26.1'); } catch {}
const skip = !Block && 'minecraft-data 26.1 not installed';

test('install wraps the section factory once; chunk classes made afterwards remember fluids', { skip }, () => {
  assert.equal(memo.install(), true); assert.equal(memo.install(), false, 'once');
  assert.notEqual(require(file), originalFactory);
  const Chunk = require('prismarine-chunk')('26.1');
  assert.equal(Chunk.section.prototype.set.torikFluidMemo, true);
});

test('the same solid and fluid counts and blocks as the original, for any mix of changes', { skip }, () => {
  const A = originalFactory(Block), B = require(file)(Block);
  assert.equal(B.prototype.set.torikFluidMemo, true); assert.equal(A.prototype.set.torikFluidMemo, undefined);
  const by = n => registry.blocksByName[n], all = b => Array.from({ length: b.maxStateId - b.minStateId + 1 }, (_, i) => b.minStateId + i);
  const states = [0, 0, by('stone').defaultState, by('dirt').defaultState, ...all(by('water')).slice(0, 4), ...all(by('lava')).slice(0, 2), by('seagrass').defaultState, by('kelp').defaultState, ...all(by('oak_stairs')).slice(0, 12)];
  assert.ok(states.some(s => Block.fromStateId(s).isWaterlogged), 'the mix has waterlogged blocks');
  const a = new A({ hasFluidCount: true }), b = new B({ hasFluidCount: true });
  let seed = 2463534242; const rnd = n => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed % n; };
  for (let i = 0; i < 20000; i++) {
    const pos = { x: rnd(16), y: rnd(16), z: rnd(16) }, s = states[rnd(states.length)];
    a.set(pos, s); b.set(pos, s);
    if (i % 1000 === 0) assert.deepEqual([b.solidBlockCount, b.fluidCount], [a.solidBlockCount, a.fluidCount], `after ${i} changes`);
  }
  assert.deepEqual([b.solidBlockCount, b.fluidCount], [a.solidBlockCount, a.fluidCount]);
  assert.ok(a.fluidCount > 100 && a.solidBlockCount > a.fluidCount, `the mix had fluids (${a.fluidCount}) and solids (${a.solidBlockCount})`);
  for (let i = 0; i < 4096; i++) assert.equal(b.data.get(i), a.data.get(i));
  const sectionWithout = new B({ hasFluidCount: false }); sectionWithout.set({ x: 0, y: 0, z: 0 }, by('water').minStateId);
  assert.equal(sectionWithout.fluidCount, 0, 'no fluid count before 26.1');
});

test('a section whose set() is not the known code is left alone', () => {
  class S { set (pos, id) { this.x = id; } }
  const before = S.prototype.set;
  assert.equal(memo.patchSection(S, { fromStateId: () => ({ name: 'water' }) }), false);
  assert.equal(S.prototype.set, before);
});

test('rc.90: core_fluid_memo off runs the original set(), with the same counts', { skip }, () => {
  const sw = require('../src/utils/core-switches');
  const A = originalFactory(Block), B = require(file)(Block);
  const a = new A({ hasFluidCount: true }), b = new B({ hasFluidCount: true });
  const water = registry.blocksByName.water.minStateId, stone = registry.blocksByName.stone.defaultState;
  const spy = Block.fromStateId; let built = 0; Block.fromStateId = function (...x) { built++; return spy.apply(this, x); };
  sw.on.fluidMemo = false;
  try {
    for (const [i, s] of [water, stone, water, 0, water].entries()) { a.set({ x: i, y: 0, z: 0 }, s); b.set({ x: i, y: 0, z: 0 }, s); }
    assert.ok(built > 0, 'the original builds Blocks');
    assert.deepEqual([b.solidBlockCount, b.fluidCount], [a.solidBlockCount, a.fluidCount]);
  } finally { sw.on.fluidMemo = true; Block.fromStateId = spy; }
  b.set({ x: 9, y: 0, z: 0 }, water); a.set({ x: 9, y: 0, z: 0 }, water);
  assert.deepEqual([b.solidBlockCount, b.fluidCount], [a.solidBlockCount, a.fluidCount], 'switching back keeps the counts');
});
