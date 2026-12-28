const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const store = require("../src/store");
const items = require("../src/items");
const { createRunner } = require("../src/runner");
const wait = ms => new Promise(r => setTimeout(r, ms));

// Inventory slots 9..44; items { name, type, count, slot }.
function fakeBot({ at = new Vec3(0.5, 64, 0.5), inv = [] } = {}) {
  const bot = new EventEmitter();
  bot.entity = { position: at.clone(), yaw: 0, pitch: 0 };
  bot.registry = { foodsByName: { bread: {} } };
  bot.experience = { level: 3, points: 40 };
  bot.chatLog = []; bot.looks = [];
  const slots = new Array(46).fill(null);
  inv.forEach((it, i) => { slots[9 + i] = { ...it, slot: 9 + i, type: it.type ?? it.name.length }; });
  bot.inventory = { slots, items: () => slots.filter((s, i) => s && i >= 9 && i <= 44), emptySlotCount: () => slots.slice(9, 45).filter(s => !s).length };
  bot.chat = msg => { bot.chatLog.push(msg); bot.onChat?.(msg); };
  bot.clickWindow = async (slot, button, mode) => { if (mode === 4) { bot.dropped = (bot.dropped || 0) + slots[slot].count; slots[slot] = null; } };
  bot.tossStack = async () => {};
  bot.look = async (yaw, pitch) => { bot.looks.push({ yaw, pitch }); bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
  bot.lookAt = async p => { bot.looks.push({ at: p }); };
  bot.closeWindow = () => { bot.currentWindow = null; };
  bot.pathfinder = { goals: [], goto: async g => { bot.pathfinder.goals.push(g); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); }, setGoal() {}, setMovements() {} };
  bot.clearControlStates = () => {};
  return bot;
}
const goals = { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
const full = n => Array.from({ length: 36 }, (_, i) => i < n ? { name: "diamond_sword", count: 1 } : { name: i % 2 ? "rotten_flesh" : "bone", count: 64 });

test("settings: validation and what's missing", () => {
  const c = store.validate({ spot: "10 64 -5", sellCommand: "/sell all", whenFull: "sellHome", keepItems: "minecraft:Bone, *_ingot" });
  assert.deepStrictEqual(c.spot, { x: 10, y: 64, z: -5 });
  assert.deepStrictEqual(c.keepItems, ["bone", "*_ingot"]);
  assert.throws(() => store.validate({ sellCommand: "sell all" }), /start with \//);
  assert.strictEqual(store.validate({ sellCommand: "" }).sellCommand, "");
  assert.throws(() => store.validate({ whenFull: "nope" }));
  assert.match(store.missing(store.DEFAULTS), /AFK spot/);
  assert.match(store.missing({ ...store.DEFAULTS, spot: { x: 0, y: 0, z: 0 }, discardMethod: "container" }), /discard block/);
  assert.strictEqual(store.missing({ ...store.DEFAULTS, spot: { x: 0, y: 0, z: 0 } }), null);
});

test("keeper keeps gear, food and the keep list", () => {
  const bot = fakeBot();
  const keep = items.keeper(bot, { keepFood: true, keepItems: ["*_ingot"] });
  for (const n of ["diamond_sword", "netherite_chestplate", "totem_of_undying", "bread", "iron_ingot", "shield"]) assert.ok(keep({ name: n }), n);
  for (const n of ["rotten_flesh", "bone", "arrow", "string"]) assert.ok(!keep({ name: n }), n);
  assert.ok(!items.keeper(bot, { keepFood: false, keepItems: [] })({ name: "bread" }));
});

test("sell counts what went, toss throws only leftovers in the set direction", async () => {
  const bot = fakeBot({ inv: [{ name: "diamond_sword", count: 1 }, { name: "bone", count: 64 }, { name: "gunpowder", count: 10 }] });
  bot.onChat = () => { bot.inventory.slots[10] = null; };   // the server sells the bone
  const keep = items.keeper(bot, { keepFood: true, keepItems: [] });
  const r = await items.sell(bot, { sellCommand: "/sell all", sellWaitSeconds: 0 }, keep, { nap: () => Promise.resolve() });
  assert.deepStrictEqual(r, { before: 74, after: 10, sold: 64 });
  const n = await items.toss(bot, { discardDirection: "east" }, keep);
  assert.strictEqual(n, 10);
  assert.strictEqual(bot.looks[0].yaw, -Math.PI / 2);
  assert.ok(bot.looks[0].pitch > 0, "aims a little up");
  assert.deepStrictEqual(bot.inventory.items().map(i => i.name), ["diamond_sword"]);
});

function runnerFor(bot, cfg, extra = {}) {
  const notes = [], overrides = [];
  const combat = { setOverride: (id, o, p) => overrides.push(["on", p]), clearOverride: () => overrides.push(["off"]), isEscaping: () => false, stats: () => null };
  const r = createRunner({ bot, id: 7, config: () => store.validate(cfg, store.DEFAULTS), online: () => true, goals, napScale: 0.01,
    notify: t => notes.push(t), shared: () => ({ combat, ...extra }) });
  return { r, notes, overrides };
}

test("runner walks to the spot, turns Kill Aura on there, sells and throws the rest when full", async () => {
  const bot = fakeBot({ inv: full(1) });
  bot.onChat = msg => { if (msg === "/sell all") for (let i = 10; i < 30; i++) bot.inventory.slots[i] = null; };
  const { r, overrides, notes } = runnerFor(bot, { spot: { x: 5, y: 64, z: 5 }, discardDirection: "south" });
  r.start();
  for (let i = 0; i < 100 && bot.inventory.items().length > 1; i++) await wait(100);
  await wait(800);
  r.stop();
  assert.deepStrictEqual({ ...bot.pathfinder.goals[0] }, { x: 5, y: 64, z: 5 });
  assert.deepStrictEqual(overrides.find(o => o[0] === "on")[1], { killAura: true, auraDefend: false });
  assert.deepStrictEqual(bot.chatLog, ["/sell all"]);
  assert.strictEqual(r.state.sells, 1);
  assert.ok(r.state.discarded > 0, "threw the unsold items");
  assert.deepStrictEqual(bot.inventory.items().map(i => i.name), ["diamond_sword"]);
  assert.deepStrictEqual(overrides.at(-1), ["off"], "Kill Aura override cleared on stop");
  assert.ok(notes.some(n => /took 1280 of/.test(n)), notes.join("\n"));
});

test("runner: whenFull home uses Drop inventory's home trip and comes back with the return command", async () => {
  const bot = fakeBot({ at: new Vec3(5.5, 64, 5.5), inv: full(1) });
  const trips = [];
  const homeDump = { run: async (id, b, reason) => { trips.push(reason); for (let i = 10; i < 45; i++) b.inventory.slots[i] = null; b.entity.position = new Vec3(5000, 70, 5000); return { message: "Put 2240 items in \"dumpchest\"", left: 0 }; } };
  bot.onChat = msg => { if (msg === "/home farm") bot.entity.position = new Vec3(8.5, 64, 8.5); };
  const { r } = runnerFor(bot, { spot: { x: 5, y: 64, z: 5 }, whenFull: "home", returnCommand: "/home farm", returnWaitSeconds: 0 }, { homeDump });
  r.start();
  await wait(4500);
  r.stop();
  assert.deepStrictEqual(trips, ["inventory is full"]);
  assert.ok(bot.chatLog.includes("/home farm"));
  assert.ok(r._atSpot(), "back at the AFK spot");
  assert.strictEqual(r.state.homeTrips, 1);
});

test("runner: requestTrip (Dump all bots) resolves when the trip is done; far without a return command pauses", async () => {
  const bot = fakeBot({ at: new Vec3(5.5, 64, 5.5), inv: [{ name: "bone", count: 5 }] });
  const homeDump = { run: async (id, b) => { b.entity.position = new Vec3(900, 64, 900); return { message: "dumped", left: 0 }; } };
  const { r } = runnerFor(bot, { spot: { x: 5, y: 64, z: 5 } }, { homeDump });
  r.start();
  await wait(30);
  const res = await r.requestTrip("dump all bots");
  assert.deepStrictEqual(res, { ok: true, message: "dumped", left: 0 });
  await wait(100);
  assert.strictEqual(r.state.status, "paused");
  assert.match(r.state.detail, /set a return command/);
  r.stop();
});
