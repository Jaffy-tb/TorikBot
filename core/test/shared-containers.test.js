const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const containers = require("../src/shared/containers");

test("containers: reports the title and contents of every chest a bot opens and closes", async () => {
  const bot = new EventEmitter();
  const slots = [{ name: "enchanted_book", count: 1 }, { name: "enchanted_book", count: 1 }, null];
  const w = { title: JSON.stringify({ text: "Mending" }), inventoryStart: 3, slots };
  bot.openBlock = async () => w;
  containers.install(bot, 7);
  const seen = [];
  const off = containers.on("closed", e => seen.push(e));
  containers.on("closed", () => { throw new Error("a bad listener"); });
  await bot.openBlock({ name: "chest", position: { x: 1, y: 2, z: 3 } });
  slots[0] = null;   // the bot took one book
  bot.emit("windowClose", w);
  bot.emit("windowClose", w);   // a second close is ignored
  off();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].pos, { x: 1, y: 2, z: 3 });
  assert.equal(seen[0].title, "Mending");
  assert.equal(seen[0].botId, 7);
  assert.equal(seen[0].openedUsed, 2);
  assert.equal(seen[0].used, 1);
  assert.equal(seen[0].slots, 3);
});

test("containers: also when Mineflayer adds openBlock later (session.js installs right after createBot)", async () => {
  const bot = new EventEmitter(), w = { title: null, inventoryStart: 1, slots: [{ name: "stick", count: 1 }] }, seen = [];
  containers.install(bot, 8);
  bot.openBlock = async () => w; bot.emit("inject_allowed");
  const off = containers.on("closed", e => { if (e.botId === 8) seen.push(e); });
  await bot.openBlock({ name: "chest", position: { x: 1, y: 2, z: 3 } }); bot.emit("windowClose", w); off();
  assert.equal(seen.length, 1); assert.equal(seen[0].used, 1);
});
