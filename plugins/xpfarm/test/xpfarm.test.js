const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const store = require("../src/store");
const button = require("../src/button");
const { createRunner } = require("../src/runner");
const wait = ms => new Promise(r => setTimeout(r, ms));

// A stone button at 2 64 0 on the east face of a wall, facing west toward the bot.
function fakeBot({ at = new Vec3(0.5, 64, 0.5), buttonAt = new Vec3(2, 64, 0), facing = "west", ignore = 0 } = {}) {
  const bot = new EventEmitter();
  bot.entity = { position: at.clone(), eyeHeight: 1.62 };
  bot.experience = { level: 5, points: 0 };
  bot.entities = {};
  bot.inventory = { slots: new Array(46).fill(null), items: () => [] };
  bot.quickBarSlot = 0; bot.setQuickBarSlot = i => { bot.quickBarSlot = i; };
  let powered = false; bot.clicks = [];
  const btn = () => ({ name: "stone_button", position: buttonAt, getProperties: () => ({ face: "wall", facing, powered }) });
  bot.blockAt = p => (p.floored(), true) && (p.x === buttonAt.x && p.y === buttonAt.y && p.z === buttonAt.z) ? btn() : { name: "air", position: p, getProperties: () => ({}) };
  bot.activateBlock = async (b, dir, cursor) => { bot.clicks.push({ dir, cursor }); if (ignore > 0) { ignore--; return; } powered = true; setTimeout(() => { powered = false; }, 60); };
  bot.lookAt = async () => {};
  bot.pathfinder = { goals: [], goto: async g => { bot.pathfinder.goals.push(g); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); }, setGoal() {}, setMovements() {} };
  bot.clearControlStates = () => {};
  return bot;
}
const goals = { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } } };
const fish = (id, x, z = 0.5) => ({ id, name: "silverfish", position: new Vec3(x, 64, z) });

test("settings: validation and what's missing", () => {
  const c = store.validate({ spot: "10 64 -5", button: "12, 65, -5", pressMode: "timer", pressEverySeconds: 20, auraRange: 3.5 });
  assert.deepStrictEqual(c.button, { x: 12, y: 65, z: -5 });
  assert.strictEqual(c.auraRange, 3.5);
  assert.throws(() => store.validate({ pressMode: "sometimes" }));
  assert.throws(() => store.validate({ pressEverySeconds: 1 }), /from 3/);
  assert.throws(() => store.validate({ returnCommand: "home" }), /start with \//);
  assert.match(store.missing(store.DEFAULTS), /stand spot/);
  assert.match(store.missing({ ...store.DEFAULTS, spot: { x: 0, y: 64, z: 0 } }), /button/);
  assert.strictEqual(store.missing({ ...store.DEFAULTS, spot: { x: 0, y: 64, z: 0 }, button: { x: 1, y: 64, z: 0 } }), null);
});

test("button: clicks the visible face of a wall button and checks it powered", async () => {
  const bot = fakeBot();
  const a = button.aim(bot.blockAt(new Vec3(2, 64, 0)));
  assert.deepStrictEqual({ ...a.direction }, { x: -1, y: 0, z: 0 });
  assert.ok(a.cursor.x > 0.8, "cursor on the west-facing front of the button");
  const r = await button.press(bot, { x: 2, y: 64, z: 0 }, {});
  assert.ok(r.ok); assert.strictEqual(bot.clicks.length, 1);
  // Ignored once: clicks again; ignored twice: says why.
  const b2 = fakeBot({ ignore: 1 });
  assert.ok((await button.press(b2, { x: 2, y: 64, z: 0 }, {})).ok);
  assert.strictEqual(b2.clicks.length, 2);
  await assert.rejects(button.press(fakeBot({ ignore: 2 }), { x: 2, y: 64, z: 0 }, {}), /didn't react/);
  await assert.rejects(button.press(bot, { x: 9, y: 64, z: 9 }, {}), /no button/);
});

test("button out of reach: walks next to it first", async () => {
  const bot = fakeBot({ buttonAt: new Vec3(12, 64, 0) });
  let asked = null;
  const approach = async d => { asked = d; bot.entity.position = new Vec3(9.5, 64, 0.5); };
  const r = await button.press(bot, { x: 12, y: 64, z: 0 }, { approach });
  assert.ok(r.ok && r.walked);
  assert.strictEqual(asked, "11.5");
  // 5 blocks away counts as in reach for the server (block reach + 1 to the block's box).
  const near = fakeBot({ at: new Vec3(7.5, 64, 0.5), buttonAt: new Vec3(12, 64, 0) });
  assert.ok(button.inReach(near, { x: 12, y: 64, z: 0 }));
  await assert.rejects(button.press(fakeBot({ buttonAt: new Vec3(12, 64, 0) }), { x: 12, y: 64, z: 0 }, {}), /out of reach/);
});

function runnerFor(bot, cfg, extra = {}) {
  const notes = [], overrides = [];
  const combat = { setOverride: (id, o, p) => overrides.push(["on", o, p]), clearOverride: (id, o) => overrides.push(["off", o]), isEscaping: () => false, stats: () => null };
  let t = 1000000;
  const r = createRunner({ bot, id: 3, config: () => ({ ...store.validate(cfg, store.DEFAULTS), type: cfg.type || "infestation" }), online: () => true, goals, napScale: 0.02,
    notify: x => notes.push(x), shared: () => ({ combat, ...extra }), now: () => t, ...(extra.opts || {}) });
  return { r, notes, overrides, tick: s => { t += s * 1000; } };
}

test("1.5.3: the sword search runs once per bot in 10 minutes, not once per runner (farmTo makes a new runner each time)", async () => {
  const cfg = { spot: "0 64 0", button: "2 64 0", pressEverySeconds: 10, clearSeconds: 3 };
  const SW = new Set(["netherite_sword", "diamond_sword", "iron_sword", "golden_sword", "stone_sword", "wooden_sword"]);
  const asked = [];
  const storage = { sources: n => { if (SW.has(n)) asked.push(n); return []; }, stock: () => 0 };
  const run = async (bot, opts = {}) => { const { r } = runnerFor(bot, cfg, { storage, opts }); r.start(); await wait(300); r.stop(); await wait(50); };
  const bot = fakeBot({ at: new Vec3(0.5, 64, 0.5) });
  await run(bot);
  assert.strictEqual(asked.length, 6, `one search over the 6 sword kinds: ${asked}`);
  await run(bot);
  assert.strictEqual(asked.length, 6, "a second runner for the same bot within 10 minutes doesn't search again");
  await run(bot, { now: () => 1000000 + 11 * 60000 });
  assert.strictEqual(asked.length, 12, "11 minutes later it searches again");
  await run(fakeBot({ at: new Vec3(0.5, 64, 0.5) }));
  assert.strictEqual(asked.length, 18, "another bot searches at once");
});

test("runner: walks to the spot, Kill Aura for silverfish only with no sweeps, presses, waits for the silverfish to die", async () => {
  const bot = fakeBot({ at: new Vec3(-5.5, 64, 0.5) });
  const cfg = { spot: "0 64 0", button: "2 64 0", pressEverySeconds: 10, clearSeconds: 3, protectNames: "Rex" };
  const { r, overrides, tick } = runnerFor(bot, cfg);
  r.start();
  await wait(350);
  assert.deepStrictEqual({ ...bot.pathfinder.goals[0] }, { x: 0, y: 64, z: 0 });
  const on = overrides.find(o => o[0] === "on" && o[2].killAura);
  assert.deepStrictEqual(on[2].auraOnly, ["silverfish"]);
  assert.deepStrictEqual(on[2].auraNeverNames, ["Rex"]);
  assert.strictEqual(on[2].auraNoSweep, true);
  assert.strictEqual(on[2].auraDefend, false);
  assert.strictEqual(r.state.presses, 1, "first press right away");
  // Silverfish come out: no press while they live, even after the minimum gap.
  bot.entities = { 7: fish(7, 1.5), 8: fish(8, 2.5, 1.5) };
  tick(15); await wait(300);
  assert.strictEqual(r.state.presses, 1);
  assert.strictEqual(r.state.silverfish, 2);
  // All dead: waits clearSeconds for the XP, then presses.
  bot.entities = {}; await wait(80);
  tick(1); await wait(80);
  assert.strictEqual(r.state.presses, 1, "not before the clear time");
  tick(3); await wait(350);
  assert.strictEqual(r.state.presses, 2);
  assert.strictEqual(r.state.waves, 1);
  r.stop();
  assert.deepStrictEqual(overrides.at(-1), ["off", "xpfarm"]);
  assert.ok(overrides.some(o => o[0] === "on" && o[2].killAura === false), "Kill Aura held off while walking, not left to Combat's own settings");
});

test("runner: timer mode, the empty-dispenser warning and stop at level", async () => {
  const bot = fakeBot();
  let stopped = null;
  const { r, notes, tick } = runnerFor(bot, { spot: "0 64 0", button: "2 64 0", pressMode: "timer", pressEverySeconds: 5, noSpawnPresses: 2 },
    { opts: { onStop: why => { stopped = why; } } });
  r.start();
  await wait(300);
  for (let i = 0; i < 2; i++) { tick(6); await wait(350); }
  assert.strictEqual(r.state.presses, 3);
  assert.ok(notes.some(n => /no silverfish after 2 presses/.test(n)), notes.join("\n"));
  r.stop();
  const b2 = fakeBot(); b2.experience.level = 30;
  const x = runnerFor(b2, { spot: "0 64 0", button: "2 64 0", stopAtLevel: 30 }, { opts: { onStop: why => { stopped = why; } } });
  x.r.start(); await wait(300);
  assert.match(stopped, /level 30/);
  assert.strictEqual(x.r.state.presses, 0);
});

test("job registry entry is checked by the store (one job per bot)", () => {
  globalThis.TorikBotShared = { jobs: { fishing: { label: "Fishing", has: id => id === 4 } } };
  assert.strictEqual(store.jobElsewhere(4, "xpfarm"), "fishing");
  assert.strictEqual(store.jobElsewhere(5, "xpfarm"), null);
  delete globalThis.TorikBotShared;
});

test("button-here: looking through a button at the dispenser it's on finds the button", () => {
  const disp = { name: "dispenser", position: new Vec3(3, 64, 0), face: 4, intersect: new Vec3(3, 64.5, 0.5) };
  const bot = fakeBot({ buttonAt: new Vec3(2, 64, 0), facing: "west" });
  const inner = bot.blockAt;
  bot.blockAt = p => (p.x === 3 && p.y === 64 && p.z === 0) ? disp : inner(p);
  assert.strictEqual(button.buttonOn(bot, disp).name, "stone_button");
  assert.deepStrictEqual({ ...button.buttonOn(bot, disp).position }, { x: 2, y: 64, z: 0 });
  // A button on a different block doesn't count.
  const other = { name: "stone", position: new Vec3(5, 64, 0), face: 4 };
  assert.strictEqual(button.buttonOn(bot, other), null);
});

test("button that always shows as pressed: still looks and clicks; a potion confirms it", async () => {
  const bot = fakeBot();
  const inner = bot.blockAt;
  bot.blockAt = p => { const b = inner(p); if (b.name === "stone_button") b.getProperties = () => ({ face: "wall", facing: "west", powered: true }); return b; };
  let looked = 0; bot.lookAt = async () => { looked++; };
  bot.activateBlock = async () => { bot.clicks.push(1); setTimeout(() => bot.emit("entitySpawn", { name: "splash_potion", position: new Vec3(3, 64, 0) }), 20); };
  const r = await button.press(bot, { x: 2, y: 64, z: 0 }, { nap: ms => wait(ms / 10) });
  assert.ok(r.ok); assert.match(r.how, /potion/);
  assert.strictEqual(bot.clicks.length, 1); assert.ok(looked >= 1);
  // No potion either: one click only, reported as unconfirmed.
  bot.clicks = []; bot.activateBlock = async () => { bot.clicks.push(1); };
  const r2 = await button.press(bot, { x: 2, y: 64, z: 0 }, { nap: ms => wait(ms / 10) });
  assert.match(r2.how, /couldn't confirm/); assert.strictEqual(bot.clicks.length, 1);
});

test("farmTo: another job (the auto anvil) farms with this bot until a level, then it stops", async () => {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const plugin = require("../index");
  let onConnect = null; const logs = [];
  const ctx = { db, log: (l, m) => logs.push(m), bot: { goals },
    bots: { list: () => [{ id: 1, name: "B", state: { status: "online" } }], onConnect: f => { onConnect = f; }, notify() {}, rolesChanged() {}, addRole() {}, addStorageBotVeto() {}, storageBotId: () => 9 },
    http: { get() {}, put() {}, post() {} } };
  delete globalThis.TorikBotShared;
  plugin.init(ctx);
  const bot = fakeBot(); bot.experience.level = 5;
  onConnect(bot, { id: 1 });
  const x = globalThis.TorikBotShared.xpfarm;
  assert.match(x.ready(1), /stand spot/);
  assert.throws(() => x.farmTo(1, 7), /isn't set up/);
  db.prepare("INSERT INTO settings VALUES('xpfarm_jobs', ?)").run(JSON.stringify({ 1: { spot: { x: 0, y: 64, z: 0 }, button: { x: 2, y: 64, z: 0 } } }));
  const f = x.farmTo(1, 7, { owner: "Auto anvil" });
  assert.ok(x.isFarming(1));
  let done = false; f.done.then(() => { done = true; });
  await wait(300); assert.equal(done, false);
  bot.experience.level = 7;
  await Promise.race([f.done, wait(3000)]);
  assert.equal(done, true); assert.ok(!x.isFarming(1));
  const g = x.farmTo(1, 50); g.stop();
  await assert.rejects(g.done, /stopped/);
  // 1.5.12: a new connection that comes before the old one's end: the other job hears of it at once.
  const h = x.farmTo(1, 50), next = fakeBot(); onConnect(next, { id: 1 });
  await assert.rejects(Promise.race([h.done, wait(1000)]), /left the game/); assert.ok(!x.isFarming(1));
  const i = x.farmTo(1, 50); bot.emit("end"); assert.ok(x.isFarming(1), "the old one's end, late, stops nothing");
  i.stop(); await assert.rejects(i.done, /stopped/);
  plugin.shutdown();
});

test("never presses while a silverfish is within Kill Aura reach, even the first press or on a timer", async () => {
  const bot = fakeBot();
  bot.entities = { 7: fish(7, 2.5) };
  const { r, tick } = runnerFor(bot, { spot: "0 64 0", button: "2 64 0", pressMode: "timer", pressEverySeconds: 5 });
  r.start();
  await wait(300);
  assert.strictEqual(r.state.presses, 0, "not while one is in reach");
  tick(10); await wait(200);
  assert.strictEqual(r.state.presses, 0);
  bot.entities = { 8: fish(8, 9.5) };   // out of reach (still in the watch area): press
  await wait(400);
  assert.strictEqual(r.state.presses, 1);
  r.stop();
});

test("farm types: old settings become the infestation farm; each type keeps its own settings", () => {
  const rows = { xpfarm_jobs: JSON.stringify({ 3: { spot: { x: 1, y: 64, z: 1 }, button: { x: 2, y: 64, z: 1 }, pressEverySeconds: 20 } }) };
  const db = { prepare: () => ({ get: k => rows[k] !== undefined ? { value: rows[k] } : undefined, run: (k, v) => { rows[k] = v; } }) };
  const s = store.create(db);
  assert.strictEqual(s.config(3).type, "infestation");
  assert.strictEqual(s.config(3).pressEverySeconds, 20);
  assert.strictEqual(store.missing(s.config(3)), null);
  s.setConfig(3, { type: "grinder" });
  assert.strictEqual(s.config(3).type, "grinder");
  assert.strictEqual(s.config(3).spot, null, "the grinder has its own stand spot");
  assert.match(store.missing(s.config(3)), /grinder's stand spot/);
  s.setConfig(3, { type: "grinder", spot: "10 70 10", targets: "Zombie, minecraft:skeleton" });
  assert.deepStrictEqual(s.config(3).targets, ["zombie", "skeleton"]);
  assert.strictEqual(store.missing(s.config(3)), null);
  assert.deepStrictEqual(s.configs(3).infestation.button, { x: 2, y: 64, z: 1 }, "infestation settings kept");
  assert.throws(() => s.setConfig(3, { type: "grinder", targets: "villager" }), /villagers/);
  s.setConfig(3, { type: "grinder", targets: "", hostile: false, neutral: false, animals: false });
  assert.match(store.missing(s.config(3)), /Pick which mobs/);
});

test("mob grinder: Kill Aura on the chosen mobs, only on the bot's Y level, protected names, never presses", async () => {
  const bot = fakeBot({ at: new Vec3(4.5, 64, 0.5) });
  const { r, overrides } = runnerFor(bot, { type: "grinder", spot: "0 64 0", targets: "zombie, skeleton", sweep: true, protectNames: "Rex" });
  r.start();
  await wait(300);
  const on = overrides.filter(o => o[0] === "on" && o[2].killAura).at(-1)[2];
  assert.deepStrictEqual(on.auraOnly, ["zombie", "skeleton"]);
  assert.strictEqual(on.auraYRange, 0);
  assert.strictEqual(on.auraIgnoreNamed, false);
  assert.deepStrictEqual(on.auraNeverNames, ["Rex"]);
  assert.strictEqual(on.auraNoSweep, false);
  assert.strictEqual(on.auraDefend, false);
  assert.strictEqual(r.state.presses, 0);
  r.stop();
  const b2 = fakeBot();
  const x = runnerFor(b2, { type: "grinder", spot: "0 64 0", targets: "", hostile: true, animals: false, sweep: false, yTolerance: 1 });
  x.r.start(); await wait(200);
  const on2 = x.overrides.filter(o => o[0] === "on" && o[2].killAura).at(-1)[2];
  assert.deepStrictEqual(on2.auraOnly, []); assert.strictEqual(on2.auraHostile, true); assert.strictEqual(on2.auraNoSweep, true); assert.strictEqual(on2.auraYRange, 1);
  x.r.stop();
});


test("mob grinder trash: at 60 rotten flesh runs /trash and shift-clicks ONLY plain rotten flesh", async () => {
  const trash = require("../src/trash");
  const bot = fakeBot();
  const inv = bot.inventory.slots;
  inv[9] = { name: "rotten_flesh", count: 40, type: 1 }; inv[10] = { name: "rotten_flesh", count: 21, type: 1 };
  inv[11] = { name: "bread", count: 10, type: 2 }; inv[12] = { name: "diamond_sword", count: 1, type: 3 };
  inv[13] = { name: "rotten_flesh", count: 5, type: 1, customName: "Magic flesh" };
  bot.inventory.items = () => inv.filter((x, i) => x && i >= 9 && i <= 44);
  bot.inventory.emptySlotCount = () => 30;
  const c = { ...store.DEFAULTS, ...store.GRINDER_DEFAULTS, type: "grinder" };
  assert.ok(trash.due(bot, c));
  inv[10].count = 10; assert.ok(!trash.due(bot, c), "50 isn't close to a stack yet"); inv[10].count = 21;
  // /trash opens a 54-slot window; player inventory slots 54..89 mirror 9..44.
  const w = { slots: new Array(90).fill(null), inventoryStart: 54, inventoryEnd: 90 };
  for (let i = 9; i <= 44; i++) w.slots[45 + i] = inv[i];
  const clicked = [];
  bot.chat = msg => { assert.strictEqual(msg, "/trash"); setTimeout(() => bot.emit("windowOpen", w), 10); };
  bot.clickWindow = async (slot, b, mode) => { assert.strictEqual(mode, 1); clicked.push(w.slots[slot].name); inv[slot - 45] = null; w.slots[slot] = null; };
  bot.closeWindow = () => {};
  const n = await trash.trash(bot, c, undefined);
  assert.strictEqual(n, 61);
  assert.deepStrictEqual(clicked, ["rotten_flesh", "rotten_flesh"]);
  assert.ok(inv[11] && inv[12] && inv[13], "bread, the sword and the custom-named flesh stay");
  assert.throws(() => store.validate({ trashItems: "rotten_flesh, diamond_sword" }), /gear/);
});

test("drops fallback: /sell hand holds each drop and sells it; stops when the server won't take it", async () => {
  const trash = require("../src/trash");
  const bot = fakeBot();
  const inv = bot.inventory.slots;
  inv[36] = { name: "diamond_sword", count: 1, type: 3, slot: 36 };
  inv[20] = { name: "rotten_flesh", count: 64, type: 1, slot: 20 }; inv[21] = { name: "rotten_flesh", count: 10, type: 1, slot: 21 };
  bot.inventory.items = () => inv.map((x, i) => x && { ...x, slot: i }).filter((x, i) => x && i >= 9 && i <= 44);
  bot.clickWindow = async (slot, button, mode) => { assert.strictEqual(mode, 2); const a = inv[slot], b = inv[36 + button]; inv[36 + button] = a; inv[slot] = b; };
  let sells = 0;
  bot.chat = msg => { assert.strictEqual(msg, "/sell hand"); sells++; inv[36 + bot.quickBarSlot] = null; };
  const c = { ...store.DEFAULTS, ...store.GRINDER_DEFAULTS, type: "grinder" };
  const r = await trash.sellHand(bot, c, undefined);
  assert.deepStrictEqual(r, { sold: 74, refused: null });
  assert.strictEqual(sells, 2);
  assert.strictEqual(inv[36]?.name, "diamond_sword", "the sword stays in its slot");
  inv[22] = { name: "rotten_flesh", count: 5, type: 1, slot: 22 };
  bot.chat = () => {};   // the server ignores it
  const r2 = await trash.sellHand(bot, c, undefined);
  assert.strictEqual(r2.sold, 0); assert.match(r2.refused, /didn't take/);
});

test("sword: XP Boost ranks first, then Sharpness (the owner 2026-12-22)", () => {
  const { rate } = require("../src/sword");
  const reg = { enchantments: { 33: { name: "sharpness" }, 10: { name: "fire_aspect" } } };
  const xpb = n => ({ type: "custom_data", data: { type: "compound", value: { PublicBukkitValues: { type: "compound", value: { "superenchants:enchantments": { type: "compound", value: { "superenchants:xpboost": { type: "int", value: n } } } } } } } });
  const ench = (lvl) => ({ type: "enchantments", data: { enchantments: [{ id: 33, level: lvl }, { id: 10, level: 2 }] } });
  const plain12 = { name: "netherite_sword", components: [ench(12)] };
  const xp5s7 = { name: "diamond_sword", components: [ench(7), xpb(5)] };
  const xp5s8 = { name: "netherite_sword", components: [ench(8), xpb(5)] };
  assert.deepStrictEqual([rate(xp5s7, reg).xp, rate(xp5s7, reg).sharp], [5, 7]);
  assert.ok(rate(xp5s7, reg).score > rate(plain12, reg).score, "XP Boost beats a plain Sharpness XII");
  assert.ok(rate(xp5s8, reg).score > rate(xp5s7, reg).score, "then higher Sharpness wins");
  assert.strictEqual(rate({ name: "diamond_pickaxe" }, reg).score, -1);
});

test("1.4.3: a /trash that doesn't open a window twice in a row is skipped for 30 minutes", () => {
  const { trashSkipper } = require("../src/trash");
  let t = 0; const k = trashSkipper({ now: () => t });
  const noWindow = new Error("/trash didn't open a window within 6 s");
  assert.strictEqual(k.skipping(), false);
  assert.strictEqual(k.failed(noWindow), false, "once is not enough");
  k.ok();
  assert.strictEqual(k.failed(noWindow), false, "a success in between starts the count again");
  assert.strictEqual(k.failed(new Error("the trash window ignored the clicks")), false, "other errors don't count");
  assert.strictEqual(k.failed(noWindow), true, "twice in a row");
  assert.strictEqual(k.skipping(), true);
  t += 29 * 60000; assert.strictEqual(k.skipping(), true);
  t += 2 * 60000; assert.strictEqual(k.skipping(), false, "tried again after 30 minutes");
});

// 1.5.2 (2026-12-27): /sell hand only ever sells the picked drop. Another plugin that changes the
// selected slot (here to a Red Matter Pickaxe: custom data, never plain) stops the sale.
test("1.5.2: /sell hand is never sent when the hand changed or holds a custom item", async () => {
  const trash = require("../src/trash");
  const store = require("../src/store");
  const inv = new Array(46).fill(null);
  inv[36] = { name: "netherite_pickaxe", count: 1, type: 9, components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": "rm_pickaxe" } } }] };
  inv[20] = { name: "rotten_flesh", count: 64, type: 1 };
  const bot = new (require("events").EventEmitter)();
  bot.registry = { itemsByName: {}, enchantments: {} };
  bot.inventory = { slots: inv, emptySlotCount: () => 30 };
  bot.inventory.items = () => inv.map((x, i) => x && { ...x, slot: i }).filter((x, i) => x && i >= 9 && i <= 44);
  bot.clickWindow = async (slot, button, mode) => { const a = inv[slot], b = inv[36 + button]; inv[36 + button] = a; inv[slot] = b; };
  bot.quickBarSlot = 3;
  bot.setQuickBarSlot = () => { bot.quickBarSlot = 0; };   // something else selects the pickaxe's slot
  let sells = 0; bot.chat = () => { sells++; };
  const c = { ...store.DEFAULTS, ...store.GRINDER_DEFAULTS, type: "grinder" };
  const r = await trash.sellHand(bot, c, undefined);
  assert.strictEqual(sells, 0, "no /sell hand while the pickaxe is in the hand");
  assert.strictEqual(r.sold, 0); assert.match(r.refused, /hand changed/);
  assert.strictEqual(inv[36].name, "netherite_pickaxe");
});
