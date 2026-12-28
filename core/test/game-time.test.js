const { test } = require('node:test'); const assert = require('node:assert/strict'); const { EventEmitter } = require('node:events');
const gameTime = require('../src/bot/game-time');
const injectTime = require('mineflayer/lib/plugins/time');   // Mineflayer's own handler, as createBot adds it

function fakeBot() {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot.registry = { dimensionsById: { 0: { name: 'overworld' }, 1: { name: 'overworld_caves' } } };
  bot.game = { dimension: 'overworld' };
  injectTime(bot);
  gameTime.install(bot);
  return bot;
}
const send = (bot, age, clockUpdates = []) => bot._client.emit('update_time', { age: [0, age], clockUpdates });
const day = 24000 * 5215;

test('dropped physics ticks no longer slow the day clock', () => {
  const bot = fakeBot();
  send(bot, 5000, [{ id: 0, totalTicks: day + 1000, partialTick: 0, rate: 1 }, { id: 1, totalTicks: 7000, partialTick: 0, rate: 1 }]);
  assert.equal(bot.time.timeOfDay, 1000);
  for (let i = 0; i < 3; i++) bot.emit('physicsTick');   // only 3 of 20 ticks ran (busy process)
  send(bot, 5020);
  assert.equal(bot.time.timeOfDay, 1020);
  assert.equal(bot.time.clocks.overworld_caves.totalTicks, 7020);
  assert.equal(bot.time.serverSynced, true);
  assert.ok(Date.now() - bot.time.syncedAt < 1000);
});

test('night is night even after a long stretch with no physics at all', () => {
  const bot = fakeBot();
  send(bot, 100, [{ id: 0, totalTicks: day + 4000, partialTick: 0, rate: 1 }]);
  send(bot, 100 + 9000);
  assert.equal(bot.time.timeOfDay, 13000);
  assert.equal(bot.time.isDay, false);
});

test('physics ticks between packets still count, and the next packet corrects any drift', () => {
  const bot = fakeBot();
  send(bot, 100, [{ id: 0, totalTicks: day + 2000, partialTick: 0, rate: 1 }]);
  for (let i = 0; i < 25; i++) bot.emit('physicsTick');   // ran ahead of the server
  send(bot, 120);
  assert.equal(bot.time.timeOfDay, 2020);
});

test('a /time set (new clock update) moves the anchor', () => {
  const bot = fakeBot();
  send(bot, 100, [{ id: 0, totalTicks: day + 2000, partialTick: 0, rate: 1 }]);
  send(bot, 200, [{ id: 0, totalTicks: day + 18000, partialTick: 0, rate: 1 }]);
  assert.equal(bot.time.timeOfDay, 18000);
  send(bot, 260);
  assert.equal(bot.time.timeOfDay, 18060);
});

test('a stopped daylight cycle (rate 0) stays put', () => {
  const bot = fakeBot();
  send(bot, 100, [{ id: 0, totalTicks: day + 6000, partialTick: 0, rate: 0 }]);
  for (let i = 0; i < 40; i++) bot.emit('physicsTick');
  send(bot, 900);
  assert.equal(bot.time.timeOfDay, 6000);
});

test('older servers (time inside the packet) are left to Mineflayer', () => {
  const bot = fakeBot();
  bot._client.emit('update_time', { age: [0, 100], time: [0, 3000] });
  assert.equal(bot.time.timeOfDay, 3000);
  assert.equal(bot.time.serverSynced, undefined);
});

test('i64 [high, low] with a high low word reads right', () => {
  assert.equal(gameTime.toBig([0, -1]), 4294967295n);
  assert.equal(gameTime.toBig([1, 5]), 4294967301n);
  assert.equal(gameTime.toBig(42), 42n);
  assert.equal(gameTime.toBig('x'), null);
});
