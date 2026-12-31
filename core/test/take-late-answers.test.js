"use strict";
// rc.176: a bot that asked for 256 wheat came home with 19 stacks: it had some on it already (the last tests).
// Also: a server that answers late made a bot take too much out of a chest. Its answer to the first of several
// clicks passed for the answer to all of them, so the bot thought most had failed and took other stacks instead.
const { test } = require("node:test"), assert = require("node:assert/strict"), { EventEmitter } = require("node:events");
const { takeFromChest } = require("../src/shared/trade/inventory"), speed = require("../src/bot/speed");
const CHEST = 27, copy = l => l.map(i => i && { ...i }), wheat = count => ({ name: "wheat", count, stackSize: 64 });
// The server moves a stack at once and answers every click, and every question, with the whole window `late` ms on.
function world({ late = 0, stacks = 27, size = 64, ignore = () => false, silent = false } = {}) {
  const real = Array.from({ length: CHEST + 36 }, (_, i) => i < stacks ? wheat(size) : null), w = { inventoryStart: CHEST, inventoryEnd: CHEST + 36, slots: copy(real) };
  const answers = new EventEmitter(), bot = { currentWindow: w, supportFeature: () => true }; let clicks = 0;
  const move = (l, s) => { const to = l.findIndex((x, i) => i >= CHEST && !x); if (l[s] && to >= 0) { l[to] = l[s]; l[s] = null; } };
  const answer = () => { if (silent) return; const now = copy(real); setTimeout(() => { w.slots = now; answers.emit("items"); }, typeof late === "function" ? late(clicks) : late); };
  bot.clickWindow = async s => { if (!ignore(++clicks)) move(real, s); move(w.slots, s); answer(); };
  bot._syncWindow = () => { const p = new Promise(r => answers.once("items", r)); answer(); return p; };
  return { bot, w, taken: () => real.slice(CHEST).reduce((n, i) => n + (i?.count || 0), 0), clicks: () => clicks };
}
speed.useMode?.("exact");
for (const late of [0, 60, 150, 300, 500, 900, 1500]) test(`answers ${late} ms late: takes what was asked for, no more, and says so`, async () => {
  const x = world({ late }), got = await takeFromChest(x.bot, x.w, "wheat", { max: 256, keepFree: 1 });
  assert.equal(x.taken(), 256); assert.equal(got, 256);
});
test("answers that come ever later", async () => {
  const x = world({ late: n => 100 + n * 150 }), got = await takeFromChest(x.bot, x.w, "wheat", { max: 256, keepFree: 1 }); assert.deepEqual([x.taken(), got], [256, 256]);
});
// The first answer comes, the others wait for a while and then come all at once (a spike).
for (const [first, rest] of [[500, 650], [450, 700], [520, 900], [600, 1200], [500, 1600]]) test(`a spike: one answer after ${first} ms, the others together after ${rest} ms`, async () => {
  const t0 = Date.now(), x = world({ late: n => (n <= 1 ? first : Math.max(rest, Date.now() - t0 + 60)) - (Date.now() - t0) }), got = await takeFromChest(x.bot, x.w, "wheat", { max: 256, keepFree: 1 });
  await new Promise(r => setTimeout(r, 100)); assert.deepEqual([x.taken(), got], [256, 256]);
});
test("part stacks: at most one more than asked for", async () => {
  const x = world({ late: 400, size: 20 }), got = await takeFromChest(x.bot, x.w, "wheat", { max: 100, keepFree: 1 }); assert.deepEqual([x.taken(), got], [100, 100]);
});
test("clicks the server really ignored are made again", async () => {
  const x = world({ late: 200, ignore: n => n === 2 || n === 3 }), got = await takeFromChest(x.bot, x.w, "wheat", { max: 256, keepFree: 1 }); assert.deepEqual([x.taken(), got], [256, 256]);
});
test("a server that answers in time isn't asked more often than before", async () => {
  const x = world({ late: 5 }), t = Date.now(); await takeFromChest(x.bot, x.w, "wheat", { max: 128, keepFree: 1 }); assert.equal(x.clicks(), 2); assert.ok(Date.now() - t < 900);
});
// With the library's own window: a shift-click tops up the part stack in the bag out of the very item that was clicked.
const registry = require("prismarine-registry")("1.21.4"), Item = require("prismarine-item")(registry), windows = require("prismarine-windows")(registry), id = registry.itemsByName.wheat.id;
for (const mine of [[], [60], [63, 10], [30]]) for (const size of [64, 60]) test(`a bag with ${mine.join(" and ") || "no"} wheat, stacks of ${size}: less than a stack over what was asked for`, async () => {
  const w = windows.createWindow(1, "minecraft:generic_9x6", "x", 54); for (let i = 0; i < 40; i++) w.updateSlot(i, new Item(id, size)); mine.forEach((n, i) => w.updateSlot(w.inventoryStart + i, new Item(id, n)));
  const bot = { currentWindow: w, supportFeature: () => true, _syncWindow: async () => {}, clickWindow: async (slot, mouseButton, mode) => { w.acceptClick({ slot, mouseButton, mode, id: 1, windowId: 1, item: w.slots[slot] }); } };
  const got = await takeFromChest(bot, w, "wheat", { max: 256, keepFree: 1 }); assert.ok(got >= 256 && got < 256 + size, String(got));
});
