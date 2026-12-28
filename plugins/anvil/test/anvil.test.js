const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { Vec3 } = require("vec3");
const plan = require("../src/plan");
const store = require("../src/store");
const anvilOps = require("../src/anvil");
const { createRunner } = require("../src/runner");

// ---- A fake 26.1 bot with an anvil that works like a test server ----
// Two books of one enchantment and level make the next level (past the vanilla maximum).
const book = (level, rc = 0, ench = "fortune") => ({ name: "enchanted_book", count: 1, stackSize: 1,
  components: [{ type: "stored_enchantments", data: { enchantments: [{ id: ench, level }] } }, ...(rc ? [{ type: "repair_cost", data: rc }] : [])] });
const levelOf = it => it?.components?.find(c => c.type === "stored_enchantments")?.data.enchantments[0].level;
const enchOf = it => it?.components?.find(c => c.type === "stored_enchantments")?.data.enchantments[0].id;
const rcOf = it => it?.components?.find(c => c.type === "repair_cost")?.data || 0;

function fakeBot({ level = 0, books = [], anvils = 0, junk = 0, ignoreEvery = 0, breakAfter = Infinity, priceOf = null, tooExpensiveAt = 40, closeOnInput = 0, anvilAt = new Vec3(5, 64, 0), chestAt = new Vec3(-5, 64, 0), named = null } = {}) {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot.entity = { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62, velocity: new Vec3(0, 0, 0) };
  bot.experience = { level, points: 0 };
  bot.registry = { itemsByName: {}, foodsByName: {}, blocksByName: {} };
  bot.supportFeature = () => false;
  const inv = new Array(46).fill(null);
  let k = 9;
  for (const b of books) inv[k++] = { ...b, slot: k - 1 };
  for (let i = 0; i < anvils; i++) inv[k++] = { name: "anvil", count: 1, stackSize: 64, components: [], slot: k - 1 };
  for (let i = 0; i < junk; i++) inv[k++] = { name: "cobblestone", count: 64, stackSize: 64, components: [], slot: k - 1 };
  // inv = what the server has; bot.inventory = what Mineflayer shows (only updated when it closes a window itself).
  const seen = inv.slice();
  bot.inventory = { slots: seen, items: () => seen.filter((x, i) => x && i >= 9 && i <= 44), inventoryStart: 9, inventoryEnd: 45 };
  const toInv = (w, target) => { for (let s = w.inventoryStart; s < w.inventoryEnd; s++) { const it = w.slots[s]; target[s - w.inventoryStart + 9] = it ? { ...it, slot: s - w.inventoryStart + 9 } : null; } };
  bot.quickBarSlot = 0; bot.setQuickBarSlot = i => { bot.quickBarSlot = i; };
  bot.heldItem = null;
  const blocks = new Map([[anvilAt.toString(), "anvil"], [chestAt.toString(), "chest"]]);
  // Named chests: { at: Vec3, title, items } (the librarian's "Fortune" chest).
  const chests = new Map([[chestAt.toString(), { title: null, slots: new Array(27).fill(null) }]]);
  if (named) { blocks.set(named.at.toString(), "chest"); const sl = new Array(27).fill(null); named.items.forEach((it, i) => { sl[i] = { ...it, slot: i }; }); chests.set(named.at.toString(), { title: JSON.stringify({ text: named.title }), slots: sl }); }
  const blockAt = p => {
    const q = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
    const name = blocks.get(q.toString()) || (q.y < 64 ? "stone" : "air");
    return { name, position: q, boundingBox: name === "air" ? "empty" : "block", getProperties: () => ({}) };
  };
  bot.blockAt = blockAt;
  bot.lookAt = async () => {};
  bot.clearControlStates = () => {};
  bot.pathfinder = { setGoal() {}, setMovements() {}, goto: async g => { bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 1.5); } };
  bot.stats = { combines: 0, ignored: 0, placed: 0, broke: 0, chest: [] };
  const chest = chests.get(chestAt.toString()).slots;
  bot.chest = chest; bot.chests = chests;
  let openChest = null;
  let uses = 0;

  // Windows: player part mirrors the inventory (9..44) at inventoryStart..inventoryStart+35.
  function openWindow(type, size) {
    const w = { id: 7, type, slots: new Array(size + 36).fill(null), inventoryStart: size, inventoryEnd: size + 36, selectedItem: null };
    for (let s = 9; s <= 44; s++) w.slots[s - 9 + size] = inv[s] ? { ...inv[s], slot: s - 9 + size } : null;
    if (type === "chest") { w.title = openChest.title; for (let s = 0; s < 27; s++) w.slots[s] = openChest.slots[s]; }
    bot.currentWindow = w;
    return w;
  }
  bot.closeWindow = w => {
    if (bot.currentWindow !== w) return;
    if (w.type === "minecraft:anvil") for (const s of [0, 1]) if (w.slots[s]) { const e = w.slots.findIndex((x, i) => i >= w.inventoryStart && !x); w.slots[e] = { ...w.slots[s], slot: e }; w.slots[s] = null; }
    toInv(w, inv);
    // Mineflayer's copyInventory skips slots where Item.equal says "same": it compares type,
    // count and old-style NBT, not 1.20.5+ components, so a Fortune III that became a Fortune IV
    // in the same slot stays a Fortune III in bot.inventory (the owner, 2026-12-14).
    const fresh = []; toInv(w, fresh);
    for (let i = 9; i <= 44; i++) { const a = seen[i], b = fresh[i]; if (!(a && b && a.name === b.name && a.count === b.count)) seen[i] = b || null; }
    if (w.type === "chest") for (let s = 0; s < 27; s++) openChest.slots[s] = w.slots[s];
    bot.currentWindow = null;
  };
  bot.openBlock = async b => { if (!/anvil/.test(blocks.get(b.position.toString()) || "")) throw new Error("not an anvil"); return openWindow("minecraft:anvil", 3); };
  bot.openContainer = async b => { openChest = chests.get(b.position.toString()); return openWindow("chest", 27); };
  const firstEmpty = w => { for (let s = w.inventoryStart; s < w.inventoryEnd; s++) if (!w.slots[s]) return s; return -1; };
  let price = 0;
  function recompute(w) {
    const [a, b] = [w.slots[0], w.slots[1]];
    w.slots[2] = null; price = 0;
    if (a && b && enchOf(a) === enchOf(b) && levelOf(a) === levelOf(b)) {
      price = priceOf ? priceOf(levelOf(a), rcOf(a), rcOf(b)) : plan.estimateCost(enchOf(a), levelOf(a), rcOf(a), rcOf(b));
      if (price < tooExpensiveAt) w.slots[2] = { ...book(levelOf(a) + 1, Math.max(rcOf(a), rcOf(b)) * 2 + 1, enchOf(a)), slot: 2 };
    }
    setTimeout(() => bot._client.emit("craft_progress_bar", { windowId: w.id, property: 0, value: price }), 5);
  }
  let clickNo = 0, inputs = 0;
  bot.clickWindow = async (slot, button, mode) => {
    const w = bot.currentWindow; if (!w) throw new Error("no window");
    if (ignoreEvery && ++clickNo % ignoreEvery === 0) { bot.stats.ignored++; return; }
    // 1.2.16: plain clicks in chest windows, like the server: right-click picks up half a stack or
    // puts one down, left-click picks up or puts down (merging the same item), for exact takes.
    if (mode === 0 && w.type === "chest") {
      const at = w.slots[slot], cur = w.selectedItem, same = at && cur && at.name === cur.name;
      if (!cur) {
        if (!at) return;
        const n = button === 1 ? Math.ceil(at.count / 2) : at.count;
        w.selectedItem = { ...at, count: n }; w.slots[slot] = at.count - n ? { ...at, count: at.count - n, slot } : null; return;
      }
      if (at && !same) return;
      const room = (at ? (at.stackSize || 64) - at.count : (cur.stackSize || 64)), n = Math.min(room, button === 1 ? 1 : cur.count);
      if (n <= 0) return;
      w.slots[slot] = { ...cur, count: (at ? at.count : 0) + n, slot }; w.selectedItem = cur.count - n ? { ...cur, count: cur.count - n } : null; return;
    }
    if (mode !== 1) throw new Error(`the fake only does shift-clicks (mode ${mode})`);
    const it = w.slots[slot]; if (!it) return;
    if (w.type === "chest") {
      if (slot < 27) { const e = firstEmpty(w); if (e >= 0) { w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; } }
      else { const e = w.slots.findIndex((x, i) => i < 27 && !x); if (e >= 0) { w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; } }
      return;
    }
    if (slot >= w.inventoryStart) {
      const e = [0, 1].find(s => !w.slots[s]); if (e === undefined) return;
      w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; recompute(w);
      // The server shuts the window by itself (the owner, 2026-12-16: "the window closed"): the inputs
      // go back into the inventory, and Mineflayer doesn't copy anything.
      if (closeOnInput && ++inputs === closeOnInput) { for (const s of [0, 1]) if (w.slots[s]) { const f = firstEmpty(w); w.slots[f] = { ...w.slots[s], slot: f }; w.slots[s] = null; } w.slots[2] = null; toInv(w, inv); bot.currentWindow = null; bot.stats.closed = (bot.stats.closed || 0) + 1; }
      return;
    }
    if (slot === 2) {
      if (bot.experience.level < price) return;
      const e = firstEmpty(w); if (e < 0) return;
      w.slots[e] = { ...it, slot: e }; w.slots[0] = w.slots[1] = w.slots[2] = null;
      bot.experience.level -= price; bot.stats.combines++;
      // Like the real server + Mineflayer: the server closes the window and Mineflayer does NOT
      // copy the window's player slots back into bot.inventory (it only does on its own close).
      if (++uses >= breakAfter) { uses = 0; blocks.delete(anvilAt.toString()); bot.stats.broke++; toInv(w, inv); bot.currentWindow = null; }
      return;
    }
    const e = firstEmpty(w); if (e < 0) return;
    w.slots[e] = { ...it, slot: e }; w.slots[slot] = null; recompute(w);
  };
  bot.equip = async (item) => { bot.heldItem = item; };
  bot.placeBlock = async (ref, face) => {
    const p = ref.position.plus(face);
    const i = inv.findIndex(x => x && x.name === "anvil");
    if (i < 0) throw new Error("no anvil held");
    inv[i] = null; seen[i] = null; blocks.set(p.toString(), "anvil"); bot.stats.placed++;
  };
  bot.anvilAt = anvilAt; bot.chestAt = chestAt;
  return bot;
}
const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
const walkOf = bot => async goal => { bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 1.5); };
function memDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  return db;
}

test("plan: the fewest combines, top down, short when books run out", () => {
  const b = (level, source = "chest", rc = 0) => ({ level, source, rc });
  let p = plan.planBooks([b(3), b(3), b(3), b(3)], 5);
  assert.deepEqual(p.byLevel, { 3: 4 }); assert.equal(p.combines, 3); assert.equal(p.short, null);
  p = plan.planBooks([b(4), b(3), b(3), b(3), b(3)], 5);
  assert.deepEqual(p.byLevel, { 4: 1, 3: 2 }, "uses the IV and two IIIs, not four IIIs");
  p = plan.planBooks([b(3), b(3), b(3)], 5);
  assert.deepEqual(p.short, { level: 3, n: 1 });
  p = plan.planBooks([b(3, "storage"), b(3, "inventory"), b(3, "chest")], 4);
  assert.deepEqual(p.use.map(x => x.source), ["inventory", "chest"], "carried books first, then the chest");
  p = plan.planBooks([], 4);
  assert.deepEqual(p.short, { level: 4, n: 1 });
  assert.deepEqual(plan.nextPair([b(4), b(3), b(3, "x", 1), b(3)], 6).map(x => x.rc), [0, 0], "lowest level, lowest work penalty");
  assert.equal(plan.nextPair([b(4), b(3)], 6), null);
});

test("plan: XP estimate pairs lowest first and prefers learned prices", () => {
  const p = plan.planBooks(Array.from({ length: 4 }, () => ({ level: 3, source: "chest", rc: 0 })), 5);
  const e = plan.estimateRun(p, 5, { enchantId: "fortune", enchantKey: "fortune" });
  // two III+III (2*4 + 0 = 8 each), then IV+IV with work 1/1 (2*5 + 2 = 12)
  assert.deepEqual([e.combines, e.levels, e.maxCost], [3, 28, 12]);
  const learned = { [plan.costKey("fortune", 3, 0, 0)]: 5 };
  assert.equal(plan.estimateRun(p, 5, { enchantId: "fortune", enchantKey: "fortune", learned }).levels, 22);
  assert.equal(plan.pointsForLevel(30), 1395); assert.equal(plan.pointsForLevel(16), 352);
});

test("settings: validation and what's missing", () => {
  assert.match(store.missing(store.DEFAULTS), /bot/);
  const c = store.validate({ botId: 2, anvil: "5 64 0", output: "chest" });
  assert.match(store.missing(c), /output chest/);
  assert.equal(store.missing(store.validate({ outputChest: { x: 1, y: 2, z: 3 } }, c)), null);
  assert.throws(() => store.validate({ output: "lava" }), /output/);
  const s = store.create(memDb());
  assert.throws(() => s.addOrder({ name: "Fortune", level: 1 }), /level/);
  const o = s.addOrder({ name: "Fortune III", level: 6 });
  assert.equal(o.name, "Fortune", "the level is cut off a pasted name");
  assert.equal(s.nextOrder().id, o.id);
});

test("anvil window: two Fortune III make Fortune IV, the price is read from the anvil and paid", async () => {
  const bot = fakeBot({ level: 10, books: [book(3), book(3)] });
  const w = await anvilOps.openAnvil(bot, bot.anvilAt, { goals, walk: walkOf(bot) });
  const r = await anvilOps.combine(bot, w, 3, 4, { expect: it => levelOf(it) === 4, level: () => bot.experience.level });
  assert.equal(r.status, "done"); assert.equal(r.cost, 8);
  assert.equal(bot.experience.level, 2);
  const out = w.slots.filter((x, i) => x && i >= 3);
  assert.deepEqual(out.map(levelOf), [4]); assert.equal(rcOf(out[0]), 1, "work penalty goes up like vanilla");
});

test("anvil window: too few levels puts both books back and says the real price", async () => {
  const bot = fakeBot({ level: 3, books: [book(3), book(3)], priceOf: () => 6 });
  const w = await anvilOps.openAnvil(bot, bot.anvilAt, { goals, walk: walkOf(bot) });
  const r = await anvilOps.combine(bot, w, 3, 4, { expect: it => levelOf(it) === 4, level: () => bot.experience.level });
  assert.deepEqual([r.status, r.cost], ["need-level", 6]);
  assert.equal(w.slots.filter((x, i) => x && i >= 3).length, 2, "both books back in the inventory");
  assert.ok(!w.slots[0] && !w.slots[1]);
});

test("anvil window: survives ignored clicks; too expensive and wrong results are refused", async () => {
  let bot = fakeBot({ level: 30, books: [book(3), book(3)], ignoreEvery: 2 });
  let w = await anvilOps.openAnvil(bot, bot.anvilAt, { goals, walk: walkOf(bot) });
  let r = await anvilOps.combine(bot, w, 3, 4, { expect: it => levelOf(it) === 4, level: () => bot.experience.level });
  assert.equal(r.status, "done"); assert.ok(bot.stats.ignored > 0);
  bot = fakeBot({ level: 50, books: [book(3), book(3)], tooExpensiveAt: 5 });
  w = await anvilOps.openAnvil(bot, bot.anvilAt, { goals, walk: walkOf(bot) });
  r = await anvilOps.combine(bot, w, 3, 4, { expect: () => true, level: () => bot.experience.level });
  assert.equal(r.status, "no-result", "price under 40 but no result: says so");
  bot = fakeBot({ level: 50, books: [book(3), book(3)] });
  w = await anvilOps.openAnvil(bot, bot.anvilAt, { goals, walk: walkOf(bot) });
  r = await anvilOps.combine(bot, w, 3, 4, { expect: it => levelOf(it) === 9, level: () => bot.experience.level });
  assert.equal(r.status, "wrong-result"); assert.equal(bot.experience.level, 50, "nothing paid");
});

test("placing an anvil on the block under the spot", async () => {
  const bot = fakeBot({ anvils: 1 });
  const spot = new Vec3(8, 64, 0);
  const r = await anvilOps.placeAnvil(bot, spot, { goals, walk: walkOf(bot) });
  assert.ok(r.placed); assert.equal(bot.blockAt(spot).name, "anvil");
  await assert.rejects(anvilOps.placeAnvil(bot, new Vec3(9, 64, 0), { goals, walk: walkOf(bot) }), /no anvil in the inventory/);
});

test("a whole order: 8 Fortune III -> Fortune VI, farming only up to each price, new anvils when it breaks", async () => {
  const db = memDb(), s = store.create(db);
  const bot = fakeBot({ level: 0, books: Array.from({ length: 8 }, () => book(3)), anvils: 3, breakAfter: 3 });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: false, spareAnvils: 1 });
  s.addOrder({ name: "Fortune", level: 6 });
  const farmed = [];
  const aura = [];
  const shared = { combat: { setOverride: (i, owner, p) => aura.push(p.killAura === false ? "off" : p.auraOnly?.join() === "silverfish" && p.killAura === undefined ? "silverfish only" : JSON.stringify(p)), clearOverride: (i, owner) => aura.push("cleared") },
    xpfarm: { ready: () => null, farmTo: (id, level) => { farmed.push([bot.experience.level, level]); aura.push("farm"); bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  const says = [];
  let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, notify: t => says.push(t), log: (l, m) => says.push(m), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 400 && !idle; i++) await new Promise(res => setTimeout(res, 100));
  r.stop();
  const o = s.orders()[0];
  assert.equal(o.status, "done", `${o.message}\n${says.join("\n")}`);
  assert.equal(bot.stats.combines, 7);
  assert.equal(bot.chest.filter(Boolean).map(levelOf).join(), "6", "Fortune VI in the output chest");
  assert.equal(bot.stats.broke, 2); assert.equal(bot.stats.placed, 2, "a new anvil each time it broke");
  // Farms only to the price of the next combine: never above the largest single price.
  const prices = [8, 12, 18];
  assert.ok(farmed.every(([, to]) => prices.includes(to)), JSON.stringify(farmed));
  assert.ok(bot.experience.level < 8, `spends what it farms (level ${bot.experience.level})`);
  assert.equal(Object.keys(s.learned()).length, 3, "learned the three prices it saw");
  assert.equal(aura[0], "off", "Kill Aura off at the anvil");
  assert.ok(aura.every((a, i) => a !== "farm" || aura[i - 1] === "cleared"), `the anvil's override is gone before every farm trip (the XP farm's own rules decide): ${aura.join(", ")}`);
  assert.equal(aura.at(-1), "cleared", "stop gives Kill Aura back");
  assert.equal(aura.at(-2), "silverfish only", `and silverfish only while idle (never the farm's zombie): ${aura.join(", ")}`);
});

test("1.2.7: reads an unknown price from the anvil before farming, never farms for vanilla's guess", async () => {
  const db = memDb(), s = store.create(db);
  // This server asks 7 for every combine; vanilla would ask 8, 12, 18 (and 105 for Sharpness X + X).
  const bot = fakeBot({ level: 0, books: Array.from({ length: 4 }, () => book(3)), anvils: 1, priceOf: () => 7 });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: false });
  s.addOrder({ name: "Fortune", level: 5 });
  const farmed = [];
  const shared = { xpfarm: { ready: () => null, farmTo: (id, level) => { farmed.push(level); bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  const says = []; let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, notify: t => says.push(t), log: (l, m) => says.push(m), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 400 && !idle; i++) await new Promise(res => setTimeout(res, 100));
  r.stop();
  const o = s.orders()[0];
  assert.equal(o.status, "done", `${o.message}\n${says.join("\n")}`);
  assert.equal(bot.stats.combines, 3);
  assert.ok(farmed.length && farmed.every(l => l === 7), `farmed only to the anvil's real price: ${JSON.stringify(farmed)}`);
  assert.ok(says.some(t => /isn't known yet/.test(t)), "says it reads the price first");
  assert.ok(Object.values(s.learned()).every(v => v === 7));
});

test("1.2.7: guesses are held down to the server's price cap", () => {
  const learned = { "sharpness|10|31|31": 30, "sharpness|4|0|0": 5, "fortune|3|0|0": 6 };
  assert.equal(plan.serverCeiling(learned), 30, "Sharpness X + X: vanilla 73+, the anvil showed 30");
  assert.equal(plan.serverCeiling({ "fortune|3|0|0": 6 }), null, "no evidence of a cap");
  assert.equal(plan.guessCost("sharpness", 11, 63, 63, learned), 30);
  assert.equal(plan.guessCost("fortune", 3, 0, 0, {}), plan.estimateCost("fortune", 3, 0, 0));
});

test("output keep: books it keeps (and one the caller already had) never count as the next book", async () => {
  const db = memDb(), s = store.create(db);
  // The caller already carries a Fortune IV; it asks for 2 more out of 4 Fortune III.
  const bot = fakeBot({ level: 50, books: [book(4), book(3), book(3), book(3), book(3)], anvils: 1 });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "storage", useChest: false, useStorage: false });
  s.addOrder({ name: "Fortune", level: 4, count: 2 });
  const view = { ...s, config: () => ({ ...s.config(), output: "keep" }) };   // as makeOn does
  const says = [];
  const r = createRunner({ bot, id: 1, store: view, goals, walk: walkOf(bot), shared: () => ({}), notify: t => says.push(t), log: (l, m) => says.push(m) });
  await r.runOne(s.orders()[0]);
  assert.equal(bot.stats.combines, 2, says.join("\n"));
  assert.equal(bot.inventory.items().filter(i => levelOf(i) === 4).length, 3, "three Fortune IV carried");
});

test("not enough books: stops with how many are missing when told to stop", async () => {
  const db = memDb(), s = store.create(db);
  const bot = fakeBot({ books: [book(3), book(3), book(3)], anvils: 1 });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: false, whenShort: "stop" });
  s.addOrder({ name: "Fortune", level: 5 });
  let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => ({}), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 100 && !idle; i++) await new Promise(res => setTimeout(res, 50));
  r.stop();
  const o = s.orders()[0];
  assert.equal(o.status, "failed"); assert.match(o.message, /1 more Fortune III/);
});

test("books from the enchantment's chest, in batches when the inventory is small; unused books go back", async () => {
  const db = memDb(), s = store.create(db);
  const fortuneAt = new Vec3(-5, 64, 6);
  // 17 Fortune III and a Mending in the "Fortune" chest; Fortune VII needs 16. Room for 5 books at a time.
  const items = [...Array.from({ length: 17 }, () => book(3)), book(1, 0, "mending")];
  const bot = fakeBot({ books: [], anvils: 2, junk: 28, named: { at: fortuneAt, title: "Fortune", items } });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: true, useStorage: false, keepFree: 3 });
  s.remember("Fortune", fortuneAt);
  s.addOrder({ name: "Fortune", level: 7 });
  const shared = { xpfarm: { ready: () => null, farmTo: (id, level) => { bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  const says = []; let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, notify: t => says.push(t), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 900 && !idle; i++) await new Promise(res => setTimeout(res, 100));
  r.stop();
  const o = s.orders()[0];
  assert.equal(o.status, "done", `${o.message}\n${says.join("\n")}`);
  assert.equal(bot.stats.combines, 15);
  assert.equal(bot.chest.filter(Boolean).map(levelOf).join(), "7");
  const left = bot.chests.get(fortuneAt.toString()).slots.filter(Boolean);
  assert.deepEqual(left.map(x => `${enchOf(x)} ${levelOf(x)}`).sort(), ["fortune 3", "mending 1"], "the spare Fortune III and the Mending stay in the chest");
  assert.ok(says.some(t => /more after combining to make room/.test(t)), "took them in batches");
});

test("1.2.17: the chest's last-seen books follow every take and put, so combineReady never counts books that left", async () => {
  const db = memDb(), s = store.create(db);
  const fortuneAt = new Vec3(-5, 64, 6);
  // 6 Fortune III in the "Fortune" chest; Fortune IV takes 2 of them.
  const bot = fakeBot({ books: [], anvils: 2, junk: 20, named: { at: fortuneAt, title: "Fortune", items: Array.from({ length: 6 }, () => book(3)) } });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: true, useStorage: false, keepFree: 3 });
  s.remember("Fortune", fortuneAt);
  s.addOrder({ name: "Fortune", level: 4 });
  const shared = { xpfarm: { ready: () => null, farmTo: (id, level) => { bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  const says = []; let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, notify: t => says.push(t), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 600 && !idle; i++) await new Promise(res => setTimeout(res, 100));
  r.stop();
  assert.equal(s.orders()[0].status, "done", says.join("\n"));
  const inChest = bot.chests.get(fortuneAt.toString()).slots.filter(x => x && enchOf(x) === "fortune").map(levelOf);
  const seen = Object.values(s.chestSeen())[0];
  assert.deepEqual(inChest, [3, 3, 3, 3], "4 left in the chest");
  assert.deepEqual(seen.books.map(b => b.level), inChest, "and 4 as last seen, not the 6 it saw before taking 2");
});

test("books from the storage network: the bot opens the storage chest itself and reports what's left", async () => {
  const db = memDb(), s = store.create(db);
  const at = new Vec3(-5, 64, -6);
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  db.exec("CREATE TABLE chest_contents(chest_id INT, slot INT, count INT, item_name TEXT, item_json TEXT)");
  db.prepare("INSERT INTO chests VALUES(1,?,?,?,'storage','Books',NULL,1)").run(at.x, at.y, at.z);
  const items = [book(3), book(3), book(4), book(3), book(2, 0, "mending"), book(3)];
  items.forEach((it, i) => db.prepare("INSERT INTO chest_contents VALUES(1,?,1,'enchanted_book',?)").run(i, JSON.stringify({ components: it.components })));
  const bot = fakeBot({ anvils: 1, named: { at, title: "Books", items } });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: true });
  s.addOrder({ name: "Fortune", level: 5 });
  const reports = [];
  const storage = { reportContents: (id, list) => reports.push([id, list.length]), sources: () => [], stock: () => 0 };
  const shared = { storage, xpfarm: { ready: () => null, farmTo: (id, level) => { bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  const says = []; let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, notify: t => says.push(t), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 300 && !idle; i++) await new Promise(res => setTimeout(res, 100));
  r.stop();
  const o = s.orders()[0];
  assert.equal(o.status, "done", `${o.message}\n${says.join("\n")}`);
  assert.equal(bot.stats.combines, 2, "IV + (III + III): two combines, not three");
  const left = bot.chests.get(at.toString()).slots.filter(Boolean).map(x => `${enchOf(x)} ${levelOf(x)}`).sort();
  assert.deepEqual(left, ["fortune 3", "fortune 3", "mending 2"]);
  assert.deepEqual(reports, [[1, 3]], "told storage what the chest holds now");
});

test("plan: while short, take books that pair, lowest level first", () => {
  const b = level => ({ level });
  assert.deepEqual(plan.nextTake([], [b(3), b(3), b(3), b(4)], 12), { level: 3, n: 2 });
  assert.deepEqual(plan.nextTake([b(3)], [b(3), b(3), b(4)], 12), { level: 3, n: 1 });
  assert.deepEqual(plan.nextTake([b(5)], [b(3), b(4)], 12), null, "nothing pairs");
  assert.deepEqual(plan.nextTake([b(4)], [b(3), b(4)], 12), { level: 4, n: 1 });
});

test("short of books with 4 free slots (keep 3 free): still takes a pair instead of stopping", async () => {
  const db = memDb(), s = store.create(db);
  const fortuneAt = new Vec3(-5, 64, 6);
  const bot = fakeBot({ anvils: 1, junk: 31, named: { at: fortuneAt, title: "Fortune", items: Array.from({ length: 4 }, () => book(3)) } });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: true, useStorage: false, whenShort: "wait", keepFree: 3 });
  s.remember("Fortune", fortuneAt);
  s.addOrder({ name: "Fortune", level: 12 });
  const shared = { xpfarm: { ready: () => null, farmTo: (id, level) => { bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared });
  r.start();
  for (let i = 0; i < 400 && !["waiting", "failed"].includes(s.orders()[0].status); i++) await new Promise(res => setTimeout(res, 100));
  r.stop();
  assert.equal(s.orders()[0].status, "waiting", s.orders()[0].message);
  assert.equal(bot.stats.combines, 3, "4 III -> one V");
});

test("short of books: combines what there is as high as it goes, combined books into storage, untouched back", async () => {
  const db = memDb(), s = store.create(db);
  const fortuneAt = new Vec3(-5, 64, 6), dumpAt = new Vec3(-8, 64, 0);
  // 11 Fortune III for a Fortune XII (needs 512): 11 = 8 + 2 + 1 -> one VI, one IV, one III left.
  // Inventory room for 4 books at a time (keep 3 free), so combined books go to storage on the way.
  const bot = fakeBot({ anvils: 2, junk: 27, named: { at: fortuneAt, title: "Fortune", items: Array.from({ length: 11 }, () => book(3)) } });
  bot.chests.set(dumpAt.toString(), { title: JSON.stringify({ text: "dumpchest" }), slots: new Array(27).fill(null) });
  bot.blockAt0 = bot.blockAt;
  const blocks = bot.blockAt; bot.blockAt = p => { const q = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); return q.equals(dumpAt) ? { name: "chest", position: q, boundingBox: "block", getProperties: () => ({}) } : blocks(p); };
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: true, useStorage: false, whenShort: "wait", shortCheckMinutes: 1 });
  s.remember("Fortune", fortuneAt); s.remember("dumpchest", dumpAt);
  s.addOrder({ name: "Fortune", level: 12 });
  const shared = { storage: { reportContents() {}, sources: () => [], stock: () => 0 }, xpfarm: { ready: () => null, farmTo: (id, level) => { bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  const says = [];
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, notify: t => says.push(t) });
  r.start();
  for (let i = 0; i < 900 && s.orders()[0].status !== "waiting"; i++) await new Promise(res => setTimeout(res, 100));
  r.stop();
  const o = s.orders()[0];
  assert.equal(o.status, "waiting", `${o.message}\n${says.join("\n")}`);
  assert.match(o.message, /501 more Fortune III/);
  // Books stored mid-pass pair up on the next pass, once the storage bot has sorted them.
  const all = [dumpAt, fortuneAt].flatMap(at => bot.chests.get(at.toString()).slots.filter(Boolean).map(levelOf));
  assert.equal(all.reduce((n, l) => n + 2 ** (l - 3), 0), 11, "no book lost: still worth 11 Fortune III");
  assert.equal(bot.stats.combines, 11 - all.length);
  assert.ok(Math.max(...all) >= 5, "combined up past IV");
  assert.equal(bot.chests.get(fortuneAt.toString()).slots.filter(Boolean).map(levelOf).join(), "3", "the untouched odd one back in its chest");
  assert.ok(bot.chests.get(dumpAt.toString()).slots.filter(Boolean).every(x => rcOf(x) > 0), "only combined books went to storage");
});

test("an order waiting for books steps aside: the next order runs, and the first comes back when its timer is up", async () => {
  const db = memDb(), s = store.create(db);
  const bot = fakeBot({ books: [book(3), book(3)], anvils: 1 });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: false, whenShort: "wait", shortCheckMinutes: 10 });
  const first = s.addOrder({ name: "Sharpness", level: 6 }), second = s.addOrder({ name: "Fortune", level: 4 });
  const shared = { xpfarm: { ready: () => null, farmTo: (id, level) => { bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 200 && s.orders()[1].status !== "done"; i++) await new Promise(res => setTimeout(res, 100));
  const o1 = s.orders()[0];
  assert.equal(s.orders()[1].status, "done", s.orders()[1].message);
  assert.equal(o1.status, "waiting"); assert.ok(o1.retryAt > Date.now() + 9 * 60000, "looks again in 10 min");
  assert.equal(s.nextOrder(), null, "nothing to do until then");
  assert.equal(s.nextOrder(o1.retryAt + 1).id, first.id, "then the first order again");
  r.stop();
  assert.equal(second.id, 2);
});
const xyz = p => `${p.x} ${p.y} ${p.z}`;

test("waiting for crafted anvils: farms XP meanwhile (silverfish only), stops farming when the anvils are in storage", async () => {
  const db = memDb(), s = store.create(db);
  const at = new Vec3(-5, 64, -6);
  const bot = fakeBot({ level: 0, books: Array.from({ length: 4 }, () => book(3)), anvils: 0, breakAfter: 2, named: { at, title: "Anvils", items: [{ name: "anvil", count: 1, stackSize: 64, components: [] }] } });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: false, spareAnvils: 0, waitFarmLevel: 30 });
  s.addOrder({ name: "Fortune", level: 5 });
  let polls = 0, waitFarm = null;
  const aura = [], farmed = [];
  const crafting = { request: () => ({ id: 9 }), orderStatus: () => (++polls < 3 ? { status: "crafting", made: 0, count: 1 } : { status: "done", made: 1, count: 1 }) };
  const storage = { reportContents() {}, stock: n => (n === "anvil" && polls >= 3 ? 1 : 0), sources: n => (n === "anvil" ? [{ chest: { id: 5, x: at.x, y: at.y, z: at.z, name: "Anvils" } }] : []) };
  const shared = { crafting, storage,
    combat: { setOverride: (i, o, p) => aura.push(p.killAura === false ? "off" : p.auraOnly?.join() === "silverfish" ? "silverfish only" : JSON.stringify(p)), clearOverride: () => aura.push("cleared") },
    xpfarm: { ready: () => null, farmTo: (id, level) => {
      farmed.push(level); aura.push("farm");
      if (level === 30) { let rej; waitFarm = { stopped: false, done: new Promise((res, r) => { rej = r; }), stop() { this.stopped = true; bot.experience.level = 17; rej(new Error("stopped")); } }; return waitFarm; }
      bot.experience.level = level; return { done: Promise.resolve(), stop() {} };
    } } };
  const says = []; let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, napScale: 0.01, notify: t => says.push(t), log: (l, m) => says.push(m), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 400 && !idle; i++) await new Promise(res => setTimeout(res, 50));
  r.stop();
  const o = s.orders()[0];
  assert.equal(o.status, "done", `${o.message}\n${says.join("\n")}`);
  assert.ok(farmed.includes(30), `farmed toward level 30 while waiting: ${farmed}`);
  assert.ok(waitFarm.stopped, "the waiting farm stopped once the anvils were made");
  assert.equal(bot.stats.placed, 1, "placed the fetched anvil");
  assert.ok(aura.every((a, i) => a !== "farm" || aura[i - 1] === "cleared"), aura.join(", "));
});

test("1.2.16: takes only the anvils it needs from a stack of 16, never the whole stack, and asks crafting for none", async () => {
  // A gathering bot combining Fortune books (spare anvils 0) took a whole stack of 16 when the
  // anvil broke; the next bot found none in storage and asked crafting for 16 more.
  const db = memDb(), s = store.create(db);
  const at = new Vec3(-5, 64, -6);
  const bot = fakeBot({ level: 40, books: Array.from({ length: 4 }, () => book(3)), anvils: 0, breakAfter: 1, named: { at, title: "Anvils", items: [{ name: "anvil", count: 16, stackSize: 64, components: [] }] } });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: false, spareAnvils: 0 });
  s.addOrder({ name: "Fortune", level: 5 });
  const inChest = () => bot.chests.get(at.toString()).slots.filter(x => x && x.name === "anvil").reduce((n, x) => n + x.count, 0);
  const asked = [];
  const crafting = { request: (item, n) => { asked.push([item, n]); return { id: 9 }; }, orderStatus: () => ({ status: "crafting", made: 0, count: 16 }) };
  const storage = { reportContents() {}, stock: n => (n === "anvil" ? inChest() : 0), sources: n => (n === "anvil" && inChest() ? [{ chest: { id: 5, x: at.x, y: at.y, z: at.z, name: "Anvils" } }] : []) };
  const shared = { crafting, storage, combat: { setOverride() {}, clearOverride() {} }, xpfarm: { ready: () => null, farmTo: (id, level) => { bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  const says = []; let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, napScale: 0.01, notify: t => says.push(t), log: (l, m) => says.push(m), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 400 && !idle; i++) await new Promise(res => setTimeout(res, 50));
  r.stop();
  const o = s.orders()[0];
  assert.equal(o.status, "done", `${o.message}\n${says.join("\n")}`);
  assert.equal(bot.stats.combines, 3, "III+III, III+III, IV+IV");
  assert.equal(bot.stats.placed, 2, "a new anvil after each of the first two breaks");
  assert.equal(inChest(), 14, `took one anvil each time, the other 14 stay in storage:\n${says.join("\n")}`);
  assert.equal(bot.inventory.items().filter(i => i.name === "anvil").length, 0, "carries none away");
  assert.deepEqual(asked, [], "no crafting order while storage has anvils");
});

test("idle: silverfish only, but no anvil override at all while the bot's XP farm job runs (grinder rules win)", async () => {
  const db = memDb(), s = store.create(db);
  const bot = fakeBot({ level: 0 });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: false });
  const ov = new Map(); let farming = false;
  const shared = { combat: { setOverride: (i, o, p) => { ov.set(o, p); }, clearOverride: (i, o) => { ov.delete(o); } }, xpfarm: { ready: () => null, isFarming: () => farming } };
  let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, napScale: 0.01, onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 100 && idle < 1; i++) await new Promise(res => setTimeout(res, 10));
  assert.deepEqual(ov.get("anvil")?.auraOnly, ["silverfish"], "idle with no XP farm: silverfish only");
  farming = true; ov.set("xpfarm", { killAura: true, auraOnly: ["zombie"] });
  const n = idle; for (let i = 0; i < 100 && idle < n + 2; i++) await new Promise(res => setTimeout(res, 10));
  assert.equal(ov.has("anvil"), false, "the XP farm's rules alone while it farms");
  r.stop();
});

test("a restart never fails an order: an XP farm stop puts it back in the queue and it carries on; old failures come back", async () => {
  const db = memDb(), s = store.create(db);
  const bot = fakeBot({ level: 0, books: Array.from({ length: 4 }, () => book(3)), anvils: 1 });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: false });
  s.addOrder({ name: "Fortune", level: 5 });
  const statuses = []; let calls = 0;
  const shared = { xpfarm: { ready: () => null, farmTo: (id, level) => {
    statuses.push(s.orders()[0].status);
    if (++calls === 1) return { done: Promise.reject(new Error("TorikBot is stopping")), stop() {} };
    bot.experience.level = level; return { done: Promise.resolve(), stop() {} };
  } } };
  const says = []; let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, napScale: 0.001, notify: t => says.push(t), log: (l, m) => says.push(m), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 400 && !idle; i++) await new Promise(res => setTimeout(res, 50));
  r.stop();
  const o = s.orders()[0];
  assert.equal(o.status, "done", `${o.message}\n${says.join("\n")}`);
  assert.ok(says.some(t => /interrupted/.test(t)), "said it was interrupted");
  assert.equal(bot.chest.filter(Boolean).map(levelOf).join(), "5");
  // An order an older version failed on a restart goes back to the queue.
  s.addOrder({ name: "Sharpness", level: 15, count: 2 });
  const id2 = s.orders().at(-1).id;
  s.updateOrder(id2, { status: "failed", message: "TorikBot is stopping" });
  s.addOrder({ name: "Mending", level: 3 });
  s.updateOrder(s.orders().at(-1).id, { status: "failed", message: "combining two Mending II costs 50 levels, more than the most you allow (40)" });
  assert.equal(s.recoverInterrupted(), 2);
  assert.equal(s.orders().find(x => x.id === id2).status, "queued");
  assert.equal(s.orders().at(-1).status, "failed", "a real failure stays failed");
  assert.ok(s.orders().at(-1).retryAt <= Date.now(), "but tries again (the owner: keep trying)");
});

test("the anvil window closing by itself mid-combine: opens it again and finishes, never fails", async () => {
  const db = memDb(), s = store.create(db);
  const bot = fakeBot({ level: 40, books: Array.from({ length: 4 }, () => book(3)), anvils: 1, closeOnInput: 1 });
  s.setConfig({ botId: 1, anvil: xyz(bot.anvilAt), output: "chest", outputChest: xyz(bot.chestAt), useChest: false, useStorage: false });
  s.addOrder({ name: "Fortune", level: 5 });
  const shared = { xpfarm: { ready: () => null, farmTo: (id, level) => { bot.experience.level = level; return { done: Promise.resolve(), stop() {} }; } } };
  const says = []; let idle = 0;
  const r = createRunner({ bot, id: 1, store: s, goals, walk: walkOf(bot), shared: () => shared, napScale: 0.01, notify: t => says.push(t), log: (l, m) => says.push(m), onIdle: () => { idle++; } });
  r.start();
  for (let i = 0; i < 400 && !idle; i++) await new Promise(res => setTimeout(res, 50));
  r.stop();
  const o = s.orders()[0];
  assert.equal(bot.stats.closed, 1, "the window did close once");
  assert.equal(o.status, "done", `${o.message}\n${says.join("\n")}`);
  assert.equal(bot.chest.filter(Boolean).map(levelOf).join(), "5");
});

test("a failed order keeps trying: 5, 10, 20, 40 then every 60 minutes, and old failures get another go", () => {
  const db = memDb(), s = store.create(db);
  assert.deepEqual([1, 2, 3, 4, 5, 9].map(s.retryMinutes), [5, 10, 20, 40, 60, 60]);
  const a = s.addOrder({ name: "Fortune", level: 11 });
  s.updateOrder(a.id, { status: "failed", failures: 1, retryAt: 1000 });
  assert.equal(s.nextOrder(999), null, "not before its time");
  assert.equal(s.nextOrder(1000)?.id, a.id, "runs again when it comes due");
  const b = s.addOrder({ name: "Sharpness", level: 6 });
  s.updateOrder(a.id, { retryAt: Date.now() + 3600000 }); s.updateOrder(b.id, { status: "failed", message: "the window closed" });
  assert.equal(s.recoverInterrupted(), 1);
  assert.equal(s.nextOrder(Date.now())?.id, b.id, "an order that failed before this version tries again right away");
});
