const { test } = require('node:test'); const assert = require('node:assert/strict');
const memo = require('../src/bot/mcdata-memo');
const { Vec3 } = require('vec3');

const fakeBot = () => ({ version: '26.1', jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
  entity: { position: new Vec3(1, 64, 2), velocity: new Vec3(0, -0.08, 0), onGround: true, effects: {}, attributes: {}, yaw: 1, pitch: 0 },
  inventory: { slots: [] } });

test('PlayerState gets minecraft-data and prismarine-nbt from a remembered require (rc.93)', () => {
  memo.install();
  const mod = require.cache[require.resolve('prismarine-physics')];
  assert.ok(mod.torikRequireMemo instanceof Map, 'prismarine-physics require remembered');
  assert.equal(memo.memoRequire(mod), false, 'patched once');
  const { PlayerState } = require('prismarine-physics');
  const s = new PlayerState(fakeBot(), {});
  assert.deepEqual([s.pos.x, s.pos.y, s.pos.z, s.speed, s.depthStrider, s.elytraEquipped], [1, 64, 2, 0, 0, false]);
  assert.equal(mod.torikRequireMemo.get('minecraft-data'), require('minecraft-data'));
  assert.equal(mod.torikRequireMemo.get('minecraft-data').torikMemo, true, 'the memoized minecraft-data');
  assert.equal(mod.torikRequireMemo.get('prismarine-nbt'), require('prismarine-nbt'));
});

test('it is faster, and builds the same state (rc.93)', () => {
  const mod = require.cache[require.resolve('prismarine-physics')];
  const { PlayerState } = require('prismarine-physics');
  const bot = fakeBot();
  const time = () => { const t = process.hrtime.bigint(); for (let i = 0; i < 20000; i++) new PlayerState(bot, {}); return Number(process.hrtime.bigint() - t) / 1e6; };
  const own = mod.require;
  delete mod.require;   // Node's own require again
  const plainState = JSON.stringify(new PlayerState(bot, {}));
  time(); const plain = time();
  mod.require = own;
  const memoState = JSON.stringify(new PlayerState(bot, {}));
  time(); const remembered = time();
  console.log(`# 20k PlayerStates: Node's require ${plain.toFixed(1)} ms, remembered ${remembered.toFixed(1)} ms`);
  assert.equal(memoState, plainState);
  assert.ok(remembered < plain, `${remembered} < ${plain}`);
});
