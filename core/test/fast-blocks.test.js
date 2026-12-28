const { test } = require('node:test'); const assert = require('node:assert/strict'); const { EventEmitter } = require('node:events');
const fast = require('../src/bot/fast-blocks');

function fakeBot() {
  const bot = new EventEmitter(); bot._client = new EventEmitter();
  bot.calls = [];
  bot.blockAt = (p, extra = true) => { bot.calls.push(extra); if (!p) return null; const b = { name: 'stone', position: p }; if (extra) b.painting = 'looked up'; return b; };
  return bot;
}

test('blockAt skips the painting lookup until a painting packet arrives', () => {
  const bot = fakeBot();
  assert.equal(fast.wrapBlockAt(bot), true);
  assert.equal(fast.wrapBlockAt(bot), false, 'wrapped once');
  const b = bot.blockAt({ x: 1 });
  assert.deepEqual(bot.calls, [false]);
  assert.ok('painting' in b); assert.equal(b.painting, undefined);
  bot.blockAt({ x: 1 }, false); assert.deepEqual(bot.calls, [false, false]);
  assert.equal(bot.blockAt(null), null, 'unloaded chunk still gives null');
  bot._client.emit('spawn_entity_painting', {});
  assert.equal(bot.blockAt({ x: 1 }).painting, 'looked up');
});

test('install waits for Mineflayer to add blockAt', async () => {
  const bot = new EventEmitter(); bot._client = new EventEmitter();
  fast.install(bot);
  bot.blockAt = () => ({ name: 'air' });
  bot.emit('inject_allowed');
  await new Promise(r => setImmediate(r));
  assert.equal(bot.blockAt.torikFast, true);
});

// rc.86: block changes go straight to the world while no painting packet has arrived. The fast
// handlers are exact copies of Mineflayer's, which the fingerprint checks.
const fs = require('node:fs'); const { Vec3 } = require('vec3');
function mineflayerHandler(ev) {
  const src = fs.readFileSync(require.resolve('mineflayer/lib/plugins/blocks.js'), 'utf8');
  const tag = `bot._client.on('${ev}', `; const i = src.indexOf(tag); assert.ok(i >= 0 && src.indexOf(tag, i + 1) < 0, ev);
  const start = i + tag.length, open = src.indexOf('{', src.indexOf('=>', start)); let d = 0, j = open;
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}') { d--; if (d === 0) break; } }
  return src.slice(start, j + 1);
}

test('the installed Mineflayer has exactly the block change handlers the fast path copies', () => {
  for (const ev of ['block_change', 'multi_block_change']) {
    const fn = eval('(' + mineflayerHandler(ev) + ')');
    assert.equal(fast.fingerprint(fn), fast.HANDLER_SHA1[ev], ev);
  }
});

test('block changes reach the world at the same spots with the same states as Mineflayer\'s handlers, until a painting packet arrives', () => {
  const calls = [];
  const bot = new EventEmitter(); bot._client = new EventEmitter();
  bot.supportFeature = f => f === 'usesMultiblockSingleLong' || f === 'usesMultiblock3DChunkCoords';
  bot.world = { setBlockStateId: (pt, id) => calls.push(['world', pt.x, pt.y, pt.z, id]) };
  function updateBlockState (pt, id) { calls.push(['theirs', pt.x, pt.y, pt.z, id]); }
  const bc = eval('(' + mineflayerHandler('block_change') + ')'), mbc = eval('(' + mineflayerHandler('multi_block_change') + ')');
  bot._client.on('block_change', bc); bot._client.on('multi_block_change', mbc);
  const multi = { chunkCoordinates: { x: -3, y: 4, z: 7 }, records: [(9 << 12) | (1 << 8) | (2 << 4) | 3, (15 << 8) | 15, 12345 << 12, (27000 << 12) | (8 << 8) | (9 << 4) | 10] };
  const single = { location: { x: -10, y: 70, z: 5 }, type: 42 };
  bot._client.emit('multi_block_change', multi); bot._client.emit('block_change', single);
  const theirs = calls.splice(0).map(c => c.slice(1));
  assert.equal(theirs.length, 5);
  assert.equal(fast.wrapBlockChanges(bot, Vec3), true); assert.equal(fast.wrapBlockChanges(bot, Vec3), false, 'once');
  bot._client.emit('multi_block_change', multi); bot._client.emit('block_change', single);
  assert.ok(calls.every(c => c[0] === 'world'), 'straight to the world');
  assert.deepEqual(calls.splice(0).map(c => c.slice(1)), theirs);
  assert.equal(bot._client.listenerCount('block_change'), 1); assert.equal(bot._client.listenerCount('multi_block_change'), 1);
  bot._client.emit('spawn_entity_painting', {});
  bot._client.emit('block_change', single); bot._client.emit('multi_block_change', { ...multi, records: multi.records.slice(0, 1) });
  assert.deepEqual(calls.splice(0), [['theirs', -10, 70, 5, 42], ['theirs', -47, 67, 114, 9]], 'after a painting packet Mineflayer\'s own handlers run');
});

test('block change handlers that are not the known Mineflayer code are left alone', () => {
  const bot = new EventEmitter(); bot._client = new EventEmitter();
  function updateBlockState () {}
  const other = packet => { updateBlockState(packet, 1); };
  bot._client.on('block_change', other); bot._client.on('multi_block_change', packet => { updateBlockState(packet, 2); });
  assert.equal(fast.wrapBlockChanges(bot), false);
  assert.deepEqual(bot._client.listeners('block_change'), [other]);
});

test('rc.90: core_fast_block_changes off hands every block change to Mineflayer\'s own handlers', () => {
  const sw = require('../src/utils/core-switches');
  const calls = [];
  const bot = new EventEmitter(); bot._client = new EventEmitter();
  bot.supportFeature = f => f === 'usesMultiblockSingleLong' || f === 'usesMultiblock3DChunkCoords';
  bot.world = { setBlockStateId: (pt, id) => calls.push(['world', pt.x, pt.y, pt.z, id]) };
  function updateBlockState (pt, id) { calls.push(['theirs', pt.x, pt.y, pt.z, id]); }
  const bc = eval('(' + mineflayerHandler('block_change') + ')'), mbc = eval('(' + mineflayerHandler('multi_block_change') + ')');
  bot._client.on('block_change', bc); bot._client.on('multi_block_change', mbc);
  assert.equal(fast.wrapBlockChanges(bot, Vec3), true);
  const multi = { chunkCoordinates: { x: -3, y: 4, z: 7 }, records: [(9 << 12) | (1 << 8) | (2 << 4) | 3] };
  const single = { location: { x: -10, y: 70, z: 5 }, type: 42 };
  sw.on.fastBlockChanges = false;
  try {
    bot._client.emit('block_change', single); bot._client.emit('multi_block_change', multi);
    assert.deepEqual(calls.splice(0), [['theirs', -10, 70, 5, 42], ['theirs', -47, 67, 114, 9]]);
  } finally { sw.on.fastBlockChanges = true; }
  bot._client.emit('block_change', single);
  assert.deepEqual(calls.splice(0), [['world', -10, 70, 5, 42]], 'back on: straight to the world');
});

// ---- rc.103: block changes that keep the block's type go into the chunk only ----
const pb = require('../src/bot/path-budget');
// The source of one listener in an installed file, like mineflayerHandler above.
function listenerSource(file, tag) {
  const src = fs.readFileSync(require.resolve(file), 'utf8'); const i = src.indexOf(tag);
  assert.ok(i >= 0, file);
  const start = i + tag.length, arrow = src.indexOf('=>', start);
  // An arrow with an expression body (the forwarder): up to the call's closing bracket.
  if (src.slice(arrow + 2).trimStart()[0] !== '{') return src.slice(start, src.indexOf('))', start) + 1);
  const open = src.indexOf('{', arrow); let d = 0, j = open;
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}') { d--; if (d === 0) break; } }
  return src.slice(start, j + 1);
}
const PF_SRC = () => listenerSource('mineflayer-pathfinder/index.js', "bot.on('blockUpdate', ");
const BA_SRC = () => listenerSource('mineflayer/lib/plugins/block_actions.js', "bot.on('blockUpdate', ");
const FWD_SRC = () => listenerSource('mineflayer/lib/plugins/blocks.js', 'bot.world.on(event, ');

test('rc.103: the known blockUpdate listeners are exactly the ones in the installed Mineflayer and pathfinder', () => {
  const isPositionNearPath = () => false, resetPath = () => {}, openCountByPos = {}; let path; const event = 'blockUpdate', bot = {};   // eslint-disable-line no-unused-vars
  assert.ok(fast.KNOWN_LISTENERS[fast.fingerprint(eval('(' + PF_SRC() + ')'))], 'pathfinder');
  assert.ok(fast.KNOWN_LISTENERS[fast.fingerprint(eval('(' + BA_SRC() + ')'))], 'block_actions');
  assert.equal(FWD_SRC(), '(...args) => bot.emit(event, ...args)');
  assert.equal(fast.fingerprint(eval('(' + FWD_SRC() + ')')), fast.FORWARDER_SHA1);
});

// A world like prismarine-world's: chunk columns of state ids, and a setBlockStateId that builds
// the blocks before and after and sends blockUpdate and blockUpdate:(x, y, z), like the real one.
const REG = { blocksByStateId: { 0: { id: 0, name: 'air' }, 1: { id: 5, name: 'wheat' }, 2: { id: 5, name: 'wheat' }, 3: { id: 5, name: 'wheat' }, 9: { id: 7, name: 'stone' } } };
function liteRig() {
  const log = [], calls = [], states = new Map(), key = (x, y, z) => `${x},${y},${z}`;
  const world = new EventEmitter();
  const block = (id, pos) => ({ type: REG.blocksByStateId[id].id, name: REG.blocksByStateId[id].name, stateId: id, position: pos });
  const cols = new Map();
  world.getColumnAt = pos => {
    const cx = Math.floor(pos.x / 16), cz = Math.floor(pos.z / 16), k = cx + ',' + cz; log.push(['column', k]);
    if (cx === 99) return null;   // not loaded
    if (!cols.has(k)) cols.set(k, { getBlockStateId: p => states.get(key(cx * 16 + p.x, p.y, cz * 16 + p.z)) ?? 0, setBlockStateId: (p, id) => { states.set(key(cx * 16 + p.x, p.y, cz * 16 + p.z), id); } });
    return cols.get(k);
  };
  world.async = { saveAt: pos => log.push(['save', pos.x, pos.y, pos.z]) };
  world.setBlockStateId = (pos, id) => {
    log.push(['full', pos.x, pos.y, pos.z, id]);
    const before = states.get(key(pos.x, pos.y, pos.z)) ?? 0; states.set(key(pos.x, pos.y, pos.z), id);
    const a = block(before, pos), b = block(id, pos);
    world.emit('blockUpdate', a, b); world.emit(`blockUpdate:${pos}`, a, b);
  };
  const bot = new EventEmitter(); bot._client = new EventEmitter(); bot.world = world; bot.registry = REG;
  bot.supportFeature = f => f === 'usesMultiblockSingleLong' || f === 'usesMultiblock3DChunkCoords';
  // What Mineflayer and the pathfinder add: the forwarder on the world, their two listeners on the bot.
  { const event = 'blockUpdate'; world.on(event, eval('(' + FWD_SRC() + ')')); }   // eslint-disable-line no-eval
  { const isPositionNearPath = () => { calls.push('pathfinder'); return false; }, resetPath = () => {}; let path; bot.on('blockUpdate', eval('(' + PF_SRC() + ')')); }   // eslint-disable-line no-unused-vars
  { const openCountByPos = new Proxy({}, { deleteProperty: () => { calls.push('block_actions'); return true; } }); bot.on('blockUpdate', eval('(' + BA_SRC() + ')')); }   // eslint-disable-line no-unused-vars
  // path-budget's listener (tagged), and forgetAt watched.
  const memo = () => calls.push('memo'); memo.torikMemoForget = true; bot.on('blockUpdate', memo);
  const realForget = pb.forgetAt; pb.forgetAt = (b, x, y, z) => { if (b === bot) log.push(['forget', x, y, z]); };
  const updateBlockState = (pt, id) => { log.push(['theirs', pt.x, pt.y, pt.z, id]); };   // eslint-disable-line no-unused-vars
  bot._client.on('block_change', eval('(' + mineflayerHandler('block_change') + ')'));
  bot._client.on('multi_block_change', eval('(' + mineflayerHandler('multi_block_change') + ')'));
  assert.equal(fast.wrapBlockChanges(bot, Vec3), true);
  const change = (x, y, z, type) => bot._client.emit('block_change', { location: { x, y, z }, type });
  const done = () => { pb.forgetAt = realForget; };
  return { bot, world, log, calls, states, key, change, done, at: (x, y, z) => states.get(key(x, y, z)) ?? 0 };
}
const delta = before => ({ full: fast.stats.full - before.full, lite: fast.stats.lite - before.lite, same: fast.stats.same - before.same });

test('rc.103: a change that keeps the block type goes into the chunk only, and the route memo forgets the spot', () => {
  const r = liteRig();
  try {
    r.states.set(r.key(-47, 67, 114), 1);
    const before = { ...fast.stats }, pbBefore = pb.stats.blockChangesLite;
    r.change(-47, 67, 114, 2);
    assert.equal(r.at(-47, 67, 114), 2, 'the chunk has the new state');
    assert.deepEqual(r.log.filter(e => e[0] !== 'column'), [['save', -47, 67, 114], ['forget', -47, 67, 114]]);
    assert.deepEqual(r.calls, [], 'no blockUpdate event');
    r.log.length = 0; r.change(-47, 67, 114, 2);
    assert.deepEqual(r.log.filter(e => e[0] !== 'column'), [], 'the same state again: nothing to do');
    r.change(-47, 67, 114, 9);
    assert.deepEqual(r.log.filter(e => e[0] !== 'column'), [['full', -47, 67, 114, 9]], 'a new type: blocks and events as before');
    assert.deepEqual(r.calls.sort(), ['block_actions', 'memo', 'pathfinder']);
    assert.deepEqual(delta(before), { full: 1, lite: 1, same: 1 });
    assert.equal(pb.stats.blockChangesLite - pbBefore, 1, 'counted where the probe reads it');
    r.log.length = 0; r.change(99 * 16 + 3, 64, 5, 2);
    assert.deepEqual(r.log.filter(e => e[0] !== 'column'), [['full', 99 * 16 + 3, 64, 5, 2]], 'not loaded: the world drops it, as before');
  } finally { r.done(); }
});

test('rc.103: blocks and events as before while something waits on that spot, a listener is unknown, or the setting is off', () => {
  const sw = require('../src/utils/core-switches');
  const r = liteRig();
  const full = () => r.log.filter(e => e[0] === 'full').length;
  try {
    for (const x of [-47, -46]) r.states.set(r.key(x, 67, 114), 1);
    let heard = 0; const waiter = () => { heard++; };
    r.bot.world.on('blockUpdate:(-47, 67, 114)', waiter);   // digging or placing there
    r.change(-47, 67, 114, 2); assert.equal(full(), 1); assert.equal(heard, 1, 'the waiter hears it');
    r.change(-46, 67, 114, 2); assert.equal(full(), 1, 'another spot: light');
    r.bot.world.removeListener('blockUpdate:(-47, 67, 114)', waiter);
    r.change(-47, 67, 114, 3); assert.equal(full(), 1, 'nobody waits any more: light');
    const other = () => {}; r.bot.on('blockUpdate', other);   // an unknown listener on the bot
    r.change(-47, 67, 114, 2); assert.equal(full(), 2);
    r.bot.removeListener('blockUpdate', other);
    r.change(-47, 67, 114, 3); assert.equal(full(), 2, 'gone again: light');
    r.bot.world.on('blockUpdate', other);   // ...or on the world
    r.change(-47, 67, 114, 2); assert.equal(full(), 3);
    r.bot.world.removeListener('blockUpdate', other);
    sw.on.liteBlockChanges = false;
    try { r.change(-47, 67, 114, 3); assert.equal(full(), 4, 'core_lite_block_changes off'); } finally { sw.on.liteBlockChanges = true; }
    r.change(-47, 67, 114, 2); assert.equal(full(), 4, 'back on: light');
    assert.equal(r.at(-47, 67, 114), 2); assert.equal(r.at(-46, 67, 114), 2);
  } finally { r.done(); }
});

const MULTI = { chunkCoordinates: { x: -3, y: 4, z: 7 }, records: [(9 << 12) | (1 << 8) | (2 << 4) | 3, (3 << 12) | (1 << 8) | (2 << 4) | 4, (3 << 12) | (5 << 8) | (6 << 4) | 7, (2 << 12) | (15 << 8) | (15 << 4) | 15] };
test('rc.103: a multi block change looks its chunk column up once and puts every record where Mineflayer would', () => {
  // Where Mineflayer's own handler puts each record.
  const theirs = [];
  { const bot = new EventEmitter(); bot._client = new EventEmitter(); bot.supportFeature = f => f === 'usesMultiblockSingleLong' || f === 'usesMultiblock3DChunkCoords';   // eslint-disable-line no-unused-vars
    const updateBlockState = (pt, id) => { theirs.push([pt.x, pt.y, pt.z, id]); };   // eslint-disable-line no-unused-vars
    eval('(' + mineflayerHandler('multi_block_change') + ')').call(null, MULTI); }
  assert.equal(theirs.length, 4);
  const r = liteRig();
  try {
    const [p0, p1, p2, p3] = theirs;
    r.states.set(r.key(p0[0], p0[1], p0[2]), 1);   // 1 -> 9: a new type
    r.states.set(r.key(p1[0], p1[1], p1[2]), 2);   // 2 -> 3: same type
    r.states.set(r.key(p2[0], p2[1], p2[2]), 3);   // 3 -> 3: same state
    r.states.set(r.key(p3[0], p3[1], p3[2]), 1);   // 1 -> 2: same type
    r.bot._client.emit('multi_block_change', MULTI);
    for (const [x, y, z, id] of theirs) assert.equal(r.at(x, y, z), id, `${x} ${y} ${z}`);
    assert.equal(r.log.filter(e => e[0] === 'column').length, 1, 'one column lookup for the packet');
    assert.deepEqual(r.log.filter(e => e[0] === 'full'), [['full', ...p0]]);
    assert.deepEqual(r.log.filter(e => e[0] === 'forget'), [['forget', p1[0], p1[1], p1[2]], ['forget', p3[0], p3[1], p3[2]]]);
  } finally { r.done(); }
});

test('rc.103: with a real 26.1 world and chunk, light changes leave the chunk exactly as full ones do', () => {
  const registry = require('prismarine-registry')('26.1');
  const Chunk = require('prismarine-chunk')(registry), World = require('prismarine-world')(registry);
  const wheat = registry.blocksByName.wheat, stone = registry.blocksByName.stone.defaultState;
  const newWorld = () => { const w = new World(null).sync; w.setColumn(-3, 7, new Chunk({ minY: -64, worldHeight: 384 })); return w; };
  // Our bot: the real world, Mineflayer's handlers wrapped, the forwarder and a tagged memo listener.
  const world = newWorld(), plain = newWorld();
  const bot = new EventEmitter(); bot._client = new EventEmitter(); bot.world = world; bot.registry = registry;
  bot.supportFeature = f => f === 'usesMultiblockSingleLong' || f === 'usesMultiblock3DChunkCoords';
  { const event = 'blockUpdate'; world.on(event, eval('(' + FWD_SRC() + ')')); }   // eslint-disable-line no-eval
  const heard = []; const memo = (a, b) => heard.push([b.position.x, b.position.y, b.position.z, b.name]); memo.torikMemoForget = true; bot.on('blockUpdate', memo);
  const updateBlockState = () => {};   // eslint-disable-line no-unused-vars
  bot._client.on('block_change', eval('(' + mineflayerHandler('block_change') + ')'));
  bot._client.on('multi_block_change', eval('(' + mineflayerHandler('multi_block_change') + ')'));
  assert.equal(fast.wrapBlockChanges(bot, Vec3), true);
  const realForget = pb.forgetAt, forgot = []; pb.forgetAt = (b, x, y, z) => forgot.push([x, y, z]);
  try {
    const spots = [[-47, 67, 114], [-33, -60, 127], [-48, 319, 112], [-40, -64, 120]];
    const put = (x, y, z, id) => { bot._client.emit('block_change', { location: { x, y, z }, type: id }); plain.setBlockStateId(new Vec3(x, y, z), id); };
    for (const [x, y, z] of spots) put(x, y, z, wheat.minStateId);   // air -> wheat: a new type, full
    assert.equal(heard.length, 4); heard.length = 0;
    for (let age = 1; age <= 7; age++) for (const [x, y, z] of spots) put(x, y, z, wheat.minStateId + age);   // growing: light
    put(-47, 67, 114, wheat.maxStateId);   // the same state again
    assert.deepEqual(heard, [], 'no events while it only grows');
    assert.equal(forgot.length, 28, 'the route memo forgets each light change');
    put(-47, 67, 114, stone);   // harvested and replaced: a new type, full
    assert.deepEqual(heard, [[-47, 67, 114, 'stone']]);
    // A multi block change across the same section as Mineflayer sends it.
    const records = [[1, 2, 3], [5, 6, 7], [15, 15, 15]].map(([bx, bz, by], i) => ((wheat.minStateId + i) << 12) | (bx << 8) | (bz << 4) | by);
    bot._client.emit('multi_block_change', { chunkCoordinates: { x: -3, y: 4, z: 7 }, records });
    [[1, 2, 3], [5, 6, 7], [15, 15, 15]].forEach(([bx, bz, by], i) => plain.setBlockStateId(new Vec3(-48 + bx, 64 + by, 112 + bz), wheat.minStateId + i));
    for (let x = -48; x < -32; x++) for (let z = 112; z < 128; z++) for (const y of [-64, -60, 64, 66, 67, 71, 79, 319]) {
      const p = new Vec3(x, y, z);
      assert.equal(world.getBlock(p).stateId, plain.getBlock(p).stateId, `${x} ${y} ${z}`);
    }
    assert.equal(world.getBlock(new Vec3(-33, -60, 127)).name, 'wheat');
    assert.equal(Number(world.getBlock(new Vec3(-33, -60, 127)).getProperties().age), 7);
  } finally { pb.forgetAt = realForget; }
});

test('rc.104: with the pathfinder listener wrapped by route-resets.js, a change that keeps the type still goes into the chunk only', () => {
  const r = liteRig();
  try {
    r.bot.pathfinder = {};
    assert.equal(require('../src/bot/route-resets').wrap(r.bot), true, 'wrapped');
    assert.ok(r.bot.listeners('blockUpdate').some(fn => fn.torikRouteFilter === true));
    r.states.set(r.key(-47, 67, 114), 1);
    const before = { ...fast.stats };
    r.change(-47, 67, 114, 2);
    assert.deepEqual(r.calls, [], 'no blockUpdate event');
    r.change(-47, 67, 114, 9);
    assert.deepEqual(r.calls.sort(), ['block_actions', 'memo', 'pathfinder'], 'a new type: the pathfinder\'s own listener still runs, through the wrapper');
    assert.deepEqual(delta(before), { full: 1, lite: 1, same: 0 });
  } finally { r.done(); }
});
