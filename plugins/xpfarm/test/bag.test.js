// 1.5.6: what the bot carries from one XP stint to the next (a bag full of carrots and potatoes).
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const store = require("../src/store");
const drops = require("../src/drops");
const { createRunner } = require("../src/runner");
const wait = ms => new Promise(r => setTimeout(r, ms));
const reg = { enchantments: { 33: { name: "sharpness" } } };
const C = { ...store.DEFAULTS, ...store.GRINDER_DEFAULTS, type: "grinder", targets: ["zombie", "skeleton"] };
const it = (name, count = 1, x = {}) => ({ name, count, components: [], ...x });
const ench = (id, level) => [{ type: "enchantments", data: { enchantments: [{ id, level }] } }];
const fullArmor = () => { const s = new Array(46).fill(null); for (const i of [5, 6, 7, 8]) s[i] = it("netherite_helmet"); return s; };
const fake = (slots = fullArmor()) => ({ registry: reg, inventory: { slots, items: () => slots.filter((x, i) => x && i >= 9 && i <= 44), emptySlotCount: () => 20 } });
const total = (items, name) => items.filter(x => x.name === name).reduce((n, x) => n + x.count, 0);
const named = items => items.map(x => `${x.name} ${x.count}`);

test("a new tracker's first look (after a restart): of a big pile, at most a stack counts as its own", () => {
  const bot = fake(), inv = [it("carrot", 64), it("carrot", 64), it("carrot", 64), it("carrot", 64), it("carrot", 44), it("potato", 20), it("cooked_chicken", 64), it("iron_ingot", 48)];
  const t = drops.tracker(() => reg); t.at(inv);
  const out = drops.pick(bot, C, inv, t.own());
  assert.strictEqual(total(out, "carrot"), 300 - drops.OWN_CAP);
  assert.strictEqual(total(out, "potato"), 0, "20 potatoes can be its food");
  assert.strictEqual(total(out, "iron_ingot"), 0, "less than a stack stays");
  assert.strictEqual(total(out, "cooked_chicken"), 0, "not a mob drop");
  const big = drops.tracker(() => reg, () => 128); big.at(inv);
  assert.strictEqual(total(drops.pick(bot, C, inv, big.own()), "carrot"), 300 - 128, "Auto eat set to carry more: that much");
});

test("after its first look, what it brings along is all its own, even above a stack", () => {
  const bot = fake(), t = drops.tracker(() => reg);
  t.at([it("potato", 10)]);                                     // its first look
  t.at([it("potato", 10), it("carrot", 30)]);                    // carrots from the zombies
  t.away();
  const inv = [it("potato", 10), it("carrot", 30), it("iron_ingot", 64), it("iron_ingot", 64), it("iron_ingot", 8)];
  t.at(inv);                                                     // back with 136 iron for an order
  assert.deepStrictEqual(named(drops.pick(bot, C, inv, t.own())), ["carrot 30"]);
});

test("the same bot keeps one tracker: drops left from the last stint aren't its own in the next", () => {
  const bot = fake(), a = drops.trackerFor(bot, () => reg);
  a.at([it("potato", 10)]);                        // arrives with its food
  a.at([it("potato", 10), it("carrot", 30)]);       // the stint ends before the carrots are worth a /trash
  const b = drops.trackerFor(bot, () => reg);
  assert.strictEqual(b, a, "a new runner for the same bot gets the same tracker");
  const inv = [it("potato", 22), it("carrot", 30)];
  b.away(); b.at(inv);                              // the next stint: it brought 12 more potatoes along
  assert.deepStrictEqual(named(drops.pick(bot, C, inv, b.own())), ["carrot 30"]);
  assert.notStrictEqual(drops.trackerFor(fake(), () => reg), a, "another bot, or a reconnect, starts afresh");
});

test("old drops it puts away between stints aren't held against the food it fetches", () => {
  const slots = fullArmor(), inv = Object.assign(new EventEmitter(), { slots, items: () => slots.filter((x, i) => x && i >= 9 && i <= 44) });
  const bot = { registry: reg, inventory: inv }, t = drops.trackerFor(bot, () => reg);
  const put = (i, x) => { const before = slots[i]; slots[i] = x; inv.emit("updateSlot", i, before, x); };
  put(20, it("potato", 10)); t.at(inv.items());            // arrives with its food
  put(21, it("carrot", 30)); t.at(inv.items());            // carrots from the zombies; then the stint ends
  t.away();
  put(21, null);                                           // put away at home
  put(22, it("carrot", 16)); put(23, it("carrot", 16));    // later it fetches 32 carrots to eat
  t.at(inv.items());
  assert.strictEqual(t.own().items.carrot, 32);
  assert.deepStrictEqual(drops.pick(bot, C, inv.items(), t.own()), []);
});

test("runner: carrots left from the last stint go with the next stint's drops (same bot, new runner)", async () => {
  const slots = fullArmor(), bot = Object.assign(new EventEmitter(), fake(slots));
  bot.entity = { position: new Vec3(0, 64, 0) }; bot.entities = {}; bot.experience = { level: 5, points: 0 }; bot.food = 20;
  bot.pathfinder = { setGoal() {}, setMovements() {}, goto: async () => {} }; bot.clearControlStates = () => {};
  slots[36] = it("netherite_sword", 1, { durabilityUsed: 40, components: ench(33, 12) }); slots[20] = it("potato", 10);
  let opened = 0;
  bot.chat = msg => { assert.strictEqual(msg, "/trash"); opened++; const w = { slots: new Array(90).fill(null), inventoryStart: 54, inventoryEnd: 90 }; for (let i = 9; i <= 44; i++) w.slots[45 + i] = slots[i]; bot.w = w; setTimeout(() => bot.emit("windowOpen", w), 5); };
  bot.clickWindow = async i => { bot.w.slots[i] = null; slots[i - 45] = null; };
  bot.closeWindow = () => {};
  const combat = { setOverride() {}, clearOverride() {}, stats: () => null, regearOn: () => false };
  const runner = () => createRunner({ bot, id: 3, config: () => ({ ...C, spot: { x: 0, y: 64, z: 0 }, fetchArmor: false, stopAtLevel: 30 }), online: () => true, napScale: 0.02, notify() {},
    goals: { GoalBlock: class {}, GoalNear: class {} }, shared: () => ({ combat }), onStop() {} });
  const r1 = runner(); r1.start(); await wait(150);
  slots[21] = it("carrot", 30); await wait(500);
  assert.strictEqual(opened, 0, "30 carrots aren't worth a /trash yet");
  r1.stop(); await wait(120);                      // a borrowed turn ends: no last /trash
  const r2 = runner(); r2.start(); await wait(500);
  assert.strictEqual(opened, 0);
  slots[22] = it("carrot", 31); await wait(2500);
  assert.strictEqual(opened, 1, "61 carrots: one /trash");
  assert.strictEqual(slots[21], null, "the last stint's carrots went too");
  assert.strictEqual(slots[22], null);
  assert.strictEqual(slots[20]?.count, 10, "its own potatoes stay");
  r2.stop();
});
