const { test } = require('node:test'); const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const pb = require('../src/bot/path-budget');
const flags = { core_path_budget: 'off', core_path_block_memo: 'on' };
const setFlags = f => { Object.assign(flags, f); pb.install({ readFlag: k => flags[k] }); };

// A Movements stand-in that counts builds; its blocks carry a position like the pathfinder's.
function fakeMoves(bot) {
  class M { constructor() { this.bot = bot; this.built = 0; this.world = new Map(); }
    getBlock(pos, dx, dy, dz) {
      this.built++;
      const p = { x: pos.x + dx, y: pos.y + dy, z: pos.z + dz };
      if (p.y > 300) return { safe: false, physical: false, height: dy };   // unloaded
      return { position: p, height: p.y + 1, shapes: [], type: this.world.get(`${p.x},${p.y},${p.z}`) ?? 1 };
    } }
  assert.equal(pb.patchMovements(M), true);
  return new M();
}
// One search slice as computePaced runs it: the memo is set, the reads happen, the memo is unset.
function slice(m, reads) { m.torikBlockMemo = pb.memoFor(m); try { return reads.map(([x, y, z]) => m.getBlock({ x, y, z }, 0, 0, 0)); } finally { m.torikBlockMemo = null; } }
const BASE = [-3000000, 64, -5000000];
const around = (n = 4) => { const out = []; for (let dx = 0; dx < n; dx++) for (let dz = 0; dz < n; dz++) out.push([BASE[0] + dx, BASE[1], BASE[2] + dz]); return out; };

test('kept memo: blocks are built once across slices and searches until the world changes them (rc.94)', () => {
  const bot = new EventEmitter(), m = fakeMoves(bot), pts = around(4);
  slice(m, pts); assert.equal(m.built, 16);
  const again = slice(m, pts); assert.equal(m.built, 16, 'second slice: all kept');
  assert.equal(again[0].type, 1);
  // The server changes one block: only that one is built again, and the new state is seen.
  m.world.set(`${pts[5][0]},${pts[5][1]},${pts[5][2]}`, 7);
  bot.emit('blockUpdate', { position: new Vec3(...pts[5]) }, { position: new Vec3(...pts[5]) });
  const after = slice(m, pts); assert.equal(m.built, 17); assert.equal(after[5].type, 7);
  // A chunk column unloads: its blocks are built again, the rest are kept.
  const cx = Math.floor(pts[0][0] / 16), cz = Math.floor(pts[0][2] / 16);
  const inCol = pts.filter(p => Math.floor(p[0] / 16) === cx && Math.floor(p[2] / 16) === cz).length;
  bot.emit('chunkColumnUnload', new Vec3(cx * 16, 0, cz * 16));
  slice(m, pts); assert.equal(m.built, 17 + inCol, `${inCol} blocks in that column rebuilt`);
  bot.emit('chunkColumnLoad', new Vec3((cx + 5) * 16, 0, cz * 16));   // a column it holds nothing in
  slice(m, pts); assert.equal(m.built, 17 + inCol, 'an unrelated column changes nothing');
  bot.emit('respawn');
  slice(m, pts); assert.equal(m.built, 33 + inCol, 'respawn: all rebuilt');
});

test('kept memo: height starts fresh, unloaded blocks are not kept, far reads move the window (rc.94)', () => {
  const bot = new EventEmitter(), m = fakeMoves(bot), p = around(1)[0];
  const [a] = slice(m, [p]); a.height += 1;
  const [b] = slice(m, [p]); assert.equal(b, a); assert.equal(b.height, p[1] + 1);
  slice(m, [[p[0], 400, p[2]]]); slice(m, [[p[0], 400, p[2]]]); assert.equal(m.built, 3, 'unloaded: built each time');
  slice(m, [[p[0] + 2000, 64, p[2]]]); assert.equal(m.built, 4);
  slice(m, [[p[0] + 2000, 64, p[2]]]); assert.equal(m.built, 4, 'kept in the new window');
  slice(m, [p]); assert.equal(m.built, 5, 'the old window was let go');
});

test('kept memo: at most MEMO_CAP blocks, emptied when unused, dropped when the connection ends (rc.94)', () => {
  const bot = new EventEmitter(), m = fakeMoves(bot);
  const many = []; for (let i = 0; i <= pb.MEMO_CAP; i++) many.push([BASE[0] + (i % 200), 64 + Math.floor(i / 40000), BASE[2] + Math.floor(i / 200)]);
  slice(m, many);
  assert.ok(m.torikMemo.map.size <= pb.MEMO_CAP, `${m.torikMemo.map.size} kept`);
  const built = m.built; slice(m, [many[many.length - 1]]); assert.equal(m.built, built, 'the newest block is still kept');
  m.torikMemo.used = Date.now() - pb.MEMO_STALE_MS - 1;
  pb.sweep(Date.now());
  assert.equal(m.torikMemo.map.size, 0, 'unused for a minute: emptied');
  slice(m, [many[0]]); assert.equal(m.torikMemo.map.size, 1, 'used again: kept again');
  bot.emit('end');
  assert.equal(m.torikMemo.map.size, 0, 'connection ended: emptied');
});

test('a bot without events keeps the old one-slice memo (rc.94)', () => {
  const m = fakeMoves({}), pts = around(2);
  slice(m, pts); slice(m, pts); assert.equal(m.built, 8, 'nothing kept between slices');
  m.torikBlockMemo = pb.memoFor(m); m.getBlock({ x: pts[0][0], y: 64, z: pts[0][2] }, 0, 0, 0); m.getBlock({ x: pts[0][0], y: 64, z: pts[0][2] }, 0, 0, 0); m.torikBlockMemo = null;
  assert.equal(m.built, 9, 'within one slice: built once');
});

// Real searches on a world that changes between them: same paths and costs as without the memo.
function world(events) {
  const registry = require('prismarine-registry')('26.1');
  const Block = require('prismarine-block')(registry);
  const state = n => registry.blocksByName[n].defaultState;
  const walls = new Map();
  const name = (x, y, z) => { const k = `${x},${y},${z}`; if (walls.has(k)) return walls.get(k); return y < 64 ? 'stone' : (y <= 65 && ((x % 6 === 0 && z % 9 !== 4) || (z % 7 === 0 && x % 5 === 2)) ? 'stone' : 'air'); };
  let built = 0;
  const bot = Object.assign(events ? new EventEmitter() : {}, { registry, version: '26.1', game: { minY: -64, height: 384, dimension: 'overworld' }, entities: {}, entity: { position: new Vec3(0.5, 64, 0.5), onGround: true, effects: {} },
    inventory: { items: () => [], slots: [] }, pathfinder: { bestHarvestTool: () => null },
    blockAt(pos) { built++; const p = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)); const b = Block.fromStateId(state(name(p.x, p.y, p.z)), 1); b.position = p; return b; } });
  const set = (x, y, z, n) => { walls.set(`${x},${y},${z}`, n); if (events) bot.emit('blockUpdate', { position: new Vec3(x, y, z) }, { position: new Vec3(x, y, z) }); };
  return { bot, built: () => built, set };
}
function search(w, m, goal) {
  const { goals } = require('mineflayer-pathfinder'); const AStar = require('mineflayer-pathfinder/lib/astar'); const Move = require('mineflayer-pathfinder/lib/move');
  const a = new AStar(new Move(1, 64, 1, 0, 0), m, new goals.GoalBlock(...goal), 10000, 5);   // 5 ms slices: many slices per search
  let r = a.compute(); while (r.status === 'partial') r = a.compute();
  return { status: r.status, cost: r.cost, path: r.path.map(p => `${p.x},${p.y},${p.z}`).join(' ') };
}
function moves(w) { const { Movements } = require('mineflayer-pathfinder'); const m = new Movements(w.bot); m.canDig = false; m.allow1by1towers = false; m.allowParkour = false; return m; }
// Walls across the straight way, added between searches.
const WALL = []; for (let z = 0; z <= 40; z++) if (z !== 37) WALL.push([15, 64, z], [15, 65, z]);
test('real searches: same paths and costs as without the memo while the world changes, with fewer builds (rc.94)', () => {
  setFlags({ core_path_block_memo: 'off' });
  const p = world(false), pm = moves(p);
  const plain1 = search(p, pm, [29, 64, 33]);
  for (const [x, y, z] of WALL) p.set(x, y, z, 'stone');
  const plain2 = search(p, pm, [29, 64, 33]);
  const plain3 = search(p, pm, [27, 64, 30]);
  setFlags({ core_path_block_memo: 'on' });
  const k = world(true), km = moves(k);
  const kept1 = search(k, km, [29, 64, 33]); const b1 = k.built();
  for (const [x, y, z] of WALL) k.set(x, y, z, 'stone');
  const kept2 = search(k, km, [29, 64, 33]); const b2 = k.built() - b1;
  const kept3 = search(k, km, [27, 64, 30]); const b3 = k.built() - b1 - b2;
  assert.equal(plain1.status, 'success'); assert.notEqual(plain2.path, plain1.path, 'the wall changed the way');
  assert.deepEqual(kept1, plain1); assert.deepEqual(kept2, plain2); assert.deepEqual(kept3, plain3);
  console.log(`# block builds with the kept memo: first search ${b1}, after the wall ${b2}, third search ${b3}`);
  assert.ok(b3 * 4 < b1, `the third search reuses what the others built (${b3} vs ${b1})`);
  setFlags({ core_path_block_memo: 'on' });
});

test('core_path_memo_keep = "off": each slice starts with an empty memo again (rc.94)', () => {
  setFlags({ core_path_block_memo: 'on', core_path_memo_keep: 'off' });
  const k = world(true), km = moves(k);
  search(k, km, [29, 64, 33]); const b1 = k.built();
  assert.equal(pb.flags().keep, false, 'read at the first slice');
  search(k, km, [29, 64, 33]); const b2 = k.built() - b1;
  assert.ok(b2 * 2 > b1, `nothing kept between searches (${b2} vs ${b1})`);
  setFlags({ core_path_memo_keep: 'on' });
  search(k, km, [29, 64, 33]); const b3 = k.built() - b1 - b2;
  assert.equal(pb.flags().keep, true);
  search(k, km, [29, 64, 33]); const b4 = k.built() - b1 - b2 - b3;
  assert.ok(b4 * 4 < b3, `kept again once back on (${b4} vs ${b3})`);
  delete flags.core_path_memo_keep; setFlags({});
});

test('entity index: the same counts as the pathfinder for every position, and its own lookup when the table is replaced (rc.94)', () => {
  const { Movements } = require('mineflayer-pathfinder');
  assert.equal(Movements.prototype.getNumEntitiesAt.torikFast, true, 'installed by install()');
  const registry = require('prismarine-registry')('26.1');
  const ent = (id, name, x, y, z, w = 0.6, h = 1.8) => ({ id, name, position: new Vec3(x, y, z), width: w, height: h });
  const bot = { registry, version: '26.1', game: { minY: -64, height: 384 }, inventory: { items: () => [], slots: [] }, entity: { position: new Vec3(0, 64, 0) },
    entities: { 1: ent(1, 'zombie', -3000000.3, 64, -5000000.7), 2: ent(2, 'cow', -2999998.5, 63.5, -4999998.2, 0.9, 1.4), 3: ent(3, 'item', -2999999, 64, -5000000), 4: ent(4, 'armor_stand', -0.5, 70, -0.4), 5: ent(5, 'creeper', -3000000.9, 64.2, -5000000.1) } };
  const m = new Movements(bot);
  m.clearCollisionIndex(); m.updateCollisionIndex();
  const orig = Movements.prototype.getNumEntitiesAt.original;
  let nonzero = 0;
  const check = (pos, dx, dy, dz) => { const a = orig.call(m, pos, dx, dy, dz), b = m.getNumEntitiesAt(pos, dx, dy, dz); assert.equal(b, a, `${JSON.stringify(pos)} ${dx},${dy},${dz}`); if (a) nonzero++; };
  for (let x = -3000003; x <= -2999996; x++) for (let y = 61; y <= 67; y++) for (let z = -5000003; z <= -4999996; z++) check({ x, y, z }, 0, 0, 0);
  for (let x = -2; x <= 1; x++) for (let y = 69; y <= 72; y++) for (let z = -2; z <= 1; z++) { check({ x, y, z }, 0, 0, 0); check({ x: x + 1, y, z }, -1, 1, 0); }
  check({ x: -3000000.5, y: 64, z: -5000000 }, 0, 0, 0); check({ x: -3000000, y: 64.5, z: -5000001 }, 0, 0, 0); check({ x: -3000000, y: 64 + 8192, z: -5000002 }, 0, 0, 0);
  check({ x: -3000000, y: 64, z: 1e13 }, 0, 0, 0); check(null, 0, 0, 0);
  assert.ok(nonzero >= 6, `entities found (${nonzero})`);
  m.allowEntityDetection = false; check({ x: -3000000, y: 64, z: -5000001 }, 0, 0, 0); m.allowEntityDetection = true;
  m.clearCollisionIndex();   // a new table: the pathfinder's own lookup until it is rebuilt
  check({ x: -3000000, y: 64, z: -5000001 }, 0, 0, 0);
  m.entityIntersections['1.5,64,2'] = 3; m.updateCollisionIndex();   // something it can't read back exactly: its own lookup
  assert.equal(m.torikEntityIndex.exact, false); check({ x: 1.5, y: 64, z: 2 }, 0, 0, 0);
});

test('rc.103: forgetAt forgets a kept block without a blockUpdate event', () => {
  const bot = new EventEmitter(), m = fakeMoves(bot), pts = around(2);
  slice(m, pts); assert.equal(m.built, 4);
  m.world.set(`${pts[1][0]},${pts[1][1]},${pts[1][2]}`, 7);
  pb.forgetAt(bot, ...pts[1]);
  const after = slice(m, pts); assert.equal(m.built, 5); assert.equal(after[1].type, 7);
  pb.forgetAt(new EventEmitter(), ...pts[2]); slice(m, pts); assert.equal(m.built, 5, 'another bot: nothing forgotten');
  assert.equal(bot.listeners('blockUpdate').filter(f => f.torikMemoForget === true).length, 1, 'its own listener is tagged for fast-blocks');
});
