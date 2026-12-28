const test = require("node:test");
const assert = require("node:assert");
const { toHand } = require("../src/hand");
const it = (name, slot, count = 1) => ({ name, slot, count });
function fakeBot(items, selected = 0) {
  const slots = Array(46).fill(null); for (const i of items) slots[i.slot] = i;
  const bot = { inventory: { slots }, quickBarSlot: selected, currentWindow: null, clicks: [], selections: [], get heldItem() { return slots[36 + bot.quickBarSlot]; },
    setQuickBarSlot(i) { bot.quickBarSlot = i; bot.selections.push(i); },
    async clickWindow(slot, place, mode) { bot.clicks.push([slot, place, mode]); if (bot.refuse) return; const a = slots[slot], b = slots[36 + place]; slots[slot] = b && { ...b, slot }; slots[36 + place] = a && { ...a, slot: 36 + place }; } };
  return bot;
}
const fullBar = (names) => names.map((n, i) => it(n, 36 + i));

test("already held: nothing is sent, also with a chest open", async () => {
  const bread = it("bread", 38, 5), bot = fakeBot([bread], 2); bot.currentWindow = {};
  assert.equal(await toHand(bot, bread), 2); assert.deepEqual([bot.clicks, bot.selections], [[], []]);
});
test("in the hotbar: only selected", async () => {
  const bread = it("bread", 40, 5), bot = fakeBot([it("iron_pickaxe", 36), bread]);
  assert.equal(await toHand(bot, bread), 0); assert.equal(bot.heldItem.name, "bread"); assert.deepEqual(bot.clicks, []);
});
test("out of the main inventory into an empty place, with one number-key swap", async () => {
  const bread = it("bread", 20, 5), bot = fakeBot([it("iron_pickaxe", 36), bread]);
  assert.equal(await toHand(bot, bread), 0); assert.deepEqual(bot.clicks, [[20, 1, 2]]); assert.equal(bot.heldItem.name, "bread"); assert.equal(bot.inventory.slots[36].name, "iron_pickaxe");
});
test("a full hotbar: tools stay, and what is held stays when it can", async () => {
  let bread = it("bread", 20), bot = fakeBot([...fullBar(["iron_axe", "bow", "dirt", "torch", "iron_sword", "shield", "dirt", "dirt", "dirt"]), bread], 2);
  await toHand(bot, bread); assert.deepEqual(bot.clicks, [[20, 3, 2]]); assert.equal(bot.inventory.slots[20].name, "torch");
  bread = it("bread", 20); bot = fakeBot([...fullBar(Array(9).fill("iron_axe")), bread], 8); await toHand(bot, bread); assert.deepEqual(bot.clicks, [[20, 0, 2]]);
});
test("a chest is open, or the server refuses the click: a clear error", async () => {
  const bread = it("bread", 20), bot = fakeBot([bread, it("dirt", 36)]); bot.currentWindow = {};
  await assert.rejects(toHand(bot, bread), /^Error: a container is open$/); bot.currentWindow = null; bot.refuse = true;
  await assert.rejects(toHand(bot, bread), /the server didn't move bread to the hotbar/); assert.equal(bot.quickBarSlot, 0);
});
