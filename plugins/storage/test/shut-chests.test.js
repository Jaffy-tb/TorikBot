// 1.29.16: a chest that doesn't open comes last for a few minutes. Live (2026-12-30) a whole crew went on trying the one
// nearest Drop-Off chest, which had a block of the floor above on its lid, and never the other five.
const { fakeCtx } = require('./helpers/host');
const { test } = require('node:test'); const assert = require('node:assert/strict');
const stub = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const chest = (id, x, role = 'dropoff', extra = {}) => ({ id, x, y: 64, z: 0, role, enabled: 1, name: `chest ${id}`, ...extra });
let chests = [], scan = async () => ({ items: 0 }), online = 'online'; const tried = [];
stub('../src/storage/chest-registry', { list: () => chests.slice(), recordDetectedName: id => chests.find(c => c.id === id), updateScan() {} });
stub('../src/storage/inventory-index', { replaceChestContents() {}, changed() {}, locations: () => [], boxes: () => [] });
stub('../src/host/logger', { log() {} }); stub('../src/host/connection', { getBot: () => bot, getState: () => ({ status: online }) });
stub('../src/host/database', { prepare: () => ({ get: () => undefined, all: () => [] }), transaction: fn => fn }); stub('../src/automation/food', { checkpoint: async () => {} });
stub('../src/bot/chest-interaction', { scanChest: async (b, c) => { tried.push(c.id); return scan(c); }, discoverContainers: async () => ({}) });
stub('../src/automation/batch-sort', { runBatch: async (b, c) => { tried.push(c.id); return { picked: 0, moved: 0, remaining: 0 }; } });
const bot = { entity: { position: { x: 0, y: 64, z: 0 } }, pathfinder: {} };
const shut = require('../src/storage/shut-chests'), api = require('../src/plugin/shared'), at = { entity: { position: { x: 0, y: 64, z: 0 } } };
const fresh = list => { chests = list; shut._shut.clear(); tried.length = 0; };

test('the next Drop-Off chest takes over from one that did not open, also from the named one', () => {
  fresh([chest(1, 1), chest(2, 5), chest(3, 9), chest(9, 0, 'storage')]); assert.equal(api.dropoffChest(at).id, 1);
  api.didntOpen({ id: 1, x: 1, y: 64, z: 0 }, 'no answer'); assert.equal(api.dropoffChest(at).id, 2); api.didntOpen(chests[1]); assert.equal(api.dropoffChest(at).id, 3);
  api.didntOpen(chests[2]); assert.equal(api.dropoffChest(at).id, 1, 'with none left the nearest is tried again');
  api.opened(chests[2]); assert.equal(api.dropoffChest(at).id, 3);
  fresh([chest(1, 1), chest(2, 5, 'dropoff', { detected_name: 'dumpchest' })]); assert.equal(api.dropoffChest(at).id, 2); api.didntOpen(chests[1]); assert.equal(api.dropoffChest(at).id, 1);
  assert.equal(api.dropoffChest(at, undefined, { skip: new Set([1]) }).id, 2); assert.equal(api.dropoffChest(at, undefined, { skip: new Set([1, 2]) }), null);
});
test('after a few minutes it gets another try', () => {
  fresh([chest(1, 1), chest(2, 5)]); shut.note(chests[0], '', 0); assert.equal(api.dropoffChest(at).id, 1);
});
test('a pass over the Drop-Off chests leaves it alone and says which one it was', async () => {
  const { sortAllDropoffs } = require('../src/automation/sorting-engine'); fresh([chest(1, 1), chest(2, 5), chest(3, 9), chest(9, 0, 'storage')]); shut.note(chests[1], 'did not open');
  const r = await sortAllDropoffs({}); assert.deepEqual(tried, [1, 3]); assert.match(r.message, /left alone for now, as it didn't open: chest 2/);
  tried.length = 0; await sortAllDropoffs({ chestIds: [2] }); assert.deepEqual(tried, [2], 'asked for by name it is tried');
  fresh([chest(1, 1), chest(9, 0, 'storage')]); shut.note(chests[0]); await sortAllDropoffs({}); assert.deepEqual(tried, [1], 'the only one is tried too');
});
test('the scan of all chests goes on past one that does not open and names it', async () => {
  const { scanAll } = require('../src/storage/chest-scanner'); fresh([chest(1, 1), chest(2, 5), chest(3, 9, 'storage'), chest(4, 12, 'storage')]); shut.note(chests[0]);
  scan = async c => { if (c.id === 2) throw Error('Container chest 2 (#2) did not open'); return { items: [], slotCount: 27 }; };
  const r = await scanAll(); assert.deepEqual(tried, [2, 3, 4, 1], 'the one that was shut comes last'); assert.equal(r.scanned, 3); assert.equal(r.failed, 1); assert.match(r.message, /1 failed: chest 2 \(#2\)/);
});
test('what keeps a chest shut: a whole block on either half, not glass, slabs, stairs or a chest', () => {
  const p = (x, y = 64) => ({ x, y, offset: (a, b) => p(x + a, y + b) }), full = [[0, 0, 0, 1, 1, 1]]; let top = {};
  const on = b => { top = b; return shut.lid(q => q.y === 65 && q.x === 1 ? top : { name: 'air', shapes: [], position: q }, [{ name: 'chest', position: p(0) }, { name: 'chest', position: p(1) }]); };
  assert.equal(on({ name: 'cobbled_deepslate', shapes: full }).name, 'cobbled_deepslate'); assert.equal(on({ name: 'glass', shapes: full }), null); assert.equal(on({ name: 'stone_slab', shapes: [[0, 0, 0, 1, .5, 1]] }), null);
  assert.ok(on({ name: 'stone_slab', shapes: full, getProperties: () => ({ type: 'double' }) })); assert.equal(on({ name: 'chest', shapes: [[.06, 0, .06, .94, .875, .94]] }), null);
  assert.equal(shut.lid(() => ({ name: 'stone', shapes: full }), [{ name: 'barrel', position: p(0) }]), null, 'a barrel opens anywhere');
});
