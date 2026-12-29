const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const store = require("../src/store");
const drops = require("../src/drops");
const trash = require("../src/trash");
const { stalling } = require("../../../core/test/support/stalling-server");
const { STEADY } = require("../src/core-lib")("hands"); STEADY.ms = 60; STEADY.maxMs = 1000;
const { createRunner } = require("../src/runner");
const wait = ms => new Promise(r => setTimeout(r, ms));
const reg = { enchantments: { 33: { name: "sharpness" }, 22: { name: "power" } } };
const C = { ...store.DEFAULTS, ...store.GRINDER_DEFAULTS, type: "grinder", targets: ["zombie", "skeleton"] };
const it = (name, count = 1, x = {}) => ({ name, count, components: [], ...x });
const used = (name, x = {}) => it(name, 1, { durabilityUsed: 40, ...x });
const ench = (id, level) => [{ type: "enchantments", data: { enchantments: [{ id, level }] } }];
const fullArmor = () => { const s = new Array(46).fill(null); for (const i of [5, 6, 7, 8]) s[i] = it("netherite_helmet"); return s; };
const fake = (slots = fullArmor()) => ({ registry: reg, inventory: { slots, items: () => slots.filter((x, i) => x && i >= 9 && i <= 44), emptySlotCount: () => 20 } });
const names = l => l.map(x => x.name).sort();

test("zombie and skeleton drops go; the bot's own things stay", () => {
  const bot = fake(), own = { items: { potato: 10, iron_ingot: 5 }, gear: new Set() };
  const inv = [it("rotten_flesh", 12), it("bone", 9), it("arrow", 30), it("iron_ingot", 5), it("iron_ingot", 2), it("potato", 12), it("carrot", 1),
    used("bow"), used("bow", { components: ench(22, 3) }), used("iron_sword"), used("leather_boots"),
    it("bread", 20), it("golden_carrot", 20), it("totem_of_undying"), it("tipped_arrow", 3), it("bow"),
    used("diamond_helmet"), used("netherite_sword", { components: ench(33, 12) }), used("iron_helmet", { customName: "Singularity Helmet" }),
    used("bow", { components: ench(22, 12) }), it("bone", 3, { customName: "Magic bone" })];
  const out = drops.pick(bot, C, inv, own);
  assert.deepStrictEqual(names(out), ["arrow", "bone", "bow", "bow", "carrot", "iron_ingot", "iron_sword", "leather_boots", "rotten_flesh"]);
  assert.strictEqual(out.find(x => x.name === "iron_ingot").count, 2, "the 5 iron it brought stay");
  assert.ok(!drops.pick(bot, C, inv, own, x => x.name === "iron_sword").some(x => x.name === "iron_sword"), "a kit order's piece stays");
});

test("its only sword and armor for an empty slot stay; drops of mobs it doesn't farm stay", () => {
  const slots = fullArmor(); slots[8] = null;
  assert.deepStrictEqual(names(drops.pick(fake(slots), C, [used("iron_sword"), used("iron_boots"), used("iron_helmet")])), ["iron_helmet"]);
  assert.deepStrictEqual(names(drops.pick(fake(), { ...C, targets: ["zombie"] }, [it("bone", 5), it("rotten_flesh", 5)])), ["rotten_flesh"]);
  assert.deepStrictEqual(names(drops.pick(fake(), { ...C, mobDrops: false }, [it("bone", 5), used("bow"), it("rotten_flesh", 5)])), ["rotten_flesh"]);
});

test("tracker: what it brings is its own, what it picks up at the spot isn't", () => {
  const t = drops.tracker(() => reg), mine = used("bow", { components: ench(22, 2) });
  assert.ok(!t.ready());
  t.at([it("potato", 8), mine]);
  t.at([it("potato", 11), mine]);
  assert.strictEqual(t.own().items.potato, 8);
  assert.ok(!drops.junkGear(mine, t.own(), reg));
  t.away(); t.at([it("potato", 31), mine]);           // fetched 20 more to eat
  assert.strictEqual(t.own().items.potato, 28);
  t.at([it("potato", 4)]);                            // ate
  assert.strictEqual(t.own().items.potato, 4);
});

test("due: a stack of bones, six pieces of mob gear, or a full inventory", () => {
  const with_ = (list, free = 20) => { const b = fake(); list.forEach((x, i) => { b.inventory.slots[9 + i] = x; }); b.inventory.emptySlotCount = () => free; return b; };
  assert.ok(trash.due(with_([it("bone", 60)]), C));
  assert.ok(!trash.due(with_([it("bone", 40), it("arrow", 40)]), C));
  assert.ok(trash.due(with_([it("bone", 4)], 1), C));
  const gear = with_(Array.from({ length: 6 }, () => used("bow")));
  const unsold = new Set(["bow", "bone"]);
  assert.ok(trash.due(gear, C)); assert.ok(!trash.due(gear, C, undefined, { unsold }), "nobody takes bows: they wait");
  gear.inventory.emptySlotCount = () => 4;
  assert.ok(trash.due(gear, C, undefined, { unsold }), "until the inventory is nearly full");
  assert.ok(!trash.due(with_([it("bone", 64)], 2), C, undefined, { unsold }), "one stack isn't worth the walk");
});

test("/sell hand: an item the server won't buy doesn't hold up the rest", async () => {
  const b = fake(), s = b.inventory.slots;
  s[36] = it("bone", 10, { slot: 36 }); s[37] = it("rotten_flesh", 10, { slot: 37 });
  b.setQuickBarSlot = i => { b.q = b.quickBarSlot = i; };   // like mineflayer: bot.quickBarSlot is set at once
  b.chat = () => { if (s[36 + b.q].name === "rotten_flesh") s[36 + b.q] = null; };
  const r = await trash.sellHand(b, C, undefined);
  assert.strictEqual(r.sold, 10); assert.match(r.refused, /didn't take the bone/);
});

test("runner: targets both mobs, trashes only the drops, and the last ones before it stops at its level", async () => {
  const slots = fullArmor(), bot = Object.assign(new EventEmitter(), fake(slots));
  bot.entity = { position: new Vec3(0.5, 64, 0.5) }; bot.entities = {}; bot.experience = { level: 5, points: 0 }; bot.food = 20;
  bot.pathfinder = { setGoal() {}, setMovements() {}, goto: async () => {} }; bot.clearControlStates = () => {};
  slots[36] = used("netherite_sword", { components: ench(33, 12) }); slots[20] = it("potato", 10);
  let opened = 0;
  bot.chat = msg => { assert.strictEqual(msg, "/trash"); opened++; const w = { slots: new Array(90).fill(null), inventoryStart: 54, inventoryEnd: 90 }; for (let i = 9; i <= 44; i++) w.slots[45 + i] = slots[i]; bot.w = w; setTimeout(() => bot.emit("windowOpen", w), 5); };
  bot.clickWindow = async i => { bot.w.slots[i] = null; slots[i - 45] = null; };
  bot.closeWindow = () => {};
  const auras = [], combat = { setOverride: (id, o, p) => auras.push(p), clearOverride() {}, stats: () => null, regearOn: () => false };
  let stopped = null;
  const r = createRunner({ bot, id: 3, config: () => ({ ...C, spot: { x: 0, y: 64, z: 0 }, fetchArmor: false, stopAtLevel: 30 }), online: () => true, napScale: 0.02, notify() {},
    goals: { GoalBlock: class {}, GoalNear: class {} }, shared: () => ({ combat }), onStop: why => { stopped = why; } });
  r.start(); await wait(100);
  assert.deepStrictEqual(auras.filter(a => a.killAura).at(-1).auraOnly, ["zombie", "skeleton"]);
  slots[21] = it("bone", 61); slots[22] = it("arrow", 7); slots[23] = used("bow"); slots[24] = it("potato", 2);
  await wait(2500);
  assert.strictEqual(opened, 1);
  assert.deepStrictEqual(names(bot.inventory.items()), ["netherite_sword", "potato"]);
  assert.strictEqual(slots[20].count, 10);
  slots[21] = it("bone", 3); await wait(60);
  assert.strictEqual(opened, 1, "3 bones aren't worth a /trash yet");
  bot.experience = { level: 30, points: 0 }; await wait(2500);
  assert.match(stopped, /reached XP level 30/);
  assert.strictEqual(opened, 2); assert.strictEqual(slots[21], null);
});

test("matcher: knows the drops in a chest window's copies, never what stays", () => {
  const b = fake(); [it("bone", 9), it("potato", 10), it("potato", 2), used("iron_sword"), used("bow"), it("bread", 5)].forEach((x, i) => { b.inventory.slots[9 + i] = x; });
  const m = trash.matcher(b, C, { own: { items: { potato: 10 }, gear: new Set() } });
  assert.ok(m(it("bone", 9)) && m(used("bow")));
  assert.ok(!m(it("potato", 2)) && !m(used("iron_sword")) && !m(it("bread", 5)) && !m(it("bow")) && !m(it("bone", 1, { customName: "x" })) && !m(null));
});

test("runner: /trash and /sell hand both fail: drops wait, then only the drops go into the dumpchest", async t => {
  const chests = require("../src/core-lib")("trade").chests, real = chests.depositNamed; t.after(() => { chests.depositNamed = real; });
  const slots = fullArmor(), bot = Object.assign(new EventEmitter(), fake(slots));
  bot.entity = { position: new Vec3(0.5, 64, 0.5) }; bot.entities = {}; bot.experience = { level: 5, points: 0 }; bot.food = 20;
  bot.pathfinder = { setGoal() {}, setMovements() {}, goto: async () => {} }; bot.clearControlStates = () => {}; bot.closeWindow = () => {};
  bot.setQuickBarSlot = i => { bot.q = i; }; bot.clickWindow = async (a, hb) => { [slots[a], slots[36 + hb]] = [slots[36 + hb], slots[a]]; };
  let free = 20; bot.inventory.emptySlotCount = () => free; bot.chat = () => {};
  slots[36] = used("netherite_sword"); slots[20] = it("iron_ingot", 30);
  let deposits = 0, homes = 0;
  chests.depositNamed = async (b, o) => { assert.strictEqual(o.name, "dumpchest"); deposits++; let n = 0; slots.forEach((x, i) => { if (i >= 9 && o.pick(x)) { n += x.count; slots[i] = null; } }); return { stored: n, left: 0, problems: [] }; };
  const r = createRunner({ bot, id: 3, config: () => ({ ...C, targets: [], hostile: true, spot: { x: 0, y: 64, z: 0 }, fetchArmor: false, storeFallback: true }), online: () => true, napScale: 0.02, notify() {},
    goals: { GoalBlock: class {}, GoalNear: class {} }, shared: () => ({ homeDump: { run: async () => { homes++; return {}; } }, combat: { setOverride() {}, clearOverride() {}, stats: () => null, regearOn: () => false } }) });
  r.start(); await wait(100);
  slots[21] = it("bone", 61); slots[22] = used("bow"); slots[23] = it("arrow", 5);
  await wait(11000);
  assert.strictEqual(deposits, 0, "not full yet: it keeps farming"); assert.strictEqual(r.state.status, "farming");
  free = 3; await wait(9000);
  r.stop();
  assert.strictEqual(deposits, 1); assert.strictEqual(homes, 0);
  assert.deepStrictEqual(names(bot.inventory.items()), ["iron_ingot", "netherite_sword"]);
});

test("/trash without permission: fails at once and is remembered for this connection", async () => {
  const b = Object.assign(new EventEmitter(), fake()); b.inventory.slots[9] = it("bone", 60);
  b.chat = () => setTimeout(() => { b.emit("messagestr", "Bob: my rank is low"); b.emit("messagestr", "\u25b2 Opening the trash bin anywhere comes with a rank or as its own perk at the store"); }, 5);
  const t0 = Date.now();
  assert.ok(!trash.refused(b, C));
  await assert.rejects(trash.trash(b, C, undefined), /isn't allowed/);
  assert.ok(Date.now() - t0 < 1000); assert.ok(trash.refused(b, C));
  assert.strictEqual(b.listenerCount("messagestr") + b.listenerCount("windowOpen"), 0);
});

// 1.5.7: Kill Aura can take the sword between the slot change and the command. Then the sale was skipped
// and the drops went into storage.
test("1.5.7: /sell hand turns back to the drop when only the selected slot changed", async () => {
  const b = fake(), s = b.inventory.slots; s[36] = used("netherite_sword", { slot: 36 }); s[37] = it("bone", 40, { slot: 37 });
  b.quickBarSlot = 0; const sent = [];
  b.setQuickBarSlot = i => { b.quickBarSlot = i; if (!sent.length && i === 1 && !b.stolen) { b.stolen = true; setTimeout(() => { b.quickBarSlot = 0; }, 5); } };
  b.chat = m => { sent.push([m, s[36 + b.quickBarSlot]?.name]); s[36 + b.quickBarSlot] = null; };
  const r = await trash.sellHand(b, C, undefined);
  assert.ok(b.stolen); assert.deepStrictEqual(sent, [["/sell hand", "bone"]]); assert.strictEqual(r.sold, 40);
  assert.strictEqual(s[36].name, "netherite_sword");
});
test("1.5.9: /sell hand waits until the hand has been still", async () => {
  const b = Object.assign(new EventEmitter(), fake()), s = b.inventory.slots; s[36] = used("netherite_sword", { slot: 36 }); s[37] = it("bone", 40, { slot: 37 });
  b.quickBarSlot = 0; let at = Date.now(), turns = 0, still = 0; const set = n => { if (b.quickBarSlot !== n) at = Date.now(); b.quickBarSlot = n; b.emit("heldItemChanged"); };
  b.setQuickBarSlot = n => { set(n); if (n === 1 && turns++ < 2) setTimeout(() => set(0), 30); };
  b.chat = () => { still = Date.now() - at; s[36 + b.quickBarSlot] = null; };
  const r = await trash.sellHand(b, C, undefined);
  assert.strictEqual(r.sold, 40); assert.ok(still >= STEADY.ms - 5, `still for ${still} ms`);
  assert.strictEqual(s[36].name, "netherite_sword"); assert.strictEqual(b.listenerCount("heldItemChanged"), 0);
  s[37] = it("bone", 40, { slot: 37 }); b.quickBarSlot = 0; let sent = 0; b.chat = () => { sent++; };
  b.setQuickBarSlot = n => { set(n); if (n === 1) setTimeout(() => set(0), 10); };
  assert.strictEqual((await trash.sellHand(b, C, undefined)).sold, 0); assert.strictEqual(sent, 0, "a hand that never stays still sells nothing");
});
test("1.5.11: a server that stands still for 3 seconds sells the drop, not the sword; without an answer nothing is sold", async () => {
  const start = o => {
    const b = Object.assign(new EventEmitter(), fake()), s = b.inventory.slots; s[36] = used("netherite_sword", { slot: 36 }); s[37] = it("bone", 40, { slot: 37 });
    b.quickBarSlot = 0; b.setQuickBarSlot = n => { b.quickBarSlot = n; }; b.chat = () => { s[36 + b.quickBarSlot] = null; };
    return { b, s, server: stalling(b, o) };
  };
  let { b, s, server } = start(); server.stall(3000);
  assert.strictEqual((await trash.sellHand(b, C, undefined)).sold, 40); assert.deepStrictEqual(server.sold, ["bone"]); assert.strictEqual(s[36].name, "netherite_sword");
  ({ b, s, server } = start({ late: true })); server.stallAtCommand(4600);
  assert.strictEqual((await trash.sellHand(b, C, undefined)).sold, 40); assert.deepStrictEqual(server.sold, ["bone"]);
  ({ b, s, server } = start()); server.stall(3000); STEADY.answerMs = 200;
  try { assert.strictEqual((await trash.sellHand(b, C, undefined)).sold, 0); } finally { STEADY.answerMs = 15000; }
  assert.deepStrictEqual(server.sold, []);
});
test("1.5.7: mob drops don't go into storage unless asked for", () => {
  assert.strictEqual(require("../src/store").DEFAULTS.storeFallback, false);
  assert.strictEqual(require("../src/store").validate({ storeFallback: true }).storeFallback, true);
});
