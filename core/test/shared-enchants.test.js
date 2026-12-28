const test = require("node:test");
const assert = require("node:assert");
const mineflayer = require("mineflayer");
const enchants = require("../src/shared/enchants");

test("enchants: a real bot's dig time works with 26.1's raw enchantments on tool and helmet", async () => {
  const bot = mineflayer.createBot({ host: "127.0.0.1", port: 1, username: "x", version: "1.21.4", logErrors: false }); bot.on("error", () => {});
  await new Promise(res => bot.once("inject_allowed", () => { enchants.fix(bot); res(); }));
  assert.ok(bot.digTime.__torikEnch, "installed as session.js does it");
  const raw = { enchantments: [{ id: 0, level: 3 }] }; let got = null;
  bot.entity = { position: { offset: () => ({}) }, onGround: true, effects: {} }; bot.blockAt = () => null; bot.game = { gameMode: "survival" };
  const slots = [...new Array(46).fill(null)]; slots[5] = { type: 5, enchants: raw }; slots[36] = { type: 9, enchants: raw };
  bot.inventory = { slots }; bot.quickBarSlot = 0; bot.inventory.hotbarStart = 36;
  assert.equal(bot.digTime({ material: "x", digTime: (...a) => { got = a; return 7; } }), 7);
  assert.equal(got[4].length, 2); assert.equal(got[4][0].lvl, 3);
  assert.equal(typeof enchants.fix(bot), "function");
});
