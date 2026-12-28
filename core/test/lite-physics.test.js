// rc.105: each bot's own physics tick reads light blocks. The movement must come out exactly the
// same as with whole blocks, tick by tick, on every kind of block the physics treats on its own.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs');
const { EventEmitter } = require('events');
const { Vec3 } = require('vec3');
const switches = require('../src/utils/core-switches');
const lp = require('../src/bot/lite-physics');
const registry = require('prismarine-registry')('26.1');
const Chunk = require('prismarine-chunk')(registry);
const Block = require('prismarine-block')(registry);
const { Physics, PlayerState } = require('prismarine-physics');

const stateOf = (name, props) => {
  const b = registry.blocksByName[name];
  if (!b) throw new Error(`no block ${name}`);
  if (!props) return b.defaultState;
  for (let s = b.minStateId; s <= b.maxStateId; s++) {
    const p = Block.fromStateId(s, 0).getProperties();
    if (Object.entries(props).every(([k, v]) => String(p[k]) === String(v))) return s;
  }
  throw new Error(`no state ${name} ${JSON.stringify(props)}`);
};

// Made-up places, chunk columns x and z -48 to 47 (x 48 and on isn't loaded). Ground at y 63.
function makeWorld() {
  const cols = new Map(), key = (cx, cz) => `${cx},${cz}`;
  for (let cx = -3; cx <= 2; cx++) for (let cz = -3; cz <= 2; cz++) cols.set(key(cx, cz), new Chunk({ minY: -64, worldHeight: 384 }));
  const set = (x, y, z, sid) => cols.get(key(x >> 4, z >> 4)).setBlockStateId(new Vec3(x & 15, y, z & 15), sid);
  const S = stateOf;
  for (let x = -48; x < 48; x++) for (let z = -48; z < 48; z++) for (let y = 58; y <= 63; y++) set(x, y, z, S('stone'));
  const box = (x0, x1, y0, y1, z0, z1, sid) => { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) set(x, y, z, sid); };
  // Water pool with flowing edges; lava pool.
  box(6, 10, 60, 63, -2, 2, S('water')); box(11, 11, 63, 63, -2, 2, S('water', { level: 2 })); box(12, 12, 63, 63, -2, 2, S('water', { level: 5 }));
  box(16, 20, 61, 63, -2, 2, S('lava')); box(21, 21, 63, 63, -2, 2, S('lava', { level: 2 }));
  // Ladder and vines on stone walls.
  box(28, 28, 64, 72, 0, 0, S('stone')); box(27, 27, 64, 71, 0, 0, S('ladder', { facing: 'west', waterlogged: false }));
  box(28, 28, 64, 72, 4, 4, S('stone')); box(27, 27, 64, 70, 4, 4, S('vine', { east: true, north: false, south: false, west: false, up: false }));
  // Slabs and stairs.
  set(-8, 64, 0, S('oak_slab', { type: 'bottom', waterlogged: false })); set(-6, 64, 0, S('oak_slab', { type: 'bottom', waterlogged: false })); set(-6, 65, 0, S('oak_slab', { type: 'bottom', waterlogged: false }));
  set(-4, 64, 0, S('oak_stairs', { facing: 'east', half: 'bottom', shape: 'straight', waterlogged: false }));
  // Soul sand, honey, slime in the ground.
  box(-10, -8, 63, 63, 6, 6, S('soul_sand')); box(-6, -5, 63, 63, 6, 6, S('honey_block')); box(-3, -2, 63, 63, 6, 6, S('slime_block'));
  // Cobwebs.
  box(-10, -8, 64, 65, 12, 12, S('cobweb'));
  // A pool with an upward (soul sand) and a downward (magma) bubble column.
  box(-21, -15, 59, 66, -11, -7, S('water'));
  set(-19, 58, -9, S('soul_sand')); box(-19, -19, 59, 66, -9, -9, S('bubble_column', { drag: false }));
  set(-17, 58, -9, S('magma_block')); box(-17, -17, 59, 66, -9, -9, S('bubble_column', { drag: true }));
  // Ice, waterlogged slabs, scaffolding, powder snow.
  box(0, 20, 63, 63, 20, 20, S('blue_ice')); box(21, 30, 63, 63, 20, 20, S('packed_ice'));
  box(5, 8, 64, 64, 26, 26, S('oak_slab', { type: 'bottom', waterlogged: true }));
  box(12, 12, 64, 68, 26, 26, S('scaffolding', { distance: 0, bottom: false, waterlogged: false }));
  box(20, 22, 63, 64, 26, 26, S('powder_snow'));
  // Odd blocks in a row: a chest (it has a block entity), a sign (no light block), trapdoors, carpet, snow, farmland, a fence.
  set(2, 64, 32, S('chest', { facing: 'west', type: 'single', waterlogged: false })); set(4, 64, 32, S('oak_sign', { rotation: 0, waterlogged: false }));
  set(6, 64, 32, S('oak_trapdoor', { facing: 'north', half: 'bottom', open: true, powered: false, waterlogged: false }));
  set(7, 64, 32, S('oak_trapdoor', { facing: 'north', half: 'bottom', open: false, powered: false, waterlogged: false }));
  set(9, 64, 32, S('white_carpet')); set(11, 64, 32, S('snow', { layers: 4 })); set(13, 63, 32, S('farmland', { moisture: 7 })); set(15, 64, 32, S('oak_fence', { east: false, west: false, north: false, south: false, waterlogged: false }));
  let built = 0;
  const world = {
    getColumn: (cx, cz) => cols.get(key(cx, cz)) || null,
    getColumnAt(pos) { return this.getColumn(Math.floor(pos.x / 16), Math.floor(pos.z / 16)); },
    // As prismarine-world's WorldSync.getBlock: a whole block from the column, or null.
    getBlock(pos) { const c = this.getColumnAt(pos); if (!c) return null; built++; const b = c.getBlock(new Vec3(Math.floor(pos.x) & 15, Math.floor(pos.y), Math.floor(pos.z) & 15)); b.position = pos.floored(); return b; }
  };
  return { world, built: () => built };
}
const W = makeWorld();

function makeBot(start, yaw) {
  const bot = new EventEmitter();
  Object.assign(bot, { registry, version: '26.1', world: W.world, entities: {}, game: { minY: -64, gameMode: 'survival' }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    inventory: { items: () => [], slots: [] },
    entity: { position: new Vec3(...start), velocity: new Vec3(0, 0, 0), onGround: false, isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false,
      yaw, pitch: 0, effects: {}, attributes: {}, eyeHeight: 1.62, height: 1.8, width: 0.6 },
    blockAt: (p, extraInfos) => W.world.getBlock(p) });
  // Written exactly as Mineflayer 4.39.0's physics plugin writes it.
  const world = { getBlock: (pos) => { return bot.blockAt(pos, false) } };
  bot.physics = Physics(registry, world);
  return { bot, world };
}
const E = -Math.PI / 2, WEST = Math.PI / 2, SOUTH = Math.PI;   // yaw walking toward +x, -x, +z
const SCENARIOS = [
  { name: 'walk, sprint and jump on stone', start: [0.5, 64, 0.5], yaw: E, ticks: 40, c: i => ({ forward: i < 30, sprint: i < 30, jump: i === 10 || i === 20 }) },
  { name: 'fall into water, sink, swim up and out over flowing water', start: [8.5, 66, 0.5], yaw: E, ticks: 90, c: i => ({ jump: i >= 30, forward: i >= 40 }), saw: s => s.some(t => t[7]) },
  { name: 'fall into lava and climb out', start: [18.5, 65, 0.5], yaw: E, ticks: 70, c: i => ({ jump: i >= 20, forward: i >= 30 }), saw: s => s.some(t => t[8]) },
  { name: 'climb a ladder, hold on, slide down', start: [27.5, 64, 0.5], yaw: E, ticks: 80, c: i => ({ forward: i < 40, jump: i < 40, sneak: i >= 40 && i < 50 }), saw: (s, st) => Math.max(...s.map(t => t[1])) >= st[1] + 2 },
  { name: 'climb vines', start: [27.5, 64, 4.5], yaw: E, ticks: 50, c: i => ({ forward: true, jump: i < 40 }), saw: (s, st) => Math.max(...s.map(t => t[1])) >= st[1] + 2 },
  { name: 'step over slabs and stairs', start: [-12.5, 64, 0.5], yaw: E, ticks: 50, c: i => ({ forward: true, sprint: true, jump: i % 12 === 0 }) },
  { name: 'walk over soul sand, honey and slime', start: [-11.5, 64, 6.5], yaw: E, ticks: 60, c: () => ({ forward: true }) },
  { name: 'bounce on slime', start: [-2.5, 72, 6.5], yaw: E, ticks: 60, c: () => ({}), saw: s => s.some((t, i) => i > 0 && t[4] > 0) },
  { name: 'walk into cobwebs', start: [-12.5, 64, 12.5], yaw: E, ticks: 50, c: () => ({ forward: true }), saw: s => s.some(t => t[9]) },
  { name: 'rise in an upward bubble column', start: [-18.5, 60, -8.5], yaw: E, ticks: 60, c: () => ({}), saw: s => s.some(t => t[7] && t[4] > 0) },
  { name: 'sink in a downward bubble column', start: [-16.5, 65, -8.5], yaw: E, ticks: 60, c: () => ({}), saw: s => s.some(t => t[7]) },
  { name: 'sprint on blue ice and packed ice, then slide', start: [0.5, 64, 20.5], yaw: E, ticks: 70, c: i => ({ forward: i < 30, sprint: i < 30 }) },
  { name: 'walk through waterlogged slabs', start: [3.5, 64, 26.5], yaw: E, ticks: 40, c: () => ({ forward: true }) },
  { name: 'climb scaffolding, then sneak down', start: [12.5, 64, 26.5], yaw: E, ticks: 70, c: i => ({ jump: i < 30, sneak: i >= 40 }) },
  { name: 'walk into powder snow', start: [18.5, 64, 26.5], yaw: E, ticks: 50, c: () => ({ forward: true }) },
  { name: 'walk past a chest, a sign, trapdoors, carpet, snow, farmland and a fence', start: [0.5, 64, 32.5], yaw: E, ticks: 90, c: i => ({ forward: true, jump: i % 10 === 0 }), signs: true },
  { name: 'walk off the loaded world', start: [44.5, 64, 36.5], yaw: E, ticks: 40, c: () => ({ forward: true }) },
  { name: 'walk west and south too', start: [30.5, 64, 30.5], yaw: WEST, ticks: 30, c: i => ({ forward: true, left: i > 15 }) },
  { name: 'strafe south into the water pool edge', start: [8.5, 64, -6.5], yaw: SOUTH, ticks: 40, c: () => ({ forward: true }) }
];
function simulate(sc, lite) {
  switches.on.physicsLite = lite;
  const { bot, world } = makeBot(sc.start, sc.yaw);
  assert.equal(lp.wrap(bot), true);
  const lite0 = lp.stats.lite, full0 = W.built(), out = [];
  for (let i = 0; i < sc.ticks; i++) {
    const control = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, ...sc.c(i) };
    bot.physics.simulatePlayer(new PlayerState(bot, control), world).apply(bot);
    const e = bot.entity;
    out.push([e.position.x, e.position.y, e.position.z, e.velocity.x, e.velocity.y, e.velocity.z, e.onGround, e.isInWater, e.isInLava, e.isInWeb, e.isCollidedHorizontally, e.isCollidedVertically, bot.jumpTicks, bot.jumpQueued]);
  }
  return { out, lite: lp.stats.lite - lite0, full: W.built() - full0 };
}

test('the physics world it looks for is the one the installed Mineflayer makes', () => {
  const src = fs.readFileSync(require.resolve('mineflayer/lib/plugins/physics.js'), 'utf8');
  assert.ok(src.includes(`const world = { getBlock: ${lp.PLUGIN_GETBLOCK} }`), 'Mineflayer physics plugin world');
  assert.ok(src.includes('bot.physics = physics'), 'and it hands its physics object to bot.physics');
  assert.equal(switches.on.physicsLite, true, 'on unless switched off');
  assert.equal(switches.KEYS.physicsLite, 'core_physics_lite_blocks');
});

for (const sc of SCENARIOS) test(`same movement with light blocks: ${sc.name}`, () => {
  const whole = simulate(sc, false), light = simulate(sc, true);
  if (sc.saw) assert.ok(sc.saw(whole.out, sc.start), `the scenario does what it says (${sc.name})`);
  assert.deepEqual(light.out, whole.out, 'every tick the same: position, velocity, ground, water, lava, web, collisions, jump');
  assert.equal(whole.lite, 0, 'switched off: no light blocks');
  assert.ok(whole.full > 0);
  assert.ok(light.lite > 0, 'switched on: light blocks');
  if (sc.signs) assert.ok(light.full > 0 && light.full < whole.full / 20, `only the sign read the old way (${light.full} of ${whole.full})`);
  else assert.equal(light.full, 0, 'and no whole blocks');
});

test('any other world is left alone; switched off, the plugin world is too; wrapped once', () => {
  switches.on.physicsLite = true;
  const { bot, world } = makeBot([0.5, 64, 0.5], E);
  assert.equal(lp.wrap(bot), true); assert.equal(lp.wrap(bot), false, 'once');
  let asked = 0; const other = { getBlock: pos => { asked++; return bot.blockAt(pos, false); } };
  assert.equal(lp.isPluginWorld(world), true); assert.equal(lp.isPluginWorld(other), false); assert.equal(lp.isPluginWorld(null), false);
  const before = lp.stats.passed;
  bot.physics.simulatePlayer(new PlayerState(bot, { forward: true }), other);
  assert.ok(asked > 0, 'its own getBlock answered'); assert.equal(lp.stats.passed, before + 1);
  switches.on.physicsLite = false; asked = 0;
  const b0 = W.built(); bot.physics.simulatePlayer(new PlayerState(bot, { forward: true }), world);
  assert.ok(W.built() > b0, 'switched off: whole blocks from the plugin world');
  switches.on.physicsLite = true;
});

test('an unloaded chunk gives null, as blockAt does; a block gets its own position', () => {
  const { bot } = makeBot([0.5, 64, 0.5], E);
  const lw = lp.liteWorldFor(bot);
  assert.equal(lw.getBlock(new Vec3(60.2, 64, 0.5)), null);
  assert.equal(bot.blockAt(new Vec3(60.2, 64, 0.5), false), null);
  const a = lw.getBlock(new Vec3(-7.3, 63.9, -0.2)), b = bot.blockAt(new Vec3(-7.3, 63.9, -0.2), false);
  assert.deepEqual([a.name, a.type, a.metadata, a.stateId, a.position.x, a.position.y, a.position.z], [b.name, b.type, b.metadata, b.stateId, b.position.x, b.position.y, b.position.z]);
  assert.deepEqual(a.shapes, b.shapes); assert.deepEqual(a.getProperties(), b.getProperties());
  assert.notEqual(lw.getBlock(new Vec3(1, 64, 1)), lw.getBlock(new Vec3(1, 64, 1)), 'a new object each read');
});
